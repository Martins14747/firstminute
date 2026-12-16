import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { build } from 'esbuild';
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
  const liveKitUrl = env.LIVEKIT_URL ? new URL(env.LIVEKIT_URL) : null;
  if (liveKitUrl && liveKitUrl.protocol !== 'wss:') {
    throw new Error('LIVEKIT_URL must be a secure wss:// URL');
  }
  const liveKitOrigin = liveKitUrl?.origin || '';
  const liveKitHttpOrigin = liveKitUrl?.origin.replace(/^wss:/, 'https:') || '';
  const liveKitCloudOrigins = liveKitUrl?.hostname.endsWith('.livekit.cloud')
    ? 'https://*.livekit.cloud wss://*.livekit.cloud'
    : '';
  const firstAidUrl = env.FIRSTMINUTE_APP_URL || 'http://localhost:8787/firstminute.html';
  let clientBundle;
  const devHttpsProxyPort = env.NODE_ENV === 'development'
    ? Number(env.DEV_HTTPS_PROXY_PORT || 3443)
    : null;
  if (devHttpsProxyPort !== null
      && (!Number.isInteger(devHttpsProxyPort) || devHttpsProxyPort < 1 || devHttpsProxyPort > 65535)) {
    throw new TypeError('DEV_HTTPS_PROXY_PORT must be a valid port in development mode');
  }
  const server = createServer(async (request, response) => {
    response.setHeader('content-security-policy',
      `default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self' ${apiOrigin} ${liveKitHttpOrigin} ${liveKitOrigin} ${liveKitCloudOrigins}; media-src 'self' blob:; img-src 'self' data:; object-src 'none'; frame-ancestors 'none'; base-uri 'self'`);
    response.setHeader('x-content-type-options', 'nosniff');
    response.setHeader('referrer-policy', 'no-referrer');
    response.setHeader('permissions-policy', 'camera=(self), microphone=(self), geolocation=(self)');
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
        clientBundle ||= build({
          entryPoints: [path.join(ROOT, 'client.js')],
          bundle: true,
          format: 'esm',
          platform: 'browser',
          target: ['es2022'],
          write: false,
        }).then((result) => result.outputFiles[0].text);
        response.end(await clientBundle);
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
      if (request.method === 'GET' && url.pathname === '/dev-ca.cer'
          && env.NODE_ENV === 'development' && env.DEV_CA_CERT_FILE) {
        response.writeHead(200, {
          'content-type': 'application/x-x509-ca-cert',
          'content-disposition': 'attachment; filename="firstminute-mobile-dev.cer"',
        });
        response.end(await readFile(env.DEV_CA_CERT_FILE));
        return;
      }
      if (request.method === 'GET' && url.pathname === '/config.js') {
        response.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8' });
        const clientConfig = JSON.stringify({
          alertApiUrl,
          firstAidUrl,
          devHttpsProxyPort,
        });
        response.end(`const config=${clientConfig};
if (config.devHttpsProxyPort !== null
    && location.protocol === 'https:'
    && location.port === String(config.devHttpsProxyPort)) {
  config.alertApiUrl = location.origin;
  const firstAidUrl = new URL(config.firstAidUrl);
  if (['localhost', '127.0.0.1'].includes(firstAidUrl.hostname)) {
    firstAidUrl.hostname = location.hostname;
    config.firstAidUrl = firstAidUrl.href;
  }
}
window.FIRSTMINUTE_CONFIG = config;`);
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
