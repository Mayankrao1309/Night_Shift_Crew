const test = require('node:test');
const assert = require('node:assert/strict');

const { configFromEnv, listIssues, getGateStatus } = require('../src/sonar');

function withFakeFetch(fake) {
  const old = globalThis.fetch;
  globalThis.fetch = fake;
  return async () => {
    globalThis.fetch = old;
  };
}

test('configFromEnv reads required variables and throws clearly when missing', async () => {
  const old = { ...process.env };
  try {
    delete process.env.SONAR_URL;
    delete process.env.SONAR_TOKEN;
    delete process.env.SONAR_ORG;
    delete process.env.SONAR_PROJECT;

    assert.throws(() => configFromEnv(), /Missing required environment variable: SONAR_URL/);

    process.env.SONAR_URL = 'https://sonar.example.com/';
    process.env.SONAR_TOKEN = 't0k3n';
    process.env.SONAR_ORG = 'my-org';
    process.env.SONAR_PROJECT = 'my-project';

    const cfg = configFromEnv();
    assert.equal(cfg.url, 'https://sonar.example.com');

    // ensure multiple trailing slashes are removed by the rewritten regex
    process.env.SONAR_URL = 'https://sonar.example.com////';
    const cfg2 = configFromEnv();
    assert.equal(cfg2.url, 'https://sonar.example.com');
    assert.equal(cfg.token, 't0k3n');
    assert.equal(cfg.org, 'my-org');
    assert.equal(cfg.project, 'my-project');
  } finally {
    process.env = old;
  }
});

test('listIssues calls search endpoint with expected query params and Bearer header; parses issues', async () => {
  const cfg = { url: 'https://sonar.example.com', token: 'SECRET', org: 'org1', project: 'project1' };
  const pr = '123';

  const fake = async (input, init) => {
    assert.ok(typeof input === 'string');
    const u = new URL(input);
    assert.equal(u.pathname, '/api/issues/search');
    assert.equal(u.searchParams.get('organization'), 'org1');
    assert.equal(u.searchParams.get('componentKeys'), 'project1');
    assert.equal(u.searchParams.get('resolved'), 'false');
    assert.equal(u.searchParams.get('ps'), '500');
    assert.equal(u.searchParams.get('pullRequest'), pr);

    assert.equal(init.method, 'GET');
    assert.equal(init.headers.Authorization, 'Bearer SECRET');

    return {
      ok: true,
      json: async () => ({
        issues: [
          {
            key: 'ISSUE1',
            rule: 'rule1',
            severity: 'MAJOR',
            type: 'VULN',
            component: 'project1/src/index.js',
            textRange: { file: 'project1/src/index.js', startLine: 10 },
            message: 'Hello',
            status: 'OPEN',
          },
        ],
      }),
    };
  };

  const restore = await withFakeFetch(fake);
  try {
    const out = await listIssues(cfg, { pullRequest: pr });
    assert.equal(out.length, 1);
    assert.deepEqual(out[0], {
      key: 'ISSUE1',
      rule: 'rule1',
      severity: 'MAJOR',
      type: 'VULN',
      file: 'src/index.js',
      line: 10,
      message: 'Hello',
      status: 'OPEN',
    });
  } finally {
    await restore();
  }
});

test('listIssues handles non-2xx without leaking token/headers', async () => {
  const cfg = { url: 'https://sonar.example.com', token: 'SECRET', org: 'org1', project: 'project1' };

  const fake = async () => ({
    ok: false,
    status: 401,
    text: async () => 'unauthorized',
  });

  const restore = await withFakeFetch(fake);
  try {
    await assert.rejects(() => listIssues(cfg), (err) => {
      assert.ok(err.message.includes('status 401'));
      assert.ok(!err.message.includes('SECRET'));
      assert.ok(!err.message.includes('Authorization'));
      return true;
    });
  } finally {
    await restore();
  }
});

test('getGateStatus calls qualitygates endpoint and returns failedConditions metric keys', async () => {
  const cfg = { url: 'https://sonar.example.com', token: 'SECRET', org: 'org1', project: 'project1' };
  const pr = '55';

  const fake = async (input, init) => {
    const u = new URL(input);
    assert.equal(u.pathname, '/api/qualitygates/project_status');
    assert.equal(u.searchParams.get('projectKey'), 'project1');
    assert.equal(u.searchParams.get('pullRequest'), pr);
    assert.equal(init.headers.Authorization, 'Bearer SECRET');

    return {
      ok: true,
      json: async () => ({
        projectStatus: {
          status: 'ERROR',
          conditions: [
            { metricKey: 'coverage', status: 'ERROR' },
            { metricKey: 'duplicated_lines_density', status: 'OK' },
          ],
        },
      }),
    };
  };

  const restore = await withFakeFetch(fake);
  try {
    const out = await getGateStatus(cfg, { pullRequest: pr });
    assert.deepEqual(out, { status: 'ERROR', failedConditions: ['coverage'] });
  } finally {
    await restore();
  }
});

test('getGateStatus handles fetch/network errors without leaking token', async () => {
  const cfg = { url: 'https://sonar.example.com', token: 'SECRET', org: 'org1', project: 'project1' };

  const fake = async () => {
    throw new Error('network down');
  };

  const restore = await withFakeFetch(fake);
  try {
    await assert.rejects(() => getGateStatus(cfg), (err) => {
      assert.ok(err.message.includes('network down'));
      assert.ok(!err.message.includes('SECRET'));
      return true;
    });
  } finally {
    await restore();
  }
});
