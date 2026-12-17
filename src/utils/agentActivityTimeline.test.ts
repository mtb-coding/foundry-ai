import test from 'node:test';
import assert from 'node:assert/strict';
import type { AgentRound, AgentToolStep, ChatMessage } from '../types/harness';
import {
  buildAgentActivityTimeline,
  buildAgentTurnBlocks,
  describeToolStep,
  extractThinkingHeadline,
  findActiveClarificationStep,
  summarizeAgentActivityHeader,
} from './agentActivityTimeline';

test('extractThinkingHeadline strips markdown and classifies short vs multi-line thoughts', () => {
  const shortRes = extractThinkingHeadline('Weighing whether to open the memory file.');
  assert.equal(shortRes.headline, 'Weighing whether to open the memory file.');
  assert.equal(shortRes.isExpandable, false);

  const multiRes = extractThinkingHeadline(
    '**Judging whether the cold first render is a real problem**\nChecking the first-render timing of the buffer capture.\nJudging whether the cold first render is a real problem.'
  );
  assert.equal(multiRes.headline, 'Judging whether the cold first render is a real problem');
  assert.equal(multiRes.isExpandable, true);
});

test('describeToolStep humanizes common agent tools cleanly', () => {
  const cmd = describeToolStep({
    id: 's1',
    name: 'run_command',
    arguments: { command: 'npm test' },
    status: 'completed',
    durationMs: 240,
  });
  assert.equal(cmd.category, 'command');
  assert.equal(cmd.label, 'Ran a command');
  assert.equal(cmd.detail, 'npm test');

  const mem = describeToolStep({
    id: 's2',
    name: 'memory_read',
    arguments: { path: 'ornate-chess.md' },
    status: 'completed',
  });
  assert.equal(mem.category, 'memory');
  assert.equal(mem.label, 'Recalled memory');
  assert.equal(mem.detail, 'ornate-chess.md');

  const writeRunning = describeToolStep({
    id: 's3',
    name: 'write_file',
    arguments: { path: 'src/utils/app.ts', _liveProgress: 'writing 42 lines...' },
    status: 'running',
  });
  assert.equal(writeRunning.label, 'Writing');
  assert.equal(writeRunning.detail, 'src/utils/app.ts');
  assert.equal(writeRunning.liveProgress, 'writing 42 lines...');
  assert.equal(writeRunning.filePathTarget, 'src/utils/app.ts');

  const attach = describeToolStep({
    id: 's4',
    name: 'attach_file',
    arguments: { name: 'report.csv' },
    status: 'completed',
  });
  assert.equal(attach.category, 'attach');
  assert.equal(attach.label, 'Shared file');
  assert.equal(attach.detail, 'report.csv');
});

test('buildAgentActivityTimeline interleaves rounds thinking, intermediate notes, steps, and live thinking chronologically', () => {
  const steps: AgentToolStep[] = [
    {
      id: 'st-1',
      name: 'memory_read',
      arguments: { path: 'ornate-chess.md' },
      status: 'completed',
      durationMs: 8,
      output: '- project: Ornate Chess',
    },
    {
      id: 'st-2',
      name: 'run_command',
      arguments: { command: 'npm test' },
      status: 'completed',
      durationMs: 310,
      output: 'All 12 tests passed.',
    },
    {
      id: 'st-3',
      name: 'write_file',
      arguments: { path: 'src/audio.ts', _liveProgress: 'writing 18 lines...' },
      status: 'running',
    },
  ];

  const rounds: AgentRound[] = [
    {
      thinking: 'Weighing whether to open the memory file.',
      text: '',
      stepIds: ['st-1'],
    },
    {
      thinking: 'Checking test baseline before modifying code.\nNeed to confirm existing failures.',
      text: 'Let me run the test suite to find real failures.',
      stepIds: ['st-2'],
    },
  ];

  const timeline = buildAgentActivityTimeline({
    rounds,
    steps,
    liveThinking: 'Drafting a clean fallback sound renderer.',
    isThinkingNow: true,
    isStreaming: true,
  });

  assert.equal(timeline.length, 7);
  assert.equal(timeline[0].kind, 'thinking');
  assert.equal(timeline[1].kind, 'step');
  assert.equal(timeline[2].kind, 'thinking');
  assert.equal(timeline[3].kind, 'note');
  assert.equal(timeline[4].kind, 'step');
  assert.equal(timeline[5].kind, 'thinking');
  assert.equal(timeline[5].kind === 'thinking' && timeline[5].isLive, true);
  assert.equal(timeline[6].kind, 'step');
  assert.equal(timeline[6].kind === 'step' && timeline[6].step.id, 'st-3');
});

