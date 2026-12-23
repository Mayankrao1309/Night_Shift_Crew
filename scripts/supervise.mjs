import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { runsDirOf } from '../src/workflow/constants.mjs';

function envForChild() {
  // In tests we override timing + child script.
  return { ...process.env };
}

async function ensureRunsDir(targetDir) {
  const runsDir = runsDirOf({ targetDir, demo: false });
  await fs.mkdir(runsDir, { recursive: true });
  return runsDir;
}

function ts() {
  return new Date().toISOString();
}

async function appendLine(filePath, line) {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.appendFile(filePath, `${line}\n`, 'utf8');
}

async function runChild({ mode, targetDir }) {
  const childOverride = process.env.NIGHTSHIFT_SUPERVISOR_CHILD;
  const waitMsOverride = process.env.NIGHTSHIFT_SUPERVISOR_WAIT_MS;

  const childLogPrefix = `child_mode=${mode}`;
  if (childOverride) {
    // childOverride should be a path to a node script that reads process.argv[2].
    return new Promise((resolve) => {
      const p = spawn(process.execPath, [childOverride, mode], { env: envForChild(), stdio: 'inherit' });
      p.on('exit', (code) => resolve(code ?? 1));
    });
  }

  const realRunner = path.join(process.cwd(), 'src/workflow/real-run.mjs');
  const args = [realRunner, mode];
  return new Promise((resolve) => {
    const p = spawn(process.execPath, args, { env: envForChild(), stdio: 'inherit' });
    p.on('exit', (code) => resolve(code ?? 1));
  });
}

async function main() {
  const targetDir = process.env.NIGHTSHIFT_TARGET_DIR || process.cwd();
  const runsDir = await ensureRunsDir(targetDir);
  const supervisorLog = path.join(runsDir, 'supervisor.log');

  const maxRestarts = Number(process.env.NIGHTSHIFT_SUPERVISOR_MAX_RESTARTS || 20);
  const waitMs = Number(process.env.NIGHTSHIFT_SUPERVISOR_WAIT_MS || 30000);

  let restart = 0;
  let first = true;
  while (true) {
    const mode = first ? 'start' : 'resume';
    first = false;

    const exitCode = await runChild({ mode, targetDir });
    if (exitCode === 0) return;

    if (restart >= maxRestarts) {
      await appendLine(supervisorLog, `[${ts()}] max_restarts_reached exit_code=${exitCode}`);
      process.exit(1);
    }

    restart += 1;
    await appendLine(supervisorLog, `[${ts()}] restart=${restart}/${maxRestarts} next_mode=resume last_exit_code=${exitCode}`);
    await new Promise((r) => setTimeout(r, waitMs));
  }
}

main().catch((e) => {
  const targetDir = process.env.NIGHTSHIFT_TARGET_DIR || process.cwd();
  const runsDir = runsDirOf({ targetDir, demo: false });
  const supervisorLog = path.join(runsDir, 'supervisor.log');
  console.error(e && e.stack ? e.stack : String(e));
  fs.appendFile(supervisorLog, `[${new Date().toISOString()}] supervisor_fatal: ${e && e.stack ? e.stack : String(e)}\n`).catch(() => null);
  process.exit(1);
});
