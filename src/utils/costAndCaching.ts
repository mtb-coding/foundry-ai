import type { ChatMessage, CloudProviderId, LlmProviderKind } from '../types/harness';

export interface ModelPricingPer1M {
  inputUsd: number;
  outputUsd: number;
  cachedInputUsd: number;
  cacheWriteUsd?: number;
}

const PRICING_RULES: Array<{ pattern: RegExp; pricing: ModelPricingPer1M }> = [
  // Google Gemini
  {
    pattern: /(?:^|\/)gemini-4(?:-|$)/i,
    pricing: { inputUsd: 1.25, outputUsd: 10.0, cachedInputUsd: 0.31, cacheWriteUsd: 1.25 },
  },
  {
    pattern: /(?:^|\/)gemini-3\.5-flash-lite/i,
    pricing: { inputUsd: 0.1, outputUsd: 0.4, cachedInputUsd: 0.025 },
  },
  {
    pattern: /(?:^|\/)gemini-2\.5-pro/i,
    pricing: { inputUsd: 1.25, outputUsd: 10.0, cachedInputUsd: 0.31 },
  },
  {
    pattern: /(?:^|\/)gemini-2\.5-flash/i,
    pricing: { inputUsd: 0.3, outputUsd: 2.5, cachedInputUsd: 0.075 },
  },
  // Anthropic Claude
  {
    pattern: /(?:^|\/)claude-opus-4/i,
    pricing: { inputUsd: 15.0, outputUsd: 75.0, cachedInputUsd: 1.5, cacheWriteUsd: 18.75 },
  },
  {
    pattern: /(?:^|\/)claude-(?:sonnet-4|3-7-sonnet|3-5-sonnet)/i,
    pricing: { inputUsd: 3.0, outputUsd: 15.0, cachedInputUsd: 0.3, cacheWriteUsd: 3.75 },
  },
  {
    pattern: /(?:^|\/)claude-3-5-haiku/i,
    pricing: { inputUsd: 0.8, outputUsd: 4.0, cachedInputUsd: 0.08, cacheWriteUsd: 1.0 },
  },
  // OpenAI
  {
    pattern: /(?:^|\/)gpt-4\.1-mini/i,
    pricing: { inputUsd: 0.4, outputUsd: 1.6, cachedInputUsd: 0.1 },
  },
  {
    pattern: /(?:^|\/)gpt-4\.1-nano/i,
    pricing: { inputUsd: 0.1, outputUsd: 0.4, cachedInputUsd: 0.025 },
  },
  {
    pattern: /(?:^|\/)gpt-4\.1/i,
    pricing: { inputUsd: 2.0, outputUsd: 8.0, cachedInputUsd: 0.5 },
  },
  {
    pattern: /(?:^|\/)gpt-4o-mini/i,
    pricing: { inputUsd: 0.15, outputUsd: 0.6, cachedInputUsd: 0.075 },
  },
  {
    pattern: /(?:^|\/)gpt-4o/i,
    pricing: { inputUsd: 2.5, outputUsd: 10.0, cachedInputUsd: 1.25 },
  },
  {
    pattern: /(?:^|\/)o[34]-mini/i,
    pricing: { inputUsd: 1.1, outputUsd: 4.4, cachedInputUsd: 0.275 },
  },
  // DeepSeek
  {
    pattern: /(?:^|\/)deepseek-reasoner|deepseek-r1/i,
    pricing: { inputUsd: 0.55, outputUsd: 2.19, cachedInputUsd: 0.14 },
  },
  {
    pattern: /(?:^|\/)deepseek-chat|deepseek-v3/i,
    pricing: { inputUsd: 0.27, outputUsd: 1.1, cachedInputUsd: 0.07 },
  },
  // Mistral
  {
    pattern: /(?:^|\/)mistral-large/i,
    pricing: { inputUsd: 2.0, outputUsd: 6.0, cachedInputUsd: 2.0 },
  },
  {
    pattern: /(?:^|\/)codestral/i,
    pricing: { inputUsd: 0.3, outputUsd: 0.9, cachedInputUsd: 0.3 },
  },
  {
    pattern: /(?:^|\/)mistral-small/i,
    pricing: { inputUsd: 0.1, outputUsd: 0.3, cachedInputUsd: 0.1 },
  },
  // xAI Grok
  {
    pattern: /(?:^|\/)grok-3-mini/i,
    pricing: { inputUsd: 0.3, outputUsd: 0.5, cachedInputUsd: 0.075 },
  },
  {
    pattern: /(?:^|\/)grok-3/i,
    pricing: { inputUsd: 3.0, outputUsd: 15.0, cachedInputUsd: 0.75 },
  },
  // Groq / Together open-weight serverless
  {
    pattern: /llama-3\.3-70b/i,
    pricing: { inputUsd: 0.59, outputUsd: 0.79, cachedInputUsd: 0.59 },
  },
  {
    pattern: /llama-4-scout/i,
    pricing: { inputUsd: 0.11, outputUsd: 0.34, cachedInputUsd: 0.11 },
  },
  {
    pattern: /qwen.*32b/i,
    pricing: { inputUsd: 0.29, outputUsd: 0.39, cachedInputUsd: 0.29 },
  },
];

