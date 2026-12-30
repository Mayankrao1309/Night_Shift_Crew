const { URL } = require('node:url');

function requireEnv(name) {
  const val = process.env[name];
  if (!val) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return val;
}

function configFromEnv() {
  return {
    url: requireEnv('SONAR_URL').replace(/\/{1,}$/, ''),
    token: requireEnv('SONAR_TOKEN'),
    org: requireEnv('SONAR_ORG'),
    project: requireEnv('SONAR_PROJECT'),
  };
}

function toRelativePath(projectRootPath, filePath) {
  if (!filePath || !projectRootPath) return filePath;
  const a = String(filePath).replace(/\\/g, '/');

  // Sonar sometimes prefixes components as "<projectKey>:<path>".
  const prefix = `${projectRootPath}:`;
  if (a.startsWith(prefix)) {
    return a.slice(prefix.length);
  }

  // Also support stripping a path-like project root.
  const b = String(projectRootPath).replace(/\\/g, '/');
  if (a.startsWith(b)) {
    const rel = a.slice(b.length);
    return rel.startsWith('/') ? rel.slice(1) : rel;
  }

  return filePath;
}

async function listIssues(cfg, { pullRequest } = {}) {
  const url = new URL(`${cfg.url}/api/issues/search`);
  url.searchParams.set('organization', cfg.org);
  url.searchParams.set('componentKeys', cfg.project);
  url.searchParams.set('resolved', 'false');
  url.searchParams.set('ps', '500');
  if (pullRequest) url.searchParams.set('pullRequest', pullRequest);

  const res = await globalThis.fetch(url.toString(), {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${cfg.token}`,
    },
  });

  if (!res || !res.ok) {
    let bodySnippet = '';
    try {
      const txt = await res.text();
      bodySnippet = txt ? ` Body: ${txt.slice(0, 200)}` : '';
    } catch {
      // ignore
    }
    const status = res && typeof res.status === 'number' ? res.status : 'unknown';
    throw new Error(`Sonar listIssues failed with status ${status}.${bodySnippet}`);
  }

  let data;
  try {
    data = await res.json();
  } catch (e) {
    throw new Error(`Sonar listIssues returned invalid JSON: ${e && e.message ? e.message : 'unknown error'}`);
  }

  const issues = Array.isArray(data && data.issues) ? data.issues : [];
  return issues.map((it) => {
    const component = it && it.component ? String(it.component) : '';
    const file = toRelativePath(cfg.project, it && it.textRange ? it.textRange.file : it.file);
    return {
      key: it.key,
      rule: it.rule,
      severity: it.severity,
      type: it.type,
      file: file || component || it.file,
      line: it && it.textRange && typeof it.textRange.startLine === 'number' ? it.textRange.startLine : it.line,
      message: it.message,
      status: it.status,
    };
  });
}

async function getGateStatus(cfg, { pullRequest } = {}) {
  const url = new URL(`${cfg.url}/api/qualitygates/project_status`);
  url.searchParams.set('projectKey', cfg.project);
  if (pullRequest) url.searchParams.set('pullRequest', pullRequest);

  const res = await globalThis.fetch(url.toString(), {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${cfg.token}`,
    },
  });

  if (!res || !res.ok) {
    let bodySnippet = '';
    try {
      const txt = await res.text();
      bodySnippet = txt ? ` Body: ${txt.slice(0, 200)}` : '';
    } catch {
      // ignore
    }
    const status = res && typeof res.status === 'number' ? res.status : 'unknown';
    throw new Error(`Sonar getGateStatus failed with status ${status}.${bodySnippet}`);
  }

  let data;
  try {
    data = await res.json();
  } catch (e) {
    throw new Error(`Sonar getGateStatus returned invalid JSON: ${e && e.message ? e.message : 'unknown error'}`);
  }

  const status = data && data.projectStatus ? data.projectStatus.status : undefined;
  const conditions = Array.isArray(data && data.projectStatus ? data.projectStatus.conditions : undefined)
    ? data.projectStatus.conditions
    : [];
  const failedConditions = conditions.filter((c) => c && c.status === 'ERROR').map((c) => c.metricKey);

  return { status, failedConditions };
}

module.exports = {
  configFromEnv,
  listIssues,
  getGateStatus,
};
