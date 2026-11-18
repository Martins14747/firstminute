import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import {
  assertDistinctOrigins, assertHttpsUrl,
} from '@firstminute/shared/server-security';

const ROOT = fileURLToPath(new URL('../public/', import.meta.url));

function assertUserWebProductionConfig(env) {
  if (env.NODE_ENV !== 'production') return;
  const apiUrl = assertHttpsUrl('ALERT_API_URL', env.ALERT_API_URL);
  const userWebUrl = assertHttpsUrl('USER_WEB_PUBLIC_URL', env.USER_WEB_PUBLIC_URL);
  const dashboardUrl = assertHttpsUrl('DASHBOARD_PUBLIC_URL', env.DASHBOARD_PUBLIC_URL);
  assertHttpsUrl('FIRSTMINUTE_APP_URL', env.FIRSTMINUTE_APP_URL);
  assertDistinctOrigins('ALERT_API_URL', apiUrl.href, 'USER_WEB_PUBLIC_URL', userWebUrl.href);
  assertDistinctOrigins('USER_WEB_PUBLIC_URL', userWebUrl.href,
    'DASHBOARD_PUBLIC_URL', dashboardUrl.href);
  assertDistinctOrigins('ALERT_API_URL', apiUrl.href, 'DASHBOARD_PUBLIC_URL', dashboardUrl.href);
}

export function createUserWebServer({ env = process.env } = {}) {
  assertUserWebProductionConfig(env);
  const alertApiUrl = env.ALERT_API_URL || 'http://127.0.0.1:4000';
  const apiOrigin = new URL(alertApiUrl).origin;
  const firstAidUrl = env.FIRSTMINUTE_APP_URL || 'http://localhost:8787/firstminute.html';
  const server = createServer(async (request, response) => {
    response.setHeader('content-security-policy',
      `default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self' ${apiOrigin}; img-src 'self' data:; object-src 'none'; frame-ancestors 'none'; base-uri 'self'`);
    response.setHeader('x-content-type-options', 'nosniff');
    response.setHeader('referrer-policy', 'no-referrer');
    response.setHeader('permissions-policy', 'camera=(), microphone=(), geolocation=(self)');
    response.setHeader('cache-control', 'no-store');
    const url = new URL(request.url, 'http://user-web.local');
    try {
      if (request.method === 'GET' && url.pathname === '/') {
        response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        response.end(await readFile(path.join(ROOT, 'index.html'), 'utf8'));
        return;
      }
      if (request.method === 'GET' && url.pathname === '/client.js') {
        response.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8' });
        response.end(await readFile(path.join(ROOT, 'client.js'), 'utf8'));
        return;
      }
      if (request.method === 'GET' && url.pathname === '/style.css') {
        response.writeHead(200, { 'content-type': 'text/css; charset=utf-8' });
        response.end(await readFile(path.join(ROOT, 'style.css'), 'utf8'));
        return;
      }
      if (request.method === 'GET' && url.pathname === '/health') {
        response.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
        response.end('{"status":"ok"}');
        return;
      }
      if (request.method === 'GET' && url.pathname === '/config.js') {
        response.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8' });
        response.end(`window.FIRSTMINUTE_CONFIG=${JSON.stringify({
          alertApiUrl,
          firstAidUrl,
        })};`);
        return;
      }
      response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
      response.end('Not found');
    } catch {
      response.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' });
      response.end('Service unavailable');
    }
  });
  return server;
}

const thisFile = fileURLToPath(import.meta.url);
if (process.argv[1] && thisFile === path.resolve(process.argv[1])) {
  const server = createUserWebServer();
  server.listen(Number(process.env.PORT || 3002), '0.0.0.0');
}
