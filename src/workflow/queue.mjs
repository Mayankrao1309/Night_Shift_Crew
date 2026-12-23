import { computeQueueJobsCap, formatWarningLine, readEnvFloat, readEnvInt, safeJsonParse } from './constants.mjs';
import { fileExists, readJsonFile, writeJsonAtomic } from './constants.mjs';

export async function loadOrBuildQueue({ targetDir, runsDir, baseBranch, nightshiftMaxJobs, stepLimit, scoutFn, classifyFn, demo, forceRebuild = false }) {
  if (!runsDir) throw new Error('loadOrBuildQueue: missing runsDir');
  const queuePath = `${runsDir}/queue.json`;

  const existing = (await fileExists(queuePath)) ? await readJsonFile(queuePath) : null;
  if (!forceRebuild && existing && Array.isArray(existing.jobs)) return { queue: existing.jobs, runsDir, warning: null, reducedFrom: null };

  let jobsAll = [];
  if (demo) {
    // Dummy jobs (ids stable for determinism)
    jobsAll = Array.from({ length: 5 }, (_, i) => ({
      id: `job-${i + 1}`,
      lane: i % 2 === 0 ? 'security' : 'secrets',
      rule: `rule-${i + 1}`,
      file: `src/file-${i + 1}.js`,
      line: 10 + i,
      severity: 'medium',
      confidence: 0.9,
      sources: [],
      evidence_redacted: `evidence-${i + 1}`,
      decision: 'autofix',
      reason: '',
    }));
  } else {
    const opts = { targetDir, sonarCfg: arguments[0]?.sonarCfg, listIssues: arguments[0]?.listIssues, scan: arguments[0]?.scan };
    const findings = await scoutFn({ ...opts, targetDir });
    const classified = classifyFn(findings);
    jobsAll = (classified || []).filter((j) => j && j.decision === 'autofix');
  }

  const queueCap = computeQueueJobsCap({ maxJobs: nightshiftMaxJobs, stepLimit });
  const reducedJobs = jobsAll.slice(0, queueCap);
  const dropped = jobsAll.length - reducedJobs.length;
  const warning = dropped > 0 ? { droppedJobs: dropped, queueCap } : null;

  await writeJsonAtomic(queuePath, { version: 1, jobs: reducedJobs, createdAt: new Date().toISOString(), dropped });

  return { queue: reducedJobs, runsDir, warning, reducedFrom: jobsAll.length };
}
