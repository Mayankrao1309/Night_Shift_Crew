const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { scanSecrets, scanSqlConcat, mergeFindings } = require('../src/detectors');

function mkTmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'tmp-tirion-detectors-'));
}

function writeFile(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, 'utf8');
}

test('scanSecrets finds password-like assignments and redacts evidence', async (t) => {
  const dir = mkTmpDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const secretValue = 'S'.repeat(24);
  const content = `
const user = { };
user.password = '${secretValue}';
`;

  const file = path.join(dir, 'a.js');
  writeFile(file, content);

  const findings = scanSecrets(dir);
  assert.equal(findings.length, 1);
  assert.equal(findings[0].file, 'a.js');
  assert.equal(findings[0].line, 3);
  assert.equal(findings[0].rule.includes('password'), true);
  assert.equal(findings[0].confidence, 0.8);
  assert.ok(findings[0].evidence.includes('S'.slice(0, 2)));
  assert.ok(findings[0].evidence.includes('len=24'));

  // ensure we never return the full secret value
  assert.equal(findings[0].evidence.includes(secretValue), false);
});

test('scanSecrets ignores placeholder/example/changeme values and skips tests/', async (t) => {
  const dir = mkTmpDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const contentMain = `
const t = { token: 'example-token-value-XXXXXXXXXXXXXXXX' };
`;
  writeFile(path.join(dir, 'main.js'), contentMain);

  const contentTests = `
const s = { secretKey: 'P'.repeat(20) };
`;
  writeFile(path.join(dir, 'tests', 'skip.js'), contentTests);

  const findings = scanSecrets(dir);
  assert.equal(findings.length, 0);
});

test('scanSqlConcat finds SQL keywords near concatenation even without query/execute', async (t) => {
  const dir = mkTmpDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const sqlKeyword = 'select';
  const content = `
function run(username) {
  // vulnerable concatenation; no "query" or "execute" token on this line
  return "SELECT * FROM users WHERE username = '" + username + "'";
}
`;
  const file = path.join(dir, 'sql.js');
  writeFile(file, content);

  const findings = scanSqlConcat(dir);
  assert.equal(findings.length, 1);
  assert.equal(findings[0].file, 'sql.js');
  assert.equal(findings[0].line, 4);
  assert.equal(findings[0].source, 'sql_concat');
  assert.equal(findings[0].confidence, 0.7);
});

test('scanSecrets finds three secret assignments with camelCase names', async () => {
  const dir = mkTmpDir();

  const v1 = 'A'.repeat(24);
  const v2 = 'B'.repeat(24);
  const v3 = 'C'.repeat(24);

  const content = `
	// exactly three assignments
	const dbPassword = '${v1}';
	const apiKey = '${v2}';
	const jwtSecret = '${v3}';
	module.exports = { dbPassword, apiKey, jwtSecret };
	`;

  const file = path.join(dir, 'secrets.js');
  writeFile(file, content);

  const findings = scanSecrets(dir);
  assert.equal(findings.length, 3);

  const rules = findings.map((f) => f.rule).sort();
  // Rule names are based on the captured substring (e.g. dbPassword -> Password)
  assert.ok(rules.some((r) => r.includes('secret_assignment:password')));
  assert.ok(rules.some((r) => r.includes('secret_assignment:apikey')));
  assert.ok(rules.some((r) => r.includes('secret_assignment:secret')));

  for (const f of findings) {
    assert.equal(f.file, 'secrets.js');
    assert.ok(f.evidence.includes('...[len=24]'));
    assert.ok(!f.evidence.includes('A'.slice(0, 2)) || f.evidence.includes('...[len=24]'));
  }
});

test('mergeFindings dedupes by file+line, unions sources, and boosts confidence', async () => {
  const file = '/tmp/fake.js';
  const line = 10;

  const list = [
    { source: 'secrets', file, line, rule: 'secret_assignment:password', severity: 'high', confidence: 0.8, evidence: 'AA...[len=20]' },
    { source: 'sql_concat', file, line, rule: 'sql_string_concat_near_select', severity: 'medium', confidence: 0.7, evidence: 'AA...[len=20]' },
  ];

  const merged = mergeFindings(list);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].file, file);
  assert.equal(merged[0].line, line);
  assert.equal(merged[0].source.includes('secrets'), true);
  assert.equal(merged[0].source.includes('sql_concat'), true);
  assert.equal(merged[0].severity, 'high');
  assert.ok(merged[0].confidence > 0.8);
});
