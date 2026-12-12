import test from 'node:test';
import assert from 'node:assert/strict';
import { buildCloudHeaders, mapRawCloudModel } from './cloudClient';
import { resolveEffectiveProvider } from './modelRouting';
import { isReasoningModelName, isVisionModelName } from './ollamaClient';

test('resolveEffectiveProvider keeps cloud disabled by default unless cloudProvidersEnabled is true', () => {
  assert.equal(resolveEffectiveProvider({ provider: 'cloud' }), 'ollama');
  assert.equal(
    resolveEffectiveProvider({ provider: 'cloud', cloudProvidersEnabled: false }),
    'ollama'
  );
  assert.equal(
    resolveEffectiveProvider({ provider: 'cloud', cloudProvidersEnabled: true }),
    'cloud'
  );
  assert.equal(resolveEffectiveProvider({ provider: 'openai' }), 'openai');
  assert.equal(resolveEffectiveProvider({}), 'ollama');
});

test('mapRawCloudModel maps curated and discovered cloud models with vision, reasoning, and embedding flags', () => {
  const gemini = mapRawCloudModel(
    {
      id: 'gemini-4-hydrogen',
      parameterSize: 'Cloud · 1M ctx',
      family: 'gemini',
      isVision: true,
      isReasoning: true,
      contextLength: 1_048_576,
    },
    'gemini'
  );
  assert.equal(gemini.name, 'gemini-4-hydrogen');
  assert.equal(gemini.provider, 'cloud');
  assert.equal(gemini.isVision, true);
  assert.equal(gemini.isReasoning, true);
  assert.equal(gemini.supportsThinking, true);
  assert.equal(gemini.isEmbedding, false);

  const openaiRaw = mapRawCloudModel({ id: 'gpt-4.1', owned_by: 'openai' }, 'openai');
  assert.equal(openaiRaw.isVision, true);
  assert.equal(openaiRaw.isEmbedding, false);

  const embedRaw = mapRawCloudModel({ id: 'text-embedding-3-small', owned_by: 'openai' }, 'openai');
  assert.equal(embedRaw.isEmbedding, true);
});

test('buildCloudHeaders sends provider header and includes custom endpoint only for custom_cloud', () => {
  const geminiHeaders = buildCloudHeaders({
    cloudProvider: 'gemini',
    cloudCustomEndpoint: 'https://ignored.example.com/v1',
  });
  assert.equal(geminiHeaders['x-cloud-provider'], 'gemini');
  assert.equal(geminiHeaders['x-cloud-endpoint'], undefined);

  const customHeaders = buildCloudHeaders({
    cloudProvider: 'custom_cloud',
    cloudCustomEndpoint: 'https://api.example.com/v1',
  });
  assert.equal(customHeaders['x-cloud-provider'], 'custom_cloud');
  assert.equal(customHeaders['x-cloud-endpoint'], 'https://api.example.com/v1');
});

test('cloud vision and reasoning heuristics recognize major cloud model families', () => {
  assert.equal(isVisionModelName('gemini-4-hydrogen'), true);
  assert.equal(isVisionModelName('claude-sonnet-4-5'), true);
  assert.equal(isVisionModelName('gpt-4.1'), true);
  assert.equal(isReasoningModelName('gemini-4-hydrogen'), true);
  assert.equal(isReasoningModelName('claude-sonnet-4-5'), true);
  assert.equal(isReasoningModelName('o4-mini'), true);
  assert.equal(isReasoningModelName('deepseek-reasoner'), true);
  assert.equal(isReasoningModelName('grok-3-mini'), true);
  assert.equal(isReasoningModelName('gpt-4.1-mini'), false);
});
