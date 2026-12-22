import { buildReport } from '../report/index.js';
import { appendLine, writeJsonAtomic } from './constants.mjs';

export async function writeReport({ runsDir, jobs, records, meta }) {
  const reportPath = `${runsDir}/report.md`;
  const report = buildReport(jobs, records, meta);
  await writeJsonAtomic(reportPath, { report, meta, records });
  return { report, reportPath };
}

export async function writeReportText({ runsDir, jobs, records, meta }) {
  const reportPath = `${runsDir}/report.md`;
  const report = buildReport(jobs, records, meta);
  const fs = await import('node:fs/promises');
  await fs.mkdir(`${runsDir}`, { recursive: true });
  const tmp = `${reportPath}.${process.pid}.${Date.now()}.tmp`;
  await fs.writeFile(tmp, report, 'utf8');
  await fs.rename(tmp, reportPath);
  return { report, reportPath };
}
