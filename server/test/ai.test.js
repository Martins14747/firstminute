import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  AIConfigurationError,
  createTextResponse,
  createVisionResponse,
  getAIErrorKind,
  _resetGeminiForTests,
  _setGeminiClientForTests,
} from '../lib/ai.js';

test('Gemini service builds text requests with bounded stateless context and extracts output', async () => {
  let captured;
  _setGeminiClientForTests({
    models: {
      async generateContent(request) {
        captured = request;
        return { text: 'A short answer.', usageMetadata: null };
      },
    },
  });
  try {
    assert.equal(await createTextResponse({
      feature: 'general_chat',
      instructions: 'Be concise.',
      input: [{ role: 'user', content: 'Hello' }],
    }), 'A short answer.');
    assert.equal(captured.model, process.env.GEMINI_MODEL?.trim() || 'gemini-flash-lite-latest');
    assert.equal(captured.config.store, false);
    assert.equal(captured.contents[0].role, 'user');
  } finally {
    _resetGeminiForTests();
  }
});

test('Gemini vision service sends a single user-provided data URL image', async () => {
  let captured;
  _setGeminiClientForTests({
    models: {
      async generateContent(request) {
        captured = request;
        return { text: 'Visible details: a small red mark.', usageMetadata: null };
      },
    },
  });
  try {
    const result = await createVisionResponse({
      instructions: 'Describe visible features only.',
      prompt: 'Describe this image.',
      imageDataUrl: 'data:image/png;base64,AAAA',
    });
    assert.equal(result, 'Visible details: a small red mark.');
    assert.equal(captured.contents[0].parts[1].inlineData.mimeType, 'image/png');
    assert.equal(captured.contents[0].parts[1].inlineData.data, 'AAAA');
    assert.equal(captured.contents.length, 1);
  } finally {
    _resetGeminiForTests();
  }
});

test('missing credentials fail explicitly and provider errors map to safe categories', async () => {
  const originalKey = process.env.GEMINI_API_KEY;
  delete process.env.GEMINI_API_KEY;
  _resetGeminiForTests();
  try {
    await assert.rejects(createTextResponse({
      feature: 'general_chat',
      instructions: 'Be concise.',
      input: 'Hello',
    }), AIConfigurationError);
  } finally {
    if (originalKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = originalKey;
  }
  assert.equal(getAIErrorKind({ status: 401 }), 'credentials');
  assert.equal(getAIErrorKind({ status: 429 }), 'rate_limit');
  assert.equal(getAIErrorKind({ name: 'APIConnectionTimeoutError' }), 'timeout');
  assert.equal(getAIErrorKind({ name: 'APIConnectionError' }), 'network');
});

test('provider credential, rate-limit, and network errors remain explicit to callers', async () => {
  for (const error of [{ status: 401 }, { status: 429 }, { name: 'APIConnectionError' }]) {
    _setGeminiClientForTests({
      models: {
        async generateContent() {
          throw error;
        },
      },
    });
    try {
      await assert.rejects(createTextResponse({
        feature: 'general_chat',
        instructions: 'Be concise.',
        input: 'Hello',
      }));
      assert.equal(getAIErrorKind(error), error.status === 401
        ? 'credentials' : error.status === 429 ? 'rate_limit' : 'network');
    } finally {
      _resetGeminiForTests();
    }
  }
});
