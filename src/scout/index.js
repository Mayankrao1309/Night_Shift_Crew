const crypto = require('node:crypto');

function defaultScan(targetDir) {
  const { scanSecrets, scanSqlConcat } = require('../detectors');
  const a = scanSecrets(targetDir);
  const b = scanSqlConcat(targetDir);
  return [...a, ...b];
}

function evidenceFromSonar(issue) {
  const rule = issue && issue.rule ? String(issue.rule) : '';
  const msg = issue && issue.message ? String(issue.message) : '';
  return `${rule}: ${msg}`.trim();
}

function ruleFromSonar(issue) {
  // rule key only (the detector uses rule keys as well)
  return issue && issue.rule ? String(issue.rule) : '';
}

function defaultListIssues() {
  throw new Error('listIssues dependency must be provided');
}

async function scout(opts = {}) {
  const {
    targetDir,
    sonarCfg,
    listIssues = defaultListIssues,
    scan = defaultScan,
  } = opts;

  if (!targetDir) throw new Error('targetDir is required');
  if (!sonarCfg) throw new Error('sonarCfg is required');

  const allDetections = await Promise.resolve(scan(targetDir));

  const issues = await Promise.resolve(listIssues(sonarCfg, {}));
  const sonarFindings = (issues || []).map((it) => {
    const rule = ruleFromSonar(it);
    const severity = it && it.severity ? String(it.severity).toLowerCase() : 'medium';
    const confidence = 0.85;
    return {
      source: 'sonar',
      file: it && it.file ? String(it.file) : '',
      line: typeof it && typeof it.line === 'number' ? it.line : 1,
      rule,
      severity,
      confidence,
      evidence: evidenceFromSonar(it),
    };
  });

  const { mergeFindings } = require('../detectors');
  return mergeFindings([...(allDetections || []), ...sonarFindings]);
}

module.exports = {
  scout,
};
