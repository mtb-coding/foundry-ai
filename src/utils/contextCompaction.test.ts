import test from 'node:test';
import assert from 'node:assert/strict';
import type { ChatMessage } from '../types/harness';
import {
  buildExtractiveCompactionSummary,
  estimateConversationTokens,
  planContextCompaction,
  sliceActiveMessagesForModel,
} from './contextCompaction';

function makeMsg(id: string, role: 'user' | 'assistant', content: string): ChatMessage {
  return { id, role, content, createdAt: 1 };
}

test('planContextCompaction triggers above threshold and keeps recent messages verbatim', () => {
  const longText = 'word '.repeat(600);
  const messages: ChatMessage[] = [
    makeMsg('1', 'user', longText),
    makeMsg('2', 'assistant', longText),
    makeMsg('3', 'user', longText),
    makeMsg('4', 'assistant', longText),
    makeMsg('5', 'user', 'Recent question'),
    makeMsg('6', 'assistant', 'Recent answer'),
  ];

  const plan = planContextCompaction({
    messages,
    numCtx: 2048,
    thresholdRatio: 0.7,
    keepRecentCount: 2,
  });

  assert.equal(plan.needsCompaction, true);
  assert.equal(plan.messagesToCompact.length, 4);
  assert.equal(plan.recentMessages.length, 2);
  assert.equal(plan.recentMessages[0].id, '5');
  assert.ok(estimateConversationTokens(messages) > plan.thresholdTokens);
});

test('planContextCompaction does not compact when below threshold or too few turns', () => {
  const messages = [
    makeMsg('1', 'user', 'Build a counter'),
    makeMsg('2', 'assistant', 'Done'),
  ];
  const plan = planContextCompaction({ messages, numCtx: 32768 });
  assert.equal(plan.needsCompaction, false);
  assert.equal(plan.messagesToCompact.length, 0);
});

test('buildExtractiveCompactionSummary preserves file tags and strips raw artifact code', () => {
  const summary = buildExtractiveCompactionSummary(undefined, [
    makeMsg('1', 'user', 'Create a notes app with SQLite'),
    makeMsg(
      '2',
      'assistant',
      '<think>internal</think>Built notes app.\n<foundry_file path="src/db.ts">huge code</foundry_file>\n<artifact id="notes" type="react" title="Notes">huge jsx</artifact>'
    ),
  ]);

  assert.match(summary, /User: Create a notes app with SQLite/);
  assert.match(summary, /\[file: src\/db\.ts\]/);
  assert.match(summary, /\[updated artifact\]/);
  assert.doesNotMatch(summary, /huge jsx/);
});

test('sliceActiveMessagesForModel skips compacted prefix safely', () => {
  const msgs = [
    makeMsg('1', 'user', 'one'),
    makeMsg('2', 'assistant', 'two'),
    makeMsg('3', 'user', 'three'),
  ];
  const active = sliceActiveMessagesForModel(msgs, 2);
  assert.equal(active.length, 1);
  assert.equal(active[0].id, '3');
});
