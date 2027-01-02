const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { verify } = require('../src/verify');
const { mkTmpRepo } = require('./helpers/tmp-repo');
const { makeGitStubForVerify: makeGitStub } = require('./helpers/fake-git');
const { makeRunStubForVerify: makeRunStub } = require('./helpers/run-stub');
const { makeFetchStubForForcePush: makeFetchStub } = require('./helpers/verify-stubs');
const { makeSleepStubNoReturn: makeSleepStub } = require('./helpers/verify-stubs');

test('push uses --force for nightshift/* branches', async (t) => {
  const repoDir = mkTmpRepo('tmp-tirion-verify-force-');
  t.after(() => fs.rmSync(repoDir, { recursive: true, force: true }));

  const calls = [];
  const git = makeGitStub({ porcelain: '', diffNames: '', revBranch: 'nightshift/14', calls });

  const old = { ...process.env };
  try {
    delete process.env.GITHUB_TOKEN;
    process.env.GITHUB_TOKEN = 'token_value_should_not_be_logged';

    const res = await verify({
      id: '14',
      lane: 'security',
      rule: 'secret_assignment:password',
      file: 'src/a.js',
      line: 1,
      branch: 'nightshift/14',
    }, {
      repoDir,
      baseBranch: 'main',
      owner: 'o',
      repo: 'r',
      sonarCfg: { url: 'https://sonar.example.com', token: 'SONAR_TOKEN', org: 'org', project: 'proj' },
      baselineFindings: [],
      gatePollSec: 1,
      gateTimeoutSec: 3,
      scan: () => [],
      allowedPaths: ['src/'],
      injectableGit: git,
      run: makeRunStub(),
      fetch: makeFetchStub({ sonarStatusByCall: ['OK'] }),
      sleep: makeSleepStub(),
    });

    assert.equal(res.passed, true);
    assert.ok(calls.some((c) => c.args[0] === 'push' && c.args.includes('--force') && c.args.includes('nightshift/14')));
  } finally {
    process.env = old;
  }
});

test('throws when asked to push a non-nightshift branch', async (t) => {
  const repoDir = mkTmpRepo('tmp-tirion-verify-force-');
  t.after(() => fs.rmSync(repoDir, { recursive: true, force: true }));

  const git = makeGitStub({ porcelain: '', diffNames: '' });
  const sleepStub = makeSleepStub();
  const fetchStub = makeFetchStub({ sonarStatusByCall: ['OK'] });

  const old = { ...process.env };
  try {
    delete process.env.GITHUB_TOKEN;
    process.env.GITHUB_TOKEN = 'token_value_should_not_be_logged';

    await assert.rejects(() => verify({ id: '15', lane: 'security', rule: 'secret_assignment:password', file: 'src/a.js', line: 1, branch: 'feature/15' }, {
      repoDir,
      baseBranch: 'main',
      owner: 'o',
      repo: 'r',
      sonarCfg: { url: 'https://sonar.example.com', token: 'SONAR_TOKEN', org: 'org', project: 'proj' },
      baselineFindings: [],
      gatePollSec: 1,
      gateTimeoutSec: 3,
      scan: () => [],
      allowedPaths: ['src/'],
      injectableGit: git,
      run: makeRunStub(),
      fetch: fetchStub,
      sleep: sleepStub,
    }), /Refusing to push non-nightshift branch/);
  } finally {
    process.env = old;
  }
});
