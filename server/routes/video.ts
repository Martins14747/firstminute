// Video walkthrough endpoints. A catalog clearance record is required before
// a video can be listed, generated, polled, or streamed.

import fs from 'node:fs';
import { sendJSON } from '../lib/http.ts';
import {
  isKnownVideo, isReady, getStatus, startGeneration, listAll, readyCount, filePath, allVideoIds,
} from '../lib/videoStore.js';
import {
  getVideoClearance, isVideoCleared, VIDEO_MEDIA_CATALOG,
} from '../data/media-catalog.ts';
import type { HttpRequest, HttpResponse, RouteParams } from '../types/http.ts';
import type { MediaCatalog } from '../data/media-catalog.ts';

const ID_RE = /^[a-z]+$/;
const ESCALATION = {
  message: 'This video has not been cleared for use. If this may be an emergency, call 112 now or go to the nearest hospital. I am here with you; stay with the person if it is safe.',
  actions: [
    { label: 'Call 112 now', href: 'tel:112' },
    { label: 'Find nearest hospital', screen: 'hospitals' },
  ],
};

function sendVideoJSON(res: HttpResponse, status: number, payload: unknown): void {
  res.setHeader('Cache-Control', 'no-store');
  return sendJSON(res, status, payload);
}

function blockedVideoResponse(res: HttpResponse): void {
  return sendVideoJSON(res, 403, {
    status: 'blocked',
    error: 'video_not_cleared',
    escalation: ESCALATION,
  });
}

function publicClearance(id: string, catalog: MediaCatalog) {
  return getVideoClearance(id, catalog);
}

export function createVideoHandlers({ catalog = VIDEO_MEDIA_CATALOG }: { catalog?: MediaCatalog } = {}) {
  function videoListRoute(_req: HttpRequest, res: HttpResponse): void {
    const videos = listAll(catalog);
    sendVideoJSON(res, 200, {
      videos,
      readyCount: readyCount(catalog),
      total: videos.length,
      blockedCount: allVideoIds().length - videos.length,
      escalation: ESCALATION,
    });
  }

  function videoStatusRoute(_req: HttpRequest, res: HttpResponse, params: RouteParams): void {
    const id = params.id ?? '';
    if (!ID_RE.test(id) || !isKnownVideo(id)) {
      return sendVideoJSON(res, 404, { error: 'unknown emergency id' });
    }
    if (!isVideoCleared(id, catalog)) return blockedVideoResponse(res);
    const status = getStatus(id, catalog);
    if (status.cleared !== true) return blockedVideoResponse(res);
    sendVideoJSON(res, 200, {
      ...status,
      cleared: true,
      clearance: publicClearance(id, catalog),
    });
  }

  async function videoStartRoute(req: HttpRequest, res: HttpResponse, params: RouteParams): Promise<void> {
    const id = params.id ?? '';
    if (!ID_RE.test(id) || !isKnownVideo(id)) {
      return sendVideoJSON(res, 404, { error: 'unknown emergency id' });
    }
    if (!isVideoCleared(id, catalog)) return blockedVideoResponse(res);
    const result = await startGeneration(id, catalog);
    if (result.status === 'blocked') return blockedVideoResponse(res);
    sendVideoJSON(res, 200, {
      ...result,
      cleared: true,
      clearance: publicClearance(id, catalog),
    });
  }

  function videoStreamRoute(req: HttpRequest, res: HttpResponse, params: RouteParams): void {
    const id = params.id ?? '';
    if (!ID_RE.test(id) || !isKnownVideo(id)) {
      return sendVideoJSON(res, 404, { error: 'video not found' });
    }
    if (!isVideoCleared(id, catalog)) return blockedVideoResponse(res);
    if (!isReady(id, catalog)) return blockedVideoResponse(res);

    const fp = filePath(id);
    fs.stat(fp, (err, stat) => {
      if (err) return sendVideoJSON(res, 404, { error: 'video file missing' });
      const range = req.headers && req.headers.range;
      if (typeof range === 'string') {
        const match = /bytes=(\d*)-(\d*)/.exec(range);
        if (match) {
          const start = match[1] ? parseInt(match[1], 10) : 0;
          const end = match[2] ? parseInt(match[2], 10) : stat.size - 1;
          res.writeHead(206, {
            'Content-Range': `bytes ${start}-${end}/${stat.size}`,
            'Accept-Ranges': 'bytes',
            'Content-Length': end - start + 1,
            'Content-Type': 'video/mp4',
            'Cache-Control': 'private, no-store',
            ...(res.corsOrigin ? { 'Access-Control-Allow-Origin': res.corsOrigin, Vary: 'Origin' } : {}),
          });
          fs.createReadStream(fp, { start, end }).pipe(res);
          return;
        }
      }
      res.writeHead(200, {
        'Content-Type': 'video/mp4',
        'Content-Length': stat.size,
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'private, no-store',
        ...(res.corsOrigin ? { 'Access-Control-Allow-Origin': res.corsOrigin, Vary: 'Origin' } : {}),
      });
      fs.createReadStream(fp).pipe(res);
    });
  }

  return { videoListRoute, videoStatusRoute, videoStartRoute, videoStreamRoute };
}

const handlers = createVideoHandlers();
export const videoListRoute = handlers.videoListRoute;
export const videoStatusRoute = handlers.videoStatusRoute;
export const videoStartRoute = handlers.videoStartRoute;
export const videoStreamRoute = handlers.videoStreamRoute;
