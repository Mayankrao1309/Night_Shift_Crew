const assert = require('node:assert/strict');

function makeRunStubForRunFix({ scenario, resultDir, jobId } = {}) {
  return function run(cmd, args, cwd, env) {
    assert.ok(Array.isArray(args), 'expected tirion args array');
    assert.ok(args.includes('--no-memory-auto-save'), 'expected --no-memory-auto-save flag');
    if (scenario.tirionBinaryMissing) {
      const e = new Error('not found');
      e.code = 'ENOENT';
      throw e;
    }

    const path = require('node:path');
    const fs = require('node:fs');

    const resultFile = path.join(resultDir, `${jobId}.json`);
    if (scenario.writeResultJson) {
      const json = {
        outcome: scenario.outcome || 'done',
        exit_code: scenario.exitCode,
        exit_classification: scenario.exitClassification,
        session_id: scenario.sessionId || 'sess-1',
        token_usage: scenario.tokenUsage || { input: 1, output: 2 },
        usage: scenario.usage,
        final_text: scenario.finalText,
      };
      fs.mkdirSync(resultDir, { recursive: true });
      fs.writeFileSync(resultFile, JSON.stringify(json), 'utf8');
    }

    return { stdout: '', stderr: '', exitCode: scenario.runExitCode };
  };
}

function makeRunStubForVerify({ shouldThrow = false } = {}) {
  const fn = async () => {
    if (shouldThrow) throw new Error('tests failed');
    return { exitCode: 0 };
  };
  return function run(cmd, args, cwd, timeoutMs) {
    // Validate core expectation.
    assert.equal(cmd, 'node');
    assert.deepEqual(args, ['--test']);
    assert.equal(typeof timeoutMs, 'number');
    return fn();
  };
}

module.exports = {
  makeRunStubForRunFix,
  makeRunStubForVerify,
};
