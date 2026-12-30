const crypto = require('node:crypto');

function ruleFamily(rule) {
  const r = String(rule || '');
  if (r.startsWith('secret_assignment:')) return 'secret_assignment';
  if (r.startsWith('sql_string_concat_near_')) return 'sql_string_concat_near';
  const parts = r.split(/[:_]/);
  return parts.slice(0, 2).join('_');
}

function sha256Hex(s) {
  return crypto.createHash('sha256').update(String(s)).digest('hex');
}

function shouldIgnorePath(file) {
  const p = String(file || '').replace(/\\/g, '/');
  if (!p) return true;
  if (p === 'README.md') return true;
  if (p.startsWith('tests/')) return true;
  if (p.startsWith('node_modules/')) return true;
  if (p === '.env.example') return true;
  const lower = p.toLowerCase();
  if (lower === 'package-lock.json' || lower === 'yarn.lock' || lower === 'pnpm-lock.yaml') return true;
  if (lower.endsWith('.lock')) return true;
  return false;
}

function laneForRule(rule) {
  if (!rule) return { lane: 'other', kind: 'other' };
  const r = String(rule);
  if (r.startsWith('secret_assignment:') || r === 'javascript:S2068') return { lane: 'secrets', kind: 'secrets' };
  if (
    r === 'javascript:S1523' ||
    r === 'javascript:S4790' ||
    r === 'javascript:S2245' ||
    r === 'sql_string_concat_near_select'
  ) return { lane: 'security', kind: 'security' };
  return { lane: 'other', kind: 'other' };
}

function envVarNameFromRule(rule) {
  // secret_assignment:password -> PASSWORD
  if (!String(rule || '').startsWith('secret_assignment:')) return null;
  const key = String(rule).slice('secret_assignment:'.length);
  return key ? key.toUpperCase() : null;
}

function classify(findings) {
  const list = Array.isArray(findings) ? findings : [];
  const jobs = [];

  for (const f of list) {
    const file = f && f.file ? String(f.file) : '';
    if (shouldIgnorePath(file)) continue;

    const line = typeof f.line === 'number' ? f.line : 1;
    const rule = f && f.rule ? String(f.rule) : '';

    const fam = ruleFamily(rule);
    const hashInput = `${file}|${line}|${fam}`;
    const id = `${(laneForRule(rule).lane === 'secrets') ? 'sct-' : 'sec-'}${sha256Hex(hashInput).slice(0, 8)}`;

    const { lane } = laneForRule(rule);

    let decision = 'flag';
    let reason = 'needs a human';

    if (lane === 'secrets') {
      decision = (Number(f.confidence) >= 0.8) ? 'autofix' : 'flag';
      reason = decision === 'autofix' ? 'autofix' : 'needs a human';
    } else if (lane === 'security') {
      decision = 'autofix';
      reason = 'autofix';
    } else {
      decision = 'flag';
      reason = 'needs a human';
    }

    jobs.push({
      id,
      lane,
      rule,
      file,
      line,
      severity: f && f.severity ? String(f.severity) : 'medium',
      confidence: typeof f.confidence === 'number' ? f.confidence : 0.5,
      sources: Array.isArray(f && f.source) ? f.source : (f && f.source ? String(f.source).split(',').map((s) => s.trim()).filter(Boolean) : []),
      evidence_redacted: f && f.evidence ? String(f.evidence) : '',
      decision,
      reason,
      _envVarName: envVarNameFromRule(rule),
      _ruleFamily: fam,
    });
  }

  jobs.sort((a, b) => {
    const laneOrder = { security: 0, secrets: 1, other: 2 };
    const dLane = laneOrder[a.lane] - laneOrder[b.lane];
    if (dLane !== 0) return dLane;
    if (a.file !== b.file) return String(a.file).localeCompare(String(b.file));
    return Number(a.line) - Number(b.line);
  });

  return jobs;
}

module.exports = {
  classify,
  ruleFamily,
};
