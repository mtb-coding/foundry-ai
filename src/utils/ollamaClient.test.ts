import test from 'node:test';
import assert from 'node:assert/strict';
import {
  accumulateChatDeltas,
  buildOllamaMessagesPayload,
  buildPostTurnCachePrefix,
  buildThinkCutoffRetryMessages,
  clearThinkingSupportCache,
  isReasoningModelName,
  isVisionModelName,
  mergeIncomingOllamaToolCalls,
  resolveThinkingBudget,
  shouldCutThinking,
  supportsThinkingFromShow,
  supportsVisionFromShow,
  thinkRequestValue,
} from './ollamaClient';
import { estimateTokens } from './harnessParser';
import type { InferenceSettings } from '../types/harness';

test('accumulateChatDeltas collects thinking before content and ends the thinking phase', () => {
  let state = accumulateChatDeltas({ content: '', thinking: '' }, { thinking: 'Let me ' });
  assert.equal(state.thinking, 'Let me ');
  assert.equal(state.content, '');
  assert.equal(state.isThinking, true);

  state = accumulateChatDeltas(state, { thinking: 'write a script.' });
  assert.equal(state.thinking, 'Let me write a script.');
  assert.equal(state.isThinking, true);

  state = accumulateChatDeltas(state, { content: '```python\nprint(1)' });
  assert.equal(state.content, '```python\nprint(1)');
  assert.equal(state.thinking, 'Let me write a script.');
  assert.equal(state.isThinking, false);

  state = accumulateChatDeltas(state, { content: '\n```' });
  assert.equal(state.content, '```python\nprint(1)\n```');
  assert.equal(state.isThinking, false);
});

test('supportsThinkingFromShow reads the capabilities array and otherwise returns null', () => {
  assert.equal(supportsThinkingFromShow({ capabilities: ['completion', 'thinking'] }), true);
  assert.equal(supportsThinkingFromShow({ capabilities: ['completion', 'tools'] }), false);
  assert.equal(supportsThinkingFromShow({ model: 'qwen3' }), null);
  assert.equal(supportsThinkingFromShow(null), null);
});

test('supportsVisionFromShow detects vision from capabilities, projector_info, or model_info', () => {
  assert.equal(supportsVisionFromShow({ capabilities: ['completion', 'vision', 'tools'] }), true);
  assert.equal(supportsVisionFromShow({ capabilities: ['completion', 'tools'] }), false);
  assert.equal(supportsVisionFromShow({ projector_info: { 'clip.vision.image_size': 336 } }), true);
  assert.equal(
    supportsVisionFromShow({
      capabilities: ['completion', 'tools'],
      model_info: { 'qwen35.vision.block_count': 24 },
    }),
    true
  );
  assert.equal(
    supportsVisionFromShow({ model_info: { 'gemma3.vision.image_size': 896 } }),
    true
  );
  assert.equal(supportsVisionFromShow({ model_info: { 'llama.context_length': 8192 } }), null);
  assert.equal(supportsVisionFromShow(null), null);
});

test('isVisionModelName identifies vision-capable model families accurately', () => {
  assert.equal(isVisionModelName('qwen3.5:9b'), true);
  assert.equal(isVisionModelName('qwen3.5:27b-q4_K_M'), true);
  assert.equal(isVisionModelName('qwen3.5:35b-a3b'), true);
  assert.equal(isVisionModelName('gemma4:12b'), true);
  assert.equal(isVisionModelName('gemma3:12b'), true);
  assert.equal(isVisionModelName('gemma3:1b'), false);
  assert.equal(isVisionModelName('qwen2.5vl:7b'), true);
  assert.equal(isVisionModelName('qwen3-vl:8b'), true);
  assert.equal(isVisionModelName('llama3.2-vision:11b'), true);
  assert.equal(isVisionModelName('llama4:scout'), true);
  assert.equal(isVisionModelName('mistral-small3.1:24b'), true);
  assert.equal(isVisionModelName('qwen2.5-coder:32b'), false);
  assert.equal(isVisionModelName('qwen3:8b'), false);
  assert.equal(isVisionModelName('deepseek-r1:14b'), false);
  assert.equal(isVisionModelName('llama3.3:70b'), false);
});

