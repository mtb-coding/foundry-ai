import test from 'node:test';
import assert from 'node:assert/strict';
import type { AgentToolStep, InferenceSettings, WorkspaceFile } from '../types/harness';
import {
  buildToolCallSignature,
  groupToolStepsForDisplay,
  partitionToolCallBatches,
  runWithConcurrencyLimit,
  ToolLoopGuard,
} from './toolExecutionPlanner';
import { extractSubAgentTrace } from './subAgents';
import { runLiveOllamaAgentLoop } from './agentRunner';

const BASE_SETTINGS: InferenceSettings = {
  endpoint: 'http://127.0.0.1:11434',
  transport: 'proxy',
  demoMode: false,
  temperature: 0.2,
  topP: 0.9,
  topK: 40,
  numCtx: 32768,
  maxTokens: 2048,
  maxThinkingTokens: 0,
  autoApplyFiles: false,
  autoOpenArtifact: false,
  systemPreset: 'standard',
  customSystemPrompt: '',
  thinkEnabled: false,
  agentMode: true,
  maxAgentSteps: 8,
  requireCommandApproval: false,
  requireDeleteApproval: false,
  requirePatchApproval: false,
  autoApprovePatches: true,
  autoVerifyEnabled: false,
  autoVerifyCommand: 'auto',
  autoVerifyMaxRetries: 2,
  autoCompact: false,
  compactThresholdRatio: 0.72,
  memoryEnabled: false,
  embeddingModel: '',
  ragEnabled: false,
  ragTopK: 4,
  webToolsEnabled: true,
};

test('partitionToolCallBatches groups contiguous read-only calls and inserts barriers for mutating/interactive/MCP calls', () => {
  const calls = [
    { name: 'read_file', id: '1' },
    { name: 'search_code', id: '2' },
    { name: 'web_search', id: '3' },
    { name: 'patch_file', id: '4' },
    { name: 'read_file', id: '5' },
    { name: 'mcp__github__list_issues', id: '6' },
    { name: 'read_file', id: '7' },
    { name: 'fetch_url', id: '8' },
    { name: 'ask_user', id: '9' },
  ];

  const batches = partitionToolCallBatches(calls);
  assert.equal(batches.length, 6);
  assert.equal(batches[0].parallel, true);
  assert.deepEqual(batches[0].calls.map((c) => c.id), ['1', '2', '3']);
  assert.equal(batches[1].parallel, false);
  assert.deepEqual(batches[1].calls.map((c) => c.id), ['4']);
  assert.equal(batches[2].parallel, false);
  assert.deepEqual(batches[2].calls.map((c) => c.id), ['5']);
  assert.equal(batches[3].parallel, false);
  assert.deepEqual(batches[3].calls.map((c) => c.id), ['6']);
  assert.equal(batches[4].parallel, true);
  assert.deepEqual(batches[4].calls.map((c) => c.id), ['7', '8']);
  assert.equal(batches[5].parallel, false);
  assert.deepEqual(batches[5].calls.map((c) => c.id), ['9']);
});

test('runWithConcurrencyLimit caps active workers and preserves input ordering', async () => {
  const delays = [60, 10, 45, 5, 30];
  let active = 0;
  let maxActive = 0;

  const out = await runWithConcurrencyLimit(delays, 2, async (ms, idx) => {
    active += 1;
    maxActive = Math.max(maxActive, active);
    await new Promise((r) => setTimeout(r, ms));
    active -= 1;
    return `item-${idx}`;
  });

  assert.equal(maxActive, 2);
  assert.deepEqual(out, ['item-0', 'item-1', 'item-2', 'item-3', 'item-4']);
});

