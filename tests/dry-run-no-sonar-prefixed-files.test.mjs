import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import fs from 'node:fs/promises';
import path from 'node:path';

import { buildJobsForDryRun } from '../src/workflow/dry-run-jobs.mjs';

test('dry-run job list never contains Sonar-prefixed file paths (":")', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'nightshift-dryrun-'));
  process.env.NIGHTSHIFT_TARGET_DIR = tmp;

  const fakeKey = 'FAKE_SONAR_PROJECT_KEY_12345';
  const sonarCfg = { url: 'https://sonar.example.com', token: 'SECRET', org: 'org1', project: fakeKey };

  const oldFetch = globalThis.fetch;
  globalThis.fetch = async () => ({
    ok: true,
    json: async () => ({
      issues: [
        {
          key: 'ISSUE1',
          rule: 'sql_string_concat_near_select',
          severity: 'MAJOR',
          type: 'VULN',
          component: `${fakeKey}:src/calc.js`,
          file: `${fakeKey}:src/calc.js`,
          textRange: { file: `${fakeKey}:src/calc.js`, startLine: 10 },
          message: 'Hello',
          status: 'OPEN',
        },
      ],
    }),
  });

  try {
    const jobs = await buildJobsForDryRun({ sonarCfg });
    assert.ok(Array.isArray(jobs));

    for (const j of jobs) {
      assert.equal(typeof j.file, 'string');
      assert.ok(!j.file.includes(':'), `Expected no ':' in job.file, got ${j.file}`);
    }
  } finally {
    globalThis.fetch = oldFetch;
  }
});
