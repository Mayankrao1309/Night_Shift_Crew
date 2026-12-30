const fs = require('node:fs');
const path = require('node:path');

function isSkippableDir(dirName) {
  return (
    dirName === 'node_modules' ||
    dirName === '.git' ||
    dirName === 'tests'
  );
}

function isLockFile(fileName) {
  const lower = fileName.toLowerCase();
  return (
    lower === 'package-lock.json' ||
    lower === 'yarn.lock' ||
    lower === 'pnpm-lock.yaml' ||
    lower.endsWith('.lock')
  );
}

function isEnvExample(fileName) {
  return fileName === '.env.example';
}

function redactEvidence(value) {
  const str = String(value);
  const first2 = str.slice(0, 2);
  return `${first2}...[len=${str.length}]`;
}

function toRelativePath(file, rootDir) {
  if (!file || !rootDir) return file;
  const a = String(file).replace(/\\/g, '/');
  const b = String(rootDir).replace(/\\/g, '/').replace(/\/+$/, '');
  if (a.startsWith(b)) {
    const rel = a.slice(b.length);
    return rel.startsWith('/') ? rel.slice(1) : rel;
  }
  return a;
}

function walkDir(root, onFile) {
  const stack = [root];
  while (stack.length) {
    const dir = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const ent of entries) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        if (isSkippableDir(ent.name)) continue;
        stack.push(full);
        continue;
      }

      if (!ent.isFile()) continue;

      if (isLockFile(ent.name)) continue;
      if (isEnvExample(ent.name)) continue;

      onFile(full);
    }
  }
}

function scanSecrets(dir) {
  const findings = [];
  // Match secret-like substrings inside identifiers (e.g. dbPassword, apiKey, jwtSecret)
  // rather than requiring a word boundary before the keyword.
  const secretNameRe = /(password\w*|passwd\w*|secret\w*|token\w*|apikey\w*|api_key\w*|key\w*)/i;

  // name : 'value'  or name = "value"  or name: `value`
  const assignRe =
    /(?:\.{0,1}\s*)?(password\w*|passwd\w*|secret\w*|token\w*|apikey\w*|api_key\w*|key\w*)\s*[:=]\s*(['"`])([^'"`\r\n]{16,})\2/i;

  const ignoreValueRe = /(example|placeholder|changeme)/i;

  walkDir(dir, (filePath) => {
    let content;
    try {
      content = fs.readFileSync(filePath, 'utf8');
    } catch {
      return;
    }

    // line-based so we can return line numbers
    const lines = content.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (!secretNameRe.test(line)) continue;

      const m = line.match(assignRe);
      if (!m) continue;

      const [, name, quote, value] = m;
      if (ignoreValueRe.test(value)) continue;

      findings.push({
        source: 'secrets',
        file: toRelativePath(filePath, dir),
        line: i + 1,
        rule: `secret_assignment:${name.toLowerCase()}`,
        severity: 'high',
        confidence: 0.8,
        evidence: redactEvidence(value),
      });
    }
  });

  return findings;
}

function scanSqlConcat(dir) {
  const findings = [];

  const sqlKeywordRe = /(select|insert|update|delete)\b/i;

  walkDir(dir, (filePath) => {
    let content;
    try {
      content = fs.readFileSync(filePath, 'utf8');
    } catch {
      return;
    }

    const lines = content.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (!sqlKeywordRe.test(line)) continue;

      // Joined with + or ${} template (e.g. "SELECT ... '" + username + "'")
      const hasJoin = line.includes('+') || line.includes('${') || line.includes('`');
      if (!hasJoin) continue;

      // Evidence: redact the full line, but do it deterministically based on captured length.
      // Try to find the portion that contains the SQL keyword.
      const sqlMatch = line.match(sqlKeywordRe);
      const sqlWord = sqlMatch ? sqlMatch[0] : 'sql';

      // Evidence should not include secret/full SQL. Use first 2 chars of the matched token and its length.
      findings.push({
        source: 'sql_concat',
        file: toRelativePath(filePath, dir),
        line: i + 1,
        rule: `sql_string_concat_near_${sqlWord.toLowerCase()}`,
        severity: 'medium',
        confidence: 0.7,
        evidence: redactEvidence(sqlWord),
      });
    }
  });

  return findings;
}

function mergeFindings(list) {
  /** @type {Map<string, any>} */
  const byKey = new Map();

  for (const f of list) {
    const key = `${f.file}::${f.line}`;
    const existing = byKey.get(key);

    if (!existing) {
      byKey.set(key, {
        source: new Set([f.source]),
        file: f.file,
        line: f.line,
        rule: new Set([f.rule]),
        severity: f.severity,
        confidence: f.confidence,
        evidence: f.evidence,
      });
      continue;
    }

    existing.source.add(f.source);
    existing.rule.add(f.rule);

    // Raise confidence when more than one source agrees.
    // Simple monotonic boost, capped at 1.0.
    const n = existing.source.size;
    const maxBase = Math.max(existing.confidence, f.confidence);
    existing.confidence = Math.min(1.0, maxBase + 0.1 * (n - 1));

    // Severity: keep the more severe of the two.
    const order = { low: 0, medium: 1, high: 2 };
    if (order[f.severity] > order[existing.severity]) existing.severity = f.severity;

    // Keep evidence from the first finding (already redacted).
  }

  const out = [];
  for (const v of byKey.values()) {
    out.push({
      source: [...v.source].sort((a, b) => String(a).localeCompare(String(b))).join(','),
      file: v.file,
      line: v.line,
      rule: [...v.rule].sort((a, b) => String(a).localeCompare(String(b))).join(','),
      severity: v.severity,
      confidence: v.confidence,
      evidence: v.evidence,
    });
  }
  return out;
}

module.exports = {
  scanSecrets,
  scanSqlConcat,
  mergeFindings,
  toRelativePath,
};
