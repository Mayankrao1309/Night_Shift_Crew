export function normalizeSonarIssueFiles({ sonarProject, issues }) {
  const prefix = sonarProject ? `${sonarProject}:` : null;

  return (issues || []).map((it) => {
    const raw = it && typeof it.file !== 'undefined' ? String(it.file) : '';
    let file = raw;

    if (prefix && file.startsWith(prefix)) {
      file = file.slice(prefix.length);
    }

    // Ensure forward slashes even if the input came from Windows-style paths.
    file = file.replace(/\\/g, '/');

    return {
      ...it,
      file,
    };
  });
}

export function createSonarListIssuesWrapper(listIssues, { sonarProject }) {
  if (typeof listIssues !== 'function') {
    throw new Error('listIssues must be a function');
  }

  return async function wrappedListIssues(...args) {
    const issues = await listIssues(...args);
    return normalizeSonarIssueFiles({ sonarProject, issues });
  };
}
