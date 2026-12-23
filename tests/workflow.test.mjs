import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { runsDirOf } from '../src/workflow/constants.mjs';

function tempDir(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  return dir;
}

test('kill-and-resume preserves finished jobs state (SIGKILL)', async () => {
  const dir = tempDir('nightshift-workflow-');
  const script = path.join(process.cwd(), 'src/workflow/demo-run.mjs');

  const env = {
    ...process.env,
    NIGHTSHIFT_TARGET_DIR: dir,
    NIGHTSHIFT_DEMO: '1',
  };

  const targetDir = dir;
  const runsDir = path.join(targetDir, 'runs');
  const jobsDir = path.join(runsDir, 'jobs');

  // 1) Start demo child process. Poll runs/jobs/*.json every 100ms until at least one job is finished.
  const child = spawn(process.execPath, [script], { env, stdio: ['ignore', 'pipe', 'pipe'] });

  // In demo mode, each fix step is ~1s. We kill as soon as we can confirm at least one job finished,
  // which should leave at least one unfinished job at that moment.
  const startedAt = Date.now();
  const timeoutMs = 45_000;

  const finishedBeforeKill = new Map();

  let childExited = false;
  let childExitCode = null;
  child.on('exit', (c) => {
    childExited = true;
    childExitCode = c;
  });

  while (Date.now() - startedAt < timeoutMs) {
    try {
      const queuePath = path.join(runsDir, 'queue.json');
      if (!fs.existsSync(queuePath)) {
        await new Promise((r) => setTimeout(r, 100));
        continue;
      }

      const jobFiles = fs.existsSync(jobsDir)
        ? fs.readdirSync(jobsDir).filter((f) => f.endsWith('.json'))
        : [];

      const finishedNow = [];
      for (const f of jobFiles) {
        const obj = JSON.parse(fs.readFileSync(path.join(jobsDir, f), 'utf8'));
        const status = obj.status;
        // Only treat the final status 'verified' as finished.
        const isFinished = status === 'verified';
        if (isFinished) finishedNow.push(obj);
      }

      if (finishedNow.length > 0) {
        for (const obj of finishedNow) {
          finishedBeforeKill.set(obj.id, {
            observedStatus: obj.status,
            fixRunCount: obj.fixRunCount ?? 0,
            verifyRunCount: obj.verifyRunCount ?? 0,
          });
        }
        break;
      }
    } catch {
      // ignore partial writes / missing files during startup
    }

    await new Promise((r) => setTimeout(r, 100));
  }

  // If we couldn't observe any finished job within 20s, fail.
  assert.ok(
    finishedBeforeKill.size > 0,
    `Expected at least one finished job before kill (childExited=${childExited}, code=${childExitCode}).`,
  );
  if (childExited && finishedBeforeKill.size === 0) {
    assert.fail(`child exited before first job verification (code=${childExitCode}).`);
  }

  // Kill immediately after the observation.
  child.kill('SIGKILL');

  // 2) Resume with the same target dir.
  const child2 = spawn(process.execPath, [script, 'resume'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let child2Out = '';
  let child2Err = '';
  child2.stdout.on('data', (d) => (child2Out += d.toString('utf8')));
  child2.stderr.on('data', (d) => (child2Err += d.toString('utf8')));

  const code = await new Promise((resolve) => child2.on('exit', (c) => resolve(c)));
  if (code !== 0) {
    assert.fail(`child2 exited with code ${code}. stderr:\n${child2Err}\nstdout:\n${child2Out}`);
  }

  // Load queue and final job state.
  const queue = JSON.parse(fs.readFileSync(path.join(runsDir, 'queue.json'), 'utf8'));
  const queueJobs = queue.jobs;
  assert.ok(Array.isArray(queueJobs) && queueJobs.length > 0);

  const jobFiles = fs.existsSync(jobsDir) ? fs.readdirSync(jobsDir).filter((f) => f.endsWith('.json')) : [];

  // 4) Assert all of these invariants.
  const finalById = new Map();
  for (const f of jobFiles) {
    const obj = JSON.parse(fs.readFileSync(path.join(jobsDir, f), 'utf8'));
    finalById.set(obj.id, obj);
  }

  // every job in runs/queue.json ends finished
  for (const qj of queueJobs) {
    const st = finalById.get(qj.id);
    assert.ok(st, `Missing job state for ${qj.id} (childExited=${childExited}, code=${childExitCode}).`);
    assert.ok(
      ['verified', 'fixed', 'autofixed'].includes(st.status),
      `Job ${qj.id} not finished; status=${st.status} (childExited=${childExited}, code=${childExitCode}).`,
    );
  }

  // every job with status 'verified' observed before the kill still has fixRunCount === 1 and verifyRunCount === 1
  for (const [jobId, counts] of finishedBeforeKill.entries()) {
    const st = finalById.get(jobId);
    assert.ok(st, `Missing pre-kill finished job state for ${jobId} (childExited=${childExited}, code=${childExitCode}).`);
    const msgPrefix = `Pre-kill finished job ${jobId} (observed status=${counts.observedStatus}, childExited=${childExited}, code=${childExitCode})`;
    assert.equal(
      st.fixRunCount,
      1,
      `${msgPrefix} reran fix; fixRunCount=${st.fixRunCount} (was observed ${counts.fixRunCount})`,
    );
    assert.equal(
      st.verifyRunCount,
      1,
      `${msgPrefix} reran verify; verifyRunCount=${st.verifyRunCount} (was observed ${counts.verifyRunCount})`,
    );
  }

  // no job has fixRunCount greater than 2
  for (const [jobId, st] of finalById.entries()) {
    assert.ok((st.fixRunCount ?? 0) <= 2, `Job ${jobId} has fixRunCount > 2: ${st.fixRunCount}`);
  }

  // the run log in runs/ contains a "resumed" event
  const runJsonls = fs.readdirSync(runsDir).filter((f) => f.endsWith('.jsonl'));
  assert.ok(runJsonls.length > 0, 'Expected at least one run*.jsonl log file');
  let sawResumed = false;
  for (const f of runJsonls) {
    const logPath = path.join(runsDir, f);
    const lines = fs.readFileSync(logPath, 'utf8').split(/\r?\n/).filter(Boolean);
    for (const line of lines) {
      if (line.includes('"kind":"resumed"') || line.includes('"kind": "resumed"')) {
        sawResumed = true;
        break;
      }
    }
    if (sawResumed) break;
  }
  assert.ok(sawResumed, 'Expected run log to contain a resumed event');

  // the number of job files equals the queue length
  assert.equal(jobFiles.length, queueJobs.length, 'Expected one job state file per queue job');
});

test('kill-during-verify reruns verify on resume and does not rerun verify for already-verified jobs', async () => {
  const dir = tempDir('nightshift-workflow-verify-');
  const script = path.join(process.cwd(), 'src/workflow/demo-run.mjs');

  const env = {
    ...process.env,
    NIGHTSHIFT_TARGET_DIR: dir,
    NIGHTSHIFT_DEMO: '1',
    NIGHTSHIFT_DEMO_VERIFY_MS: '3000',
  };

  const targetDir = dir;
  const runsDir = path.join(targetDir, 'runs');
  const jobsDir = path.join(runsDir, 'jobs');

  // 1) Start demo child process. Poll runs/jobs/*.json until one job is in 'verifying'.
  const child = spawn(process.execPath, [script], { env, stdio: ['ignore', 'pipe', 'pipe'] });

  const startedAt = Date.now();
  const timeoutMs = 45_000;

  let verifyingJobId = null;
  /** @type {Array<{id:string, fixRunCount:number, verifyRunCount:number, status:string}>} */
  let preKillVerifiedJobs = [];

  let childExited = false;
  let childExitCode = null;
  child.on('exit', (c) => {
    childExited = true;
    childExitCode = c;
  });

  while (Date.now() - startedAt < timeoutMs) {
    try {
      const queuePath = path.join(runsDir, 'queue.json');
      if (!fs.existsSync(queuePath)) {
        await new Promise((r) => setTimeout(r, 100));
        continue;
      }

      const jobFiles = fs.existsSync(jobsDir) ? fs.readdirSync(jobsDir).filter((f) => f.endsWith('.json')) : [];

      for (const f of jobFiles) {
        const obj = JSON.parse(fs.readFileSync(path.join(jobsDir, f), 'utf8'));
        if (obj.status === 'verifying' && verifyingJobId == null) {
          verifyingJobId = obj.id;
        }
      }

      // Capture any jobs already verified at the moment we observe verifying.
      if (verifyingJobId != null) {
        preKillVerifiedJobs = [];
        for (const f of jobFiles) {
          const obj = JSON.parse(fs.readFileSync(path.join(jobsDir, f), 'utf8'));
          if (obj.status === 'verified') {
            preKillVerifiedJobs.push({ id: obj.id, fixRunCount: obj.fixRunCount ?? 0, verifyRunCount: obj.verifyRunCount ?? 0, status: obj.status });
          }
        }
        break;
      }
    } catch {
      // ignore partial writes / missing files during startup
    }

    await new Promise((r) => setTimeout(r, 100));
  }

  assert.ok(
    verifyingJobId != null,
    `Expected to observe at least one job in status=verifying before kill (childExited=${childExited}, code=${childExitCode}).`,
  );
  if (childExited && verifyingJobId == null) {
    assert.fail(`child exited before first verify state observation (code=${childExitCode}).`);
  }

  // Kill immediately after the observation.
  child.kill('SIGKILL');

  // 2) Resume with the same target dir.
  const child2 = spawn(process.execPath, [script, 'resume'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let child2Out = '';
  let child2Err = '';
  child2.stdout.on('data', (d) => (child2Out += d.toString('utf8')));
  child2.stderr.on('data', (d) => (child2Err += d.toString('utf8')));

  const code = await new Promise((resolve) => child2.on('exit', (c) => resolve(c)));
  if (code !== 0) {
    assert.fail(`child2 exited with code ${code}. stderr:\n${child2Err}\nstdout:\n${child2Out}`);
  }

  // Load queue and final job state.
  const queue = JSON.parse(fs.readFileSync(path.join(runsDir, 'queue.json'), 'utf8'));
  const queueJobs = queue.jobs;
  assert.ok(Array.isArray(queueJobs) && queueJobs.length > 0);

  const jobFiles = fs.existsSync(jobsDir) ? fs.readdirSync(jobsDir).filter((f) => f.endsWith('.json')) : [];

  const finalById = new Map();
  for (const f of jobFiles) {
    const obj = JSON.parse(fs.readFileSync(path.join(jobsDir, f), 'utf8'));
    finalById.set(obj.id, obj);
  }

  // every job in runs/queue.json ends finished (demo statuses)
  for (const qj of queueJobs) {
    const st = finalById.get(qj.id);
    assert.ok(st, `Missing job state for ${qj.id} (childExited=${childExited}, code=${childExitCode}).`);
    // keep the assertion strict by explicitly listing finished statuses
    assert.ok(
      ['verified', 'fixed', 'autofixed', 'skipped', 'flagged'].includes(st.status),
      `Job ${qj.id} not finished; status=${st.status} (childExited=${childExited}, code=${childExitCode}).`,
    );
  }

  // the job that was verifying before kill ends verified and reruns verify exactly once more
  const verifyingJobFinal = finalById.get(verifyingJobId);
  assert.ok(verifyingJobFinal, `Missing final job state for verifying job ${verifyingJobId}`);
  assert.equal(verifyingJobFinal.status, 'verified', `Verifying job ${verifyingJobId} did not end verified`);
  assert.equal(verifyingJobFinal.verifyRunCount, 2, `Verifying job ${verifyingJobId} verifyRunCount expected 2, got ${verifyingJobFinal.verifyRunCount}`);
  assert.equal(verifyingJobFinal.fixRunCount, 1, `Verifying job ${verifyingJobId} fixRunCount expected 1, got ${verifyingJobFinal.fixRunCount}`);

  // every job ends finished
  assert.equal(jobFiles.length, queueJobs.length, 'Expected one job state file per queue job');

  // any job that was verified before the kill still has verifyRunCount === 1
  for (const job of preKillVerifiedJobs) {
    const st = finalById.get(job.id);
    assert.ok(st, `Missing pre-kill finished job state for ${job.id}`);
    assert.equal(st.verifyRunCount, 1, `Pre-kill verified job ${job.id} verifyRunCount changed; was ${job.verifyRunCount}, now ${st.verifyRunCount}`);
    assert.equal(st.status, 'verified', `Pre-kill verified job ${job.id} status changed to ${st.status}`);
  }
});

test('real mode runsDirOf defaults to repo-level runs and never nests under NIGHTSHIFT_TARGET_DIR', async () => {
  const targetDir = tempDir('nightshift-target-');
  const defaultRuns = runsDirOf({ targetDir, demo: false });

  assert.ok(path.isAbsolute(defaultRuns), 'runsDirOf default should be absolute');
  assert.ok(
    !defaultRuns.toLowerCase().startsWith(targetDir.toLowerCase() + path.sep.toLowerCase()),
    'runsDirOf default must not be inside NIGHTSHIFT_TARGET_DIR',
  );
});

test('NIGHTSHIFT_RUNS_DIR override is honored by runsDirOf', async () => {
  const targetDir = tempDir('nightshift-target-');
  const overrideDir = path.join(targetDir, 'custom-runs');

  const prev = process.env.NIGHTSHIFT_RUNS_DIR;
  try {
    process.env.NIGHTSHIFT_RUNS_DIR = overrideDir;
    const runs = runsDirOf({ targetDir, demo: false });
    assert.equal(runs, overrideDir);
  } finally {
    if (prev == null) delete process.env.NIGHTSHIFT_RUNS_DIR;
    else process.env.NIGHTSHIFT_RUNS_DIR = prev;
  }
});

test('supervisor restarts failing real runner up to 20 times and exits 0 on success', async () => {
  const dir = tempDir('nightshift-supervisor-');
  const runsDir = path.join(dir, 'runs');
  await fs.promises.mkdir(runsDir, { recursive: true });

  const statePath = path.join(dir, 'attempts.json');
  const childScript = path.join(dir, 'fake-child.mjs');
  await fs.promises.writeFile(
    childScript,
    [
      "import fs from 'node:fs/promises';",
      "const statePath = process.env.NIGHTSHIFT_SUPERVISOR_STATE_PATH;",
      "let n = 0;",
      "try { n = JSON.parse(await fs.readFile(statePath,'utf8')).n || 0; } catch {}",
      "n = n + 1;",
      "await fs.writeFile(statePath, JSON.stringify({ n }), 'utf8');",
      "const mode = process.argv[2];",
      "if (n <= 2) { console.error('failing', n, 'mode', mode); process.exit(1); }",
      "console.log('success', n, 'mode', mode); process.exit(0);",
    ].join('\n'),
    'utf8',
  );

  const env = {
    ...process.env,
    NIGHTSHIFT_TARGET_DIR: dir,
    NIGHTSHIFT_RUNS_DIR: runsDir,
    NIGHTSHIFT_SUPERVISOR_CHILD: childScript,
    NIGHTSHIFT_SUPERVISOR_STATE_PATH: statePath,
    NIGHTSHIFT_SUPERVISOR_WAIT_MS: '10',
    NIGHTSHIFT_SUPERVISOR_MAX_RESTARTS: '20',
  };

  // Print the exact commands for PowerShell visibility.
  const startCmd = 'node src/workflow/real-run.mjs start';
  const resumeCmd = 'node src/workflow/real-run.mjs resume';
  const dryRunCmd = 'node src/workflow/real-run.mjs dry-run';
  const superviseCmd = 'node scripts/supervise.mjs';
  console.log('PS start:', startCmd);
  console.log('PS resume:', resumeCmd);
  console.log('PS dry-run:', dryRunCmd);
  console.log('PS supervise:', superviseCmd);

  const child = spawn(process.execPath, ['scripts/supervise.mjs'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  let err = '';
  child.stdout.on('data', (d) => (out += d.toString('utf8')));
  child.stderr.on('data', (d) => (err += d.toString('utf8')));
  const code = await new Promise((resolve) => child.on('exit', (c) => resolve(c)));
  if (code !== 0) {
    assert.fail(`supervisor exited with code ${code}. stderr:\n${err}\nstdout:\n${out}`);
  }

  const attemptObj = JSON.parse(fs.readFileSync(statePath, 'utf8'));
  assert.equal(attemptObj.n, 3, 'Expected exactly 3 child attempts: 2 failures then success');

  const supLog = path.join(runsDir, 'supervisor.log');
  const logTxt = fs.existsSync(supLog) ? fs.readFileSync(supLog, 'utf8') : '';
  assert.ok(logTxt.includes('restart=1/20') && logTxt.includes('restart=2/20'), 'Expected two logged restarts');
});
