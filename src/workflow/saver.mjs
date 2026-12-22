import { appendLine, fileExists, readJsonFile, writeJsonAtomic } from './constants.mjs';

export function createCheckpointSaver({ runsDir }) {
  const checkpointPath = `${runsDir}/checkpoint.json`;
  const checkpointsJsonlPath = `${runsDir}/checkpoints.jsonl`;

  return async function onEvent(event) {
    if (!event || event.kind !== 'workflow.checkpointed') return;
    const checkpoint = event.checkpoint;
    const workflowRunId = checkpoint?.workflowRunId ?? event.workflowRunId ?? null;

    const payload = { workflowRunId, checkpoint };
    await writeJsonAtomic(checkpointPath, payload);
    await appendLine(checkpointsJsonlPath, JSON.stringify(event));
  };
}

export async function loadCheckpoint(runsDir) {
  const checkpointPath = `${runsDir}/checkpoint.json`;
  if (!(await fileExists(checkpointPath))) return null;
  const data = await readJsonFile(checkpointPath);
  return data;
}
