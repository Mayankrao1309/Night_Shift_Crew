import { buildReport } from '../report/index.js';
import { writeJsonAtomic, writeTextAtomic } from './constants.mjs';

export async function writeReport({ runsDir, jobs, records, meta }) {
  const reportPath = `${runsDir}/report.md`;
  const report = buildReport(jobs, records, meta);
  await writeJsonAtomic(reportPath, { report, meta, records });
  return { report, reportPath };
}

export async function writeReportText({ runsDir, jobs, records, meta }) {
  const reportPath = `${runsDir}/report.md`;
  const report = buildReport(jobs, records, meta);
  await writeTextAtomic(reportPath, report);
  return { report, reportPath };
}
