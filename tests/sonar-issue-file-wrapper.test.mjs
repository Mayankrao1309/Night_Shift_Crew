import test from 'node:test';
import assert from 'node:assert/strict';

import { createSonarListIssuesWrapper } from '../src/workflow/sonar-issue-file-wrapper.mjs';

test('wraps listIssues results to strip "<SONAR_PROJECT>:" prefix and normalizes slashes', async () => {
  const fakeKey = 'FAKE_SONAR_PROJECT_KEY_12345';

  const fakeListIssues = async () => [
    {
      key: 'I1',
      rule: 'r1',
      severity: 'major',
      type: 'VULN',
      file: `${fakeKey}:src/calc.js`,
      line: 10,
      message: 'm',
      status: 'OPEN',
    },
    {
      key: 'I2',
      rule: 'r2',
      severity: 'minor',
      type: 'VULN',
      // already-clean path should remain unchanged
      file: 'src/clean.js',
      line: 20,
      message: 'm2',
      status: 'OPEN',
    },
    {
      key: 'I3',
      rule: 'r3',
      severity: 'minor',
      type: 'VULN',
      // Windows slashes should be normalized
      file: `${fakeKey}:src\\win\\path.js`,
      line: 30,
      message: 'm3',
      status: 'OPEN',
    },
  ];

  const wrapped = createSonarListIssuesWrapper(fakeListIssues, { sonarProject: fakeKey });
  const out = await wrapped();

  assert.equal(out.length, 3);
  assert.equal(out[0].file, 'src/calc.js');
  assert.equal(out[1].file, 'src/clean.js');
  assert.equal(out[2].file, 'src/win/path.js');
});