test('ToolLoopGuard canonicalizes args, catches repeated failures/reads, and resets after mutations', () => {
  assert.equal(
    buildToolCallSignature('read_file', { path: 'a.ts', start_line: 1 }),
    buildToolCallSignature('read_file', { start_line: 1, path: 'a.ts' })
  );

  const guard = new ToolLoopGuard();

  // In-turn read deduplication
  const seenTurn = new Set<string>();
  assert.equal(guard.checkBeforeExecution('read_file', { path: 'a.ts' }, seenTurn).action, 'allow');
  const dupTurn = guard.checkBeforeExecution('read_file', { path: 'a.ts' }, seenTurn);
  assert.equal(dupTurn.action, 'block');
  assert.match(dupTurn.reason || '', /Duplicate "read_file"/);

  // Repeated failing call: 1st fail -> no hint, 2nd fail -> hint, 3rd attempt -> blocked
  assert.equal(guard.checkBeforeExecution('patch_file', { path: 'a.ts', search: 'x', replace: 'y' }).action, 'allow');
  assert.equal(guard.recordResult('patch_file', { path: 'a.ts', search: 'x', replace: 'y' }, 'error').hint, undefined);

  assert.equal(guard.checkBeforeExecution('patch_file', { path: 'a.ts', search: 'x', replace: 'y' }).action, 'allow');
  const secondFail = guard.recordResult('patch_file', { path: 'a.ts', search: 'x', replace: 'y' }, 'error');
  assert.match(secondFail.hint || '', /failed twice/i);

  const thirdAttempt = guard.checkBeforeExecution('patch_file', { path: 'a.ts', search: 'x', replace: 'y' });
  assert.equal(thirdAttempt.action, 'block');
  assert.match(thirdAttempt.reason || '', /already failed 2 times/i);

  // Successful mutation bumps epoch and allows retrying previously blocked calls
  const mutOutcome = guard.recordResult('write_file', { path: 'a.ts', content: 'fixed' }, 'completed');
  assert.equal(mutOutcome.mutated, true);
  assert.equal(guard.currentMutationEpoch, 1);
  assert.equal(guard.checkBeforeExecution('patch_file', { path: 'a.ts', search: 'x', replace: 'y' }).action, 'allow');

  // Redundant read-only call repeated 3rd time without mutations is blocked
  guard.recordResult('read_file', { path: 'a.ts' }, 'completed');
  guard.recordResult('read_file', { path: 'a.ts' }, 'completed');
  const thirdRead = guard.checkBeforeExecution('read_file', { path: 'a.ts' });
  assert.equal(thirdRead.action, 'block');
  assert.match(thirdRead.reason || '', /already succeeded 2 times/i);

  // 4 consecutive varied errors trigger streak hint
  guard.bumpMutationEpoch();
  assert.equal(guard.recordResult('read_file', { path: 'm1.ts' }, 'error').hint, undefined);
  assert.equal(guard.recordResult('read_file', { path: 'm2.ts' }, 'error').hint, undefined);
  assert.equal(guard.recordResult('read_file', { path: 'm3.ts' }, 'error').hint, undefined);
  const streak = guard.recordResult('read_file', { path: 'm4.ts' }, 'error');
  assert.match(streak.hint || '', /4 consecutive tool calls have failed/i);
});

