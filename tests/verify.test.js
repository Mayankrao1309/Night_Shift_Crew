const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { verify } = require('../src/verify');

function mkTmpRepo() {
  // Use a real temp dir so git/run stubs can still interact with the filesystem if needed.
  return fs.mkdtempSync(path.join(os.tmpdir(), 'tmp-tirion-verify-'));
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
    // Validate core expectation.
    assert.equal(cmd, 'node');
    assert.deepEqual(args, ['--test']);
    assert.equal(typeof timeoutMs, 'number');
    return fn();
  };
}

function makeFetchStub({ github = {}, sonarStatusByCall = [] } = {}) {
  let sonarCall = 0;
  const stub = async (input, init) => {
    const url = typeof input === 'string' ? input : String(input);

    // Gate polling endpoints.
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
      if (github.createStatus) {
        if (github.createStatus === 422) {
          return { ok: false, status: 422, json: async () => ({}) };
        }
        return { ok: false, status: github.createStatus, json: async () => ({}) };
      }
      return {
        ok: true,
        status: 201,
        json: async () => ({ number: 7 }),
      };
    }

    // PR lookup on 422.
    if (url.includes('/pulls?head=')) {
      return {
        ok: true,
        status: 200,
        json: async () => ([{ number: 9 }]),
      };
    }

    throw new Error(`unexpected fetch: ${url}`);
  };

  return stub;
}

function makeSleepStub() {
  const calls = [];
  const sleep = async (ms) => {
    calls.push(ms);
    return;
  };
  sleep.calls = calls;
  return sleep;
}

async function runVerifyWithStubs({
  job,
  scanResult,
  baselineFindings,
  gateStatuses,
  gitStub,
  runStub,
  fetchStub,
  sleepStub,
  allowedPaths,
  repoDir,
  expectReason,
}) {
  const old = { ...process.env };
  try {
    if (process.env.GITHUB_TOKEN) delete process.env.GITHUB_TOKEN;
    process.env.GITHUB_TOKEN = 'token_value_should_not_be_logged';

    const res = await verify(job, {
      repoDir,
      baseBranch: 'main',
      owner: 'o',
      repo: 'r',
      sonarCfg: { url: 'https://sonar.example.com', token: 'SONAR_TOKEN', org: 'org', project: 'proj' },
      allowedPaths,
      baselineFindings,
      gatePollSec: 1,
      gateTimeoutSec: 3,
      scan: () => scanResult,
      injectableGit: gitStub,
      run: runStub,
      fetch: fetchStub,
      sleep: sleepStub,
    });

    assert.equal(res.reason, expectReason);
    return res;
  } finally {
    process.env = old;
  }
}

test('out of scope resets and returns out_of_scope', async (t) => {
  const repoDir = mkTmpRepo();
  t.after(() => fs.rmSync(repoDir, { recursive: true, force: true }));
  const calls = [];
  const git = makeGitStub({ porcelain: '?? zzz.bin', diffNames: '', calls });
  const scanResult = [];
  const fetchStub = makeFetchStub();
  const sleepStub = makeSleepStub();

  const res = await runVerifyWithStubs({
    repoDir,
    job: { id: '1', lane: 'security', rule: 'secret_assignment:password', file: 'src/a.js', line: 1, branch: 'nightshift/1' },
    scanResult,
    baselineFindings: [],
    gateStatuses: [],
    gitStub: git,
    runStub: makeRunStub(),
    fetchStub,
    sleepStub,
    allowedPaths: ['src/'],
    expectReason: 'out_of_scope',
  });
  assert.equal(res.passed, false);
  assert.ok(calls.some((c) => c.args[0] === 'checkout'));
});

test('finding remains returns finding_remains', async (t) => {
  const repoDir = mkTmpRepo();
  t.after(() => fs.rmSync(repoDir, { recursive: true, force: true }));
  const git = makeGitStub({ porcelain: '', diffNames: 'src/a.js' });

  const scanResult = [
    { file: 'src/a.js', line: 10, rule: 'secret_assignment:password', source: 'secrets' },
  ];

  const fetchStub = makeFetchStub();
  const sleepStub = makeSleepStub();

  const res = await runVerifyWithStubs({
    repoDir,
    job: { id: '2', lane: 'security', rule: 'secret_assignment:password', file: 'src/a.js', line: 12, branch: 'nightshift/2' },
    scanResult,
    baselineFindings: [],
    gateStatuses: [],
    gitStub: git,
    runStub: makeRunStub(),
    fetchStub,
    sleepStub,
    allowedPaths: ['src/'],
    expectReason: 'finding_remains',
  });
  assert.equal(res.passed, false);
});

