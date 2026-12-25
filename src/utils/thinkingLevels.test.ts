import test from 'node:test';
import assert from 'node:assert/strict';
import {
  NO_THINKING_CAPABILITY,
  TOGGLE_THINKING_CAPABILITY,
  clampThinkingLevelForCapability,
  hasMultiLevelThinkingTemplate,
  hasThinkingTextInMessages,
  mergeThinkingCapabilityMonotonic,
  resolveAnthropicThinkingBudget,
  resolveModelThinkingCapability,
  resolveOllamaThinkParam,
  resolveOpenAiReasoningEffort,
} from './thinkingLevels';
import {
  applyCachedOpenAiCapabilities,
  cacheOpenAiThinkingCapability,
  cacheOpenAiVisionCapability,
  getCachedOpenAiThinkingCapability,
  getCachedOpenAiVisionCapability,
  mapRawOpenAiModel,
} from './openaiClient';

test('non-thinking models resolve to mode=none so no thinking UI or API params are emitted', () => {
  for (const model of [
    'qwen2.5-coder:32b',
    'llama3.3:70b',
    'gemma3:12b',
    'gpt-4o',
    'gpt-4.1',
    'claude-3-5-haiku-latest',
    'grok-3',
    'deepseek-chat',
    'gemini-3.5-flash-lite',
    'qwen3-coder:30b',
    'qwen3-30b-a3b-instruct-2507',
    'qwen3-embedding:8b',
  ]) {
    const cap = resolveModelThinkingCapability({ model });
    assert.equal(cap.mode, 'none', `expected none for ${model}`);
    assert.deepEqual(cap.levels, []);
    assert.equal(resolveOllamaThinkParam(cap, true, 'high'), undefined);
    assert.equal(resolveOpenAiReasoningEffort(cap, true, 'high'), undefined);
  }
});

test('binary thinking models resolve to mode=toggle and never expose multi-level effort options', () => {
  for (const model of [
    'deepseek-r1:14b',
    'deepseek-reasoner',
    'qwen-qwq-32b',
    'qwen3-thinking',
    'qwen3:8b',
    'qwen3-32b.gguf',
    'qwen3.5:35b-a3b',
    'gemma4:12b',
    'gemma-4-26b-a4b.gguf',
    'glm-4.5-air',
    'magistral-small-2506',
    'deepseek/deepseek-r1',
  ]) {
    const cap = resolveModelThinkingCapability({ model });
    assert.equal(cap.mode, 'toggle', `expected toggle for ${model}`);
    assert.deepEqual(cap.levels, []);
    assert.equal(cap.canDisable, true);
    assert.equal(resolveOllamaThinkParam(cap, true, 'high'), true);
    assert.equal(resolveOllamaThinkParam(cap, false, 'high'), false);
    assert.equal(resolveOpenAiReasoningEffort(cap, true, 'high'), undefined);
  }
});

test('Ollama /api/show capabilities override works accurately for unknown model names', () => {
  const supported = resolveModelThinkingCapability({
    model: 'custom-qwen3:14b',
    showSupportsThinking: true,
  });
  assert.equal(supported.mode, 'toggle');

  const unsupported = resolveModelThinkingCapability({
    model: 'deepseek-r1-distill-disabled:8b',
    showSupportsThinking: false,
  });
  assert.equal(unsupported.mode, 'none');

  const customMultiLevel = resolveModelThinkingCapability({
    model: 'my-custom-oss:20b',
    showSupportsThinking: true,
    showHasMultiLevelTemplate: true,
  });
  assert.equal(customMultiLevel.mode, 'levels');
  assert.deepEqual(customMultiLevel.levels, ['low', 'medium', 'high']);
});

test('hasMultiLevelThinkingTemplate detects string-effort templates without false-positiving on boolean templates', () => {
  assert.equal(
    hasMultiLevelThinkingTemplate({ template: 'Reasoning: {{ .Think }}\n{{ .Prompt }}' }),
    true
  );
  assert.equal(
    hasMultiLevelThinkingTemplate({ template: '{{ if eq .Think "high" }}deep{{ end }}' }),
    true
  );
  assert.equal(
    hasMultiLevelThinkingTemplate({ template: '{{ if .Think }}<think>{{ end }}' }),
    false
  );
  assert.equal(hasMultiLevelThinkingTemplate(null), false);
});