test('runLiveOllamaAgentLoop executes parallel read-only tools concurrently while preserving exact wire order and mutation barriers', async () => {
  let inFlight = 0;
  let maxInFlight = 0;
  let sawMultipleRunningInUpdate = false;
  let capturedToolMessages: Array<{ tool_call_id?: string; content: string }> = [];
  const files: Record<string, WorkspaceFile> = {
    'notes.txt': { path: 'notes.txt', content: 'original', language: 'text', updatedAt: 1, createdBy: 'user' },
  };

  const result = await runLiveOllamaAgentLoop({
    model: 'qwen2.5:7b',
    messages: [{ id: 'u1', role: 'user', content: 'Search three topics then update notes', createdAt: 1 }],
    settings: BASE_SETTINGS,
    workspaceFiles: files,
    signal: new AbortController().signal,
    onUpdate: (_text, liveSteps) => {
      const running = liveSteps.filter((s) => s.status === 'running' && Boolean(s.parallelBatchId));
      if (running.length >= 2) {
        sawMultipleRunningInUpdate = true;
      }
    },
    onUpsertFile: (p, c) => {
      files[p] = { path: p, content: c, language: 'text', updatedAt: 2, createdBy: 'model' };
    },
    execCommand: async () => ({ exitCode: 0, stdout: '', stderr: '' }),
    webActions: {
      search: async (query) => {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        // Intentionally make earlier queries slower to verify result ordering is preserved
        const delay = query === 'q1' ? 70 : query === 'q2' ? 40 : 10;
        await new Promise((r) => setTimeout(r, delay));
        inFlight -= 1;
        return {
          ok: true,
          query,
          engine: 'mock',
          results: [{ title: `Result for ${query}`, url: `https://example.com/${query}`, snippet: `Snippet ${query}` }],
        };
      },
      fetchUrl: async () => ({ ok: true, url: '', title: '', markdown: '' }),
    },
    streamTurn: (() => {
      let turn = 0;
      return async ({ wireMessages }) => {
        turn += 1;
        if (turn === 1) {
          return {
            text: '',
            thinking: '',
            toolCalls: [
              { id: 'call_1', function: { name: 'web_search', arguments: { query: 'q1' } } },
              { id: 'call_2', function: { name: 'web_search', arguments: { query: 'q2' } } },
              { id: 'call_3', function: { name: 'web_search', arguments: { query: 'q3' } } },
              { id: 'call_4', function: { name: 'write_file', arguments: { path: 'notes.txt', content: 'updated-after-search' } } },
              { id: 'call_5', function: { name: 'read_file', arguments: { path: 'notes.txt' } } },
            ],
            stats: {},
          };
        }
        capturedToolMessages = wireMessages
          .filter((m) => m.role === 'tool')
          .map((m) => ({ tool_call_id: m.tool_call_id, content: m.content }));
        return { text: 'All done.', thinking: '', toolCalls: [], stats: {} };
      };
    })(),
  });

  assert.equal(result.text, 'All done.');
  assert.ok(maxInFlight >= 2, `Expected parallel web_search execution (maxInFlight >= 2), got ${maxInFlight}`);
  assert.equal(sawMultipleRunningInUpdate, true, 'Expected live onUpdate snapshot with 2+ concurrent running steps');
  const batchId = result.steps[0].parallelBatchId;
  assert.ok(batchId, 'Expected parallelBatchId on parallel batch steps');
  assert.equal(result.steps[1].parallelBatchId, batchId);
  assert.equal(result.steps[2].parallelBatchId, batchId);
  assert.equal(typeof result.steps[0].parallelBatchDurationMs, 'number');
  assert.equal(result.steps[1].parallelBatchDurationMs, result.steps[0].parallelBatchDurationMs);
  assert.equal(result.steps[2].parallelBatchDurationMs, result.steps[0].parallelBatchDurationMs);
  assert.equal(result.steps[3].parallelBatchId, undefined);
  assert.equal(result.steps[4].parallelBatchId, undefined);
  assert.deepEqual(
    capturedToolMessages.map((m) => m.tool_call_id),
    ['call_1', 'call_2', 'call_3', 'call_4', 'call_5']
  );
  assert.match(capturedToolMessages[0].content, /Result for q1/);
  assert.match(capturedToolMessages[1].content, /Result for q2/);
  assert.match(capturedToolMessages[2].content, /Result for q3/);
  assert.match(capturedToolMessages[4].content, /updated-after-search/);
});

