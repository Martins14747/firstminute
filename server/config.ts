// config.js — Central configuration. All tunable values in one place.

import path from 'node:path';
import fs from 'node:fs';
import { isIP } from 'node:net';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const DOWNLOAD_DIR = path.resolve(ROOT, '..', 'download');
const EnvironmentSchema = z.object({
  PORT: z.coerce.number().int().min(1).max(65535).default(8787),
  HOST: z.string().min(1).default('0.0.0.0'),
  DB_DIR: z.string().default(path.join(ROOT, 'data')),
  TRUSTED_PROXIES: z.string().default(''),
  FIRSTMINUTE_PUBLIC_ORIGIN: z.string().default(''),
  USER_WEB_URL: z.string().default(process.env.NODE_ENV === 'production'
    ? ''
    : 'http://localhost:3002'),
});
const environment = EnvironmentSchema.safeParse(process.env);
if (!environment.success) {
  const details = environment.error.issues.map(issue => `${issue.path.join('.')}: ${issue.message}`).join('; ');
  throw new Error(`Invalid server environment: ${details}`);
}

const DATA_DIR = path.resolve(environment.data.DB_DIR);
const TRUSTED_PROXIES = environment.data.TRUSTED_PROXIES
  .split(',')
  .map((address) => address.trim())
  .filter(Boolean);

if (TRUSTED_PROXIES.some((address) => isIP(address) === 0)) {
  throw new Error('TRUSTED_PROXIES must contain comma-separated IP addresses');
}

export const includeDraftProtocols = process.env.NODE_ENV !== 'production';

export const config = {
  port: environment.data.PORT,
  host: environment.data.HOST,

  // Directories
  rootDir: ROOT,
  downloadDir: DOWNLOAD_DIR,
  videosDir: path.join(DOWNLOAD_DIR, 'videos'),
  dataDir: DATA_DIR,

  // Limits
  maxJsonBytes: 64 * 1024,
  maxImageBytes: 12 * 1024 * 1024,         // 12 MB image cap
  maxImageRequestBytes: 17 * 1024 * 1024,
  doctorHistoryLimit: 10,                  // keep last N turns of context
  doctorReplyMaxChars: 2200,
  sessionTtlMs: 30 * 24 * 60 * 60 * 1000,
  incidentRetentionMs: 90 * 24 * 60 * 60 * 1000,
  reminderRetentionMs: 30 * 24 * 60 * 60 * 1000,
  publicOrigin: environment.data.FIRSTMINUTE_PUBLIC_ORIGIN,
  userWebUrl: environment.data.USER_WEB_URL,
  trustedProxies: TRUSTED_PROXIES,
  rateLimits: {
    general: { limit: 120, windowMs: 60 * 1000 },
    doctor: { limit: 10, windowMs: 60 * 1000 },
    analyze: { limit: 3, windowMs: 60 * 1000 },
  },

  // Video generation
  video: {
    quality: 'speed',
    duration: 5,
    size: '1280x720',
    withAudio: false,
    pollIntervalMs: 8000,
    pollMaxAttempts: 80,
    retryAttempts: 8,
    retryBackoffMs: 30000,
    rateLimitRetryAttempts: 12,
    markerStaleMin: 10,
  },
};

fs.mkdirSync(config.videosDir, { recursive: true });
fs.mkdirSync(config.dataDir, { recursive: true });
