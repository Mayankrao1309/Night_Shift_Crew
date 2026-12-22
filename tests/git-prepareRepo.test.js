const test = require('node:test');
const assert = require('node:assert/strict');

const { prepareRepo } = require('../src/git');

test('prepareRepo resets, cleans, checks out base, deletes nightshift/<jobId> and ensures clean status', async (t) => {
  const calls = [];
  const injectableGit = (args, cwd) => {
    calls.push({ args: [...args], cwd });
    const cmd = args[0];
    if (cmd === 'status') return '';
    if (cmd === 'branch') throw new Error('branch does not exist');
    return '';
  };

  await prepareRepo('repoDir', 'main', '123', { injectableGit });

  assert.deepEqual(calls[0].args, ['reset', '--hard']);
  assert.deepEqual(calls[1].args, ['clean', '-fd']);
  assert.deepEqual(calls[2].args, ['checkout', 'main']);
  assert.deepEqual(calls[3].args, ['branch', '-D', 'nightshift/123']);
  assert.deepEqual(calls[4].args, ['status', '--porcelain']);
});

test('prepareRepo throws if git status --porcelain not empty afterwards', async (t) => {
  const injectableGit = (args, cwd) => {
    const cmd = args[0];
    if (cmd === 'status') return ' M file.js\n';
    if (cmd === 'branch') return '';
    return '';
  };

  await assert.rejects(() => prepareRepo('repoDir', 'main', '1', { injectableGit }), /not empty after prepareRepo/);
});
