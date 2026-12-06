import test from 'node:test';
import assert from 'node:assert/strict';
import {
  appendUniqueQuote,
  formatUserMessageWithQuotes,
  normalizeQuotedText,
} from './messageQuotes';
import { buildOllamaMessagesPayload } from './ollamaClient';
import type { ChatMessage, InferenceSettings, QuotedExcerpt } from '../types/harness';

test('normalizeQuotedText normalizes line endings, trims trailing spaces, and clips long text', () => {
  assert.equal(normalizeQuotedText('  Hello   \r\n\r\n\r\n  World  \t '), 'Hello\n\n  World');
  assert.equal(normalizeQuotedText('   \n\t  '), '');
  const clipped = normalizeQuotedText('a'.repeat(50), 20);
  assert.equal(clipped.length, 20);
  assert.equal(clipped.endsWith('…'), true);
});

test('appendUniqueQuote deduplicates identical quotes per message and caps maximum pending quotes', () => {
  let list: QuotedExcerpt[] = [];
  list = appendUniqueQuote(list, { id: 'q1', messageId: 'm1', text: 'First excerpt', model: 'qwen3:8b' }, 2);
  list = appendUniqueQuote(list, { id: 'q2', messageId: 'm1', text: '  First excerpt  ', model: 'qwen3:8b' }, 2);
  assert.equal(list.length, 1);

  list = appendUniqueQuote(list, { id: 'q3', messageId: 'm1', text: 'Second excerpt' }, 2);
  list = appendUniqueQuote(list, { id: 'q4', messageId: 'm2', text: 'Third excerpt' }, 2);
  assert.equal(list.length, 2);
  assert.deepEqual(
    list.map((q) => q.text),
    ['Second excerpt', 'Third excerpt']
  );
});

test('formatUserMessageWithQuotes wraps quoted excerpts in structured tags above user text', () => {
  assert.equal(formatUserMessageWithQuotes('Plain question', []), 'Plain question');

  const formatted = formatUserMessageWithQuotes('Can you clarify this?', [
    {
      id: 'q1',
      messageId: 'm1',
      text: 'Line one\nLine two',
      model: 'qwen2.5-coder:7b',
    },
  ]);

  assert.equal(
    formatted,
    '<quoted_from_assistant model="qwen2.5-coder:7b">\n> Line one\n> Line two\n</quoted_from_assistant>\n\nCan you clarify this?'
  );
});

test('buildOllamaMessagesPayload includes formatted quoted excerpts in user wire messages', () => {
  const settings: InferenceSettings = {
    endpoint: 'http://127.0.0.1:11434',
    transport: 'proxy',
    demoMode: false,
    agentMode: false,
    maxAgentSteps: 6,
    requirePatchApproval: false,
    requireCommandApproval: true,
    requireDeleteApproval: true,
    autoVerifyEnabled: false,
    autoVerifyCommand: 'npm test',
    autoVerifyMaxRetries: 2,
    temperature: 0.4,
    topP: 0.9,
    topK: 40,
    numCtx: 8192,
    maxTokens: 1024,
    systemPreset: 'standard',
    customSystemPrompt: '',
    autoApplyFiles: true,
    autoOpenArtifact: true,
    embeddingModel: 'auto',
    ragEnabled: false,
    ragTopK: 4,
    autoCompact: false,
    compactThresholdRatio: 0.72,
    memoryEnabled: false,
    webToolsEnabled: false,
    thinkEnabled: false,
    maxThinkingTokens: 512,
  };

  const messages: ChatMessage[] = [
    {
      id: 'm1',
      role: 'assistant',
      content: 'Use AbortController to cancel stale requests.',
      model: 'qwen3:8b',
      createdAt: 1,
    },
    {
      id: 'm2',
      role: 'user',
      content: 'Show an example with fetch.',
      quotes: [
        {
          id: 'q1',
          messageId: 'm1',
          text: 'Use AbortController to cancel stale requests.',
          model: 'qwen3:8b',
        },
      ],
      createdAt: 2,
    },
  ];

  const payload = buildOllamaMessagesPayload(messages, settings, {});
  const userWire = payload.find((m) => m.role === 'user');
  assert.ok(userWire);
  assert.match(userWire.content, /<quoted_from_assistant model="qwen3:8b">/);
  assert.match(userWire.content, /> Use AbortController to cancel stale requests\./);
  assert.match(userWire.content, /Show an example with fetch\./);
});