test('new findings returns new_findings', async (t) => {
  const repoDir = mkTmpRepo();
  t.after(() => fs.rmSync(repoDir, { recursive: true, force: true }));
  const git = makeGitStub({ porcelain: '', diffNames: 'src/a.js' });

  const scanResult = [
    { file: 'src/a.js', line: 50, rule: 'secret_assignment:password', source: 'secrets' },
    { file: 'src/b.js', line: 1, rule: 'secret_assignment:apikey', source: 'secrets' },
  ];

  const baselineFindings = [
    { file: 'src/a.js', line: 50, rule: 'secret_assignment:password', source: 'secrets' },
  ];

  const fetchStub = makeFetchStub();
  const sleepStub = makeSleepStub();

  const res = await runVerifyWithStubs({
    repoDir,
    job: { id: '3', lane: 'security', rule: 'secret_assignment:password', file: 'src/a.js', line: 10, branch: 'nightshift/3' },
    scanResult,
    baselineFindings,
    gateStatuses: [],
    gitStub: git,
    runStub: makeRunStub(),
    fetchStub,
    sleepStub,
    allowedPaths: ['src/'],
    expectReason: 'new_findings',
  });
  assert.equal(res.passed, false);
});

test('tests failed returns tests_failed', async (t) => {
  const repoDir = mkTmpRepo();
  t.after(() => fs.rmSync(repoDir, { recursive: true, force: true }));
  const git = makeGitStub({ porcelain: '', diffNames: 'src/a.js' });

  const scanResult = [];
  const fetchStub = makeFetchStub();
  const sleepStub = makeSleepStub();

  const res = await runVerifyWithStubs({
    repoDir,
    job: { id: '4', lane: 'security', rule: 'secret_assignment:password', file: 'src/a.js', line: 1, branch: 'nightshift/4' },
    scanResult,
    baselineFindings: [],
    gateStatuses: [],
    gitStub: git,
    runStub: makeRunStub({ shouldThrow: true }),
    fetchStub,
    sleepStub,
    allowedPaths: ['src/'],
    expectReason: 'tests_failed',
  });
  assert.equal(res.passed, false);
});

test('pass returns passed=true and gate OK', async (t) => {
  const repoDir = mkTmpRepo();
  t.after(() => fs.rmSync(repoDir, { recursive: true, force: true }));
  const git = makeGitStub({ porcelain: '', diffNames: 'src/a.js' });

  const scanResult = [];
  const fetchStub = makeFetchStub({ sonarStatusByCall: ['OK'] });
  const sleepStub = makeSleepStub();

  const res = await runVerifyWithStubs({
    repoDir,
    job: { id: '5', lane: 'security', rule: 'secret_assignment:password', file: 'src/a.js', line: 1, branch: 'nightshift/5' },
    scanResult,
    baselineFindings: [],
    gateStatuses: ['OK'],
    gitStub: git,
    runStub: makeRunStub(),
    fetchStub,
    sleepStub,
    allowedPaths: ['src/'],
    expectReason: null,
  });
  assert.equal(res.passed, true);
  assert.equal(res.gate, 'OK');
  assert.equal(res.prNumber, 7);
});

test('failed gate returns gate_failed with failedMetrics', async (t) => {
  const repoDir = mkTmpRepo();
  t.after(() => fs.rmSync(repoDir, { recursive: true, force: true }));
  const git = makeGitStub({ porcelain: '', diffNames: 'src/a.js' });

  const scanResult = [];
  const fetchStub = makeFetchStub({ sonarStatusByCall: ['ERROR'] });
  const sleepStub = makeSleepStub();

  const res = await runVerifyWithStubs({
    repoDir,
    job: { id: '6', lane: 'security', rule: 'secret_assignment:password', file: 'src/a.js', line: 1, branch: 'nightshift/6' },
    scanResult,
    baselineFindings: [],
    gateStatuses: ['ERROR'],
    gitStub: git,
    runStub: makeRunStub(),
    fetchStub,
    sleepStub,
    allowedPaths: ['src/'],
    expectReason: 'gate_failed',
  });

  assert.equal(res.passed, false);
  assert.equal(res.gate, 'ERROR');
  assert.ok(Array.isArray(res.failedMetrics));
  assert.equal(res.failedMetrics[0], 'coverage');
});

test('gate timeout returns gate_timeout', async (t) => {
  const repoDir = mkTmpRepo();
  t.after(() => fs.rmSync(repoDir, { recursive: true, force: true }));
  const git = makeGitStub({ porcelain: '', diffNames: 'src/a.js' });

  const scanResult = [];
  const fetchStub = makeFetchStub({ sonarStatusByCall: [undefined, undefined, undefined] });
  const sleepStub = makeSleepStub();

  const res = await runVerifyWithStubs({
    repoDir,
    job: { id: '7', lane: 'security', rule: 'secret_assignment:password', file: 'src/a.js', line: 1, branch: 'nightshift/7' },
    scanResult,
    baselineFindings: [],
    gateStatuses: [],
    gitStub: git,
    runStub: makeRunStub(),
    fetchStub,
    sleepStub,
    allowedPaths: ['src/'],
    expectReason: 'gate_timeout',
  });

  assert.equal(res.passed, false);
  assert.equal(res.reason, 'gate_timeout');
});

