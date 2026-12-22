import { runNightShift } from './runner.mjs';

// Usage:
//   node src/workflow/demo-run.mjs
//   node src/workflow/demo-run.mjs resume

const mode = process.argv[2];
const demo = true;

// Resume is handled by the runner itself: it checks for checkpoint.json.
// This wrapper just forces demo mode and provides a stable argv surface for tests.
await runNightShift({ demo, resume: mode === 'resume' }).catch((e) => {
  console.error(e && e.stack ? e.stack : String(e));
  process.exitCode = 1;
});
