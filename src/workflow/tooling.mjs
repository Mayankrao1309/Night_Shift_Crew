import { ToolRegistry } from '@future-agi/omega-core';

export function createToolRegistry({ runFix, verify, scout, classify, prepareRepo, buildMetaReporterArgs, paceTool }) {
  const tools = new ToolRegistry();

  tools.register({
    name: 'patchsmith',
    inputSchema: { type: 'object', properties: { jobId: { type: 'string' } }, required: ['jobId'], additionalProperties: false },
    description: 'Applies fixes for security lane jobs',
    execute: async ({ jobId }) => runFix({ jobId })
  });

  tools.register({
    name: 'vaultsmith',
    description: 'Applies fixes for secrets lane jobs',
    inputSchema: { type: 'object', properties: { jobId: { type: 'string' } }, required: ['jobId'], additionalProperties: false },
    execute: async ({ jobId }) => runFix({ jobId })
  });

  tools.register({
    name: 'verifier',
    inputSchema: { type: 'object', properties: { jobId: { type: 'string' } }, required: ['jobId'], additionalProperties: false },
    description: 'Verifies a fixed job',
    execute: async ({ jobId }) => verify({ jobId })
  });

  tools.register({
    name: 'reporter',
    description: 'Reporter (no-op for demo; per-job state written by runFix/verify wrappers)',
    inputSchema: { type: 'object', properties: { jobId: { type: 'string' } }, required: ['jobId'], additionalProperties: false },
    execute: async ({ jobId }) => buildMetaReporterArgs({ jobId })
  });

  tools.register({
    name: 'pace',
    inputSchema: { type: 'object', properties: { jobId: { type: 'string' } }, required: ['jobId'], additionalProperties: false },
    description: 'Waits between job tool executions',
    execute: async ({ jobId }) => paceTool({ jobId })
  });

  return tools;
}
