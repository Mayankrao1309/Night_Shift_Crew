function makeGitStubForRunFix(scenario) {
  const calls = [];
  function git(args, cwd) {
    calls.push({ args: [...args], cwd });
    const cmd = args[0];

    if (scenario.failIfNotClean && cmd === 'status' && args[1] === '--porcelain') {
      return scenario.porcelainDirty;
    }

    if (cmd === 'status' && args[1] === '--porcelain') {
      return scenario.porcelain || '';
    }

    if (cmd === 'rev-parse') {
      const target = args[1];
      if (target === scenario.baseBranch) return scenario.baseSha;
      if (target === 'HEAD') return scenario.headSha;
      return scenario.revParseOther || 'true';
    }

    if (cmd === 'diff' && args[1] === '--name-only') {
      const range = args[2];
      if (range === 'HEAD') return scenario.diffNamesHead || '';
      if (range === scenario.baseSha && args[3] === 'HEAD') return scenario.diffNamesBaseHead || '';
      return '';
    }

    if (cmd === 'ls-files' && args[1] === '--others' && args[2] === '--exclude-standard') {
      return scenario.untrackedNames || '';
    }

    if (cmd === 'update-ref') {
      return '';
    }

    // record cleanup & checkout calls
    return '';
  }
  git.getCalls = () => calls;
  return git;
}

function makeGitStubForVerify({ porcelain = '', diffNames = '', revBranch = 'feature/1', calls } = {}) {
  const out = calls || [];
  return function git(args, cwd) {
    out.push({ args: [...args], cwd });
    const cmd = args[0];
    if (cmd === 'diff') return diffNames;
    if (cmd === 'status') return porcelain;
    if (cmd === 'rev-parse' && args[1] === '--abbrev-ref' && args[2] === 'HEAD') return revBranch;
    if (cmd === 'rev-parse') return 'true';
    return '';
  };
}

module.exports = {
  makeGitStubForRunFix,
  makeGitStubForVerify,
};
