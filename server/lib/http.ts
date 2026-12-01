// lib/http.js — HTTP helpers shared by all route modules.

import fs from 'node:fs';
import path from 'node:path';
import { gzip } from 'node:zlib';
import type { IncomingMessage } from 'node:http';
import type { HttpResponse } from '../types/http.ts';

interface BodyReadError extends Error {
  code?: string;
}

export type JsonReadResult =
  | { ok: true; data: unknown }
  | { ok: false; error: string; status?: number };

/** Read the request body as a Buffer, with a size limit. Rejects if too large. */
export function readBody(req: IncomingMessage, limit = 15 * 1024 * 1024): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    let tooLarge = false;
    req.on('data', (c: Buffer) => {
      if (tooLarge) return;
      size += c.length;
      if (size > limit) {
        tooLarge = true;
        chunks.length = 0;
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (tooLarge) {
        const error: BodyReadError = new Error('body too large');
        error.code = 'BODY_TOO_LARGE';
        reject(error);
      } else {
        resolve(Buffer.concat(chunks));
      }
    });
    req.on('error', reject);
  });
}

/** Parse a JSON request body. Returns {ok, data, error}. */
export async function readJSON(req: IncomingMessage, limit?: number): Promise<JsonReadResult> {
  if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')) {
    return { ok: false, error: 'application/json required', status: 415 };
  }
  try {
    const buf = await readBody(req, limit);
    if (!buf.length) return { ok: false, error: 'empty body' };
    return { ok: true, data: JSON.parse(buf.toString()) };
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'BODY_TOO_LARGE') {
      return { ok: false, error: 'body too large', status: 413 };
    }
    return { ok: false, error: 'invalid JSON', status: 400 };
  }
}

/** Send a JSON response with same-origin CORS headers when an Origin was checked. */
export function sendJSON(res: HttpResponse, status: number, obj: unknown): void {
  const body = JSON.stringify(obj);
  const headers: Record<string, string | number> = {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body),
  };
  if (res.corsOrigin) {
    headers['Access-Control-Allow-Origin'] = res.corsOrigin;
    headers['Access-Control-Allow-Methods'] = 'GET, POST, PUT, DELETE, OPTIONS';
    headers['Access-Control-Allow-Headers'] = 'Content-Type, Range';
    headers.Vary = 'Origin';
  }
  res.writeHead(status, headers);
  res.end(body);
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.gif': 'image/gif', '.webp': 'image/webp', '.bmp': 'image/bmp',
  '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
  '.md': 'text/markdown; charset=utf-8',
  '.mp4': 'video/mp4', '.webm': 'video/webm',
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf',
};

/** Send a static file from disk with correct content type. */
export function sendFile(res: HttpResponse, filePath: string, req?: IncomingMessage): void {
  fs.readFile(filePath, (err, data) => {
    if (err) { sendJSON(res, 404, { error: 'not found' }); return; }
    const ext = path.extname(filePath).toLowerCase();
    const headers: Record<string, string> = {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      Vary: 'Accept-Encoding',
    };
    if (ext === '.html' && res.cspNonce) headers['Cache-Control'] = 'no-store';
    let responseData = data;
    if (ext === '.html' && res.cspNonce) {
      responseData = Buffer.from(data.toString('utf8').replace(/<script(\s|>)/gi, (match, suffix) => (
        `<script nonce="${res.cspNonce}"${suffix}`
      )));
    }
    const acceptsGzip = (req?.headers['accept-encoding'] || '')
      .split(',')
      .some((encoding) => {
        const [name, ...parameters] = encoding.trim().toLowerCase().split(';');
        const quality = parameters.find((parameter) => parameter.trim().startsWith('q='));
        return name === 'gzip' && (!quality || Number(quality.trim().slice(2)) > 0);
      });
    const supportsCompression = ['.html', '.js', '.css', '.json', '.md', '.svg'].includes(ext);
    if (acceptsGzip && supportsCompression && responseData.length >= 1024) {
      gzip(responseData, (compressionError, compressedData) => {
        if (compressionError) {
          sendJSON(res, 500, { error: 'static file compression failed' });
          return;
        }
        headers['Content-Encoding'] = 'gzip';
        res.writeHead(200, headers);
        res.end(compressedData);
      });
      return;
    }
    res.writeHead(200, headers);
    res.end(responseData);
  });
}

/** Extract a numeric ID from a path like /api/incidents/:id — returns null if invalid. */
export function pathId(pathname: string, prefix: string): string | null {
  if (!pathname.startsWith(prefix)) return null;
  const tail = pathname.slice(prefix.length);
  // Allow only safe characters in ids
  if (!/^[A-Za-z0-9_-]+$/.test(tail)) return null;
  return tail;
}

/** Haversine distance in km between two lat/lng points. */
export function haversine(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6371;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/** Sleep helper. */
export const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
