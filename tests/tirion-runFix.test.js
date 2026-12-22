const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const test = require('node:test');
const assert = require('node:assert/strict');

const { runFix } = require('../src/tirion/index');

function makeGitStub(scenario) {
  return function git(args, cwd) {
    const cmd = args[0];

    if (scenario.failIfNotClean && cmd === 'status' && args[1] === '--porcelain') {
      return scenario.porcelainDirty;
    }

    if (cmd === 'rev-parse') {
      return 'true';
    }

    if (cmd === 'status' && args[1] === '--porcelain') {
      return scenario.porcelain || '';
    }

    if (cmd === 'diff' && args[1] === '--name-only') {
      return scenario.diffNames || '';
    }

    // record cleanup & checkout calls
    return '';
  };
}

function makeRunStub(scenario, resultDir, jobId) {
  return function run(cmd, args, cwd, env) {
    if (scenario.tirionBinaryMissing) {
      const e = new Error('not found');
      e.code = 'ENOENT';
      throw e;
    }

    // write result file
    const resultFile = path.join(resultDir, `${jobId}.json`);
    if (scenario.writeResultJson) {
      const json = {
        outcome: scenario.outcome || 'done',
        exit_code: scenario.exitCode,
        exit_classification: scenario.exitClassification,
        session_id: scenario.sessionId || 'sess-1',
        token_usage: scenario.tokenUsage || { input: 1, output: 2 },
        final_text: scenario.finalText,
      };
      fs.mkdirSync(resultDir, { recursive: true });
      fs.writeFileSync(resultFile, JSON.stringify(json), 'utf8');
    }

    return { stdout: '', stderr: '', exitCode: scenario.runExitCode };
  };
}

function readJson(p) {
  return JSON.parse(fs.readFileSync(p, 'utf8'));
}

function mkTmpRepoDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'tmp-tirion-runFix-'));
}

test('successful change reports changed', async (t) => {
  const tmp = mkTmpRepoDir();
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const repoDir = tmp;
  const resultDir = path.join(tmp, 'results');
  const job = {
    id: 'job-success',
    lane: 'security',
    rule: 'xss_eval',
    file: 'src/a.js',
    line: 12,
    evidence_redacted: 'eval...[len=10]',
  };

  const git = makeGitStub({
    porcelain: '',
    diffNames: 'src/a.js\n',
  });

  const run = makeRunStub({
    writeResultJson: true,
    exitCode: 0,
    exitClassification: null,
    runExitCode: 0,
    finalText: 'ok',
  }, resultDir, job.id);

  const res = await runFix(job, {
    repoDir,
    resultDir,
    injectableGit: git,
    run,
  });

  assert.equal(res.status, 'changed');
  assert.deepEqual(res.changedFiles, ['src/a.js']);
});

test('no change reports no_change', async (t) => {
  const tmp = mkTmpRepoDir();
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const repoDir = tmp;
  const resultDir = path.join(tmp, 'results');
  const job = {
    id: 'job-nochange',
    lane: 'security',
    rule: 'x',
    file: 'src/a.js',
    line: 1,
    evidence_redacted: 'e',[Symbol.for('x')]: 'y'
  };

  const git = makeGitStub({ porcelain: '', diffNames: '' });
  const run = makeRunStub({ writeResultJson: true, exitCode: 0, exitClassification: null, runExitCode: 0, finalText: '' }, resultDir, job.id);

  const res = await runFix(job, { repoDir, resultDir, injectableGit: git, run });
  assert.equal(res.status, 'no_change');
});

test('permission_fail reports permission_fail', async (t) => {
  const tmp = mkTmpRepoDir();
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const repoDir = tmp;
  const resultDir = path.join(tmp, 'results');
  const job = { id: 'job-perm', lane: 'security', rule: 'x', file: 'src/a.js', line: 1, evidence_redacted: 'e' };

  const git = makeGitStub({ porcelain: '', diffNames: 'src/a.js\n' });
  const run = makeRunStub({ writeResultJson: true, exitCode: 1, exitClassification: 'permission_fail', runExitCode: 1, finalText: '' }, resultDir, job.id);

  const res = await runFix(job, { repoDir, resultDir, injectableGit: git, run });
  assert.equal(res.status, 'permission_fail');
});

test('exit 75 reports retry', async (t) => {
  const tmp = mkTmpRepoDir();
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const repoDir = tmp;
  const resultDir = path.join(tmp, 'results');
  const job = { id: 'job-retry', lane: 'security', rule: 'x', file: 'src/a.js', line: 1, evidence_redacted: 'e' };

  const git = makeGitStub({ porcelain: '', diffNames: '' });
  const run = makeRunStub({ writeResultJson: true, exitCode: 75, exitClassification: null, runExitCode: 75, finalText: '' }, resultDir, job.id);

  const res = await runFix(job, { repoDir, resultDir, injectableGit: git, run });
  assert.equal(res.status, 'retry');
});

