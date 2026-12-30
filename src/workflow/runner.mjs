import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  DEFAULT_MAX_JOBS,
  DEFAULT_WINDOW_HOURS,
  computeIntervalMs,
  computeQueueJobsCap,
  maxQueueSizeForStepLimit,
  heartbeatEveryMs,
  paceTimeoutMs,
  readEnvFloat,
  readEnvInt,
  nowIsoDate,
  appendLine,
  fileExists,
  readJsonFile,
  writeJsonAtomic,
  writeTextAtomic,
  formatWarningLine,
  formatRunJsonlLine,
  runsDirOf,
} from './constants.mjs';

import { configFromEnv, listIssues } from '../sonar/index.js';
import { redactTokens } from './redact.mjs';
import { FIND_STACK_LINE_RE } from './find-stack-regex.mjs';
import { scout } from '../scout/index.js';
import { buildRealModeListIssuesFn } from './build-real-mode-listIssues.mjs';
import { getSecretsConfig } from '../config.js';
import { buildReport } from '../report/index.js';
import { prepareRepo } from '../git/index.js';
import { runFix } from '../tirion/index.js';
import { verify } from '../verify/index.js';
import { classify } from '../classify/index.js';
import { writeReportText } from './reporting.mjs';

import { AgentWorkflowRunner, OmegaRuntime, ProviderRegistry, EchoModelProvider, WorkflowNodeTimeoutError } from '@future-agi/omega-core';

import { createCheckpointSaver, loadCheckpoint } from './saver.mjs';
import { loadOrBuildQueue } from './queue.mjs';

import { buildNightShiftWorkflow } from './workflow.mjs';
import { createToolRegistry } from './tooling.mjs';

function createRequireForCjs() {
  // placeholder
}

export const STEP_LIMIT = 64;

