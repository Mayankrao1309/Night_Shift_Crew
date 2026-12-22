const { spawnSync } = require('node:child_process');

function defaultGit(args, cwd) {
  const res = spawnSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  if (res.error) throw res.error;
  if (res.status !== 0) {
    const stderr = typeof res.stderr === 'string' ? res.stderr.trim() : '';
    throw new Error(`git ${args.join(' ')} failed (exit ${res.status})${stderr ? `: ${stderr}` : ''}`);
  }
  return String(res.stdout || '');
}

async function prepareRepo(repoDir, baseBranch, jobId, opts = {}) {
  const git = opts.injectableGit || defaultGit;

  // Reset & clean.
  git(['reset', '--hard'], repoDir);
  git(['clean', '-fd'], repoDir);

  // Checkout base.
  git(['checkout', baseBranch], repoDir);

  // Delete local branch for this job id if it exists.
  const branch = `nightshift/${jobId}`;
  try {
    git(['branch', '-D', branch], repoDir);
  } catch {
    // ignore if it doesn't exist
  }

  // Ensure clean working tree.
  const porcelain = String(git(['status', '--porcelain'], repoDir) || '');
  if (porcelain.trim()) {
    throw new Error(`git status --porcelain not empty after prepareRepo: ${porcelain.trim()}`);
  }
}

module.exports = {
  defaultGit,
  prepareRepo,
};
