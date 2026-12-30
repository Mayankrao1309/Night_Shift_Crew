import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';

import path from 'node:path';

import { runNightShift } from '../src/workflow/runner.mjs';

function tempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('run_finished includes error text when runFix throws boom', async (t) => {
  const dir = tempDir('nightshift-run-failure-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  process.env.NIGHTSHIFT_TARGET_DIR = dir;
  const runsDir = path.join(dir, 'runs');

  const injected = {
    runFix: async () => {
      throw new Error('boom');
    },
    // Let demo mode use demoVerify's logic.
  };

  const res = await runNightShift({ demo: true, injected });
  assert.equal(res.status, 'failed');

  const runJsonls = fs
    .readdirSync(runsDir)
    .filter((f) => f.startsWith('run-') && f.endsWith('.jsonl'))
    .sort();
  assert.ok(runJsonls.length > 0, 'Expected run-*.jsonl logs to be created');

  const logPath = path.join(runsDir, runJsonls[runJsonls.length - 1]);
  const lines = fs.readFileSync(logPath, 'utf8').split(/\r?\n/).filter(Boolean);
  const finishLines = lines.filter((l) => l.includes('"kind":"run_finished"') || l.includes('"kind": "run_finished"'));
  assert.ok(finishLines.length > 0, 'Expected at least one run_finished event');

  const last = finishLines[finishLines.length - 1];
  assert.ok(last.includes('boom'), `Expected run_finished event to include boom. Line: ${last}`);
});