test('buildAgentActivityTimeline deduplicates completed liveThinking matching last round', () => {
  const rounds: AgentRound[] = [
    {
      thinking: 'Same thought block',
      text: '',
      stepIds: ['s1'],
    },
  ];
  const steps: AgentToolStep[] = [
    { id: 's1', name: 'read_file', arguments: { path: 'README.md' }, status: 'completed' },
  ];

  const timeline = buildAgentActivityTimeline({
    rounds,
    steps,
    liveThinking: 'Same thought block',
    isThinkingNow: false,
    isStreaming: false,
  });

  const thinkingItems = timeline.filter((e) => e.kind === 'thinking');
  assert.equal(thinkingItems.length, 1);
});

test('summarizeAgentActivityHeader aggregates multi-step turns into natural phrases and sums duration', () => {
  const steps: AgentToolStep[] = [
    { id: 'm1', name: 'memory_read', arguments: { path: 'project.md' }, status: 'completed', durationMs: 10 },
    { id: 'c1', name: 'run_command', arguments: { command: 'git status' }, status: 'completed', durationMs: 40 },
    { id: 'c2', name: 'run_command', arguments: { command: 'npm test' }, status: 'completed', durationMs: 320 },
    { id: 'c3', name: 'run_command', arguments: { command: 'npm run lint' }, status: 'completed', durationMs: 180 },
    { id: 'a1', name: 'attach_file', arguments: { name: 'diff.patch' }, status: 'completed', durationMs: 15 },
    { id: 'a2', name: 'attach_file', arguments: { name: 'report.md' }, status: 'completed', durationMs: 12 },
    { id: 'v1', name: 'auto_verify', arguments: { command: 'npm test' }, status: 'completed', durationMs: 423 },
  ];

  const entries = buildAgentActivityTimeline({ steps, isStreaming: false });
  const header = summarizeAgentActivityHeader(entries, { isStreaming: false });

  assert.equal(header.title, 'Ran 3 commands, read memory, shared files');
  assert.equal(header.isActive, false);
  assert.equal(header.stepCount, 7);
  assert.equal(header.totalDurationMs, 1000);
  assert.equal(header.verifyStatus, 'passed');
});

test('summarizeAgentActivityHeader reflects active thinking, running tools, and pending approvals', () => {
  const entriesThinking = buildAgentActivityTimeline({
    steps: [{ id: 'r1', name: 'read_file', arguments: { path: 'src/App.tsx' }, status: 'completed' }],
    liveThinking: 'Inspecting state transitions...',
    isThinkingNow: true,
    isStreaming: true,
  });
  const hThinking = summarizeAgentActivityHeader(entriesThinking, {
    isStreaming: true,
    isThinkingNow: true,
  });
  assert.equal(hThinking.title, 'Thinking · 1 step');
  assert.equal(hThinking.isActive, true);

  const entriesApproval = buildAgentActivityTimeline({
    steps: [{ id: 'c1', name: 'run_command', arguments: { command: 'rm -rf tmp' }, status: 'awaiting_approval' }],
    isStreaming: true,
  });
  const hApproval = summarizeAgentActivityHeader(entriesApproval, { isStreaming: true });
  assert.equal(hApproval.title, 'Awaiting approval');
  assert.equal(hApproval.hasPendingApproval, true);

  const entriesThinkingOnly = buildAgentActivityTimeline({
    steps: [],
    liveThinking: 'Reasoning through edge cases.',
    isThinkingNow: false,
    isStreaming: false,
  });
  const hThinkingOnly = summarizeAgentActivityHeader(entriesThinkingOnly, { isStreaming: false });
  assert.equal(hThinkingOnly.title, 'Thought process');
  assert.equal(hThinkingOnly.isActive, false);
});

