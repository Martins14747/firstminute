import { request as httpRequest } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

if (process.env.NODE_ENV !== 'development') {
  throw new Error('The mobile HTTPS proxy is development-only');
}

const pfxPath = process.env.DEV_TLS_PFX_PATH;
const passwordPath = process.env.DEV_TLS_PASSWORD_PATH;
if (!pfxPath || !passwordPath) {
  throw new Error('DEV_TLS_PFX_PATH and DEV_TLS_PASSWORD_PATH are required');
}

function localHttpTarget(name, value, fallback) {
  const target = new URL(value || fallback);
  if (target.protocol !== 'http:' || target.username || target.password) {
    throw new TypeError(`${name} must be a local HTTP URL`);
  }
  return target;
}

const apiTarget = localHttpTarget(
  'DEV_API_PROXY_TARGET',
  process.env.DEV_API_PROXY_TARGET,
  'http://127.0.0.1:4000',
);
const userWebTarget = localHttpTarget(
  'DEV_USER_WEB_PROXY_TARGET',
  process.env.DEV_USER_WEB_PROXY_TARGET,
  'http://127.0.0.1:3002',
);

function forward(request, response) {
  const target = request.url === '/v1' || request.url.startsWith('/v1/')
    ? apiTarget
    : userWebTarget;
  const port = Number(target.port || 80);
  const headers = { ...request.headers, host: target.host };
  if (target === apiTarget) delete headers.origin;
  const upstream = httpRequest({
    hostname: target.hostname,
    port,
    method: request.method,
    path: request.url,
    headers,
  }, (upstreamResponse) => {
    response.writeHead(upstreamResponse.statusCode || 502, upstreamResponse.headers);
    upstreamResponse.pipe(response);
  });

  upstream.on('error', (error) => {
    process.stderr.write(`HTTPS proxy upstream failed: ${error.message}\n`);
    if (!response.headersSent) {
      response.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' });
      response.end('Local development service unavailable');
    } else {
      response.destroy(error);
    }
  });
  request.on('aborted', () => upstream.destroy());
  request.pipe(upstream);
}

const pfx = await readFile(path.resolve(pfxPath));
const passphrase = (await readFile(path.resolve(passwordPath), 'utf8')).trim();
if (!passphrase) throw new Error('Development certificate password file is empty');

const server = createHttpsServer({ pfx, passphrase }, forward);
const port = Number(process.env.DEV_HTTPS_PROXY_PORT || 3443);
server.listen(port, '0.0.0.0', () => {
  process.stdout.write(`Local HTTPS app and API proxy listening on port ${port}\n`);
});