test('existing PR (422) reuses PR number', async (t) => {
  const repoDir = mkTmpRepo();
  t.after(() => fs.rmSync(repoDir, { recursive: true, force: true }));
  const git = makeGitStub({ porcelain: '', diffNames: 'src/a.js' });

  const scanResult = [];
  const fetchStub = makeFetchStub({
    github: { createStatus: 422 },
    sonarStatusByCall: ['OK'],
  });
  const sleepStub = makeSleepStub();

  const old = { ...process.env };
  try {
    process.env.GITHUB_TOKEN = 'token_value_should_not_be_logged';

    const res = await verify({ id: '8', lane: 'security', rule: 'secret_assignment:password', file: 'src/a.js', line: 1, branch: 'nightshift/8' }, {
      repoDir,
      baseBranch: 'main',
      owner: 'o',
      repo: 'r',
      sonarCfg: { url: 'https://sonar.example.com', token: 'SONAR_TOKEN', org: 'org', project: 'proj' },
      baselineFindings: [],
      gatePollSec: 1,
      gateTimeoutSec: 3,
      scan: () => scanResult,
      allowedPaths: ['src/'],
      injectableGit: git,
      run: makeRunStub(),
      fetch: fetchStub,
      sleep: sleepStub,
    });

    assert.equal(res.passed, true);
    assert.equal(res.prNumber, 9);
  } finally {
    process.env = old;
  }
});

test('missing token throws error naming GITHUB_TOKEN', async (t) => {
  const repoDir = mkTmpRepo();
  const old = { ...process.env };
  t.after(() => {
    fs.rmSync(repoDir, { recursive: true, force: true });
    process.env = old;
  });
  if (process.env.GITHUB_TOKEN) delete process.env.GITHUB_TOKEN;
  const git = makeGitStub({ porcelain: '', diffNames: '' });

  await assert.rejects(() => verify({ id: '9', lane: 'security', rule: 'secret_assignment:password', file: 'src/a.js', line: 1, branch: 'nightshift/9' }, {
    repoDir,
    baseBranch: 'main',
    owner: 'o',
    repo: 'r',
    sonarCfg: { url: 'https://sonar.example.com', token: 'SONAR_TOKEN', org: 'org', project: 'proj' },
    baselineFindings: [],
    gatePollSec: 1,
    gateTimeoutSec: 1,
    scan: () => [],
    allowedPaths: ['src/'],
    injectableGit: git,
    run: makeRunStub(),
    fetch: makeFetchStub(),
    sleep: makeSleepStub(),
  }), (err) => {
    assert.ok(err.message.includes('GITHUB_TOKEN'));
    return true;
  });
});

test('gate polling waits initialDelaySec before first poll and treats 404 as pending then OK', async (t) => {
  const repoDir = mkTmpRepo();
  t.after(() => fs.rmSync(repoDir, { recursive: true, force: true }));

  const git = makeGitStub({ porcelain: '', diffNames: 'src/a.js', revBranch: 'feature/1' });
  const scanResult = [];

  const baseFetch = makeFetchStub({ sonarStatusByCall: ['OK'] });
  let sonarCall = 0;
  const customFetch = async (input, init) => {
    const url = typeof input === 'string' ? input : String(input);
    if (url.includes('/api/qualitygates/project_status')) {
      sonarCall++;
      if (sonarCall <= 2) throw new Error('status 404 pull request not found');
    }
    return baseFetch(input, init);
  };

  const sleepStub = makeSleepStub();
  const res = await runVerifyWithStubs({
    repoDir,
    job: { id: '10', lane: 'security', rule: 'secret_assignment:password', file: 'src/a.js', line: 1, branch: 'nightshift/10' },
    scanResult,
    baselineFindings: [],
    gateStatuses: [],
    gitStub: git,
    runStub: makeRunStub(),
    fetchStub: customFetch,
    sleepStub,
    allowedPaths: ['src/'],
    expectReason: null,
  });

  assert.equal(res.passed, true);
  assert.equal(res.gate, 'OK');
  assert.ok(sleepStub.calls.some((ms) => ms === 60000));
});

