const test = require('node:test');
const assert = require('node:assert/strict');

const { listIssues } = require('../src/sonar');

function withFakeFetch(fake) {
  const old = globalThis.fetch;
  globalThis.fetch = fake;
  return async () => {
    globalThis.fetch = old;
  };
}

test('listIssues strips "<project key>:" prefix from component file values', async () => {
  const cfg = {
    url: 'https://sonar.example.com',
    token: 'SECRET',
    org: 'org1',
    project: 'Mayankrao1309_Night_Shift_Target',
  };

  const pr = '123';

  const fake = async () => ({
    ok: true,
    json: async () => ({
      issues: [
        {
          key: 'ISSUE1',
          rule: 'rule1',
          severity: 'MAJOR',
          type: 'VULN',
          // Sonar-style component value
          component: `${cfg.project}:src/calc.js`,
          file: `${cfg.project}:src/calc.js`,
          textRange: { file: `${cfg.project}:src/calc.js`, startLine: 10 },
          message: 'Hello',
          status: 'OPEN',
        },
      ],
    }),
  });

  const restore = await withFakeFetch(fake);
  try {
    const out = await listIssues(cfg, { pullRequest: pr });
    assert.equal(out.length, 1);
    assert.deepEqual(out[0].file, 'src/calc.js');
  } finally {
    await restore();
  }
});
