import { logger } from './logger.ts';
import { videoCreate, asyncQuery } from './zai.js';

export const DEFAULT_GEMINI_MODEL = 'gemini-flash-lite-latest';
export const GEMINI_TIMEOUT_MS = 150_000;
export const GEMINI_MAX_RETRIES = 2;

let client = null;
let clientPromise = null;

export class AIConfigurationError extends Error {
  constructor(message) {
    super(message);
    this.name = 'AIConfigurationError';
  }
}

function getModel() {
  const model = process.env.GEMINI_MODEL?.trim() || DEFAULT_GEMINI_MODEL;
  if (!/^[A-Za-z0-9._-]{1,100}$/.test(model)) {
    throw new AIConfigurationError('GEMINI_MODEL is invalid');
  }
  return model;
}

async function getClient() {
  if (client) return client;
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) throw new AIConfigurationError('GEMINI_API_KEY is not configured');
  if (!clientPromise) {
    clientPromise = import('@google/genai').then(({ GoogleGenAI }) => {
      client = new GoogleGenAI({ apiKey });
      return client;
    }).catch((error) => {
      clientPromise = null;
      throw error;
    });
  }
  return clientPromise;
}

function logUsage(feature, model, response) {
  const usage = response?.usageMetadata;
  if (!usage) return;
  logger.info('Gemini request completed', {
    feature,
    model,
    requestId: response?.sdkHttpResponse?.headers?.['x-goog-request-id'] || 'gemini',
    inputTokens: usage.promptTokenCount,
    outputTokens: usage.candidatesTokenCount,
    totalTokens: usage.totalTokenCount,
  });
}

function normalizeContents(input) {
  if (typeof input === 'string') return input;
  if (!Array.isArray(input)) return String(input);
  return input
    .filter((turn) => turn && typeof turn.content === 'string')
    .map((turn) => ({
      role: turn.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: turn.content }],
    }));
}

function sleep(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

async function request(feature, { instructions, input, maxOutputTokens, responseSchema, imageDataUrl, prompt }) {
  const model = getModel();
  const ai = await getClient();
  let contents = normalizeContents(input);
  if (imageDataUrl) {
    const match = /^data:(image\/(?:jpeg|png|webp));base64,(.+)$/.exec(imageDataUrl);
    if (!match) throw new Error('Invalid image data URL');
    contents = [{
      role: 'user',
      parts: [
        { text: prompt || '' },
        { inlineData: { mimeType: match[1], data: match[2] } },
      ],
    }];
  }
  const config = {
    systemInstruction: instructions,
    maxOutputTokens,
    temperature: 0,
    store: false,
  };
  if (responseSchema) {
    config.responseMimeType = 'application/json';
    config.responseJsonSchema = responseSchema;
  }

  let lastError = null;
  for (let attempt = 0; attempt <= GEMINI_MAX_RETRIES; attempt++) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), GEMINI_TIMEOUT_MS);
    config.abortSignal = controller.signal;
    try {
      const response = await ai.models.generateContent({ model, contents, config });
      logUsage(feature, model, response);
      return response;
    } catch (error) {
      lastError = error;
      const kind = getAIErrorKind(error);
      if (attempt >= GEMINI_MAX_RETRIES || (kind !== 'rate_limit' && kind !== 'unavailable' && kind !== 'network' && kind !== 'timeout')) {
        throw error;
      }
      await sleep(250 * (2 ** attempt));
    } finally {
      clearTimeout(timeout);
    }
  }
  throw lastError;
}

export async function createStructuredResponse({
  feature,
  instructions,
  input,
  name,
  schema,
  maxOutputTokens = 1200,
}) {
  const response = await request(feature, {
    instructions,
    input,
    maxOutputTokens,
    responseSchema: schema,
  });
  if (!response?.text) throw new Error('Gemini returned no structured output');
  return response.text;
}

export async function createTextResponse({
  feature,
  instructions,
  input,
  maxOutputTokens = 800,
}) {
  const response = await request(feature, {
    instructions,
    input,
    maxOutputTokens,
  });
  return response?.text;
}

export async function createVisionResponse({ instructions, prompt, imageDataUrl }) {
  const response = await request('vision', {
    instructions,
    input: prompt,
    maxOutputTokens: 350,
    prompt,
    imageDataUrl,
  });
  return response?.text;
}

export function createVideoGeneration(prompt, options) {
  return videoCreate(prompt, options);
}

export function queryVideoGeneration(taskId) {
  return asyncQuery(taskId);
}

export function getAIErrorKind(error) {
  if (error instanceof AIConfigurationError) return 'configuration';
  if (error && typeof error === 'object') {
    const status = error.status || error.statusCode || error.code;
    if (status === 401 || status === 403 || status === 'UNAUTHENTICATED' || status === 'PERMISSION_DENIED') return 'credentials';
    if (status === 429 || status === 'RESOURCE_EXHAUSTED') return 'rate_limit';
    if (error.name === 'AbortError' || error.name === 'TimeoutError'
        || error.name === 'APIConnectionTimeoutError' || error.code === 'ETIMEDOUT') return 'timeout';
    if (error.name === 'ApiError' && typeof error.status === 'number' && error.status === 404) return 'unavailable';
    if (error.name === 'FetchError' || error.name === 'APIConnectionError'
        || error.code === 'ECONNRESET' || error.code === 'ENOTFOUND') return 'network';
    if (typeof status === 'number' && status >= 500) return 'unavailable';
  }
  return 'request';
}

export function _setGeminiClientForTests(testClient) {
  client = testClient;
  clientPromise = null;
}

export function _resetGeminiForTests() {
  client = null;
  clientPromise = null;
}