test('gate polling treats 404 as pending until timeout', async (t) => {
  const repoDir = mkTmpRepo();
  t.after(() => fs.rmSync(repoDir, { recursive: true, force: true }));

  const git = makeGitStub({ porcelain: '', diffNames: 'src/a.js', revBranch: 'feature/1' });
  const scanResult = [];

  const baseFetch = makeFetchStub();
  const customFetch = async (input, init) => {
    const url = typeof input === 'string' ? input : String(input);
    if (url.includes('/api/qualitygates/project_status')) {
      throw new Error('status 404 pull request not found');
    }
    return baseFetch(input, init);
  };

  const sleepStub = makeSleepStub();
  const res = await runVerifyWithStubs({
    repoDir,
    job: { id: '11', lane: 'security', rule: 'secret_assignment:password', file: 'src/a.js', line: 1, branch: 'nightshift/11' },
    scanResult,
    baselineFindings: [],
    gateStatuses: [],
    gitStub: git,
    runStub: makeRunStub(),
    fetchStub: customFetch,
    sleepStub,
    allowedPaths: ['src/'],
    expectReason: 'gate_timeout',
  });

  assert.equal(res.passed, false);
  assert.equal(res.reason, 'gate_timeout');
});

test('gate polling throws after three consecutive non-404 errors', async (t) => {
  const repoDir = mkTmpRepo();
  t.after(() => fs.rmSync(repoDir, { recursive: true, force: true }));

  const git = makeGitStub({ porcelain: '', diffNames: 'src/a.js', revBranch: 'feature/1' });
  const scanResult = [];

  const baseFetch = makeFetchStub();
  const customFetch = async (input, init) => {
    const url = typeof input === 'string' ? input : String(input);
    if (url.includes('/api/qualitygates/project_status')) {
      throw new Error('status 500 internal server error');
    }
    return baseFetch(input, init);
  };

  const sleepStub = makeSleepStub();
  const old = { ...process.env };
  try {
    if (process.env.GITHUB_TOKEN) delete process.env.GITHUB_TOKEN;
    process.env.GITHUB_TOKEN = 'token_value_should_not_be_logged';

    await assert.rejects(() => verify({ id: '12', lane: 'security', rule: 'secret_assignment:password', file: 'src/a.js', line: 1, branch: 'nightshift/12' }, {
    repoDir,
    baseBranch: 'main',
    owner: 'o',
    repo: 'r',
    sonarCfg: { url: 'https://sonar.example.com', token: 'SONAR_TOKEN', org: 'org', project: 'proj' },
    baselineFindings: [],
    gatePollSec: 1,
    gateTimeoutSec: 30,
    scan: () => scanResult,
    allowedPaths: ['src/'],
    injectableGit: git,
    run: makeRunStub(),
    fetch: customFetch,
    sleep: sleepStub,
    initialDelaySec: 0,
  }), (err) => {
    assert.equal(err.message, 'gate_status_polling_failed');
    return true;
  });
  } finally {
    process.env = old;
  }
});

test('verify leaves repo on baseBranch after thrown error (PR opened keeps local branch)', async (t) => {
  const repoDir = mkTmpRepo();
  t.after(() => fs.rmSync(repoDir, { recursive: true, force: true }));

  const calls = [];
  const git = function(args, cwd) {
    calls.push({ args: [...args], cwd });
    const cmd = args[0];
    if (cmd === 'diff') return 'src/a.js';
    if (cmd === 'status') return '';
    if (cmd === 'rev-parse' && args[1] === '--abbrev-ref' && args[2] === 'HEAD') return 'nightshift/12';
    if (cmd === 'rev-parse') return 'true';
    return '';
  };

  const baseFetch = makeFetchStub();
  const customFetch = async (input, init) => {
    const url = typeof input === 'string' ? input : String(input);
    if (url.includes('/api/qualitygates/project_status')) {
      throw new Error('status 500 internal server error');
    }
    return baseFetch(input, init);
  };

  const sleepStub = makeSleepStub();
  const old = { ...process.env };
  try {
    if (process.env.GITHUB_TOKEN) delete process.env.GITHUB_TOKEN;
    process.env.GITHUB_TOKEN = 'token_value_should_not_be_logged';

    await assert.rejects(() => verify({ id: '13', lane: 'security', rule: 'secret_assignment:password', file: 'src/a.js', line: 1, branch: 'nightshift/13' }, {
    repoDir,
    baseBranch: 'main',
    owner: 'o',
    repo: 'r',
    sonarCfg: { url: 'https://sonar.example.com', token: 'SONAR_TOKEN', org: 'org', project: 'proj' },
    baselineFindings: [],
    gatePollSec: 1,
    gateTimeoutSec: 30,
    scan: () => [],
    allowedPaths: ['src/'],
    injectableGit: git,
    run: makeRunStub(),
    fetch: customFetch,
    sleep: sleepStub,
    initialDelaySec: 0,
  }), /gate_status_polling_failed/);

  } finally {
    process.env = old;
  }

  assert.ok(calls.some((c) => c.args[0] === 'checkout' && c.args[1] === 'main'));
  assert.ok(!calls.some((c) => c.args[0] === 'branch' && c.args[1] === '-D'));
});