export function lookupCloudModelPricing(
  model: string,
  _cloudProvider?: CloudProviderId
): ModelPricingPer1M | null {
  const clean = (model || '').trim();
  if (!clean) return null;
  if (clean.includes(':') && !clean.includes('/')) return null;
  for (const rule of PRICING_RULES) {
    if (rule.pattern.test(clean)) {
      return rule.pricing;
    }
  }
  return null;
}

export function estimateTurnCostUsd(params: {
  model: string;
  provider?: LlmProviderKind;
  cloudProvider?: CloudProviderId;
  promptTokens?: number;
  completionTokens?: number;
  cachedPromptTokens?: number;
  cacheWriteTokens?: number;
}): number | undefined {
  if (params.provider !== 'cloud') return undefined;
  const pricing = lookupCloudModelPricing(params.model, params.cloudProvider);
  if (!pricing) return undefined;

  const prompt = Math.max(0, Number(params.promptTokens || 0));
  const completion = Math.max(0, Number(params.completionTokens || 0));
  const cachedRead = Math.max(0, Math.min(prompt, Number(params.cachedPromptTokens || 0)));
  const cacheWrite = Math.max(0, Number(params.cacheWriteTokens || 0));
  const uncachedPrompt = Math.max(0, prompt - cachedRead);

  if (prompt === 0 && completion === 0 && cacheWrite === 0) return undefined;

  const inputCost = (uncachedPrompt / 1_000_000) * pricing.inputUsd;
  const cachedCost = (cachedRead / 1_000_000) * pricing.cachedInputUsd;
  const writeCost =
    (cacheWrite / 1_000_000) * (pricing.cacheWriteUsd ?? pricing.inputUsd);
  const outputCost = (completion / 1_000_000) * pricing.outputUsd;

  return Number((inputCost + cachedCost + writeCost + outputCost).toFixed(6));
}

export interface SessionCostSummary {
  totalCostUsd: number;
  totalPromptTokens: number;
  totalCompletionTokens: number;
  totalCachedTokens: number;
  totalCacheWriteTokens: number;
  paidTurnCount: number;
}

export function aggregateSessionCost(messages: readonly ChatMessage[]): SessionCostSummary {
  let totalCostUsd = 0;
  let totalPromptTokens = 0;
  let totalCompletionTokens = 0;
  let totalCachedTokens = 0;
  let totalCacheWriteTokens = 0;
  let paidTurnCount = 0;

  for (const m of messages) {
    if (m.role !== 'assistant' || !m.stats) continue;
    if (typeof m.stats.promptEvalCount === 'number') totalPromptTokens += m.stats.promptEvalCount;
    if (typeof m.stats.evalCount === 'number') totalCompletionTokens += m.stats.evalCount;
    if (typeof m.stats.cachedPromptTokens === 'number') {
      totalCachedTokens += m.stats.cachedPromptTokens;
    }
    if (typeof m.stats.cacheWriteTokens === 'number') {
      totalCacheWriteTokens += m.stats.cacheWriteTokens;
    }
    if (typeof m.stats.estimatedCostUsd === 'number' && m.stats.estimatedCostUsd > 0) {
      totalCostUsd += m.stats.estimatedCostUsd;
      paidTurnCount += 1;
    }
  }

  return {
    totalCostUsd: Number(totalCostUsd.toFixed(6)),
    totalPromptTokens,
    totalCompletionTokens,
    totalCachedTokens,
    totalCacheWriteTokens,
    paidTurnCount,
  };
}

export function formatCostUsd(usd: number): string {
  if (!Number.isFinite(usd) || usd <= 0) return '$0.00';
  if (usd < 0.0001) return '<$0.0001';
  if (usd < 0.01) return `$${usd.toFixed(4)}`;
  if (usd < 1) return `$${usd.toFixed(3)}`;
  return `$${usd.toFixed(2)}`;
}

export interface SpendCapStatus {
  enabled: boolean;
  exceeded: boolean;
  nearLimit: boolean;
  remainingUsd: number;
  percentUsed: number;
}

export function checkSessionSpendCap(
  currentCostUsd: number,
  limitUsd: number | undefined
): SpendCapStatus {
  const limit = Number(limitUsd || 0);
  if (!Number.isFinite(limit) || limit <= 0) {
    return {
      enabled: false,
      exceeded: false,
      nearLimit: false,
      remainingUsd: Infinity,
      percentUsed: 0,
    };
  }
  const spent = Math.max(0, Number(currentCostUsd || 0));
  const remainingUsd = Math.max(0, Number((limit - spent).toFixed(6)));
  const percentUsed = Math.min(100, Math.round((spent / limit) * 100));
  return {
    enabled: true,
    exceeded: spent >= limit,
    nearLimit: spent < limit && percentUsed >= 80,
    remainingUsd,
    percentUsed,
  };
}
