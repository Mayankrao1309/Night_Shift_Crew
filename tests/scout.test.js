const test = require('node:test');
const assert = require('node:assert/strict');

const { scout } = require('../src/scout');

test('scout merges detector findings and sonar open issues, mapping evidence to rule/message', async () => {
  const targetDir = '/tmp/dir';

  const injectedScan = async () => ([
    { source: 'secrets', file: 'a.js', line: 2, rule: 'secret_assignment:password', severity: 'high', confidence: 0.8, evidence: 'aa...[len=24]' },
  ]);

  const sonarCfg = { url: 'https://x', token: 't', org: 'o', project: 'p' };

  const injectedListIssues = async () => ([
    { key: 'ISS1', rule: 'javascript:S1523', severity: 'MAJOR', type: 'VULN', file: 'b.js', line: 5, message: 'Bad things', status: 'OPEN' },
  ]);

  const out = await scout({ targetDir, sonarCfg, scan: injectedScan, listIssues: injectedListIssues });

  assert.equal(out.length, 2);

  const byFile = Object.fromEntries(out.map((f) => [f.file, f]));
  assert.ok(byFile['a.js']);
  assert.ok(byFile['b.js']);

  assert.equal(byFile['b.js'].rule, 'javascript:S1523');
  assert.equal(byFile['b.js'].severity, 'major');
  assert.equal(byFile['b.js'].source.includes('sonar'), true);

  assert.equal(byFile['b.js'].evidence.includes('javascript:S1523'), true);
  assert.equal(byFile['b.js'].evidence.includes('Bad things'), true);
});
