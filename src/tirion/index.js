const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const childProcess = require('node:child_process');

function defaultInjectableGit(args, cwd) {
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

function defaultRun(cmd, args, cwd, env) {
  const res = childProcess.spawnSync(cmd, args, {
    cwd,
    env,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  // If binary missing, Node may set error.code.
  if (res.error) {
    const code = res.error && res.error.code ? String(res.error.code) : 'unknown';
    if (code === 'ENOENT') {
      throw new Error(`Tirion binary not found: ${cmd}`);
    }
    throw res.error;
  }

  const stdout = typeof res.stdout === 'string' ? res.stdout : '';
  const stderr = typeof res.stderr === 'string' ? res.stderr : '';
  const exitCode = typeof res.status === 'number' ? res.status : -1;

  return { stdout, stderr, exitCode };
}

function redactedFinalText(finalText) {
  const txt = typeof finalText === 'string' ? finalText : '';
  const sliced = txt.slice(0, 500);
  // Replace every run of >=20 letters/digits.
  return sliced.replace(/[A-Za-z0-9]{20,}/g, '[redacted]');
}

function parseResultJson(jsonText) {
  let data;
  try {
    data = JSON.parse(jsonText);
  } catch {
    return {};
  }
  return data || {};
}

function buildTaskText(job) {
  const lane = job && job.lane ? String(job.lane) : 'unknown';
  const laneSpecific = [];

  if (lane === 'security') {
    laneSpecific.push(
      'Security lane: make the smallest change that removes the flaw.',
      '- eval -> safe parsing',
      '- Math.random token -> crypto.randomBytes',
      '- md5 -> sha256',
      '- SQL string concatenation -> parameterized query object {text, values}',
      'Keep the change small. For eval, write a compact recursive-descent arithmetic parser of at most 60 lines. Do not add files.'
    );
  } else if (lane === 'secrets') {
    laneSpecific.push(
      'Secrets lane: follow src/config.js for configuration, and use placeholders from .env.example; .env values must never be embedded or printed.'
    );
  } else {
    laneSpecific.push('Lane: apply the requested fix following the repository security/secrets conventions.');
  }

  const jobFields = [
    `Lane: ${lane}`,
    `Rule: ${job.rule || ''}`,
    `File: ${job.file || ''}`,
    `Line: ${job.line || ''}`,
    `Evidence (redacted): ${job.evidence_redacted || ''}`,
  ];

  const fixedLaneInstructions = laneSpecific.join('\n');

  return [
    'Task:',
    ...jobFields,
    '',
    fixedLaneInstructions,
    '',
    'Always:',
    '- touch only the named file unless the lane needs more',
    '- never print secret values',
    '- run: node --test',
    '- report the result',
    '- NEVER put a raw secret value in the task text (use evidence_redacted only).',
  ].join('\n');
}

function ensureDir(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true });
}

function listGitChangedFiles(git, repoDir, { baseSha, excludePrefixSet } = {}) {
  const excludePrefixes = excludePrefixSet || new Set(['.tirion/', '.agents/']);

  const isExcluded = (p) => {
    const s = String(p || '');
    for (const pref of excludePrefixes) {
      if (s.startsWith(pref)) return true;
    }
    return false;
  };

  function safeGit(args) {
    try {
      return git(args, repoDir);
    } catch {
      return '';
    }
  }

  const diffHeadNames = safeGit(['diff', '--name-only', 'HEAD']);
  const diffHeadFiles = diffHeadNames
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);

  const untrackedNames = safeGit(['ls-files', '--others', '--exclude-standard']);
  const untrackedFiles = untrackedNames
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);

  const diffBaseHeadNames = baseSha ? safeGit(['diff', '--name-only', String(baseSha), 'HEAD']) : '';
  const diffBaseHeadFiles = diffBaseHeadNames
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);

  const set = new Set([...diffHeadFiles, ...untrackedFiles, ...diffBaseHeadFiles]);
  return [...set].filter((p) => !isExcluded(p));
}

