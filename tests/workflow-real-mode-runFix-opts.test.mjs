import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import childProcess from 'node:child_process';
import test from 'node:test';
import assert from 'node:assert/strict';

import { runNightShift } from '../src/workflow/runner.mjs';

function exec(cmd, args, cwd) {
  const res = childProcess.spawnSync(cmd, args, { cwd, encoding: 'utf8' });
  if (res.error) throw res.error;
  if (res.status !== 0) {
    throw new Error(`exec failed: ${cmd} ${args.join(' ')} (${res.status})\n${res.stderr || ''}`);
  }
  return res.stdout || '';
}

async function mkGitRepo() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tmp-nightshift-repo-'));
  exec('git', ['init'], tmp);
  // Minimal identity so commits work even in CI.
  exec('git', ['config', 'user.email', 'test@example.com'], tmp);
  exec('git', ['config', 'user.name', 'Test'], tmp);
  fs.writeFileSync(path.join(tmp, 'README.md'), 'hi\n', 'utf8');
  exec('git', ['add', 'README.md'], tmp);
  exec('git', ['commit', '-m', 'init'], tmp);
  return tmp;
}

test('real mode default path calls runFix(job, opts) (not raw injection) and does not throw opts-required', async () => {
  const repoDir = await mkGitRepo();
  const runsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tmp-nightshift-runs-'));
  // Preseed queue.json so queue building doesn't hit Sonar.
  const jobs = [
    {
      id: 'job-1',
      lane: 'security',
      rule: 'secret_assignment:password',
      file: 'src/a.js',
      line: 1,
      severity: 'medium',
      confidence: 0.9,
      sources: [],
      evidence_redacted: 'e',
      decision: 'autofix',
      reason: '',
    },
  ];
  fs.writeFileSync(
    path.join(runsDir, 'queue.json'),
    JSON.stringify({ version: 1, jobs, createdAt: new Date().toISOString(), dropped: 0 }),
    'utf8'
  );

  const oldEnv = { ...process.env };
  try {
    process.env.NIGHTSHIFT_TARGET_DIR = repoDir;
    process.env.NIGHTSHIFT_RUNS_DIR = runsDir; // runsDirOf override
    process.env.NIGHTSHIFT_BASE_BRANCH = 'master';
    process.env.NIGHTSHIFT_OWNER = 'o';
    process.env.NIGHTSHIFT_REPO = 'r';

    process.env.SONAR_URL = 'https://sonar.example.com';
    process.env.SONAR_ORG = 'org';
    process.env.SONAR_PROJECT = 'proj';
    process.env.SONAR_TOKEN = 'sonar_token';
    process.env.GITHUB_TOKEN = 'gh_token';

    let seenJob = null;
    let seenOpts = null;

    const injectedRunFix = async (job, opts) => {
      seenJob = job;
      seenOpts = opts;
      return { status: 'changed' };
    };

    const injectedVerify = async (job, opts) => {
      // should be buildVerifyOpts-derived
      assert.equal(job.id, 'job-1');
      assert.equal(typeof opts, 'object');
      return { passed: true };
    };

    const res = await runNightShift({ demo: false, injected: { runFix: injectedRunFix, verify: injectedVerify } });

    assert.equal(res?.status, 'succeeded');
    assert.ok(seenJob && typeof seenJob === 'object');
    assert.ok(seenOpts && typeof seenOpts === 'object', 'expected runFix opts object');
    assert.equal(seenOpts.jobId, 'job-1');
  } finally {
    process.env = oldEnv;
    // Best-effort cleanup.
    fs.rmSync(repoDir, { recursive: true, force: true });
    fs.rmSync(runsDir, { recursive: true, force: true });
  }
});
