import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { createVideoHandlers } from '../routes/video.js';
import { filePath } from '../lib/videoStore.js';
import { MediaCatalogSchema } from '../data/media-catalog.ts';

const CPR_FILE_SHA256 = createHash('sha256')
  .update(fs.readFileSync(filePath('cpr')))
  .digest('hex');

const CLEARED_FIXTURE_CATALOG = {
  version: 'test-fixture',
  videos: [
    {
      id: 'cpr',
      status: 'CLEARED',
      reviewer: {
        name: 'Fixture Video Reviewer',
        credentials: 'Test-only',
        review_date: '2026-03-03',
        watched_final_video: true,
      },
      file_sha256: CPR_FILE_SHA256,
      source: {
        title: 'Synthetic test source record',
        url: 'https://example.test/video-source',
      },
      licence: {
        name: 'Test-only licence',
        url: 'https://example.test/video-licence',
      },
    },
  ],
};
const INCOMPLETE_CLEARANCE_CATALOG = {
  version: 'test-fixture',
  videos: [{
    id: 'cpr',
    status: 'CLEARED',
    file_sha256: CPR_FILE_SHA256,
    reviewer: null,
    source: { title: 'Source record', url: 'https://example.test/source' },
    licence: { name: 'Test licence', url: 'https://example.test/licence' },
  }],
};
const HASH_MISMATCH_CATALOG = {
  version: 'test-fixture',
  videos: [{
    ...CLEARED_FIXTURE_CATALOG.videos[0],
    file_sha256: '0'.repeat(64),
  }],
};
const UNWATCHED_CLEARANCE_CATALOG = {
  version: 'test-fixture',
  videos: [{
    ...CLEARED_FIXTURE_CATALOG.videos[0],
    reviewer: {
      ...CLEARED_FIXTURE_CATALOG.videos[0].reviewer,
      watched_final_video: false,
    },
  }],
};

test('media catalog runtime schema rejects malformed hashes and unreviewed cleared records', () => {
  const malformedHashCatalog = {
    ...CLEARED_FIXTURE_CATALOG,
    videos: [{ ...CLEARED_FIXTURE_CATALOG.videos[0], file_sha256: 'not-a-sha256' }],
  };
  assert.throws(() => MediaCatalogSchema.parse(malformedHashCatalog), /file_sha256/);
  assert.throws(() => MediaCatalogSchema.parse(INCOMPLETE_CLEARANCE_CATALOG), /Cleared media requires/);
});

const handlers = createVideoHandlers({ catalog: CLEARED_FIXTURE_CATALOG });
const incompleteHandlers = createVideoHandlers({ catalog: INCOMPLETE_CLEARANCE_CATALOG });
const mismatchedHandlers = createVideoHandlers({ catalog: HASH_MISMATCH_CATALOG });
const unwatchedHandlers = createVideoHandlers({ catalog: UNWATCHED_CLEARANCE_CATALOG });
let server;
let baseUrl;

before(async () => {
  server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const params = { id: url.pathname.split('/').pop().replace(/\.mp4$/, '') };
    const activeHandlers = url.searchParams.get('catalog') === 'incomplete'
      ? incompleteHandlers
      : url.searchParams.get('catalog') === 'mismatch'
        ? mismatchedHandlers
        : url.searchParams.get('catalog') === 'unwatched'
          ? unwatchedHandlers
        : handlers;
    if (url.pathname === '/api/videos') return activeHandlers.videoListRoute(req, res);
    if (url.pathname.startsWith('/api/video-status/')) return activeHandlers.videoStatusRoute(req, res, params);
    if (url.pathname.startsWith('/api/video/')) {
      if (req.method === 'POST') return activeHandlers.videoStartRoute(req, res, params);
      return activeHandlers.videoStatusRoute(req, res, params);
    }
    if (url.pathname.startsWith('/videos/')) return activeHandlers.videoStreamRoute(req, res, params);
    if (url.pathname.startsWith('/download/videos/')) {
      return activeHandlers.videoStreamRoute(req, res, params);
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  if (server) await new Promise(resolve => server.close(resolve));
});

test('cleared video with reviewer and source/licence records is listed, playable, and streamable', async () => {
  const listResponse = await fetch(`${baseUrl}/api/videos`);
  assert.equal(listResponse.status, 200);
  const list = await listResponse.json();
  assert.equal(list.total, 1);
  assert.equal(list.videos[0].id, 'cpr');
  assert.equal(list.videos[0].cleared, true);

  const statusResponse = await fetch(`${baseUrl}/api/video/cpr`);
  assert.equal(statusResponse.status, 200);
  const status = await statusResponse.json();
  assert.equal(status.status, 'ready');
  assert.equal(status.cleared, true);
  assert.equal(status.clearance.reviewer.name, 'Fixture Video Reviewer');
  assert.equal(status.clearance.source.title, 'Synthetic test source record');
  assert.equal(status.clearance.licence.name, 'Test-only licence');
  assert.equal(status.clearance.file_sha256, CPR_FILE_SHA256);

  const streamResponse = await fetch(`${baseUrl}/videos/cpr.mp4`);
  assert.equal(streamResponse.status, 200);
  assert.equal(streamResponse.headers.get('content-type'), 'video/mp4');
  assert.equal(streamResponse.headers.get('cache-control'), 'private, no-store');
  assert.ok((await streamResponse.arrayBuffer()).byteLength > 20000);

  const staticPathResponse = await fetch(`${baseUrl}/download/videos/cpr.mp4`);
  assert.equal(staticPathResponse.status, 200);
  assert.equal(staticPathResponse.headers.get('content-type'), 'video/mp4');
  assert.ok((await staticPathResponse.arrayBuffer()).byteLength > 20000);
});

test('a CLEARED status without reviewer metadata is still hidden and blocked', async () => {
  const listResponse = await fetch(`${baseUrl}/api/videos?catalog=incomplete`);
  assert.equal(listResponse.status, 200);
  const list = await listResponse.json();
  assert.equal(list.total, 0);
  assert.equal(list.videos.length, 0);

  const statusResponse = await fetch(`${baseUrl}/api/video/cpr?catalog=incomplete`);
  assert.equal(statusResponse.status, 403);
  assert.equal((await statusResponse.json()).error, 'video_not_cleared');

  const streamResponse = await fetch(`${baseUrl}/videos/cpr.mp4?catalog=incomplete`);
  assert.equal(streamResponse.status, 403);
});

test('a regenerated file with a different hash is hidden and blocked from every video path', async () => {
  const listResponse = await fetch(`${baseUrl}/api/videos?catalog=mismatch`);
  assert.equal((await listResponse.json()).total, 0);

  const statusResponse = await fetch(`${baseUrl}/api/video/cpr?catalog=mismatch`);
  assert.equal(statusResponse.status, 403);

  const streamResponse = await fetch(`${baseUrl}/videos/cpr.mp4?catalog=mismatch`);
  assert.equal(streamResponse.status, 403);

  const staticPathResponse = await fetch(`${baseUrl}/download/videos/cpr.mp4?catalog=mismatch`);
  assert.equal(staticPathResponse.status, 403);
});

test('a reviewer must confirm watching the exact final video before it is cleared', async () => {
  const listResponse = await fetch(`${baseUrl}/api/videos?catalog=unwatched`);
  assert.equal((await listResponse.json()).total, 0);

  const statusResponse = await fetch(`${baseUrl}/api/video/cpr?catalog=unwatched`);
  assert.equal(statusResponse.status, 403);
});
