const { configFromEnv, getGateStatus } = require('../sonar');
const { scanSecrets, scanSqlConcat } = require('../detectors');

function defaultSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function defaultRun(cmd, args, cwd) {
  const childProcess = require('node:child_process');
  const res = childProcess.spawnSync(cmd, args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  const stdout = typeof res.stdout === 'string' ? res.stdout : '';
  const stderr = typeof res.stderr === 'string' ? res.stderr : '';
  const exitCode = typeof res.status === 'number' ? res.status : -1;

  if (exitCode !== 0) {
    const msg = `Command failed: ${cmd} ${args.join(' ')} (exit ${exitCode})${stderr ? `: ${stderr.trim().slice(0, 500)}` : ''}`;
    const e = new Error(msg);
    e.exitCode = exitCode;
    e.stdout = stdout;
    e.stderr = stderr;
    throw e;
  }

  return { stdout, stderr, exitCode };
}

function defaultInjectableGit(args, cwd) {
  const childProcess = require('node:child_process');
  const res = childProcess.spawnSync('git', args, {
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

function ruleFamily(rule) {
  const r = String(rule || '');
  if (r.startsWith('secret_assignment:')) return 'secret_assignment';
  if (r.startsWith('sql_string_concat_near_')) return 'sql_string_concat_near';
  const parts = r.split(/[:_]/);
  return parts.slice(0, 2).join('_');
}

function sanitizeShortBody(s) {
  const txt = typeof s === 'string' ? s : '';
  return txt.replace(/\s+/g, ' ').trim().slice(0, 220);
}

function getAllowedPaths(opts) {
  if (Array.isArray(opts && opts.allowedPaths) && opts.allowedPaths.length > 0) return opts.allowedPaths;
  return ['src/', 'tests/', '.env.example', '.gitignore', 'README.md'];
}

function fileInAllowedPaths(file, allowedPaths) {
  if (!file) return false;
  const f = String(file).replace(/\\/g, '/');
  for (const ap of allowedPaths) {
    if (!ap) continue;
    const a = String(ap).replace(/\\/g, '/');
    if (a.endsWith('/')) {
      if (f.startsWith(a)) return true;
    } else {
      if (f === a) return true;
    }
  }
  return false;
}

function mergeFindingsByFileRule(findings) {
  const keys = new Map();
  for (const f of findings || []) {
    const file = f && f.file ? String(f.file) : '';
    const rule = f && f.rule ? String(f.rule) : '';
    const line = typeof f && typeof f.line === 'number' ? f.line : undefined;
    const k = `${file}::${rule}`;
    keys.set(k, { file, rule, line });
  }
  return keys;
}

function stripTokenErrorName(missingVarName) {
  return new Error(`Missing required environment variable: ${missingVarName}`);
}

async function verify(job, opts = {}) {
  if (!job || typeof job !== 'object') throw new Error('job is required');

  const repoDir = opts.repoDir;
  if (!repoDir) throw new Error('opts.repoDir is required');

  const baseBranch = opts.baseBranch || 'main';
  const owner = opts.owner;
  const repo = opts.repo;
  const allowedPaths = getAllowedPaths(opts);

  const sonarCfg = opts.sonarCfg || configFromEnv();

  const scan = typeof opts.scan === 'function'
    ? opts.scan
    : (dir) => {
      const a = scanSecrets(dir);
      const b = scanSqlConcat(dir);
      return [...a, ...b];
    };

  const baselineFindings = Array.isArray(opts.baselineFindings) ? opts.baselineFindings : [];
  const baselineMap = mergeFindingsByFileRule(baselineFindings);

  const git = opts.injectableGit || defaultInjectableGit;
  const run = opts.run || defaultRun;
  const fetchImpl = opts.fetch || globalThis.fetch;
  const sleep = typeof opts.sleep === 'function' ? opts.sleep : defaultSleep;

  const gatePollSec = typeof opts.gatePollSec === 'number' ? opts.gatePollSec : 30;
  const gateTimeoutSec = typeof opts.gateTimeoutSec === 'number' ? opts.gateTimeoutSec : 900;

  const githubTokenVar = 'GITHUB_TOKEN';
  const token = process.env[githubTokenVar];
  if (!token) {
    throw stripTokenErrorName(githubTokenVar);
  }

  let branch = null;
  let prOpened = false;

  async function reset({ keepBranch } = {}) {
    try {
      git(['checkout', '--', '.'], repoDir);
    } catch {
      // ignore
    }

    try {
      git(['clean', '-fd'], repoDir);
    } catch {
      // ignore
    }

    // Always return to baseBranch.
    try {
      git(['checkout', baseBranch], repoDir);
    } catch {
      // ignore
    }

    // Delete local branch only if PR was not opened yet.
    if (!keepBranch && branch) {
      try {
        git(['branch', '-D', branch], repoDir);
      } catch {
        // ignore
      }
    }
  }

  const originalBranch = (() => {
    try {
      const out = git(['rev-parse', '--abbrev-ref', 'HEAD'], repoDir);
      return String(out || '').trim() || null;
    } catch {
      return null;
    }
  })();

  try {
    // 1. scope check
    let changed = [];
    try {
      const diffNames = String(git(['diff', '--name-only', 'HEAD'], repoDir) || '')
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean);
      let porcelain = '';
      try {
        porcelain = String(git(['status', '--porcelain'], repoDir) || '');
      } catch {
        porcelain = '';
      }
      const untracked = [];
      for (const line of porcelain.split(/\r?\n/)) {
        const l = line.trim();
        if (l.startsWith('?? ')) untracked.push(l.slice(3).trim());
      }
      changed = [...new Set([...diffNames, ...untracked])];
    } catch {
      changed = [];
    }

    for (const f of changed) {
      if (!fileInAllowedPaths(f, allowedPaths)) {
        return {
          passed: false,
          gate: null,
          prNumber: null,
          prUrl: null,
          reason: 'out_of_scope',
        };
      }
    }

    // 2. rescan & baseline compare
    const oldFile = job.file;
    const oldLine = job.line;
    const oldFam = ruleFamily(job.rule);

    // Ensure sonar uses our injected fetch.
    const oldFetch = globalThis.fetch;
    globalThis.fetch = fetchImpl;

    let findings;
    try {
      findings = scan(repoDir) || [];
    } finally {
      globalThis.fetch = oldFetch;
    }

    const sameFamilyNearOriginal = (f) => {
      if (!f || String(f.file || '') !== String(oldFile || '')) return false;
      const lf = typeof f.line === 'number' ? f.line : null;
      if (!lf || !Number.isFinite(lf)) return false;
      if (Math.abs(lf - Number(oldLine)) > 5) return false;
      return ruleFamily(f.rule) === oldFam;
    };

    const originalStillThere = findings.some(sameFamilyNearOriginal);
    if (originalStillThere) {
      return {
        passed: false,
        gate: null,
        prNumber: null,
        prUrl: null,
        reason: 'finding_remains',
      };
    }

    const findingKeysNow = mergeFindingsByFileRule(findings);
    const newKeys = [];
    for (const k of findingKeysNow.keys()) {
      if (!baselineMap.has(k)) newKeys.push(k);
    }
    if (newKeys.length > 0) {
      return {
        passed: false,
        gate: null,
        prNumber: null,
        prUrl: null,
        reason: 'new_findings',
      };
    }

    // 3. tests
    const timeoutSec = 120;
    try {
      await run('node', ['--test'], repoDir, timeoutSec * 1000);
    } catch (e) {
      return {
        passed: false,
        gate: null,
        prNumber: null,
        prUrl: null,
        reason: 'tests_failed',
      };
    }

    // 4. commit & push
    branch = job.branch || branch || `nightshift/${job.id || 'unknown-job'}`;
    if (!String(branch).startsWith('nightshift/')) {
      throw new Error(`Refusing to push non-nightshift branch: ${branch}`);
    }
    const commitMessage = `nightshift: fix ${job.rule} in ${job.file}`;

    git(['add', '-A'], repoDir);
    git(['commit', '-m', commitMessage], repoDir);
    // Allow re-runs to replace earlier pushes.
    git(['push', '--force', '-u', 'origin', branch], repoDir);

    // 5. create or reuse PR
    const title = `Nightshift: ${job.rule}`;
    const prBody = sanitizeShortBody(`Fix ${job.rule} in ${job.file} (line ${job.line}).`);

    const ghApiBase = `https://api.github.com/repos/${owner}/${repo}`;

    globalThis.fetch = fetchImpl;

    const prCreateRes = await fetchImpl(`${ghApiBase}/pulls`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        title,
        head: branch,
        base: baseBranch,
        body: prBody,
      }),
    });

    let prJson;
    if (prCreateRes && prCreateRes.status === 422) {
      const pullsUrl = `${ghApiBase}/pulls?head=${owner}:${branch}&state=open`;
      const pullsRes = await fetchImpl(pullsUrl, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/vnd.github+json',
        },
      });
      if (!pullsRes || !pullsRes.ok) {
        throw new Error(`GitHub pull lookup failed (status ${pullsRes && pullsRes.status ? pullsRes.status : 'unknown'})`);
      }
      prJson = await pullsRes.json();
      const existing = Array.isArray(prJson) ? prJson[0] : null;
      if (!existing || !existing.number) {
        throw new Error('GitHub returned 422 but no existing PR could be reused');
      }
      prJson = existing;
    } else {
      if (!prCreateRes || !prCreateRes.ok) {
        throw new Error(`GitHub PR creation failed (status ${prCreateRes && prCreateRes.status ? prCreateRes.status : 'unknown'})`);
      }
      prJson = await prCreateRes.json();
    }

    const prNumber = prJson && typeof prJson.number === 'number' ? prJson.number : null;
    const prUrl = prNumber ? `https://github.com/${owner}/${repo}/pull/${prNumber}` : null;
    if (prNumber) prOpened = true;

    // 6. poll gate status
    const initialDelaySec = typeof opts.initialDelaySec === 'number' ? opts.initialDelaySec : 60;

    const start = Date.now();
    let last = { status: undefined, failedConditions: [] };
    let consecutiveNon404Errors = 0;

    if (initialDelaySec > 0) {
      await sleep(initialDelaySec * 1000);
    }

    while (true) {
      try {
        last = await getGateStatus(sonarCfg, { pullRequest: prNumber });
        consecutiveNon404Errors = 0;
      } catch (e) {
        const msg = (e && e.message) ? String(e.message) : '';
        if (msg.includes('status 404')) {
          // Treat as pending.
        } else {
          consecutiveNon404Errors += 1;
          if (consecutiveNon404Errors >= 3) {
            // Never include the token in any error.
            throw new Error('gate_status_polling_failed');
          }
        }
        last = { status: undefined, failedConditions: [] };
      }

      const status = last && last.status ? String(last.status) : undefined;
      if (status === 'OK') {
        return {
          passed: true,
          gate: 'OK',
          prNumber,
          prUrl,
          reason: null,
        };
      }
      if (status === 'ERROR') {
        return {
          passed: false,
          gate: 'ERROR',
          prNumber,
          prUrl,
          reason: 'gate_failed',
          failedMetrics: last.failedConditions || [],
        };
      }

      // NONE or missing treated as pending.
      const elapsedSec = (Date.now() - start) / 1000;
      if (elapsedSec >= gateTimeoutSec) {
        return {
          passed: false,
          gate: last && last.status ? last.status : undefined,
          prNumber,
          prUrl,
          reason: 'gate_timeout',
        };
      }

      await sleep(gatePollSec * 1000);
    }
  } finally {
    await reset({ keepBranch: prOpened });
  }
}

module.exports = {
  verify,
};
