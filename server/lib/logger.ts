// lib/logger.js — Lightweight structured logger.
// Writes to stdout/stderr and optionally to a file. Levels: debug/info/warn/error.

import fs from 'node:fs';

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };
type LogLevel = keyof typeof LEVELS;
type LogMetaValue = string | number | boolean;
type LogMeta = Record<string, unknown> | null | undefined;
const ENV_LEVEL = (process.env.LOG_LEVEL || 'info').toLowerCase() as LogLevel;
const MIN_LEVEL = LEVELS[ENV_LEVEL] ?? LEVELS.info;
const LOG_FILE = process.env.LOG_FILE || null;

let _fileStream: fs.WriteStream | null = null;
if (LOG_FILE) {
  try { _fileStream = fs.createWriteStream(LOG_FILE, { flags: 'a' }); }
  catch { _fileStream = null; }
}

function fmt(obj: unknown): string {
  try { return JSON.stringify(obj); } catch { return String(obj); }
}

const SAFE_META_KEYS = new Set([
  'port', 'pid', 'base', 'method', 'status', 'ms', 'latencyMs',
  'incidents', 'reminders', 'sessions', 'legacyIncidents', 'legacyReminders',
  'reporterFields', 'invalidRecords', 'attempt', 'wait',
  'feature', 'model', 'requestId', 'inputTokens', 'outputTokens', 'totalTokens', 'errorKind',
]);

function safeMeta(meta: LogMeta): Record<string, LogMetaValue> {
  if (!meta || typeof meta !== 'object') return {};
  const safe: Record<string, LogMetaValue> = {};
  for (const [key, value] of Object.entries(meta)) {
    if (SAFE_META_KEYS.has(key)
        && (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'string')) {
      safe[key] = value;
    }
  }
  return safe;
}

function log(level: LogLevel, msg: string, meta?: LogMeta): void {
  if (LEVELS[level] < MIN_LEVEL) return;
  const line = fmt({
    t: new Date().toISOString(),
    level,
    msg,
    ...safeMeta(meta),
  });
  const stream = level === 'error' || level === 'warn' ? process.stderr : process.stdout;
  stream.write(line + '\n');
  if (_fileStream) _fileStream.write(line + '\n');
}

export const logger = {
  debug: (m: string, meta?: LogMeta) => log('debug', m, meta),
  info: (m: string, meta?: LogMeta) => log('info', m, meta),
  warn: (m: string, meta?: LogMeta) => log('warn', m, meta),
  error: (m: string, meta?: LogMeta) => log('error', m, meta),
};

/** Express-like request logging middleware (used by the static + API layers). */
export function requestLog(method: string, pathname: string, status: number, ms: number): void {
  log('info', 'request', { method, status, ms });
}
