// routes/health.js — Health check + service stats.
//   GET /api/health               liveness probe
//   GET /api/health/stats         richer: counts, uptime, video cache

import { EMERGENCIES } from '../data/emergencies.js';
import { HOSPITALS } from '../data/hospitals.js';
import { readyCount, allVideoIds } from '../lib/videoStore.js';
import { sendJSON } from '../lib/http.ts';
import type { HttpRequest, HttpResponse } from '../types/http.ts';

const startedAt = Date.now();

export function healthRoute(_req: HttpRequest, res: HttpResponse): void {
  sendJSON(res, 200, {
    status: 'ok',
    service: 'firstminute-backend',
    time: new Date().toISOString(),
  });
}

export function statsRoute(_req: HttpRequest, res: HttpResponse): void {
  sendJSON(res, 200, {
    status: 'ok',
    uptimeSec: Math.round((Date.now() - startedAt) / 1000),
    counts: {
      emergencies: EMERGENCIES.length,
      hospitals: HOSPITALS.length,
      videosCached: readyCount(),
      videosTotal: allVideoIds().length,
    },
    version: '1.0.0',
  });
}
