// routes/static.js — Serves the frontend HTML, README, and other static assets
// from the download directory. Path traversal is blocked.

import path from 'node:path';
import fs from 'node:fs';
import { sendFile, sendJSON } from '../lib/http.ts';
import { config } from '../config.ts';
import { videoStreamRoute } from './video.ts';
import type { HttpRequest, HttpResponse, RouteParams, RouteQuery } from '../types/http.ts';

const DOWNLOAD_DIR = config.downloadDir;

// Map friendly URLs to actual files.
const ROOT_MAP: Record<string, string> = {
  '/': 'firstminute.html',
  '/firstminute': 'firstminute.html',
  '/firstminute.html': 'firstminute.html',
  '/index.html': 'firstminute.html',
};

export function staticRoute(
  req: HttpRequest,
  res: HttpResponse,
  _params: RouteParams,
  _query: RouteQuery,
  pathname: string,
): void {
  if (pathname === '/sos') {
    if (process.env.NODE_ENV === 'production' && !config.userWebUrl) {
      return sendJSON(res, 503, {
        error: 'SOS service unavailable',
        emergency: 'Call 112 for a genuine emergency',
      });
    }
    res.writeHead(302, {
      Location: config.userWebUrl,
      'Cache-Control': 'no-store',
    });
    res.end();
    return;
  }
  const videoPath = /^\/(?:download\/)?videos\/([a-z]+)\.mp4$/i.exec(pathname);
  if (videoPath) {
    const videoId = videoPath[1];
    if (videoId) {
      videoStreamRoute(req, res, { id: videoId.toLowerCase() });
    }
    return;
  }
  const mapped = ROOT_MAP[pathname];
  let filePath;
  if (mapped) {
    filePath = path.join(DOWNLOAD_DIR, mapped);
  } else {
    filePath = path.join(DOWNLOAD_DIR, path.normalize(pathname));
  }
  // Block path traversal: resolved path must stay inside DOWNLOAD_DIR.
  const resolved = path.resolve(filePath);
  const relative = path.relative(DOWNLOAD_DIR, resolved);
  if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    return sendJSON(res, 403, { error: 'forbidden' });
  }
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
    return sendJSON(res, 404, { error: 'not found', path: pathname });
  }
  sendFile(res, resolved, req);
}
