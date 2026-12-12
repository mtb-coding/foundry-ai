import test from 'node:test';
import assert from 'node:assert/strict';
import type { ChatMessage } from '../types/harness';
import {
  aggregateSessionCost,
  checkSessionSpendCap,
  estimateTurnCostUsd,
  formatCostUsd,
  lookupCloudModelPricing,
} from './costAndCaching';

test('lookupCloudModelPricing matches major cloud providers and returns null for local models', () => {
  assert.ok(lookupCloudModelPricing('gemini-4-hydrogen'));
  assert.ok(lookupCloudModelPricing('claude-sonnet-4-5'));
  assert.ok(lookupCloudModelPricing('anthropic/claude-sonnet-4'));
  assert.ok(lookupCloudModelPricing('gpt-4.1'));
  assert.ok(lookupCloudModelPricing('deepseek-reasoner'));
  assert.equal(lookupCloudModelPricing('qwen2.5-coder:32b'), null);
});

test('estimateTurnCostUsd discounts cached prompt reads and prices cache writes accurately', () => {
  // Claude Sonnet: $3/1M input, $0.30/1M cached read, $3.75/1M cache write, $15/1M output
  const cost = estimateTurnCostUsd({
    model: 'claude-sonnet-4-5',
    provider: 'cloud',
    cloudProvider: 'anthropic',
    promptTokens: 100_000,
    cachedPromptTokens: 80_000,
    cacheWriteTokens: 10_000,
    completionTokens: 2_000,
  });
  // Uncached: 20k * $3/1M = 0.06; Cached: 80k * $0.3/1M = 0.024; Write: 10k * $3.75/1M = 0.0375; Out: 2k * $15/1M = 0.03
  // Total = 0.1515
  assert.equal(cost, 0.1515);

  // Local ollama returns undefined ($0)
  assert.equal(
    estimateTurnCostUsd({
      model: 'claude-sonnet-4-5',
      provider: 'ollama',
      promptTokens: 10_000,
      completionTokens: 1_000,
    }),
    undefined
  );
});

test('aggregateSessionCost and checkSessionSpendCap compute cumulative spend and threshold alerts', () => {
  const messages: ChatMessage[] = [
    { id: '1', role: 'user', content: 'Hi', createdAt: 1 },
    {
      id: '2',
      role: 'assistant',
      content: 'Hello',
      createdAt: 2,
      stats: {
        promptEvalCount: 1000,
        evalCount: 200,
        cachedPromptTokens: 600,
        estimatedCostUsd: 0.42,
      },
    },
    {
      id: '3',
      role: 'assistant',
      content: 'Done',
      createdAt: 3,
      stats: {
        promptEvalCount: 2000,
        evalCount: 400,
        cachedPromptTokens: 1500,
        cacheWriteTokens: 300,
        estimatedCostUsd: 0.45,
      },
    },
  ];

  const summary = aggregateSessionCost(messages);
  assert.equal(summary.totalCostUsd, 0.87);
  assert.equal(summary.totalCachedTokens, 2100);
  assert.equal(summary.totalCacheWriteTokens, 300);
  assert.equal(summary.paidTurnCount, 2);

  const near = checkSessionSpendCap(summary.totalCostUsd, 1.0);
  assert.equal(near.enabled, true);
  assert.equal(near.nearLimit, true);
  assert.equal(near.exceeded, false);

  const over = checkSessionSpendCap(1.05, 1.0);
  assert.equal(over.exceeded, true);
  assert.equal(over.remainingUsd, 0);

  assert.equal(formatCostUsd(0.00123), '$0.0012');
  assert.equal(formatCostUsd(1.5), '$1.50');
});
