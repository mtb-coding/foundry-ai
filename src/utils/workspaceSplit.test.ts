import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_SPLIT_PERCENT,
  MAX_SPLIT_PERCENT,
  MIN_SPLIT_PERCENT,
  clampSplitPercent,
  computeSplitPercentFromPointer,
  getWorkspacePaneClasses,
  sanitizeInterruptedAgentSteps,
  stepSplitPercent,
} from './workspaceSplit';
import type { StudioSession } from '../types/harness';

test('clampSplitPercent enforces bounds and falls back cleanly for non-finite values', () => {
  assert.equal(clampSplitPercent(10), MIN_SPLIT_PERCENT);
  assert.equal(clampSplitPercent(95), MAX_SPLIT_PERCENT);
  assert.equal(clampSplitPercent(45.67), 45.7);
  assert.equal(clampSplitPercent(Number.NaN), DEFAULT_SPLIT_PERCENT);
  assert.equal(clampSplitPercent(Number.POSITIVE_INFINITY), DEFAULT_SPLIT_PERCENT);
});

test('computeSplitPercentFromPointer computes accurate container percentage across boundaries', () => {
  assert.equal(computeSplitPercentFromPointer(500, 100, 1000), 40);
  assert.equal(computeSplitPercentFromPointer(0, 100, 1000), MIN_SPLIT_PERCENT);
  assert.equal(computeSplitPercentFromPointer(1200, 100, 1000), MAX_SPLIT_PERCENT);
  assert.equal(computeSplitPercentFromPointer(500, 100, 0), null);
  assert.equal(computeSplitPercentFromPointer(Number.NaN, 100, 1000), null);
});

test('stepSplitPercent steps cleanly within allowed bounds', () => {
  assert.equal(stepSplitPercent(44, 4), 48);
  assert.equal(stepSplitPercent(MIN_SPLIT_PERCENT, -5), MIN_SPLIT_PERCENT);
  assert.equal(stepSplitPercent(MAX_SPLIT_PERCENT, 5), MAX_SPLIT_PERCENT);
});

test('sanitizeInterruptedAgentSteps resolves stale awaiting_approval and running steps on load', () => {
  const sessions: StudioSession[] = [
    {
      id: 's1',
      title: 'Test',
      updatedAt: 1,
      model: 'qwen2.5-coder:7b',
      files: {},
      artifactVersions: {},
      messages: [
        {
          id: 'm1',
          role: 'assistant',
          content: 'Running date...',
          createdAt: 1,
          isThinking: true,
          agentSteps: [
            {
              id: 'step-await',
              name: 'run_command',
              arguments: { command: 'date' },
              status: 'awaiting_approval',
            },
            {
              id: 'step-run',
              name: 'write_file',
              arguments: { path: 'a.txt' },
              status: 'running',
            },
            {
              id: 'step-done',
              name: 'read_file',
              arguments: { path: 'b.txt' },
              status: 'completed',
              output: 'ok',
            },
          ],
        },
      ],
    },
  ];

  const sanitized = sanitizeInterruptedAgentSteps(sessions);
  assert.equal(sanitized[0].messages[0].isThinking, false);
  assert.equal(sanitized[0].messages[0].agentSteps?.[0].status, 'rejected');
  assert.match(sanitized[0].messages[0].agentSteps?.[0].output || '', /confirmation/i);
  assert.equal(sanitized[0].messages[0].agentSteps?.[1].status, 'error');
  assert.match(sanitized[0].messages[0].agentSteps?.[1].output || '', /completed/i);
  assert.equal(sanitized[0].messages[0].agentSteps?.[2].status, 'completed');
  assert.equal(sanitized[0].messages[0].agentSteps?.[2].output, 'ok');
});

test('getWorkspacePaneClasses completely hides studio in chat mode and chat in studio mode on desktop', () => {
  const chatMode = getWorkspacePaneClasses('chat', 'chat');
  assert.match(chatMode.chatClass, /\blg:flex\b/);
  assert.match(chatMode.chatClass, /\blg:w-full\b/);
  assert.match(chatMode.studioClass, /\blg:hidden\b/);
  assert.doesNotMatch(chatMode.studioClass, /\blg:flex\b/);

  const studioMode = getWorkspacePaneClasses('studio', 'chat');
  assert.match(studioMode.chatClass, /\blg:hidden\b/);
  assert.doesNotMatch(studioMode.chatClass, /\blg:flex\b/);
  assert.match(studioMode.studioClass, /\blg:flex\b/);
  assert.match(studioMode.studioClass, /\blg:w-full\b/);

  const splitMode = getWorkspacePaneClasses('split', 'studio');
  assert.match(splitMode.chatClass, /\bhidden\b/);
  assert.match(splitMode.chatClass, /\blg:flex\b/);
  assert.match(splitMode.chatClass, /lg:w-\[var\(--split-pct\)\]/);
  assert.match(splitMode.studioClass, /\bflex\b/);
  assert.match(splitMode.studioClass, /\blg:flex-1\b/);
});
