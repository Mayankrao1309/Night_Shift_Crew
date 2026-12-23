import { scout } from '../scout/index.js';
import { classify } from '../classify/index.js';

import { buildRealModeListIssuesFn } from './build-real-mode-listIssues.mjs';
import { listIssues } from '../sonar/index.js';

export async function buildJobsForDryRun({ sonarCfg }) {
  const listIssuesFn = buildRealModeListIssuesFn({ demo: false, sonarCfg, listIssues });

  const findings = await scout({
    targetDir: process.env.NIGHTSHIFT_TARGET_DIR,
    sonarCfg,
    listIssues: listIssuesFn,
    scan: undefined,
  });

  const classified = classify(findings);
  return (classified || []).filter((j) => j && j.decision === 'autofix');
}