test('runLiveOllamaAgentLoop short-circuits stuck repeated failing tool calls and in-turn duplicate reads', async () => {
  const files: Record<string, WorkspaceFile> = {
    'app.ts': { path: 'app.ts', content: 'export const x = 1;\n', language: 'typescript', updatedAt: 1, createdBy: 'user' },
  };
  let turn = 0;

  const result = await runLiveOllamaAgentLoop({
    model: 'qwen2.5:7b',
    messages: [{ id: 'u1', role: 'user', content: 'Patch app.ts', createdAt: 1 }],
    settings: BASE_SETTINGS,
    workspaceFiles: files,
    signal: new AbortController().signal,
    onUpdate: () => {},
    onUpsertFile: () => {},
    execCommand: async () => ({ exitCode: 0, stdout: '', stderr: '' }),
    streamTurn: async () => {
      turn += 1;
      if (turn === 1) {
        // Duplicate read_file in the same turn
        return {
          text: '',
          thinking: '',
          toolCalls: [
            { id: 'r1', function: { name: 'read_file', arguments: { path: 'app.ts' } } },
            { id: 'r2', function: { name: 'read_file', arguments: { path: 'app.ts' } } },
          ],
          stats: {},
        };
      }
      if (turn <= 4) {
        // Same failing patch_file 3 turns in a row
        return {
          text: '',
          thinking: '',
          toolCalls: [
            {
              id: `p${turn}`,
              function: {
                name: 'patch_file',
                arguments: { path: 'app.ts', search: 'NON_EXISTENT_LINE', replace: 'export const x = 2;' },
              },
            },
          ],
          stats: {},
        };
      }
      return { text: 'Stopped repeating and explained blocker.', thinking: '', toolCalls: [], stats: {} };
    },
  });

  assert.equal(result.text, 'Stopped repeating and explained blocker.');
  // Turn 1: 1st read succeeded, 2nd identical read in same turn blocked
  assert.equal(result.steps[0].status, 'completed');
  assert.equal(result.steps[1].status, 'error');
  assert.match(result.steps[1].output || '', /\[Loop guard\] Duplicate "read_file"/);

  // Turns 2-4: 1st patch failed normally, 2nd failed with loop guard hint, 3rd blocked by loop guard
  assert.equal(result.steps[2].status, 'error');
  assert.doesNotMatch(result.steps[2].output || '', /\[Loop guard/);
  assert.equal(result.steps[3].status, 'error');
  assert.match(result.steps[3].output || '', /\[Loop guard hint:/);
  assert.equal(result.steps[4].status, 'error');
  assert.match(result.steps[4].output || '', /\[Loop guard\] Tool "patch_file" already failed 2 times/);
});

test('groupToolStepsForDisplay groups contiguous parallel batches, preserves barriers, and computes wall vs sum timing', () => {
  const steps: AgentToolStep[] = [
    { id: 's1', name: 'list_files', arguments: {}, status: 'completed', durationMs: 12 },
    { id: 's2', name: 'read_file', arguments: { path: 'a.ts' }, status: 'completed', durationMs: 40, parallelBatchId: 'b1', parallelBatchDurationMs: 65 },
    { id: 's3', name: 'read_file', arguments: { path: 'b.ts' }, status: 'completed', durationMs: 60, parallelBatchId: 'b1', parallelBatchDurationMs: 65 },
    { id: 's4', name: 'search_code', arguments: { query: 'foo' }, status: 'error', durationMs: 25, parallelBatchId: 'b1', parallelBatchDurationMs: 65 },
    { id: 's5', name: 'patch_file', arguments: { path: 'a.ts' }, status: 'completed', durationMs: 18 },
    { id: 's6', name: 'web_search', arguments: { query: 'x' }, status: 'running', parallelBatchId: 'b2', parallelBatchDurationMs: 10 },
    { id: 's7', name: 'web_search', arguments: { query: 'y' }, status: 'completed', durationMs: 30, parallelBatchId: 'b2', parallelBatchDurationMs: 10 },
    // Singleton batchId should stay a single step
    { id: 's8', name: 'read_file', arguments: { path: 'c.ts' }, status: 'completed', durationMs: 9, parallelBatchId: 'b-orphan' },
  ];

  const groups = groupToolStepsForDisplay(steps);
  assert.equal(groups.length, 5);
  assert.equal(groups[0].kind, 'single');
  assert.equal(groups[1].kind, 'parallel');
  if (groups[1].kind === 'parallel') {
    assert.equal(groups[1].batchId, 'b1');
    assert.equal(groups[1].steps.length, 3);
    assert.equal(groups[1].completedCount, 2);
    assert.equal(groups[1].errorCount, 1);
    assert.equal(groups[1].runningCount, 0);
    assert.equal(groups[1].wallDurationMs, 65);
    assert.equal(groups[1].sumDurationMs, 125);
  }
  assert.equal(groups[2].kind, 'single');
  assert.equal(groups[3].kind, 'parallel');
  if (groups[3].kind === 'parallel') {
    assert.equal(groups[3].batchId, 'b2');
    assert.equal(groups[3].runningCount, 1);
    assert.equal(groups[3].completedCount, 1);
    // Wall duration stays hidden while any step in the batch is still running
    assert.equal(groups[3].wallDurationMs, undefined);
  }
  assert.equal(groups[4].kind, 'single');
});

test('extractSubAgentTrace reports concurrent running tool count and preserves parallel batch metadata', () => {
  const trace = extractSubAgentTrace([
    { id: '1', name: 'read_file', arguments: { path: 'src/a.ts' }, status: 'running', parallelBatchId: 'pb1' },
    { id: '2', name: 'search_code', arguments: { query: 'auth' }, status: 'running', parallelBatchId: 'pb1' },
  ]);
  assert.equal(trace.activeTool, 'Running 2 tools in parallel');
  assert.equal(trace.steps[0].parallelBatchId, 'pb1');
  assert.equal(trace.steps[1].parallelBatchId, 'pb1');
});

test('runLiveOllamaAgentLoop injects mid-run steering notes on the next turn and records user_steering step', async () => {
  const files: Record<string, WorkspaceFile> = {
    'app.ts': { path: 'app.ts', content: 'export const x = 1;\n', language: 'typescript', updatedAt: 1, createdBy: 'user' },
  };
  let pendingNotes: string[] = [];
  let turn = 0;
  let capturedTurn2Messages: Array<{ role: string; content: string }> = [];

  const result = await runLiveOllamaAgentLoop({
    model: 'qwen2.5:7b',
    messages: [{ id: 'u1', role: 'user', content: 'Inspect app.ts and explain it', createdAt: 1 }],
    settings: BASE_SETTINGS,
    workspaceFiles: files,
    signal: new AbortController().signal,
    onUpdate: () => {},
    onUpsertFile: () => {},
    execCommand: async () => ({ exitCode: 0, stdout: '', stderr: '' }),
    consumeSteeringNotes: () => {
      const drained = pendingNotes;
      pendingNotes = [];
      return drained;
    },
    streamTurn: async ({ wireMessages }) => {
      turn += 1;
      if (turn === 1) {
        // User queues a live steering note while turn 1 is executing
        pendingNotes.push('Also mention TypeScript strict mode');
        return {
          text: '',
          thinking: '',
          toolCalls: [
            { id: 'r1', function: { name: 'read_file', arguments: { path: 'app.ts' } } },
          ],
          stats: {},
        };
      }
      capturedTurn2Messages = wireMessages.map((m) => ({ role: m.role, content: m.content }));
      return {
        text: 'Done with TypeScript strict mode noted.',
        thinking: '',
        toolCalls: [],
        stats: {},
      };
    },
  });

  assert.equal(turn, 2);
  assert.equal(result.text, 'Done with TypeScript strict mode noted.');
  const steerStep = result.steps.find((s) => s.name === 'user_steering');
  assert.ok(steerStep, 'Expected a user_steering step in result.steps');
  assert.equal(steerStep?.status, 'completed');
  assert.equal(steerStep?.output, 'Also mention TypeScript strict mode');
  const injectedWireMsg = capturedTurn2Messages.find(
    (m) => m.role === 'user' && m.content.includes('Live steering note from user')
  );
  assert.ok(injectedWireMsg, 'Expected live steering user wire message on turn 2');
  assert.match(injectedWireMsg!.content, /Also mention TypeScript strict mode/);
});

test('runLiveOllamaAgentLoop continues for one more turn if a steering note arrives during a text-only turn', async () => {
  let pendingNotes: string[] = [];
  let turn = 0;

  const result = await runLiveOllamaAgentLoop({
    model: 'qwen2.5:7b',
    messages: [{ id: 'u1', role: 'user', content: 'Draft a short greeting', createdAt: 1 }],
    settings: BASE_SETTINGS,
    workspaceFiles: {},
    signal: new AbortController().signal,
    onUpdate: () => {},
    onUpsertFile: () => {},
    execCommand: async () => ({ exitCode: 0, stdout: '', stderr: '' }),
    consumeSteeringNotes: () => {
      const drained = pendingNotes;
      pendingNotes = [];
      return drained;
    },
    streamTurn: async ({ wireMessages }) => {
      turn += 1;
      if (turn === 1) {
        pendingNotes.push('Make it rhyme');
        return { text: 'Hello there!', thinking: '', toolCalls: [], stats: {} };
      }
      assert.ok(
        wireMessages.some((m) => m.role === 'user' && m.content.includes('Make it rhyme'))
      );
      return { text: 'Hello friend, joy without end!', thinking: '', toolCalls: [], stats: {} };
    },
  });

  assert.equal(turn, 2);
  assert.equal(result.text, 'Hello friend, joy without end!');
  assert.equal(result.steps.filter((s) => s.name === 'user_steering').length, 1);
});

