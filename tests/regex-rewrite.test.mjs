import test from 'node:test';
import assert from 'node:assert/strict';

import { FIND_STACK_LINE_RE } from '../src/workflow/find-stack-regex.mjs';

test('rewritten stack-line regex matches typical node stack frames', async () => {
  const s = 'Error: boom\n    at fn (C:\\path\\file.js:12:34)\n';
  assert.equal(FIND_STACK_LINE_RE.test(s), true);
});
