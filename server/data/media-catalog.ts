import { VIDEO_IDS } from './video-prompts.js';
import { z } from 'zod';
import type { MediaCatalogRecord } from '../types/domain.ts';

const HttpsUrlSchema = z.string().url().refine((value) => new URL(value).protocol === 'https:');
const ReviewDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((value) => {
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
});

export const MediaCatalogRecordSchema = z.object({
  id: z.string().min(1),
  status: z.enum(['CLEARED', 'NOT_CLEARED']),
  file_sha256: z.string().regex(/^[a-f0-9]{64}$/i).nullable(),
  reviewer: z.object({
    name: z.string().min(1),
    credentials: z.string().min(1),
    review_date: ReviewDateSchema,
    watched_final_video: z.literal(true),
  }).nullable(),
  source: z.object({ title: z.string().min(1), url: HttpsUrlSchema }).nullable(),
  licence: z.object({ name: z.string().min(1), url: HttpsUrlSchema }).nullable(),
}).superRefine((record, context) => {
  if (record.status === 'CLEARED'
      && (!record.file_sha256 || !record.reviewer || !record.source || !record.licence)) {
    context.addIssue({ code: 'custom', message: 'Cleared media requires a valid hash, reviewer, source, and licence' });
  }
});

export const MediaCatalogSchema = z.object({
  version: z.string().min(1),
  videos: z.array(MediaCatalogRecordSchema),
}).superRefine((catalog, context) => {
  const ids = new Set();
  catalog.videos.forEach((video, index) => {
    if (ids.has(video.id)) {
      context.addIssue({ code: 'custom', message: 'Duplicate video id', path: ['videos', index, 'id'] });
    }
    ids.add(video.id);
  });
});

export const VIDEO_MEDIA_CATALOG = MediaCatalogSchema.parse(Object.freeze({
  version: '1.0.0',
  videos: Object.freeze(VIDEO_IDS.map(id => Object.freeze({
    id,
    status: 'NOT_CLEARED',
    file_sha256: null,
    reviewer: null,
    source: null,
    licence: null,
  }))),
}));

export type MediaCatalog = z.infer<typeof MediaCatalogSchema>;

export function getVideoMediaRecord(
  id: string,
  catalog: MediaCatalog = VIDEO_MEDIA_CATALOG,
): MediaCatalogRecord | null {
  const record = catalog.videos.find(video => video.id === id);
  if (!record) return null;
  const validation = MediaCatalogRecordSchema.safeParse(record);
  return validation.success ? validation.data : null;
}

export function getVideoClearance(id: string, catalog: MediaCatalog = VIDEO_MEDIA_CATALOG) {
  const record = getVideoMediaRecord(id, catalog);
  if (!record || record.status !== 'CLEARED' || !record.reviewer || !record.file_sha256
      || !record.source || !record.licence) return null;
  return {
    reviewer: record.reviewer,
    file_sha256: record.file_sha256?.toLowerCase() ?? null,
    source: record.source,
    licence: record.licence,
  };
}

export function isVideoCleared(id: string, catalog: MediaCatalog = VIDEO_MEDIA_CATALOG): boolean {
  return getVideoClearance(id, catalog) !== null;
}