test('thinkRequestValue sends think only for supported models and uses effort strings for multi-level models', () => {
  clearThinkingSupportCache();
  const settings = {
    thinkEnabled: true,
    thinkingLevel: 'medium' as const,
    endpoint: 'http://127.0.0.1:11434',
    transport: 'proxy' as const,
  };
  assert.equal(thinkRequestValue('deepseek-r1:14b', settings), true);
  assert.equal(thinkRequestValue('llama3.3:70b', settings), undefined);
  assert.equal(
    thinkRequestValue('deepseek-r1:14b', { ...settings, thinkEnabled: false }),
    false
  );
  assert.equal(thinkRequestValue('gpt-oss:20b', { ...settings, thinkingLevel: 'low' }), 'low');
  assert.equal(thinkRequestValue('gpt-oss:20b', { ...settings, thinkingLevel: 'medium' }), 'medium');
  assert.equal(thinkRequestValue('gpt-oss:20b', { ...settings, thinkingLevel: 'high' }), 'high');
  assert.equal(
    thinkRequestValue('gpt-oss:20b', { ...settings, thinkEnabled: false, thinkingLevel: 'off' }),
    'low'
  );
});

test('isReasoningModelName matches known reasoning name patterns', () => {
  assert.equal(isReasoningModelName('deepseek-r1:14b'), true);
  assert.equal(isReasoningModelName('gpt-oss:20b'), true);
  assert.equal(isReasoningModelName('qwen3-thinking'), true);
  assert.equal(isReasoningModelName('llama3.3:70b'), false);
});

test('resolveThinkingBudget reserves answer tokens and honors an explicit cap', () => {
  const unlimited = resolveThinkingBudget(0, 4096);
  assert.equal(unlimited, 4096 - 1024);
  assert.ok(unlimited < 4096);

  assert.equal(resolveThinkingBudget(256, 4096), 256);
  assert.equal(resolveThinkingBudget(4096, 4096), 4096 - 1024);
  assert.equal(resolveThinkingBudget(2048, 2048), 2048 - 512);
});

test('shouldCutThinking trips once the estimated thinking tokens reach the budget', () => {
  const budget = 32;
  let thinking = '';
  assert.equal(shouldCutThinking(thinking, budget), false);
  while (estimateTokens(thinking) < budget) {
    thinking += 'reasoning step about the script. ';
  }
  assert.equal(shouldCutThinking(thinking, budget), true);
  assert.ok(estimateTokens(thinking) >= budget);
});

test('buildThinkCutoffRetryMessages appends truncated thinking as context', () => {
  const messages = [
    { role: 'user' as const, content: 'Write a hello script.' },
  ];
  const retry = buildThinkCutoffRetryMessages(messages, 'I will write a small Python file.');
  assert.equal(retry.length, 2);
  assert.equal(retry[0].content, 'Write a hello script.');
  assert.match(retry[1].content, /<thinking_so_far>/);
  assert.match(retry[1].content, /small Python file/);
  assert.deepEqual(buildThinkCutoffRetryMessages(messages, '  '), messages);
});

