import { configFromEnv, listIssues } from '../sonar/index.js';
import { scout } from '../scout/index.js';
import { buildJobsForDryRun } from './dry-run-jobs.mjs';
import { runFix } from '../tirion/index.js';
import { verify } from '../verify/index.js';

import { runNightShift } from './runner.mjs';

function missingVars(names) {
  const missing = names.filter((n) => process.env[n] == null || process.env[n] === '');
  if (missing.length === 0) return null;
  return missing;
}

function printDryRun(jobs) {
  const first = jobs.slice(0, 5);
  console.log(`job_count=${jobs.length}`);
  for (const j of first) {
    console.log(JSON.stringify({ file: j.file, line: j.line, rule: j.rule }));
  }
}


async function main() {
  const cmd = process.argv[2];
  if (!['start', 'resume', 'dry-run'].includes(cmd)) {
    console.error(`Usage: node src/workflow/real-run.mjs <start|resume|dry-run>`);
    process.exit(2);
  }

  const required = [
    'NIGHTSHIFT_BASE_BRANCH',
    'NIGHTSHIFT_OWNER',
    'NIGHTSHIFT_REPO',
    'SONAR_URL',
    'SONAR_ORG',
    'SONAR_PROJECT',
    'SONAR_TOKEN',
    'GITHUB_TOKEN',
  ];
  const miss = missingVars(required);
  if (miss) {
    console.error(`Missing required environment variables: ${miss.join(', ')}`);
    process.exit(1);
  }

  const targetDir = process.env.NIGHTSHIFT_TARGET_DIR || process.cwd();
  process.env.NIGHTSHIFT_TARGET_DIR = targetDir;

  // Build sonar config via the canonical helper.
  const sonarCfg = configFromEnv();

  if (cmd === 'dry-run' || process.env.NIGHTSHIFT_DRY_RUN === '1') {
    const jobs = await buildJobsForDryRun({ sonarCfg });
    printDryRun(jobs);
    process.exit(0);
  }

  const demo = false;
  const resume = cmd === 'resume';

  // Ensure runner picks up real mode from env (it already imports real scout/classify/runFix/verify).
  const injected = {
    runFix,
    verify,
  };

  const res = await runNightShift({ demo, resume, injected });
  if (res && res.status && res.status !== 'succeeded') {
    function redactTokens(text) {
      if (text == null) return text;
      return String(text).replace(/\b(ghp_[A-Za-z0-9_]+|github_pat_[A-Za-z0-9_]+|squ_[A-Za-z0-9_]+|Bearer [A-Za-z0-9_]+)\b/g, '[redacted]');
    }

    const failedStep = Array.isArray(res.steps) ? res.steps.find((s) => s && s.status === 'failed') : undefined;
    const nodeId = failedStep?.nodeId;
    const errorMessage =
      failedStep?.error ??
      (res.output && typeof res.output === 'object' && 'error' in res.output ? res.output.error : res.statusReason);

    const errorText = redactTokens(errorMessage ?? res.statusReason ?? '');

    const pieces = [];
    if (nodeId) pieces.push(`nodeId=${nodeId}`);
    if (errorText) pieces.push(errorText);
    const printed = pieces.length > 0 ? pieces.join(' ') : errorText;

    if (printed) console.error(printed);
    process.exit(1);
  }
  process.exit(0);
}

main().catch((e) => {
  console.error(e && e.stack ? e.stack : String(e));
  process.stderr.write(e && e.stack ? e.stack + '\n' : String(e) + '\n');
  process.exit(1);
});
