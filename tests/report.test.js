const test = require('node:test');
const assert = require('node:assert/strict');

const { buildReport } = require('../src/report');

test('buildReport includes what-went-wrong for failed jobs and never includes raw secret values', async () => {
  const repeated = 'Z'.repeat(30); // secret-like >=20 chars
  const jobs = [
    {
      id: 'sec-aaaa1111',
      lane: 'security',
      rule: 'javascript:S1523',
      file: 'src/a.js',
      line: 10,
      severity: 'high',
      confidence: 0.9,
      sources: ['scan'],
      evidence_redacted: `evidence...[len=${repeated.length}]`,
      decision: 'autofix',
      reason: 'autofix',
      _envVarName: null,
    },
    {
      id: 'sct-bbbb2222',
      lane: 'secrets',
      rule: 'secret_assignment:password',
      file: 'src/secret.js',
      line: 2,
      severity: 'high',
      confidence: 0.79,
      sources: ['secrets'],
      evidence_redacted: repeated, // holds a fake secret built at runtime; report must not include it
      decision: 'flag',
      reason: 'needs a human',
      _envVarName: 'PASSWORD',
    },
  ];

  const records = {
    tokensUsed: ['t1'],
    resumesSeen: 3,
    runDurationMs: 1200,
    statusById: {
      [jobs[0].id]: { status: 'failed', reason: 'tests failed' },
      [jobs[1].id]: { status: 'flagged', reason: 'needs a human' },
    },
    // pr fields not required for this test
  };

  const meta = { prsToApprove: ['https://example/pr/1'] };
  const md = buildReport(jobs, records, meta);

  assert.ok(md.includes('## What went wrong'));
  assert.ok(md.includes(jobs[0].id));
  assert.ok(md.includes('tests failed'));

  // must not leak the repeated secret value
  assert.equal(md.includes(repeated), false);
});
