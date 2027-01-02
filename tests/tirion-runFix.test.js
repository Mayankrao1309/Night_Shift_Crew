const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');

const { runFix } = require('../src/tirion/index');
const { mkTmpRepo } = require('./helpers/tmp-repo');
const { makeGitStubForRunFix } = require('./helpers/fake-git');
const { makeRunStubForRunFix } = require('./helpers/run-stub');

function readJson(p) {
  return JSON.parse(fs.readFileSync(p, 'utf8'));
}

function mkTmpRepoDir() {
  return mkTmpRepo('tmp-tirion-runFix-');
}

test('modified tracked file only reports changed', async (t) => {
  const tmp = mkTmpRepoDir();
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const repoDir = tmp;
  const resultDir = path.join(tmp, 'results');

  const job = { id: 'job-mod-tracked', lane: 'security', rule: 'x', file: 'src/a.js', line: 1, evidence_redacted: 'e' };

  const git = makeGitStubForRunFix({
    baseBranch: 'main',
    baseSha: 'BASE',
    headSha: 'HEAD',
    porcelain: '',
    diffNamesHead: 'src/a.js\n',
    diffNamesBaseHead: '',
    untrackedNames: '',
  });

  const run = makeRunStubForRunFix({
    scenario: {
      writeResultJson: true,
      exitCode: 0,
      exitClassification: null,
      runExitCode: 0,
      finalText: 'ok',
      usage: { turn: { input_tokens: 1, output_tokens: 2, cached_input_tokens: 0 } },
    },
    resultDir,
    jobId: job.id,
  });

  const res = await runFix(job, { repoDir, resultDir, injectableGit: git, run });
  assert.equal(res.status, 'changed');
  assert.deepEqual(res.changedFiles, ['src/a.js']);
  assert.deepEqual(res.usage, { input_tokens: 1, output_tokens: 2, cached_input_tokens: 0 });
});

test('untracked file only reports changed', async (t) => {
  const tmp = mkTmpRepoDir();
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const repoDir = tmp;
  const resultDir = path.join(tmp, 'results');

  const job = { id: 'job-untracked', lane: 'security', rule: 'x', file: 'src/u.js', line: 1, evidence_redacted: 'e' };

  const git = makeGitStubForRunFix({
    baseBranch: 'main',
    baseSha: 'BASE',
    headSha: 'HEAD',
    porcelain: '',
    diffNamesHead: '',
    diffNamesBaseHead: '',
    untrackedNames: 'src/u.js\n',
  });

  const run = makeRunStubForRunFix({ scenario: { writeResultJson: true, exitCode: 0, exitClassification: null, runExitCode: 0, finalText: '' }, resultDir, jobId: job.id });

  const res = await runFix(job, { repoDir, resultDir, injectableGit: git, run });
  assert.equal(res.status, 'changed');
  assert.deepEqual(res.changedFiles, ['src/u.js']);
});

test('commit only reports changed', async (t) => {
  const tmp = mkTmpRepoDir();
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const repoDir = tmp;
  const resultDir = path.join(tmp, 'results');

  const job = { id: 'job-commit-only', lane: 'security', rule: 'x', file: 'src/c.js', line: 1, evidence_redacted: 'e' };

  const git = makeGitStubForRunFix({
    baseBranch: 'main',
    baseSha: 'BASE',
    headSha: 'HEAD',
    porcelain: '',
    diffNamesHead: '',
    diffNamesBaseHead: 'src/c.js\n',
    untrackedNames: '',
  });

  const run = makeRunStubForRunFix({ scenario: { writeResultJson: true, exitCode: 0, exitClassification: null, runExitCode: 0, finalText: '' }, resultDir, jobId: job.id });

  const res = await runFix(job, { repoDir, resultDir, injectableGit: git, run });
  assert.equal(res.status, 'changed');
  assert.deepEqual(res.changedFiles, ['src/c.js']);
});