test('dirty working tree returns dirty', async (t) => {
  const tmp = mkTmpRepoDir();
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const repoDir = tmp;
  const resultDir = path.join(tmp, 'results');
  const job = { id: 'job-dirty', lane: 'security', rule: 'x', file: 'src/a.js', line: 1, evidence_redacted: 'e' };

  const git = makeGitStub({ porcelainDirty: ' M src/a.js', failIfNotClean: true });
  const run = makeRunStub({ writeResultJson: true, exitCode: 0, runExitCode: 0 }, resultDir, job.id);

  const res = await runFix(job, { repoDir, resultDir, injectableGit: git, run });
  assert.equal(res.status, 'dirty');
});

test('exit 1 with changes still reported as changed', async (t) => {
  const tmp = mkTmpRepoDir();
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const repoDir = tmp;
  const resultDir = path.join(tmp, 'results');
  const job = { id: 'job-changed-even-exit1', lane: 'security', rule: 'x', file: 'src/a.js', line: 1, evidence_redacted: 'e' };

  const git = makeGitStub({ porcelain: '', diffNames: 'src/a.js\n' });
  const run = makeRunStub({ writeResultJson: true, exitCode: 1, exitClassification: null, runExitCode: 1, finalText: '' }, resultDir, job.id);

  const res = await runFix(job, { repoDir, resultDir, injectableGit: git, run });
  assert.equal(res.status, 'changed');
});

test('does not save secret-like token in record finalTextRedacted', async (t) => {
  const tmp = mkTmpRepoDir();
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const repoDir = tmp;
  const resultDir = path.join(tmp, 'results');
  const job = {
    id: 'job-redact',
    lane: 'secrets',
    rule: 'secrets',
    file: 'src/a.js',
    line: 1,
    evidence_redacted: 'redacted',
  };

  const secretLike = 'AKIA' + 'A'.repeat(30); // long letters/digits run

  const git = makeGitStub({ porcelain: '', diffNames: '' });
  const run = makeRunStub(
    {
      writeResultJson: true,
      exitCode: 0,
      exitClassification: null,
      runExitCode: 0,
      finalText: `prefix ${secretLike} suffix`,
    },
    resultDir,
    job.id
  );

  const res = await runFix(job, { repoDir, resultDir, injectableGit: git, run });
  const record = readJson(path.join(resultDir, `${job.id}.record.json`));
  assert.equal(res.status, 'no_change');
  assert.ok(record.finalTextRedacted.includes('[redacted]'));
  assert.equal(record.finalTextRedacted.includes(secretLike), false);
});

test('runFix scrubs secret-like env vars before spawning tirion', async (t) => {
  const tmp = mkTmpRepoDir();
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const repoDir = tmp;
  const resultDir = path.join(tmp, 'results');

  const job = {
    id: 'job-scrub',
    lane: 'security',
    rule: 'x',
    file: 'src/a.js',
    line: 1,
    evidence_redacted: 'e',
  };

  const git = makeGitStub({ porcelain: '', diffNames: '' });

  const oldEnv = { ...process.env };
  try {
    const repeated = 'X'.repeat(40);
    process.env.TOKEN = repeated;
    process.env.SECRET_PASSWORD = repeated;
    process.env.API_KEY = repeated;
    process.env.CREDENTIALS = repeated;
    process.env.SONAR_TOKEN = repeated;
    process.env.GITHUB_TOKEN = repeated;

    const run = function run(_cmd, _args, _cwd, env) {
      assert.equal(typeof env, 'object');

      for (const k of Object.keys(env)) {
        assert.notMatch(k, /TOKEN|SECRET|PASSWORD|KEY|CREDENTIAL/i);
        assert.notStrictEqual(k, 'SONAR_TOKEN');
        assert.notStrictEqual(k, 'GITHUB_TOKEN');
      }

      // Ensure explicit presence is also blocked.
      assert.equal(Object.prototype.hasOwnProperty.call(env, 'SONAR_TOKEN'), false);
      assert.equal(Object.prototype.hasOwnProperty.call(env, 'GITHUB_TOKEN'), false);

      // Provide minimal tirion result JSON so runFix can read it.
      fs.mkdirSync(resultDir, { recursive: true });
      fs.writeFileSync(
        path.join(resultDir, `${job.id}.json`),
        JSON.stringify({
          outcome: 'done',
          exit_code: 0,
          exit_classification: null,
          session_id: 'sess-1',
          token_usage: { input: 1, output: 2 },
          final_text: '',
        }),
        'utf8'
      );
      return { stdout: '', stderr: '', exitCode: 0 };
    };

    const res = await runFix(job, { repoDir, resultDir, injectableGit: git, run });
    assert.equal(res.status, 'no_change');
  } finally {
    process.env = oldEnv;
  }
});