test('multi-level models expose exact provider-specific levels and disable flags', () => {
  const gptOss = resolveModelThinkingCapability({ model: 'gpt-oss:20b' });
  assert.equal(gptOss.mode, 'levels');
  assert.deepEqual(gptOss.levels, ['low', 'medium', 'high']);
  assert.equal(gptOss.canDisable, false);

  const gptOssGguf = resolveModelThinkingCapability({ model: 'unsloth_gpt-oss-20b-Q4_K_M.gguf' });
  assert.equal(gptOssGguf.mode, 'levels');
  assert.deepEqual(gptOssGguf.levels, ['low', 'medium', 'high']);

  const customLevels = resolveModelThinkingCapability({
    model: 'custom-reasoner.gguf',
    showSupportsThinking: true,
    showHasMultiLevelTemplate: true,
    showEffortLevels: ['off', 'low', 'medium', 'high'],
  });
  assert.equal(customLevels.mode, 'levels');
  assert.deepEqual(customLevels.levels, ['off', 'low', 'medium', 'high']);
  assert.equal(customLevels.canDisable, true);

  const gemini4 = resolveModelThinkingCapability({ model: 'gemini-4-hydrogen' });
  assert.equal(gemini4.mode, 'levels');
  assert.deepEqual(gemini4.levels, ['low', 'medium', 'high']);
  assert.equal(gemini4.canDisable, false);

  const gemini3 = resolveModelThinkingCapability({ model: 'gemini-3-pro' });
  assert.equal(gemini3.mode, 'levels');
  assert.deepEqual(gemini3.levels, ['minimal', 'low', 'medium', 'high']);
  assert.equal(gemini3.canDisable, false);

  const o4Mini = resolveModelThinkingCapability({ model: 'o4-mini' });
  assert.equal(o4Mini.mode, 'levels');
  assert.deepEqual(o4Mini.levels, ['low', 'medium', 'high']);
  assert.equal(o4Mini.canDisable, false);

  const gpt5 = resolveModelThinkingCapability({ model: 'gpt-5' });
  assert.equal(gpt5.mode, 'levels');
  assert.deepEqual(gpt5.levels, ['minimal', 'low', 'medium', 'high']);
  assert.equal(gpt5.canDisable, false);

  const grokMini = resolveModelThinkingCapability({ model: 'grok-3-mini' });
  assert.equal(grokMini.mode, 'levels');
  assert.deepEqual(grokMini.levels, ['low', 'high']);
  assert.equal(grokMini.canDisable, false);

  const claude4 = resolveModelThinkingCapability({ model: 'claude-sonnet-4-5' });
  assert.equal(claude4.mode, 'levels');
  assert.deepEqual(claude4.levels, ['off', 'low', 'medium', 'high']);
  assert.equal(claude4.canDisable, true);
});

test('clampThinkingLevelForCapability clamps gracefully across incompatible models', () => {
  const gptOss = resolveModelThinkingCapability({ model: 'gpt-oss:20b' });
  assert.equal(clampThinkingLevelForCapability('off', gptOss), 'low');
  assert.equal(clampThinkingLevelForCapability('minimal', gptOss), 'low');
  assert.equal(clampThinkingLevelForCapability('high', gptOss), 'high');

  const grokMini = resolveModelThinkingCapability({ model: 'grok-3-mini' });
  assert.equal(clampThinkingLevelForCapability('medium', grokMini), 'high');
  assert.equal(clampThinkingLevelForCapability('low', grokMini), 'low');
  assert.equal(clampThinkingLevelForCapability('off', grokMini), 'low');

  const claude = resolveModelThinkingCapability({ model: 'claude-sonnet-4-5' });
  assert.equal(clampThinkingLevelForCapability('off', claude), 'off');
  assert.equal(clampThinkingLevelForCapability('minimal', claude), 'low');
});