test('nothing at all reports no_change', async (t) => {
  const tmp = mkTmpRepoDir();
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const repoDir = tmp;
  const resultDir = path.join(tmp, 'results');

  const job = { id: 'job-nothing', lane: 'security', rule: 'x', file: 'src/a.js', line: 1, evidence_redacted: 'e' };

  const git = makeGitStubForRunFix({
    baseBranch: 'main',
    baseSha: 'BASE',
    headSha: 'HEAD',
    porcelain: '',
    diffNamesHead: '',
    diffNamesBaseHead: '',
    untrackedNames: '',
  });

  const run = makeRunStubForRunFix({ scenario: { writeResultJson: true, exitCode: 0, exitClassification: null, runExitCode: 0, finalText: '' }, resultDir, jobId: job.id });

  const res = await runFix(job, { repoDir, resultDir, injectableGit: git, run });
  assert.equal(res.status, 'no_change');
});

test('ignores .tirion/ and .agents/ changed paths', async (t) => {
  const tmp = mkTmpRepoDir();
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const repoDir = tmp;
  const resultDir = path.join(tmp, 'results');

  const job = { id: 'job-ignore', lane: 'security', rule: 'x', file: 'src/z.js', line: 1, evidence_redacted: 'e' };

  const git = makeGitStubForRunFix({
    baseBranch: 'main',
    baseSha: 'BASE',
    headSha: 'HEAD',
    porcelain: '',
    diffNamesHead: '.tirion/x\n.agents/y\nsrc/z.js\n',
    diffNamesBaseHead: '',
    untrackedNames: '',
  });

  const run = makeRunStubForRunFix({ scenario: { writeResultJson: true, exitCode: 0, exitClassification: null, runExitCode: 0, finalText: '' }, resultDir, jobId: job.id });

  const res = await runFix(job, { repoDir, resultDir, injectableGit: git, run });
  assert.equal(res.status, 'changed');
  assert.deepEqual(res.changedFiles, ['src/z.js']);
});

test('successful change returns changed with branch name and changedFiles', async (t) => {
  const tmp = mkTmpRepoDir();
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const repoDir = tmp;
  const resultDir = path.join(tmp, 'results');

  const baseBranch = 'main';
  const job = { id: 'job-success', lane: 'security', rule: 'x', file: 'src/a.js', line: 1, evidence_redacted: 'e' };

  const git = makeGitStubForRunFix({
    baseBranch,
    baseSha: 'BASE',
    headSha: 'HEAD',
    porcelain: '',
    diffNamesHead: 'src/a.js\n',
    diffNamesBaseHead: '',
    untrackedNames: '',
  });

  const run = makeRunStubForRunFix({
    scenario: {
      writeResultJson: true,
      exitCode: 0,
      exitClassification: null,
      runExitCode: 0,
      finalText: 'ok',
      usage: { turn: { input_tokens: 1, output_tokens: 2, cached_input_tokens: 0 } },
    },
    resultDir,
    jobId: job.id,
  });

  const res = await runFix(job, { repoDir, resultDir, injectableGit: git, run });
  assert.equal(res.status, 'changed');
  assert.equal(res.branch, `nightshift/${job.id}`);
  assert.deepEqual(res.changedFiles, ['src/a.js']);
});

test('no change returns no_change and resets the repo', async (t) => {
  const tmp = mkTmpRepoDir();
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const repoDir = tmp;
  const resultDir = path.join(tmp, 'results');

  const job = { id: 'job-no-change', lane: 'security', rule: 'x', file: 'src/a.js', line: 1, evidence_redacted: 'e' };

  const baseBranch = 'main';
  const git = makeGitStubForRunFix({
    baseBranch,
    baseSha: 'BASE',
    headSha: 'HEAD',
    porcelain: '',
    diffNamesHead: '',
    diffNamesBaseHead: '',
    untrackedNames: '',
  });

  const run = makeRunStubForRunFix({ scenario: { writeResultJson: true, exitCode: 0, exitClassification: null, runExitCode: 0, finalText: '' }, resultDir, jobId: job.id });

  const res = await runFix(job, { repoDir, resultDir, injectableGit: git, run });
  assert.equal(res.status, 'no_change');
  assert.ok(git.getCalls().some((c) => c.args[0] === 'checkout' && c.args[1] === baseBranch), 'expected reset to baseBranch');
  assert.ok(git.getCalls().some((c) => c.args[0] === 'branch' && c.args[2] === `nightshift/${job.id}`), 'expected branch deletion');
});