test('buildAgentTurnBlocks merges contiguous multi-round thinking and tools into a single box when no intermediate text exists', () => {
  const steps: AgentToolStep[] = [
    { id: 's1', name: 'read_file', arguments: { path: 'a.ts' }, status: 'completed' },
    { id: 's2', name: 'run_command', arguments: { command: 'npm test' }, status: 'completed' },
  ];
  const rounds: AgentRound[] = [
    { thinking: 'Check file a.ts first.', text: '', stepIds: ['s1'] },
    { thinking: 'Now run tests.', text: '', stepIds: ['s2'] },
  ];

  const blocks = buildAgentTurnBlocks({
    rounds,
    steps,
    currentContent: 'All done!',
    liveThinking: 'Summarize findings.',
    isThinkingNow: false,
    isStreaming: false,
  });

  assert.equal(blocks.length, 2);
  assert.equal(blocks[0].kind, 'activity');
  assert.equal(blocks[0].kind === 'activity' && blocks[0].entries.length, 5);
  assert.equal(blocks[1].kind, 'content');
  assert.equal(blocks[1].kind === 'content' && blocks[1].text, 'All done!');
});

test('buildAgentTurnBlocks keeps regular text between agentic loops outside activity boxes in exact chronological order', () => {
  const steps: AgentToolStep[] = [
    { id: 't1', name: 'read_file', arguments: { path: 'report.md' }, status: 'completed' },
    { id: 't2', name: 'web_search', arguments: { query: 'December 2026 news' }, status: 'completed' },
  ];
  const rounds: AgentRound[] = [
    { thinking: 'Read report first.', text: '', stepIds: ['t1'] },
    {
      thinking: 'Summarize initial report before fetching updates.',
      text: "Here's a concise summary of the full report.",
      stepIds: ['t2'],
    },
  ];

  const blocks = buildAgentTurnBlocks({
    rounds,
    steps,
    currentContent: "Here's the summary of the **December 12, 2026** news landscape:",
    liveThinking: 'Synthesizing final news themes.',
    isThinkingNow: false,
    isStreaming: false,
  });

  assert.equal(blocks.length, 4);
  // Box 1 merges round 1 thinking + tool 1 + round 2 thinking (before intermediate prose)
  assert.equal(blocks[0].kind, 'activity');
  assert.equal(blocks[0].kind === 'activity' && blocks[0].entries.length, 3);
  // Regular mid-turn prose stays visible outside the box
  assert.equal(blocks[1].kind, 'content');
  assert.equal(
    blocks[1].kind === 'content' && blocks[1].text,
    "Here's a concise summary of the full report."
  );
  // Box 2 merges tool 2 + final thinking
  assert.equal(blocks[2].kind, 'activity');
  assert.equal(blocks[2].kind === 'activity' && blocks[2].entries.length, 2);
  // Final response prose
  assert.equal(blocks[3].kind, 'content');
  assert.equal(
    blocks[3].kind === 'content' && blocks[3].text,
    "Here's the summary of the **December 12, 2026** news landscape:"
  );
});