export async function runNightShift({ demo = false, injected }) {
  const targetDir = process.env.NIGHTSHIFT_TARGET_DIR || process.cwd();
  const runsDir = runsDirOf({ targetDir, demo });
  await fs.mkdir(runsDir, { recursive: true });

  const dateIso = nowIsoDate();
  const runJsonlPath = path.join(runsDir, `run-${dateIso}.jsonl`);

  const log = async (lineObj) => {
    const line = formatRunJsonlLine('event', lineObj);
    await appendLine(runJsonlPath, line);
  };

  const cleanupStaleTmp = async () => {
    const candidates = [
      { dir: runsDir, globSuffix: '.tmp' },
      { dir: path.join(runsDir, 'jobs'), globSuffix: '.tmp' },
    ];
    for (const c of candidates) {
      try {
        const entries = await fs.readdir(c.dir);
        await Promise.all(
          entries
            .filter((e) => e.endsWith(c.globSuffix))
            .map((e) => fs.unlink(path.join(c.dir, e)).catch(() => null)),
        );
      } catch {
        // ignore missing dirs
      }
    }
  };

  await cleanupStaleTmp();

  try { 

  const maxJobs = readEnvInt('NIGHTSHIFT_MAX_JOBS', DEFAULT_MAX_JOBS);
  const windowHours = readEnvFloat('NIGHTSHIFT_WINDOW_HOURS', DEFAULT_WINDOW_HOURS);
  const intervalOverrideMs = process.env.NIGHTSHIFT_INTERVAL_MS ? Number(process.env.NIGHTSHIFT_INTERVAL_MS) : undefined;

  if (!(await fileExists(path.join(runsDir, 'queue.json')))) {
    await log({ kind: 'start_queue', demo });
  }

  // queue builder
  const sonarCfg = demo ? { url: 'http://demo', token: 'demo', org: 'demo', project: 'demo' } : configFromEnv();
  const listIssuesFn = buildRealModeListIssuesFn({ demo, sonarCfg, listIssues });

  const classifyFn = (findings) => classify(findings);
  const scoutFn = (opts) => scout(opts);

  const queueBuild = await loadOrBuildQueue({
      targetDir,
      runsDir,
      baseBranch: process.env.NIGHTSHIFT_BASE_BRANCH || 'main',
      nightshiftMaxJobs: maxJobs,
      stepLimit: STEP_LIMIT,
      sonarCfg,
      listIssues: listIssuesFn,
      scan: undefined,
      scoutFn,
      classifyFn,
      demo,
    });

  let jobs = queueBuild.queue;

  // Safety net: if queue.json contains Sonar-prefixed file paths, clean and force rebuild.
  const sonarProject = sonarCfg?.project;
  const prefix = sonarProject ? `${sonarProject}:` : null;
  const hasPrefixedFile =
    prefix && Array.isArray(jobs)
      ? jobs.some((j) => j && typeof j.file === 'string' && j.file.startsWith(prefix))
      : false;

  if (hasPrefixedFile) {
    await log({
      kind: 'queue_rebuild_warning',
      message: `Rebuilding queue.json because some job.file still contains "${prefix}" prefix`,
      sonarProject,
    });

    const rebuilt = await loadOrBuildQueue({
      targetDir,
      runsDir,
      baseBranch: process.env.NIGHTSHIFT_BASE_BRANCH || 'main',
      nightshiftMaxJobs: maxJobs,
      stepLimit: STEP_LIMIT,
      sonarCfg,
      listIssues: listIssuesFn,
      scan: undefined,
      scoutFn,
      classifyFn,
      demo,
      forceRebuild: true,
    });

    jobs = rebuilt.queue;
    queueBuild.warning = rebuilt.warning;
  }

  // warn if reduced
  if (queueBuild.warning) {
    const { droppedJobs } = queueBuild.warning;
    await log({ kind: 'queue_reduced_warning', droppedJobs });
    await appendLine(`${runsDir}/warning.log`, formatWarningLine({ dateIso, droppedJobs, queueCap: queueBuild.warning.queueCap }));
  }

  const checkpoint = await loadCheckpoint(runsDir);
  const onEvent = createCheckpointSaver({ runsDir });

  // pace intervals based on queue size
  let intervalMs = computeIntervalMs({ windowHours, intervalOverrideMs, jobsCount: jobs.length });
  if (demo) intervalMs = 1; // demo: start immediately so SIGKILL hits a running tool step
  const paceConfig = {
    intervalMsFor: () => intervalMs,
    timeoutMsFor: () => {
      const interval = intervalMs;
      return interval + 10 * 60 * 1000;
    },
  };

  const jobsById = (id) => jobs.find((j) => j.id === id);

  const jobStateDir = path.join(runsDir, 'jobs');
  await fs.mkdir(jobStateDir, { recursive: true });

  const jobStatePath = (id) => path.join(jobStateDir, `${id}.json`);
  const readJobState = async (id) => {
    try {
      const txt = await fs.readFile(jobStatePath(id), 'utf8');
      return JSON.parse(txt);
    } catch {
      return null;
    }
  };
  // Atomic job-state writes (tmp + rename retry).
  const { writeJsonAtomic } = await import('./constants.mjs');
  const writeJobStateAtomic = (id, obj) => writeJsonAtomic(jobStatePath(id), obj);

  const injectedRunFix = injected?.runFix;
  const injectedVerify = injected?.verify;

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const fsSync = await import('node:fs');
  const pathSync = await import('node:path');

  async function demoRunFix({ jobId }) {
    const state = (await readJobState(jobId)) || { id: jobId, fixRunCount: 0, verifyRunCount: 0, status: 'pending' };
    if (['fixed', 'verified', 'skipped', 'flagged', 'autofixed'].includes(state.status)) return { status: state.status };

    // If we were killed mid-fix, resume by running fix again and finalizing.
    const next = {
      ...state,
      fixRunCount: (state.fixRunCount || 0) + 1,
      status: 'fixing',
      fixStartedAt: new Date().toISOString(),
    };
    await writeJobStateAtomic(jobId, next);

    const workMs = 1000; // demo: long enough that SIGKILL will land mid-fix, ~1s per job
    await sleep(workMs);

    const final = { ...next, status: 'fixed', fixedAt: new Date().toISOString() };
    await writeJobStateAtomic(jobId, final);
    return { status: 'fixed' };
  }

  async function demoVerify({ jobId }) {
    const state = (await readJobState(jobId)) || { id: jobId, fixRunCount: 0, verifyRunCount: 0, status: 'pending' };

    // If we already have a saved final decision, return it without re-running.
    if (['verified', 'skipped', 'flagged'].includes(state.status)) {
      return { passed: state.passed ?? true };
    }

    // If verify was killed mid-run, resume by running verify again and finalizing.
    if (state.status === 'verifying') {
      const started = {
        ...state,
        verifyRunCount: (state.verifyRunCount || 0) + 1,
        status: 'verifying',
        verifyStartedAt: new Date().toISOString(),
      };
      await writeJobStateAtomic(jobId, started);

      const workMs = process.env.NIGHTSHIFT_DEMO_VERIFY_MS ? Number(process.env.NIGHTSHIFT_DEMO_VERIFY_MS) : 10;
      await sleep(workMs);

      const final = { ...started, status: 'verified', verifiedAt: new Date().toISOString(), passed: true };
      await writeJobStateAtomic(jobId, final);
      return { passed: true, gate: 'OK' };
    }

    if (state.status !== 'fixed') {
      // In case verify runs first (shouldn't), treat as failure.
      const final = { ...state, status: 'failed', reason: 'fix_missing' };
      await writeJobStateAtomic(jobId, final);
      return { passed: false };
    }

    const started = {
      ...state,
      verifyRunCount: (state.verifyRunCount || 0) + 1,
      status: 'verifying',
      verifyStartedAt: new Date().toISOString(),
    };
    await writeJobStateAtomic(jobId, started);

    const workMs = process.env.NIGHTSHIFT_DEMO_VERIFY_MS ? Number(process.env.NIGHTSHIFT_DEMO_VERIFY_MS) : 10;
    await sleep(workMs);

    const final = { ...started, status: 'verified', verifiedAt: new Date().toISOString(), passed: true };
    await writeJobStateAtomic(jobId, final);
    return { passed: true, gate: 'OK' };
  }

  const runFixImpl = injectedRunFix
    ? async ({ jobId }) => {
        const job = jobsById(jobId);
        const state = await readJobState(jobId);
        if (state && ['fixed', 'verified', 'skipped', 'flagged', 'autofixed'].includes(state.status)) {
          return { status: state.status };
        }
        const previousFixRunCount = state?.fixRunCount || 0;
        // When an injected runFix is supplied (tests), preserve existing behavior and let the injected stub decide
        // whether it needs repo preparation.
        const opts = { ...buildFixOpts(), jobId };
        const res = await injectedRunFix(job, opts);
        const final = {
          ...(state || { id: jobId, fixRunCount: 0, verifyRunCount: 0 }),
          status: res.status,
          fixRunCount: previousFixRunCount + 1,
        };
        await writeJobStateAtomic(jobId, final);
        return res;
      }
    : (demo ? demoRunFix : async ({ jobId }) => {
        const job = jobsById(jobId);
        const state = await readJobState(jobId);

        if (state && ['fixed', 'verified', 'skipped', 'flagged', 'autofixed'].includes(state.status)) {
          return { status: state.status };
        }

        // If we were killed mid-fix (status='fixing'), run fix again.
        const previousFixRunCount = state?.fixRunCount || 0;

        // prepareRepo before runFix unless state says PR already opened (not modeled in this repo)
        await prepareRepo(process.env.NIGHTSHIFT_TARGET_DIR, process.env.NIGHTSHIFT_BASE_BRANCH || 'main', jobId, {});
        const res = await runFix(job, { ...buildFixOpts(), jobId });
        const final = {
          ...(state || { id: jobId, fixRunCount: 0, verifyRunCount: 0 }),
          status: res.status,
          fixRunCount: previousFixRunCount + 1,
        };
        await writeJobStateAtomic(jobId, final);
        return res;
      });

  const verifyImpl = injectedVerify
    ? async ({ jobId }) => {
        const state = await readJobState(jobId);
        if (state && ['verified', 'skipped', 'flagged'].includes(state.status)) {
          return { passed: state.passed ?? true };
        }
        const started = {
          ...(state || { id: jobId, fixRunCount: 0, verifyRunCount: 0 }),
          status: 'verifying',
          verifyStartedAt: new Date().toISOString(),
          verifyRunCount: (state?.verifyRunCount || 0) + 1,
        };
        await writeJobStateAtomic(jobId, started);
        const job = jobsById(jobId);
        const opts = buildVerifyOpts();
        const res = await injectedVerify(job, opts);
        const final = {
          ...started,
          status: res.passed ? 'verified' : 'failed',
          prNumber: res.prNumber || null,
        };
        await writeJobStateAtomic(jobId, final);
        return res;
      }
    : (demo ? demoVerify : async ({ jobId }) => {
    const state = await readJobState(jobId);

    // Return saved final decisions without re-running.
    if (state && ['verified', 'skipped', 'flagged'].includes(state.status)) {
      return { passed: state.passed ?? true };
    }

    // If we were killed mid-verify (status='verifying'), run verify again.
    const started = {
      ...(state || { id: jobId, fixRunCount: 0, verifyRunCount: 0 }),
      status: 'verifying',
      verifyStartedAt: new Date().toISOString(),
      verifyRunCount: (state?.verifyRunCount || 0) + 1,
    };
    await writeJobStateAtomic(jobId, started);

    const res = await verify(jobsById(jobId), buildVerifyOpts());
    const final = {
      ...started,
      status: res.passed ? 'verified' : 'failed',
      prNumber: res.prNumber || null,
    };
    await writeJobStateAtomic(jobId, final);
    return res;
  });

  const buildFixOpts = () => ({
    repoDir: process.env.NIGHTSHIFT_TARGET_DIR,
    baseBranch: process.env.NIGHTSHIFT_BASE_BRANCH || 'main',
    jobId: 'n/a',
    timeoutSec: 300,
    maxRequests: 40,
    resultDir: path.join(runsDir, 'results'),
  });

  const buildVerifyOpts = () => ({
    repoDir: process.env.NIGHTSHIFT_TARGET_DIR,
    owner: process.env.NIGHTSHIFT_OWNER,
    repo: process.env.NIGHTSHIFT_REPO,
    sonarCfg,
    baselineFindings: [],
  });

  // Runtime + provider
  const providers = new ProviderRegistry();
  providers.register(new EchoModelProvider({ model: { name: 'echo' } }));
  const runtime = new OmegaRuntime({
    tools: createToolRegistry({
      runFix: ({ jobId }) => runFixImpl({ jobId }),
      verify: ({ jobId }) => verifyImpl({ jobId }),
      paceTool: async ({ jobId }) => ({ waitedMs: intervalMs, jobId }),
      buildMetaReporterArgs: async ({ jobId }) => ({ jobId }),
    }),
    providers,
  });

  const toolRegistry = runtime.tools;

  // Build workflow definition (omega-core graph)
  const toolStepsTools = toolRegistry;
  const workflow = buildNightShiftWorkflow({
    tools: toolStepsTools,
    jobs,
    runnerCtx: { runsDir, checkpoint },
    onEvent,
    paceConfig
  });

  const runner = new AgentWorkflowRunner({ runtime, agents: [], onEvent });

  if (checkpoint && checkpoint.checkpoint) {
    await log({ kind: 'resumed', workflowRunId: checkpoint.workflowRunId });
    return runner.resume(workflow, { input: checkpoint.checkpoint.state?.input }, { checkpoint: checkpoint.checkpoint });
  }

  await log({ kind: 'run_started' });
  const res = await runner.run(workflow, { input: {} });

  

  function findStack(value) {
    const seen = new Set();
    const walk = (v) => {
      if (v == null) return undefined;
      if (typeof v === 'string') {
        if (FIND_STACK_LINE_RE.test(v) || /\bError:\b/.test(v) || /\bat\s+/.test(v)) return v;
        return undefined;
      }
      if (typeof v !== 'object') return undefined;
      if (seen.has(v)) return undefined;
      seen.add(v);
      if (Object.prototype.hasOwnProperty.call(v, 'stack') && typeof v.stack === 'string') return v.stack;
      for (const k of Object.keys(v)) {
        const r = walk(v[k]);
        if (typeof r === 'string') return r;
      }
      return undefined;
    };
    return walk(value);
  }

  if (res && res.status && res.status !== 'succeeded') {
    const failedStep = Array.isArray(res.steps) ? res.steps.find((s) => s && s.status === 'failed') : undefined;
    const nodeId = failedStep?.nodeId;
    const errorMessage = failedStep?.error ?? (res.output && typeof res.output === 'object' && 'error' in res.output ? res.output.error : res.statusReason);
    const stack = findStack({ res, failedStep });

    const message = redactTokens(errorMessage ?? '');
    const stackText = stack ? redactTokens(stack) : undefined;

    const stderrText = stackText ? `${message}\n${stackText}` : message;

    await log({
      kind: 'run_finished',
      status: res.status,
      ...(nodeId ? { nodeId } : {}),
      ...(message ? { error: message } : {}),
      ...(stackText ? { stack: stackText } : {}),
    });
    process.stderr.write(stderrText ? stderrText + '\n' : '');
  } else {
    await log({ kind: 'run_finished', status: res.status });
  }

  return res;
  } catch (e) {
    try {
      await log({ kind: 'fatal_error', message: e?.message, name: e?.name, stack: e?.stack });
    } catch {
      // best-effort
    }
    console.error(e && e.stack ? e.stack : String(e));
    process.stderr.write(e && e.stack ? e.stack + '\n' : String(e) + '\n');
    throw e;
  }
}

export async function main() {
  const demo = process.env.NIGHTSHIFT_DEMO === '1';
  const res = await runNightShift({ demo });
  if (res && res.status && res.status !== 'succeeded') process.exit(1);
  process.exit(0);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((e) => {
    console.error(e && e.stack ? e.stack : String(e));
    process.exit(1);
  });
}