test('buildOllamaMessagesPayload keeps messages[0] constant across turns and places RAG/turn context on the latest user message', () => {
  const settings: InferenceSettings = {
    endpoint: 'http://127.0.0.1:11434',
    transport: 'proxy',
    demoMode: false,
    temperature: 0.2,
    topP: 0.9,
    topK: 40,
    maxTokens: 2048,
    numCtx: 16384,
    systemPreset: 'standard',
    customSystemPrompt: '',
    autoApplyFiles: true,
    autoOpenArtifact: true,
    agentMode: true,
    maxAgentSteps: 6,
    requirePatchApproval: false,
    requireCommandApproval: false,
    requireDeleteApproval: false,
    embeddingModel: 'auto',
    ragEnabled: true,
    ragTopK: 4,
    autoCompact: true,
    compactThresholdRatio: 0.72,
    memoryEnabled: true,
    webToolsEnabled: true,
    thinkEnabled: true,
    maxThinkingTokens: 0,
    autoVerifyEnabled: false,
    autoVerifyCommand: 'auto',
    autoVerifyMaxRetries: 2,
  };

  const turn1 = buildOllamaMessagesPayload(
    [{ id: 'u1', role: 'user', content: 'Inspect auth', createdAt: 1 }],
    settings,
    {},
    '<workspace_rag_context>auth.ts snippet</workspace_rag_context>',
    { now: new Date(2026, 11, 6, 10, 0, 0) }
  );

  const turn2 = buildOllamaMessagesPayload(
    [
      { id: 'u1', role: 'user', content: 'Inspect auth', createdAt: 1 },
      { id: 'a1', role: 'assistant', content: 'Looks good.', createdAt: 2 },
      { id: 'u2', role: 'user', content: 'Now check billing', createdAt: 3 },
    ],
    settings,
    {
      'src/billing.ts': {
        path: 'src/billing.ts',
        content: 'export const bill = () => 1;',
        language: 'typescript',
        updatedAt: 5,
        createdBy: 'model',
      },
    },
    '<workspace_rag_context>billing.ts snippet</workspace_rag_context>',
    { now: new Date(2026, 11, 6, 10, 5, 30) }
  );

  // System prompt is byte-for-byte identical across turns and never embeds RAG context
  assert.equal(turn1[0].role, 'system');
  assert.equal(turn1[0].content, turn2[0].content);
  assert.doesNotMatch(turn1[0].content, /<workspace_rag_context>/);
  assert.doesNotMatch(turn2[0].content, /src\/billing\.ts/);

  // RAG context is attached only to the latest user message, never prior turns
  assert.match(turn1[1].content, /<workspace_rag_context>auth\.ts snippet<\/workspace_rag_context>/);
  assert.equal(turn2[1].content, 'Inspect auth');
  assert.match(turn2[3].content, /Now check billing/);
  assert.match(turn2[3].content, /<workspace_rag_context>billing\.ts snippet<\/workspace_rag_context>/);

  // Post-turn cache prefix matches Turn 2's prefix up to the assistant reply
  const prefix = buildPostTurnCachePrefix({
    systemContent: turn1[0].content,
    messages: [{ id: 'u1', role: 'user', content: 'Inspect auth', createdAt: 1 }],
    assistantReply: 'Looks good.',
  });
  assert.deepEqual(prefix.wireMessages, turn2.slice(0, 3));
});

test('mergeIncomingOllamaToolCalls appends incremental string deltas without duplicating calls', () => {
  let calls = mergeIncomingOllamaToolCalls([], [
    { index: 0, id: 'call_1', function: { name: 'write_file', arguments: '{"path":"src/App.tsx",' } },
  ]);
  calls = mergeIncomingOllamaToolCalls(calls, [
    { index: 0, function: { name: '', arguments: '"content":"hello\\nworld"}' } },
  ]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].id, 'call_1');
  assert.equal(calls[0].function.name, 'write_file');
  assert.equal(calls[0].function.arguments, '{"path":"src/App.tsx","content":"hello\\nworld"}');

  // Also merges when backend repeats name without index while prior JSON is incomplete
  let repeated = mergeIncomingOllamaToolCalls([], [
    { function: { name: 'write_artifact', arguments: '{"title":"Demo",' } },
  ]);
  repeated = mergeIncomingOllamaToolCalls(repeated, [
    { function: { name: 'write_artifact', arguments: '"content":"<svg/>"}' } },
  ]);
  assert.equal(repeated.length, 1);
  assert.equal(repeated[0].function.arguments, '{"title":"Demo","content":"<svg/>"}');

  // Distinct completed parallel calls remain separate entries
  const parallel = mergeIncomingOllamaToolCalls(
    [{ function: { name: 'read_file', arguments: { path: 'a.ts' } } }],
    [{ function: { name: 'read_file', arguments: { path: 'b.ts' } } }]
  );
  assert.equal(parallel.length, 2);
});


