import test from 'node:test';
import assert from 'node:assert/strict';
import {
  accumulateChatDeltas,
  buildThinkCutoffRetryMessages,
  clearThinkingSupportCache,
  isReasoningModelName,
  resolveThinkingBudget,
  shouldCutThinking,
  supportsThinkingFromShow,
  thinkRequestValue,
} from './ollamaClient';
import { estimateTokens } from './harnessParser';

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

test('thinkRequestValue sends think only for supported models', () => {
  clearThinkingSupportCache();
  const settings = {
    thinkEnabled: true,
    endpoint: 'http://127.0.0.1:11434',
    transport: 'proxy' as const,
  };
  assert.equal(thinkRequestValue('deepseek-r1:14b', settings), true);
  assert.equal(thinkRequestValue('llama3.3:70b', settings), undefined);
  assert.equal(
    thinkRequestValue('deepseek-r1:14b', { ...settings, thinkEnabled: false }),
    false
  );
});

test('isReasoningModelName matches known reasoning name patterns', () => {
  assert.equal(isReasoningModelName('deepseek-r1:14b'), true);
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

