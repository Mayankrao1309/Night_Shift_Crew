function escapeMdCell(s) {
  return String(s == null ? '' : s).replace(/\|/g, '\\|');
}

function isSuccessStatus(status) {
  return status === 'fixed' || status === 'skipped' || status === 'autofixed';
}

function buildReport(jobs, records = {}, meta = {}) {
  const list = Array.isArray(jobs) ? jobs : [];

  const statusById = (records && records.statusById && typeof records.statusById === 'object')
    ? records.statusById
    : {};

  const failed = [];
  const flaggedHuman = [];
  const fixedWithPr = [];
  const skipped = [];

  for (const job of list) {
    const r = statusById[job.id] || {};
    const status = r.status || (job.decision === 'autofix' ? 'autofixed' : 'flagged');

    if (status === 'failed') failed.push({ job, r });
    if (status === 'flagged') flaggedHuman.push({ job, r });
    if (status === 'fixed') fixedWithPr.push({ job, r });
    if (status === 'skipped') skipped.push({ job, r });
  }

  const totals = {
    found: list.length,
    fixed_with_pr: fixedWithPr.length,
    skipped: skipped.length,
    failed: failed.length,
    flagged_for_human: flaggedHuman.length,
  };

  const rows = list.map((job) => {
    const r = statusById[job.id] || {};
    const status = r.status || (job.decision === 'autofix' ? 'autofixed' : 'flagged');
    const prUrl = r.prUrl || '';
    const gate = r.gate || '';
    const reason = r.reason || job.reason || '';
    return [
      escapeMdCell(job.id),
      escapeMdCell(job.lane),
      escapeMdCell(job.file),
      escapeMdCell(status),
      escapeMdCell(reason),
      escapeMdCell(prUrl),
      escapeMdCell(gate),
    ].join(' | ');
  });

  const whatWentWrong = failed
    .map(({ job, r }) => `- ${job.id} (${job.lane} ${job.rule}) in ${job.file}:${job.line}: ${r.reason || 'failed'}`)
    .join('\n');

  const needsYou = [];
  if (meta && Array.isArray(meta.prsToApprove) && meta.prsToApprove.length > 0) {
    needsYou.push('PRs to approve:');
    for (const pr of meta.prsToApprove) needsYou.push(`- ${pr}`);
  }
  if (flaggedHuman.length > 0) {
    needsYou.push('Flagged findings:');
    for (const { job } of flaggedHuman) {
      needsYou.push(`- ${job.id} (${job.lane} ${job.rule}) ${job.file}:${job.line}`);
    }
  }

  const secretsRotation = list
    .filter((j) => j.lane === 'secrets')
    .map((j) => {
      const envVar = j._envVarName || '';
      return `- ${j.file} | ${j.rule} | ${envVar}`;
    })
    .join('\n');

  const tokensUsed = Array.isArray(records.tokensUsed) ? records.tokensUsed : [];
  const resumesSeen = records.resumesSeen != null ? String(records.resumesSeen) : '0';
  const runDuration = records.runDurationMs != null ? String(records.runDurationMs) : '';

  const prLinkHeader = 'PR link';

  return [
    `# Security report`,
    '',
    `Totals:`,
    `- found: ${totals.found}`,
    `- fixed with a PR: ${totals.fixed_with_pr}`,
    `- skipped: ${totals.skipped}`,
    `- failed: ${totals.failed}`,
    `- flagged for a human: ${totals.flagged_for_human}`,
    '',
    `| id | lane | file | status | reason | ${prLinkHeader} | gate |`,
    `|---|---|---|---|---|---|---|`,
    ...rows.map((r) => `| ${r} |`),
    '',
    `## What went wrong`,
    failed.length > 0 ? whatWentWrong : `- None`,
    '',
    `## Needs you`,
    needsYou.length > 0 ? needsYou.join('\n') : `- None`,
    '',
    `## Needs rotation`,
    secretsRotation ? secretsRotation : `- None`,
    '',
    `Tokens used: ${tokensUsed.join(', ')}`,
    `Resumes seen: ${resumesSeen}`,
    `Run duration (ms): ${runDuration}`,
    '',
  ].join('\n');
}

module.exports = {
  buildReport,
};