function parseExitDecision({ exitCode, exitClassification, changedFiles }) {
  if (exitCode === 75) return { status: 'retry' };
  if (exitCode === 130 || exitCode === 143) return { status: 'cancelled' };
  if (exitClassification === 'permission_fail') return { status: 'permission_fail' };
  if (!changedFiles || changedFiles.length === 0) return { status: 'no_change' };
  return { status: 'changed' };
}

function sanitizeNotes(notes) {
  if (typeof notes !== 'string') return notes;
  // Avoid leaking secret-like substrings in runFix output/logs.
  const dropRe = /(TOKEN|SECRET|PASSWORD|KEY|CREDENTIAL)/ig;
  return notes.replace(dropRe, '[redacted]');
}

function scrubChildEnv(srcEnv) {
  const env = { ...(srcEnv || {}) };
  const dropRe = /TOKEN|SECRET|PASSWORD|KEY|CREDENTIAL/i;
  for (const k of Object.keys(env)) {
    if (dropRe.test(k)) delete env[k];
  }
  delete env.SONAR_TOKEN;
  delete env.GITHUB_TOKEN;
  return env;
}

async function runFix(job, opts) {
  if (!opts || typeof opts !== 'object') throw new Error('opts is required');
  const repoDir = opts.repoDir;
  const resultDir = opts.resultDir;
  if (!repoDir) throw new Error('opts.repoDir is required');
  if (!resultDir) throw new Error('opts.resultDir is required');

  const baseBranch = opts.baseBranch || 'main';
  const timeoutSec = typeof opts.timeoutSec === 'number' ? opts.timeoutSec : 300;
  const maxRequests = typeof opts.maxRequests === 'number' ? opts.maxRequests : 40;
  const tirionBin = opts.tirionBin || 'tirion';

  const git = opts.injectableGit || defaultInjectableGit;
  const run = opts.run || defaultRun;

  ensureDir(resultDir);

  // 1. refuse if not a git repo or not clean
  let isRepo = true;
  try {
    git(['rev-parse', '--is-inside-work-tree'], repoDir);
  } catch {
    isRepo = false;
  }
  if (!isRepo) {
    return {
      status: 'dirty',
      branch: null,
      notes: 'repoDir is not a git repo',
      exitCode: null,
      classification: null,
      changedFiles: [],
      sessionId: null,
      usage: null,
    };
  }

  let statusPorcelain = '';
  try {
    statusPorcelain = git(['status', '--porcelain'], repoDir);
  } catch {
    statusPorcelain = '';
  }
  if (String(statusPorcelain || '').trim() !== '') {
    return {
      status: 'dirty',
      branch: null,
      notes: 'working tree is not clean',
      exitCode: null,
      classification: null,
      changedFiles: [],
      sessionId: null,
      usage: null,
    };
  }

  // 2. Record baseSha before switching branches
  let baseSha = null;
  try {
  	baseSha = git(['rev-parse', baseBranch], repoDir);
  } catch {
  	baseSha = null;
  }

  // 3. checkout baseBranch, then create branch nightshift/<job.id>
  const jobId = job && job.id ? String(job.id) : 'unknown-job';
  const branch = `nightshift/${jobId}`;
  git(['checkout', baseBranch], repoDir);
  git(['checkout', '-B', branch], repoDir);

  // 3. build task
  const taskText = buildTaskText(job);

  // 4. run tirion
  const resultFile = path.join(resultDir, `${jobId}.json`);
  const recordFile = path.join(resultDir, `${jobId}.record.json`);

  const tirionArgs = [
    '--prompt',
    taskText,
    '--access',
    'workspace',
    '--no-memory-auto-save',
    '--prompt-permission-mode',
    'fail-on-ask',
    '--format',
    'result-json',
    '--result-file',
    resultFile,
    '--timeout',
    String(timeoutSec),
    '--max-model-requests',
    String(maxRequests),
  ];

  let exitCode = null;
  let classification = null;
  let outcome = null;
  let sessionId = null;
  let usage = null;
  let finalText = null;

  let runError = null;
  try {
    const childEnv = scrubChildEnv(process.env);
	    const res = run(tirionBin, tirionArgs, repoDir, childEnv);
    exitCode = res && typeof res.exitCode === 'number' ? res.exitCode : null;
    outcome = res && res.exitCode === 0 ? 'ok' : 'error';
  } catch (e) {
    runError = e;
    exitCode = null;
  }

  // 5. read result file
  let resultJson = null;
  if (fs.existsSync(resultFile)) {
    const txt = fs.readFileSync(resultFile, 'utf8');
    resultJson = parseResultJson(txt);
  }

  const exit_code = resultJson ? resultJson.exit_code : undefined;
  const exit_classification = resultJson ? resultJson.exit_classification : undefined;

  if (typeof exit_code === 'number') exitCode = exit_code;
  if (typeof exit_classification === 'string') classification = exit_classification;

  if (resultJson && typeof resultJson.session_id === 'string') sessionId = resultJson.session_id;
  // token usage: prefer resultJson.usage.turn
  if (resultJson && resultJson.usage && resultJson.usage.turn && typeof resultJson.usage.turn === 'object') {
  	usage = resultJson.usage.turn;
  } else if (resultJson && typeof resultJson.token_usage !== 'undefined') {
  	usage = resultJson.token_usage;
  }
  if (resultJson && typeof resultJson.outcome === 'string') outcome = resultJson.outcome;
  if (resultJson && typeof resultJson.final_text !== 'undefined') finalText = resultJson.final_text;

  // 6. compute changedFiles
  const changedFiles = listGitChangedFiles(git, repoDir, { baseSha });

  // 7. decide status
  const decided = parseExitDecision({ exitCode, exitClassification: classification, changedFiles });
  const status = decided.status;

  const notesParts = [];
  if (runError) notesParts.push(`tirion run error: ${runError && runError.message ? runError.message : String(runError)}`);

  // 7b. If we didn't decide changed but HEAD differs from baseSha, save a ref
  // before deleting the branch.
  if (status !== 'changed' && baseSha) {
  	let headSha = null;
  	try {
  		headSha = git(['rev-parse', 'HEAD'], repoDir);
  	} catch {
  		headSha = null;
  	}
  	if (headSha && headSha !== String(baseSha)) {
  		const lostRef = `refs/nightshift-lost/${jobId}`;
  		try {
  			git(['update-ref', lostRef, 'HEAD'], repoDir);
  		} catch {
  			// ignore
  		}
  		notesParts.push(`saved lost commit to ${lostRef}`);
  	}
  }
  if (outcome) notesParts.push(`outcome: ${outcome}`);
  const notes = sanitizeNotes(notesParts.join('; '));

  const record = {
    status,
    branch,
    notes,
    exitCode,
    classification,
    changedFiles,
    sessionId,
    usage,
    timestamp: new Date().toISOString(),
  };

  // 5. final_text redaction stored in record (at most 500 chars)
  record.finalTextRedacted = redactedFinalText(finalText);

  fs.writeFileSync(recordFile, JSON.stringify(record, null, 2), 'utf8');

  // 8. cleanup for every status except "changed"
  if (status !== 'changed') {
    // checkout baseBranch then remove changes? spec says: git checkout -- . , remove untracked, checkout baseBranch, delete branch.
    try {
      git(['checkout', '--', '.'], repoDir);
    } catch {
      // ignore
    }

    // Remove untracked files created by the run.
    // We'll rely on git clean to match stubs in tests; but spec says remove untracked files.
    try {
      // git clean -fd removes untracked; keep -fd in repo.
      git(['clean', '-fd'], repoDir);
    } catch {
      // ignore
    }

    try {
      git(['checkout', baseBranch], repoDir);
    } catch {
      // ignore
    }

    try {
      git(['branch', '-D', branch], repoDir);
    } catch {
      // ignore
    }
  }

  // 9. return record payload
  return {
    status,
    branch,
    notes,
    exitCode,
    classification,
    changedFiles,
    sessionId,
    usage,
  };
}

module.exports = {
  runFix,
};

// Avoid unused crypto import when security lane wants crypto instructions.
void crypto;
