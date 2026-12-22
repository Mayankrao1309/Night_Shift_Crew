const test = require('node:test');
const assert = require('node:assert/strict');

const { classify } = require('../src/classify');

test('classify assigns lanes and produces stable ids across calls', async () => {
  const findings = [
    {
      source: 'secrets',
      file: 'src/app.js',
      line: 12,
      rule: 'secret_assignment:password',
      severity: 'high',
      confidence: 0.79,
      evidence: 'pw...[len=30]',
    },
    {
      source: 'secrets',
      file: 'src/app.js',
      line: 12,
      rule: 'secret_assignment:password',
      severity: 'high',
      confidence: 0.79,
      evidence: 'pw...[len=30]',
    },
    {
      source: 'scan',
      file: 'src/db.js',
      line: 1,
      rule: 'javascript:S1523',
      severity: 'medium',
      confidence: 0.5,
      evidence: 'x',
    },
  ];

  const j1 = classify(findings);
  const j2 = classify(findings);

  // stable ids
  assert.deepEqual(
    j1.map((j) => j.id),
    j2.map((j) => j.id),
  );

  const byRule = Object.fromEntries(j1.map((j) => [`${j.lane}:${j.rule}:${j.file}:${j.line}`, j]));
  assert.ok(Object.keys(byRule).some((k) => k.startsWith('secrets:secret_assignment:password')));
  assert.ok(Object.keys(byRule).some((k) => k.startsWith('security:javascript:S1523')));

  // secrets below 0.8 must be flagged
  const secretJob = j1.find((j) => j.lane === 'secrets');
  assert.ok(secretJob);
  assert.equal(secretJob.decision, 'flag');
  assert.equal(secretJob.reason, 'needs a human');
});

test('classify ignores tests/, node_modules, .env.example, lockfiles, and README.md', async () => {
  const findings = [
    { source: 'x', file: 'tests/a.js', line: 1, rule: 'secret_assignment:password', severity: 'high', confidence: 0.9, evidence: 'e' },
    { source: 'x', file: 'node_modules/a.js', line: 1, rule: 'javascript:S1523', severity: 'high', confidence: 0.9, evidence: 'e' },
    { source: 'x', file: '.env.example', line: 1, rule: 'secret_assignment:password', severity: 'high', confidence: 0.9, evidence: 'e' },
    { source: 'x', file: 'package-lock.json', line: 1, rule: 'javascript:S1523', severity: 'high', confidence: 0.9, evidence: 'e' },
    { source: 'x', file: 'README.md', line: 1, rule: 'javascript:S1523', severity: 'high', confidence: 0.9, evidence: 'e' },
    { source: 'x', file: 'src/ok.js', line: 1, rule: 'javascript:S4790', severity: 'high', confidence: 0.9, evidence: 'e' },
  ];

  const jobs = classify(findings);
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].file, 'src/ok.js');
  assert.equal(jobs[0].lane, 'security');
});
