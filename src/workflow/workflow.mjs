import {
  computeIntervalMs,
  paceTimeoutMs,
  heartbeatEveryMs,
  appendLine,
  formatRunJsonlLine,
  safeJsonParse,
  writeJsonAtomic
} from './constants.mjs';

import { defineWorkflow, inputStep, outputStep, toolStep } from '@future-agi/omega-core';

export function buildNightShiftWorkflow({ jobs, paceConfig }) {
  const steps = [inputStep()];

  for (const job of jobs) {
    // pace:<id>
    steps.push(
      toolStep(`pace:${job.id}`, 'pace', {
        arguments: { jobId: job.id },
        timeout: { runMs: paceConfig.timeoutMsFor(job.id) },
      }),
    );

    // fixers
    if (job.lane === 'security') {
      steps.push(
        toolStep(`patchsmith:${job.id}`, 'patchsmith', {
          arguments: { jobId: job.id },
        }),
      );
    } else {
      steps.push(
        toolStep(`vaultsmith:${job.id}`, 'vaultsmith', {
          arguments: { jobId: job.id },
        }),
      );
    }

    // verifier
    steps.push(
      toolStep(`verifier:${job.id}`, 'verifier', {
        arguments: { jobId: job.id },
      }),
    );

    // reporter (writes per-job state + returns job record)
    steps.push(
      toolStep(`reporter:${job.id}`, 'reporter', {
        arguments: { jobId: job.id },
      }),
    );
  }

  steps.push(outputStep());

  return defineWorkflow({
    id: 'nightshift-workflow',
    name: 'Night Shift workflow',
    steps,
  }).workflow;
}