test('classification permission_fail with exit 1 returns permission_fail and resets', async (t) => {
  const tmp = mkTmpRepoDir();
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const repoDir = tmp;
  const resultDir = path.join(tmp, 'results');

  const baseBranch = 'main';
  const job = { id: 'job-permission', lane: 'security', rule: 'x', file: 'src/a.js', line: 1, evidence_redacted: 'e' };

  const git = makeGitStubForRunFix({
    baseBranch,
    baseSha: 'BASE',
    headSha: 'HEAD',
    porcelain: '',
    diffNamesHead: '',
    diffNamesBaseHead: '',
    untrackedNames: '',
  });

  const run = makeRunStubForRunFix({
    scenario: {
      writeResultJson: true,
      exitCode: 1,
      exitClassification: 'permission_fail',
      runExitCode: 0,
      finalText: 'nope',
    },
    resultDir,
    jobId: job.id,
  });

  const res = await runFix(job, { repoDir, resultDir, injectableGit: git, run });
  assert.equal(res.status, 'permission_fail');
  assert.ok(git.getCalls().some((c) => c.args[0] === 'checkout' && c.args[1] === baseBranch), 'expected reset to baseBranch');
});

test('exit 75 returns retry', async (t) => {
  const tmp = mkTmpRepoDir();
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const repoDir = tmp;
  const resultDir = path.join(tmp, 'results');

  const job = { id: 'job-retry', lane: 'security', rule: 'x', file: 'src/a.js', line: 1, evidence_redacted: 'e' };

  const git = makeGitStubForRunFix({ baseBranch: 'main', baseSha: 'BASE', headSha: 'HEAD', porcelain: '', diffNamesHead: '', diffNamesBaseHead: '', untrackedNames: '' });
  const run = makeRunStubForRunFix({ scenario: { writeResultJson: true, exitCode: 75, exitClassification: null, runExitCode: 0, finalText: '' }, resultDir, jobId: job.id });

  const res = await runFix(job, { repoDir, resultDir, injectableGit: git, run });
  assert.equal(res.status, 'retry');
});

test('dirty working tree returns dirty and runs nothing', async (t) => {
  const tmp = mkTmpRepoDir();
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const repoDir = tmp;
  const resultDir = path.join(tmp, 'results');

  const job = { id: 'job-dirty', lane: 'security', rule: 'x', file: 'src/a.js', line: 1, evidence_redacted: 'e' };

  const git = makeGitStubForRunFix({
    baseBranch: 'main',
    baseSha: 'BASE',
    headSha: 'HEAD',
    porcelain: 'SHOULD_NOT_MATTER',
    porcelainDirty: 'XY\n',
    diffNamesHead: '',
    diffNamesBaseHead: '',
    untrackedNames: '',
    failIfNotClean: true,
  });

  let runCalled = false;
  const run = () => {
    runCalled = true;
    throw new Error('run must not be called');
  };

  const res = await runFix(job, { repoDir, resultDir, injectableGit: git, run });
  assert.equal(res.status, 'dirty');
  assert.equal(runCalled, false);
});

test('exit 1 with a modified tracked file still returns changed and does not reset', async (t) => {
  const tmp = mkTmpRepoDir();
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const repoDir = tmp;
  const resultDir = path.join(tmp, 'results');

  const baseBranch = 'main';
  const job = { id: 'job-exit1-changed', lane: 'security', rule: 'x', file: 'src/a.js', line: 1, evidence_redacted: 'e' };

  const git = makeGitStubForRunFix({
    baseBranch,
    baseSha: 'BASE',
    headSha: 'HEAD',
    porcelain: '',
    diffNamesHead: 'src/a.js\n',
    diffNamesBaseHead: '',
    untrackedNames: '',
  });

  const run = makeRunStubForRunFix({ scenario: { writeResultJson: true, exitCode: 1, exitClassification: null, runExitCode: 0, finalText: '' }, resultDir, jobId: job.id });

  const res = await runFix(job, { repoDir, resultDir, injectableGit: git, run });
  assert.equal(res.status, 'changed');

  const calls = git.getCalls().map((c) => c.args.join(' '));
  assert.equal(calls.some((s) => s.startsWith('git checkout -- .')), false);
});