test('wire resolvers emit exact values for Ollama, OpenAI, and Anthropic', () => {
  const gptOss = resolveModelThinkingCapability({ model: 'gpt-oss:20b' });
  assert.equal(resolveOllamaThinkParam(gptOss, true, 'low'), 'low');
  assert.equal(resolveOllamaThinkParam(gptOss, true, 'medium'), 'medium');
  assert.equal(resolveOllamaThinkParam(gptOss, true, 'high'), 'high');
  // gpt-oss cannot disable thinking with false — clamps to 'low'
  assert.equal(resolveOllamaThinkParam(gptOss, false, 'off'), 'low');

  const o3Mini = resolveModelThinkingCapability({ model: 'o3-mini' });
  assert.equal(resolveOpenAiReasoningEffort(o3Mini, true, 'high'), 'high');
  assert.equal(resolveOpenAiReasoningEffort(o3Mini, true, 'minimal'), 'low');

  const grokMini = resolveModelThinkingCapability({ model: 'grok-3-mini' });
  assert.equal(resolveOpenAiReasoningEffort(grokMini, true, 'medium'), 'high');

  assert.equal(
    resolveAnthropicThinkingBudget({ thinkEnabled: true, thinkingLevel: 'off', maxTokens: 4096 }),
    null
  );
  assert.equal(
    resolveAnthropicThinkingBudget({ thinkEnabled: true, thinkingLevel: 'low', maxTokens: 8192 }),
    1024
  );
  assert.equal(
    resolveAnthropicThinkingBudget({ thinkEnabled: true, thinkingLevel: 'medium', maxTokens: 8192 }),
    3072
  );
  assert.equal(
    resolveAnthropicThinkingBudget({ thinkEnabled: true, thinkingLevel: 'high', maxTokens: 16384 }),
    8192
  );
  assert.equal(
    resolveAnthropicThinkingBudget({
      thinkEnabled: true,
      thinkingLevel: 'high',
      maxTokens: 4096,
    }),
    4096 - 512
  );
});

test('mergeThinkingCapabilityMonotonic upgrades capabilities and never downgrades learned models', () => {
  const levelsCap = {
    mode: 'levels' as const,
    levels: ['low', 'medium', 'high'] as Array<'low' | 'medium' | 'high'>,
    defaultLevel: 'medium' as const,
    canDisable: false,
  };
  const extendedLevelsCap = {
    mode: 'levels' as const,
    levels: ['off', 'low', 'medium', 'high'] as Array<'off' | 'low' | 'medium' | 'high'>,
    defaultLevel: 'medium' as const,
    canDisable: true,
  };

  assert.deepEqual(
    mergeThinkingCapabilityMonotonic(undefined, NO_THINKING_CAPABILITY),
    NO_THINKING_CAPABILITY
  );
  assert.deepEqual(
    mergeThinkingCapabilityMonotonic(NO_THINKING_CAPABILITY, TOGGLE_THINKING_CAPABILITY),
    TOGGLE_THINKING_CAPABILITY
  );
  assert.deepEqual(
    mergeThinkingCapabilityMonotonic(TOGGLE_THINKING_CAPABILITY, NO_THINKING_CAPABILITY),
    TOGGLE_THINKING_CAPABILITY
  );
  assert.deepEqual(
    mergeThinkingCapabilityMonotonic(TOGGLE_THINKING_CAPABILITY, levelsCap),
    levelsCap
  );
  assert.deepEqual(
    mergeThinkingCapabilityMonotonic(levelsCap, TOGGLE_THINKING_CAPABILITY),
    levelsCap
  );
  assert.deepEqual(
    mergeThinkingCapabilityMonotonic(levelsCap, NO_THINKING_CAPABILITY),
    levelsCap
  );
  assert.deepEqual(
    mergeThinkingCapabilityMonotonic(levelsCap, extendedLevelsCap),
    extendedLevelsCap
  );
});

