const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { verify } = require('../src/verify');

function mkTmpRepo() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'tmp-tirion-verify-force-'));
}

function makeGitStub({ porcelain = '', diffNames = '', revBranch = 'feature/1', calls } = {}) {
  const out = calls || [];
  return function git(args, cwd) {
    out.push({ args: [...args], cwd });
    const cmd = args[0];
    if (cmd === 'diff') return diffNames;
    if (cmd === 'status') return porcelain;
    if (cmd === 'rev-parse' && args[1] === '--abbrev-ref' && args[2] === 'HEAD') return revBranch;
    if (cmd === 'rev-parse') return 'true';
    return '';
  };
}

function makeRunStub({ shouldThrow = false } = {}) {
  const fn = async () => {
    if (shouldThrow) throw new Error('tests failed');
    return { exitCode: 0 };
  };
  return function run(cmd, args, cwd, timeoutMs) {
    assert.equal(cmd, 'node');
    assert.deepEqual(args, ['--test']);
    assert.equal(typeof timeoutMs, 'number');
    return fn();
  };
}

function makeFetchStub({ sonarStatusByCall = ['OK'] } = {}) {
  let sonarCall = 0;
  return async (input, init) => {
    const url = typeof input === 'string' ? input : String(input);

    if (url.includes('/api/qualitygates/project_status')) {
      const status = sonarStatusByCall[sonarCall] !== undefined ? sonarStatusByCall[sonarCall] : undefined;
      sonarCall++;
      return {
        ok: true,
        status: 200,
        json: async () => ({
          projectStatus: {
            status,
            conditions: (status === 'ERROR')
              ? [
                  { metricKey: 'coverage', status: 'ERROR' },
                  { metricKey: 'dup', status: 'OK' },
                ]
              : [],
          },
        }),
      };
    }

    // PR create.
    if (url.endsWith('/pulls') && init && init.method === 'POST') {
      return { ok: true, status: 201, json: async () => ({ number: 7 }) };
    }

    throw new Error(`unexpected fetch: ${url}`);
  };
}

function makeSleepStub() {
  const calls = [];
  const sleep = async (ms) => {
    calls.push(ms);
  };
  sleep.calls = calls;
  return sleep;
}

test('push uses --force for nightshift/* branches', async (t) => {
  const repoDir = mkTmpRepo();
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
  const repoDir = mkTmpRepo();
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