test('buildAgentTurnBlocks prevents layout jump while streaming a round that outputs prose then invokes a tool', () => {
  const steps: AgentToolStep[] = [
    { id: 't1', name: 'read_file', arguments: { path: 'a.ts' }, status: 'completed' },
    { id: 't2', name: 'run_command', arguments: { command: 'npm test' }, status: 'running' },
  ];
  const rounds: AgentRound[] = [
    { thinking: 'Inspecting a.ts', text: '', stepIds: ['t1'] },
  ];

  const blocks = buildAgentTurnBlocks({
    rounds,
    steps,
    currentContent: 'Running the test suite to verify the change.',
    liveThinking: 'Checking whether tests pass.',
    isThinkingNow: false,
    isStreaming: true,
  });

  assert.equal(blocks.length, 3);
  assert.equal(blocks[0].kind, 'activity');
  assert.equal(blocks[0].kind === 'activity' && blocks[0].entries.length, 3);
  assert.equal(blocks[1].kind, 'content');
  assert.equal(
    blocks[1].kind === 'content' && blocks[1].text,
    'Running the test suite to verify the change.'
  );
  assert.equal(blocks[2].kind, 'activity');
  assert.equal(blocks[2].kind === 'activity' && blocks[2].isActiveGroup, true);
  assert.equal(blocks[2].kind === 'activity' && blocks[2].entries.length, 1);
});

test('buildAgentTurnBlocks deduplicates currentContent when it momentarily matches the last pushed round text', () => {
  const steps: AgentToolStep[] = [
    { id: 'v1', name: 'auto_verify', arguments: { command: 'npm test' }, status: 'error' },
  ];
  const rounds: AgentRound[] = [
    { thinking: 'Drafting fix', text: 'Updated the handler.', stepIds: ['v1'] },
  ];

  const blocks = buildAgentTurnBlocks({
    rounds,
    steps,
    currentContent: 'Updated the handler.',
    isStreaming: true,
  });

  const contentBlocks = blocks.filter((b) => b.kind === 'content');
  assert.equal(contentBlocks.length, 1);
  assert.equal(contentBlocks[0].kind === 'content' && contentBlocks[0].text, 'Updated the handler.');
});

test('describeToolStep summarizes ask_user questions and answers cleanly across awaiting, answered, and skipped states', () => {
  const questions = [
    { id: 'q1', question: 'Which version?' },
    { id: 'q2', question: 'Any constraints?' },
  ];

  const awaiting = describeToolStep({
    id: 'a1',
    name: 'ask_user',
    arguments: { title: 'Setup' },
    status: 'awaiting_approval',
    askUserQuestions: questions,
  });
  assert.equal(awaiting.label, 'Asked 2 questions');
  assert.equal(awaiting.detail, 'waiting for your response');

  const answered = describeToolStep({
    id: 'a2',
    name: 'ask_user',
    arguments: { title: 'Setup' },
    status: 'completed',
    askUserQuestions: questions,
    askUserAnswers: { q1: 'v26.3', q2: 'Keep deps minimal' },
  });
  assert.equal(answered.label, 'Asked 2 questions');
  assert.equal(answered.detail, 'received 2 answers');

  const skipped = describeToolStep({
    id: 'a3',
    name: 'ask_user',
    arguments: { title: 'Setup' },
    status: 'rejected',
    askUserQuestions: questions,
  });
  assert.equal(skipped.label, 'Asked 2 questions');
  assert.equal(skipped.detail, 'skipped');
});

test('findActiveClarificationStep detects active awaiting ask_user step only while streaming', () => {
  const messages: ChatMessage[] = [
    { id: 'u1', role: 'user', content: 'Ask me questions', createdAt: 1 },
    {
      id: 'm1',
      role: 'assistant',
      content: '',
      createdAt: 2,
      agentSteps: [
        {
          id: 'ask-1',
          name: 'ask_user',
          arguments: { title: 'Server Update' },
          status: 'awaiting_approval',
          askUserQuestions: [{ id: 'ver', question: 'Which version?', options: ['26.3', '26.4'] }],
        },
      ],
    },
  ];

  const active = findActiveClarificationStep(messages, true);
  assert.ok(active);
  assert.equal(active.stepId, 'ask-1');
  assert.equal(active.title, 'Server Update');
  assert.equal(active.questions.length, 1);

  assert.equal(findActiveClarificationStep(messages, false), null);
});


