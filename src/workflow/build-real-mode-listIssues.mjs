import { createSonarListIssuesWrapper } from './sonar-issue-file-wrapper.mjs';

// Single place that builds the real-mode listIssues function passed into scout.
export function buildRealModeListIssuesFn({ demo, sonarCfg, listIssues }) {
  if (demo) return async () => [];
  const sonarProject = process.env.SONAR_PROJECT || sonarCfg.project;
  return createSonarListIssuesWrapper(listIssues, { sonarProject });
}
