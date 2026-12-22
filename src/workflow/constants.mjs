export const DEFAULT_MAX_JOBS = 15;
export const DEFAULT_WINDOW_HOURS = 6.5;
export const DEFAULT_INTERVAL_FLOOR_MINUTES = 20;
export const CHECKPOINT_KIND = 'workflow.checkpointed';

export function readEnvInt(name, fallback) {
  const v = process.env[name];
  if (v == null || v === '') return fallback;
  const n = Number(v);
  return Number.isFinite(n) ? Math.trunc(n) : fallback;
}

export function readEnvFloat(name, fallback) {
  const v = process.env[name];
  if (v == null || v === '') return fallback;
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

export function readEnvStr(name, fallback = '') {
  const v = process.env[name];
  if (v == null || v === '') return fallback;
  return String(v);
}

export function nowIsoDate() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function runsDirOf(targetDir) {
  return `${targetDir}${targetDir.endsWith('runs') ? '' : ''}`; // placeholder not used
}

export function ensurePosixPath(p) {
  return String(p || '').replace(/\\/g, '/');
}

export function safeJsonParse(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

export async function writeJsonAtomic(filePath, data) {
  // Use fs/promises + temp + rename in workflow code (no edits to existing repo helpers).
  const fs = await import('node:fs/promises');
  const path = await import('node:path');
  const dir = path.dirname(filePath);
  await fs.mkdir(dir, { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(data, null, 2), 'utf8');
  await fs.rename(tmp, filePath);
}

export async function writeTextAtomic(filePath, text) {
  const fs = await import('node:fs/promises');
  const path = await import('node:path');
  const dir = path.dirname(filePath);
  await fs.mkdir(dir, { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  await fs.writeFile(tmp, text, 'utf8');
  await fs.rename(tmp, filePath);
}

export async function appendLine(filePath, line) {
  const fs = await import('node:fs/promises');
  await fs.mkdir(await (await import('node:path')).dirname(filePath), { recursive: true });
  await fs.appendFile(filePath, `${line}\n`, 'utf8');
}

export async function fileExists(filePath) {
  const fs = await import('node:fs/promises');
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

export async function readJsonFile(filePath) {
  const fs = await import('node:fs/promises');
  const txt = await fs.readFile(filePath, 'utf8');
  return JSON.parse(txt);
}

export function tempName(dir, prefix) {
  return `${dir}/${prefix}.${process.pid}.${Date.now()}.tmp`;
}

export function maxQueueSizeForStepLimit(stepLimit) {
  // Baked from your directive: jobs = min(maxJobs, floor((64 - 3)/3))
  const raw = Math.floor((stepLimit - 3) / 3);
  return raw;
}

export function computeQueueJobsCap({ maxJobs, stepLimit }) {
  return Math.min(maxJobs, maxQueueSizeForStepLimit(stepLimit));
}

export function computeIntervalMs({ windowHours, intervalOverrideMs, jobsCount }) {
  if (typeof intervalOverrideMs === 'number' && Number.isFinite(intervalOverrideMs)) return intervalOverrideMs;
  const windowMs = Math.round(windowHours * 60 * 60 * 1000);
  const perJob = Math.floor(windowMs / Math.max(1, jobsCount));
  return Math.max(DEFAULT_INTERVAL_FLOOR_MINUTES * 60 * 1000, perJob);
}

export function paceTimeoutMs(intervalMs) {
  return intervalMs + 10 * 60 * 1000;
}

export function heartbeatEveryMs() {
  return 5 * 60 * 1000;
}

export function formatWarningLine({ dateIso, droppedJobs, queueCap }) {
  return `[WARN] queue-reduced: dropped_jobs=${droppedJobs}; queue_cap=${queueCap}`;
}

export function formatRunJsonlLine(kind, payload) {
  return JSON.stringify({ kind, at: new Date().toISOString(), ...payload });
}