test('hasThinkingTextInMessages detects thinking only for matching activeModel assistant messages', () => {
  const messages = [
    { role: 'user', content: 'hi', thinking: 'should be ignored' },
    { role: 'assistant', model: 'other-model', thinking: 'reasoning from another model' },
    { role: 'assistant', model: 'ornith-1.5-9b', thinking: '   ' },
    { role: 'assistant', thinking: 'unattributed legacy thinking' },
  ];
  assert.equal(hasThinkingTextInMessages(messages, 'ornith-1.5-9b'), false);

  const withMatch = [
    ...messages,
    { role: 'assistant', model: 'ornith-1.5-9b', thinking: 'Let me design the SVG gradients.' },
  ];
  assert.equal(hasThinkingTextInMessages(withMatch, 'ornith-1.5-9b'), true);
  assert.equal(hasThinkingTextInMessages(withMatch, 'non-thinking-model'), false);
  assert.equal(hasThinkingTextInMessages(withMatch, ''), false);
});

test('cacheOpenAiThinkingCapability persists upgrades monotonically and resists mode=none overwrites', () => {
  const endpoint = 'http://127.0.0.1:8080/v1';
  const model = 'ornith-1.5-9b-monotonic-test';

  // Initial stale none result
  cacheOpenAiThinkingCapability(endpoint, model, NO_THINKING_CAPABILITY);
  assert.equal(getCachedOpenAiThinkingCapability(endpoint, model)?.mode, 'none');

  // Stream learns toggle capability (e.g. Agent Mode streams Thought process)
  cacheOpenAiThinkingCapability(endpoint, model, TOGGLE_THINKING_CAPABILITY);
  assert.equal(getCachedOpenAiThinkingCapability(endpoint, model)?.mode, 'toggle');

  // Subsequent empty /props returning none must NOT erase learned toggle
  cacheOpenAiThinkingCapability(endpoint, model, NO_THINKING_CAPABILITY);
  assert.equal(getCachedOpenAiThinkingCapability(endpoint, model)?.mode, 'toggle');

  // Multi-level /props upgrades toggle -> levels
  cacheOpenAiThinkingCapability(endpoint, model, {
    mode: 'levels',
    levels: ['low', 'medium', 'high'],
    defaultLevel: 'medium',
    canDisable: false,
  });
  assert.equal(getCachedOpenAiThinkingCapability(endpoint, model)?.mode, 'levels');

  // Toggle learn after levels must NOT downgrade levels -> toggle
  cacheOpenAiThinkingCapability(endpoint, model, TOGGLE_THINKING_CAPABILITY);
  assert.equal(getCachedOpenAiThinkingCapability(endpoint, model)?.mode, 'levels');
});

test('OpenAI/llama.cpp vision cache is monotonic and mapRawOpenAiModel reads capabilities and mmproj args', () => {
  const endpoint = 'http://127.0.0.1:8080/v1';
  const model = 'ornith-1.5-9b-vision-test';

  cacheOpenAiVisionCapability(endpoint, model, false);
  assert.equal(getCachedOpenAiVisionCapability(endpoint, model), false);

  cacheOpenAiVisionCapability(endpoint, model, true);
  assert.equal(getCachedOpenAiVisionCapability(endpoint, model), true);

  // Subsequent false (e.g. unloaded router response or name heuristic) must NOT downgrade true
  cacheOpenAiVisionCapability(endpoint, model, false);
  assert.equal(getCachedOpenAiVisionCapability(endpoint, model), true);

  const hydrated = applyCachedOpenAiCapabilities(endpoint, [
    mapRawOpenAiModel({ id: model, owned_by: 'llamacpp' }),
  ]);
  assert.equal(hydrated[0].isVision, true);

  const rawFromRouter = mapRawOpenAiModel({
    id: 'unknown-vl-free-name',
    owned_by: 'llamacpp',
    status: { value: 'unloaded', args: ['--mmproj', '/models/mmproj.gguf'] },
    capabilities: ['thinking'],
    meta: { n_ctx_train: 65536 },
  });
  assert.equal(rawFromRouter.isVision, true);
  assert.equal(rawFromRouter.supportsThinking, true);
  assert.equal(rawFromRouter.contextLength, 65536);
});
