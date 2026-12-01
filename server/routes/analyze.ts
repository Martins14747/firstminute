// routes/analyze.js — POST /api/analyze
// Camera-vision medical image observation via the VLM.

import { readJSON, sendJSON } from '../lib/http.ts';
import { createVisionResponse, getAIErrorKind } from '../lib/ai.js';
import { VISION_BASE, DEFAULT_VISION_QUESTION } from '../data/prompts.js';
import { logger } from '../lib/logger.ts';
import { config } from '../config.ts';
import { z } from 'zod';
import type { HttpRequest, HttpResponse } from '../types/http.ts';

const MAX_VISION_DESCRIPTION_CHARS = 1200;
const VISION_TIMEOUT_MS = 180_000;

interface VisionTimeoutError extends Error {
  code: 'VISION_TIMEOUT';
}

const AnalyzeBodySchema = z.object({
  image: z.unknown().optional(),
  question: z.unknown().optional(),
}).strict();

export async function withVisionTimeout<T>(promise: Promise<T>, timeoutMs = VISION_TIMEOUT_MS): Promise<T> {
  let timeout;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timeout = setTimeout(() => {
          const error = new Error('vision request timed out') as VisionTimeoutError;
          error.code = 'VISION_TIMEOUT';
          reject(error);
        }, timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timeout);
  }
}

export function isVisionConfigurationError(error: unknown): boolean {
  return getAIErrorKind(error) === 'configuration';
}

export function normalizeVisionDescription(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const description = value.trim();
  if (!description || description.length > MAX_VISION_DESCRIPTION_CHARS) return null;
  const lines = description.split(/\r?\n/).map((line) => line.trim());
  if (lines.length !== 3) return null;
  const visibleDetails = lines[0]?.match(/^Visible details:\s*(\S.*)$/i)?.[1];
  const limits = lines[1]?.match(/^Cannot tell from this image:\s*(\S.*)$/i)?.[1];
  if (!visibleDetails || !limits || !/^Image quality:\s*(usable|retake)\.?$/i.test(lines[2] || '')) {
    return null;
  }
  if (description.split(/\s+/).length > 80) return null;
  if (/\b(?:diagnos(?:e|is|ed|ing)|infect(?:ion|ed)?|fracture|fractured|broken bone|(?:first|second|third)[- ]degree burn|burn grade|severe|mild|moderate|minor|serious|critical|apply|administer|give|take|inject|swallow|induce vomiting|wash|clean|press|remove|cover|bandage|dress|elevate|treat|use|call|seek|go to|visit)\b/i
    .test(`${visibleDetails} ${limits}`)) return null;
  return `Visible details: ${visibleDetails}\nCannot tell from this image: ${limits}\nImage quality: ${/^Image quality:\s*usable\.?$/i.test(lines[2] || '') ? 'usable' : 'retake'}`;
}

export function isValidImageDataUrl(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  const match = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);
  if (!match) return false;
  const mimeType = match[1];
  const encoded = match[2];
  if (!mimeType || !encoded) return false;
  const bytes = Buffer.from(encoded, 'base64');
  if (!bytes.length || bytes.length > config.maxImageBytes || bytes.toString('base64') !== encoded) {
    return false;
  }
  if (mimeType === 'jpeg') return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  if (mimeType === 'png') return bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  return bytes.toString('ascii', 0, 4) === 'RIFF'
    && bytes.toString('ascii', 8, 12) === 'WEBP';
}

export async function analyzeRoute(req: HttpRequest, res: HttpResponse): Promise<void> {
  const body = await readJSON(req, config.maxImageRequestBytes);
  if (!body.ok) return sendJSON(res, body.status ?? 400, { error: body.error });
  const bodyValidation = AnalyzeBodySchema.safeParse(body.data);
  if (!bodyValidation.success) {
    return sendJSON(res, 400, { error: 'invalid request' });
  }
  const data = bodyValidation.data;

  const image = typeof data.image === 'string' ? data.image : '';
  const question = typeof data.question === 'string' ? data.question.trim() : '';

  if (!isValidImageDataUrl(image)) {
    return sendJSON(res, 400, { error: 'image (data URL) required' });
  }
  if (data.question !== undefined && (typeof data.question !== 'string'
      || data.question.length > MAX_VISION_DESCRIPTION_CHARS)) {
    return sendJSON(res, 400, { error: 'invalid question' });
  }

  try {
    const description = normalizeVisionDescription(
      await withVisionTimeout(createVisionResponse({
        instructions: VISION_BASE,
        prompt: question || DEFAULT_VISION_QUESTION,
        imageDataUrl: image,
      })),
    );
    if (!description) {
      logger.warn('vision analysis returned no usable description');
      return sendJSON(res, 502, {
        error: 'AI vision returned no usable description. Retake a clearer photo or describe the concern yourself.',
      });
    }
    sendJSON(res, 200, { description });
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'VISION_TIMEOUT') {
      logger.warn('vision request timed out');
      return sendJSON(res, 504, {
        error: 'AI vision analysis timed out. Try again with a clearer photo.',
      });
    }
    if (isVisionConfigurationError(error)) {
      logger.warn('vision analysis unavailable: Gemini configuration missing');
      return sendJSON(res, 503, { error: 'AI vision is not configured on this server' });
    }
    const errorKind = getAIErrorKind(error);
    if (errorKind === 'rate_limit') {
      logger.warn('vision provider rate limit reached');
      res.setHeader('Retry-After', '30');
      return sendJSON(res, 503, { error: 'AI vision is busy. Please try again shortly.' });
    }
    if (errorKind === 'timeout') {
      logger.warn('vision provider request timed out');
      return sendJSON(res, 504, { error: 'AI vision analysis timed out. Try again with a clearer photo.' });
    }
    logger.error('vision provider request failed', { errorKind });
    sendJSON(res, errorKind === 'credentials' || errorKind === 'unavailable' || errorKind === 'network' ? 503 : 502, {
      error: 'AI vision is temporarily unavailable',
    });
  }
}
