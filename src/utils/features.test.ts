import test from 'node:test';
import assert from 'node:assert/strict';
import type { ChatMessage, InferenceSettings, StudioSession, WorkspaceFile } from '../types/harness';
import {
  buildHarnessSystemPrompt,
  buildHarnessTurnContext,
  parseAssistantResponse,
} from './harnessParser';
import { normalizeFollowUpList, parseFollowUpSuggestions } from './followUps';
import { formatNetworkOrTlsError } from '../../webTools';
import {
  computeContextBudget,
  paginateNumberedLines,
  truncateToolOutputSmart,
  validateToolCallArguments,
} from './contextBudget';
import {
  AGENT_TOOL_DEFINITIONS,
  executeWorkspaceTool,
  normalizeNativeToolCall,
  parseXmlToolCalls,
  runLiveOllamaAgentLoop,
} from './agentRunner';
import { normalizeSubAgentTasks } from './subAgents';
import {
  applyOpenAiSseChunk,
  convertWireMessagesToOpenAi,
  createOpenAiSseState,
  finalizeOpenAiToolCalls,
} from './openaiClient';
import { inferTurnRoutingTask, resolveRoutedModel } from './modelRouting';
import { normalizeSafeOpenAiBase } from '../../localSecurity';
import { FoundrySqliteStore } from '../../sqliteStore';
import { searchSessionsLocally } from './persistence';

const BASE_SETTINGS: InferenceSettings = {
  endpoint: 'http://127.0.0.1:11434',
  transport: 'proxy',
  demoMode: false,
  agentMode: true,
  maxAgentSteps: 6,
  requirePatchApproval: false,
  autoApprovePatches: true,
  requireCommandApproval: false,
  requireDeleteApproval: false,
  autoVerifyEnabled: false,
  autoVerifyCommand: 'auto',
  autoVerifyMaxRetries: 1,
  temperature: 0.2,
  topP: 0.9,
  topK: 40,
  numCtx: 16384,
  maxTokens: 2048,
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
  provider: 'ollama',
  openaiEndpoint: 'http://127.0.0.1:1234/v1',
  modelRouting: {
    enabled: true,
    fastModel: 'qwen2.5:1.5b',
    codingModel: 'qwen2.5-coder:14b',
    visionModel: 'qwen2.5-vl:7b',
  },
};

test('System prompt uses general-purpose assistant framing and keeps Plan Mode out of static system prompt', () => {
  const sysNormal = buildHarnessSystemPrompt('standard', '', {}, true, {
    subAgentsEnabled: true,
    planMode: false,
  });
  const sysPlan = buildHarnessSystemPrompt('standard', '', {}, true, {
    subAgentsEnabled: true,
    planMode: true,
  });

  assert.equal(/software engineer/i.test(sysNormal), false);
  assert.match(sysNormal, /general-purpose AI assistant/i);
  assert.match(sysNormal, /spawn_subagents/);
  // System prompt stays byte-identical between normal & plan mode for KV-cache reuse
  assert.equal(sysNormal, sysPlan);

  const planTurnCtx = buildHarnessTurnContext({}, true, { planMode: true });
  assert.match(planTurnCtx, /<plan_mode>/);
  assert.match(planTurnCtx, /<foundry_plan/);

  const parsed = parseAssistantResponse(
    'Here is the plan:\n<foundry_plan title="Migrate Storage">\n1. Add SQLite table\n2. Run migration\n</foundry_plan>',
    { isFinal: true }
  );
  assert.equal(parsed.plans.length, 1);
  assert.equal(parsed.plans[0].title, 'Migrate Storage');
  assert.match(parsed.plans[0].content, /Add SQLite table/);
  assert.equal(parsed.segments.some((s) => s.kind === 'plan'), true);
});

test('Follow-up parsing & normalization unpacks raw JSON array strings and malformed arrays into clean chips', () => {
  const fromWrapped = parseFollowUpSuggestions(
    '```json\n{"suggestions": ["Add unit tests for parser", "Export results to CSV", "Show performance metrics"]}\n```',
    3
  );
  assert.deepEqual(fromWrapped, [
    'Add unit tests for parser',
    'Export results to CSV',
    'Show performance metrics',
  ]);

  const fromSingleQuoted = parseFollowUpSuggestions(
    "['Compare local SQLite vs IndexedDB', 'Add FTS5 search tests',]",
    3
  );
  assert.deepEqual(fromSingleQuoted, [
    'Compare local SQLite vs IndexedDB',
    'Add FTS5 search tests',
  ]);

  const fromPersistedRawString = normalizeFollowUpList(
    ['["Suggestion one here", "Suggestion two here"]'],
    3
  );
  assert.deepEqual(fromPersistedRawString, ['Suggestion one here', 'Suggestion two here']);
});

test('Search SSL/TLS error classifier produces clean actionable messages', () => {
  const err = new Error('fetch failed') as Error & { cause?: { code?: string } };
  err.cause = { code: 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' };
  const res = formatNetworkOrTlsError(err, 'https://example.com');
  assert.equal(res.isTls, true);
  assert.match(res.message, /TLS\/SSL certificate error/i);
  assert.match(res.message, /UNABLE_TO_VERIFY_LEAF_SIGNATURE/);
});

test('Context budget computes per-category tokens, pagination, smart truncation, and schema validation', () => {
  const sys = buildHarnessSystemPrompt('standard', '', {}, true);
  const msgs: ChatMessage[] = [
    { id: 'u1', role: 'user', content: 'Inspect server.ts', createdAt: 1 },
    {
      id: 'a1',
      role: 'assistant',
      content: 'Checked the file.',
      createdAt: 2,
      agentSteps: [{ id: 's1', name: 'read_file', arguments: { path: 'server.ts' }, status: 'completed', output: 'x'.repeat(800) }],
    },
  ];
  const budget = computeContextBudget({
    systemPrompt: sys,
    tools: AGENT_TOOL_DEFINITIONS,
    messages: msgs,
    numCtx: 16384,
  });
  assert.ok(budget.categories.system > 0);
  assert.ok(budget.categories.tools > 0);
  assert.ok(budget.categories.history > 0);
  assert.ok(budget.categories.toolOutputs > 0);
  assert.equal(budget.status, 'healthy');

  const bigFile = Array.from({ length: 400 }, (_, i) => `const line_${i + 1} = ${i + 1};`).join('\n');
  const paged = paginateNumberedLines(bigFile, { toolCallHintPrefix: 'read_file(path="big.ts"' });
  assert.equal(paged.start, 1);
  assert.equal(paged.end, 250);
  assert.equal(paged.truncated, true);
  assert.match(paged.output, /start_line=251, end_line=400/);

  const truncated = truncateToolOutputSmart('HEADER\n' + 'a'.repeat(5000) + '\nFOOTER_ERROR', {
    maxChars: 800,
  });
  assert.match(truncated, /HEADER/);
  assert.match(truncated, /FOOTER_ERROR/);
  assert.match(truncated, /truncated/i);

  const badJson = validateToolCallArguments('read_file', {}, 'Unexpected end of JSON input', AGENT_TOOL_DEFINITIONS);
  assert.equal(badJson.valid, false);
  assert.match(badJson.error || '', /Invalid JSON arguments/);

  const missingReq = validateToolCallArguments('read_file', {}, undefined, AGENT_TOOL_DEFINITIONS);
  assert.equal(missingReq.valid, false);
  assert.match(missingReq.error || '', /missing required parameter "path"/);
});

test('Malformed JSON tool calls feed validation errors back for self-correction & write_file returns immediate diagnostics', async () => {
  const brokenNative = normalizeNativeToolCall({
    function: { name: 'read_file', arguments: '{"path": ' },
  });
  assert.ok(brokenNative.parseError);

  const brokenXml = parseXmlToolCalls('<tool_call>{"name": "read_file", "arguments": {bad}}</tool_call>');
  assert.equal(brokenXml.length, 1);
  assert.ok(brokenXml[0].parseError);

  // Immediate post-edit diagnostics on broken JSON/TS file
  const files: Record<string, WorkspaceFile> = {};
  const diagRes = await executeWorkspaceTool(
    'write_file',
    { path: 'broken.json', content: '{"a": 1, }' },
    {
      files,
      onUpsertFile: () => {},
    }
  );
  assert.equal(diagRes.status, 'completed');
  assert.match(diagRes.output, /Immediate Diagnostics/i);

  // End-to-end self-correction loop
  let turnIdx = 0;
  const seenToolFeedback: string[] = [];
  const loopRes = await runLiveOllamaAgentLoop({
    model: 'qwen2.5-coder:7b',
    messages: [{ id: 'u1', role: 'user', content: 'Read app.ts', createdAt: 1 }],
    settings: BASE_SETTINGS,
    workspaceFiles: {
      'app.ts': { path: 'app.ts', language: 'typescript', content: 'export const x = 42;', updatedAt: 1, createdBy: 'user' },
    },
    signal: new AbortController().signal,
    onUpdate: () => {},
    onUpsertFile: () => {},
    execCommand: async () => ({ exitCode: 0, stdout: '', stderr: '' }),
    streamTurn: async ({ wireMessages }) => {
      turnIdx += 1;
      for (const m of wireMessages) {
        if (m.role === 'tool') seenToolFeedback.push(m.content);
      }
      if (turnIdx === 1) {
        return {
          text: '',
          thinking: '',
          toolCalls: [{ function: { name: 'read_file', arguments: '{"path": ' } }],
          stats: {},
        };
      }
      if (turnIdx === 2) {
        return {
          text: '',
          thinking: '',
          toolCalls: [{ function: { name: 'read_file', arguments: { path: 'app.ts' } } }],
          stats: {},
        };
      }
      return { text: 'app.ts exports x = 42.', thinking: '', toolCalls: [], stats: {} };
    },
  });

  assert.equal(loopRes.text, 'app.ts exports x = 42.');
  assert.equal(loopRes.steps[0].status, 'error');
  assert.match(loopRes.steps[0].output || '', /Invalid JSON arguments/);
  assert.equal(loopRes.steps[1].status, 'completed');
  assert.ok(seenToolFeedback.some((s) => /Invalid JSON arguments/.test(s)));
});

test('Parallel isolated sub-agents enforce max 3 cap, Plan Mode read-only, and return concise summaries', async () => {
  const capped = normalizeSubAgentTasks(
    {
      tasks: [
        { role: 'A', task: 'Task A', mode: 'edit' },
        { role: 'B', task: 'Task B', mode: 'readonly' },
        { role: 'C', task: 'Task C' },
        { role: 'D', task: 'Task D' },
      ],
    },
    { forceReadOnly: true }
  );
  assert.equal(capped.tasks.length, 3);
  assert.equal(capped.cappedFrom, 4);
  assert.equal(capped.tasks.every((t) => t.mode === 'readonly'), true);

  let parentTurn = 0;
  let subCalls = 0;
  const loopRes = await runLiveOllamaAgentLoop({
    model: 'qwen2.5:14b',
    messages: [{ id: 'u1', role: 'user', content: 'Analyze auth and db modules in parallel', createdAt: 1 }],
    settings: BASE_SETTINGS,
    workspaceFiles: {
      'auth.ts': { path: 'auth.ts', language: 'typescript', content: 'export const auth = true;', updatedAt: 1, createdBy: 'user' },
      'db.ts': { path: 'db.ts', language: 'typescript', content: 'export const db = true;', updatedAt: 1, createdBy: 'user' },
    },
    planMode: true,
    signal: new AbortController().signal,
    onUpdate: () => {},
    onUpsertFile: () => {},
    execCommand: async () => ({ exitCode: 0, stdout: '', stderr: '' }),
    streamTurn: async ({ wireMessages, tools }) => {
      const lastUser = [...wireMessages].reverse().find((m) => m.role === 'user')?.content || '';
      if (lastUser.includes('<subagent_assignment')) {
        subCalls += 1;
        // Nested spawn_subagents MUST NOT be exposed to sub-agents
        const toolNames = (tools || []).map((t) => (t as { function: { name: string } }).function.name);
        assert.equal(toolNames.includes('spawn_subagents'), false);
        assert.equal(toolNames.includes('write_file'), false);
        return { text: `Finding from sub-agent #${subCalls}`, thinking: '', toolCalls: [], stats: {} };
      }
      parentTurn += 1;
      if (parentTurn === 1) {
        return {
          text: '',
          thinking: '',
          toolCalls: [
            {
              function: {
                name: 'spawn_subagents',
                arguments: {
                  tasks: [
                    { role: 'Auth Reviewer', task: 'Inspect auth.ts', mode: 'edit' },
                    { role: 'DB Reviewer', task: 'Inspect db.ts', mode: 'readonly' },
                  ],
                },
              },
            },
          ],
          stats: {},
        };
      }
      return {
        text: '<foundry_plan title="Refactor Auth & DB">\n1. Clean up auth.ts\n2. Clean up db.ts\n</foundry_plan>',
        thinking: '',
        toolCalls: [],
        stats: {},
      };
    },
  });

  assert.equal(subCalls, 2);
  assert.equal(loopRes.steps.length, 1);
  assert.equal(loopRes.steps[0].name, 'spawn_subagents');
  assert.equal(loopRes.steps[0].subAgents?.length, 2);
  assert.equal(loopRes.steps[0].subAgents?.[0].mode, 'readonly');
  assert.match(loopRes.steps[0].output || '', /Auth Reviewer/);
  assert.match(loopRes.steps[0].output || '', /DB Reviewer/);
});

test('OpenAI-compatible SSE parser, message converter, URL guard, and task model routing', () => {
  const sseState = createOpenAiSseState();
  applyOpenAiSseChunk(sseState, {
    choices: [{ delta: { reasoning_content: 'Thinking...' } }],
  });
  applyOpenAiSseChunk(sseState, {
    choices: [{ delta: { content: 'Hello ' } }],
  });
  applyOpenAiSseChunk(sseState, {
    choices: [
      {
        delta: {
          tool_calls: [{ index: 0, function: { name: 'read_file', arguments: '{"path":' } }],
        },
      },
    ],
  });
  applyOpenAiSseChunk(sseState, {
    choices: [
      {
        delta: {
          tool_calls: [{ index: 0, function: { arguments: '"a.ts"}' } }],
        },
        finish_reason: 'tool_calls',
      },
    ],
    usage: { prompt_tokens: 120, completion_tokens: 35 },
  });

  assert.equal(sseState.thinking, 'Thinking...');
  assert.equal(sseState.content, 'Hello ');
  assert.equal(sseState.promptTokens, 120);
  assert.equal(sseState.completionTokens, 35);
  const calls = finalizeOpenAiToolCalls(sseState);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].function.name, 'read_file');
  assert.equal(calls[0].function.arguments, '{"path":"a.ts"}');

  const wire = convertWireMessagesToOpenAi([
    { role: 'user', content: 'Look at this', images: ['AAAA'] },
  ]);
  assert.equal(Array.isArray(wire[0].content), true);

  assert.equal(normalizeSafeOpenAiBase('https://openrouter.ai/api/v1/'), 'https://openrouter.ai/api/v1');
  assert.equal(normalizeSafeOpenAiBase('http://169.254.169.254/latest'), null);

  assert.equal(inferTurnRoutingTask({ promptText: 'Describe image', hasImages: true }), 'vision');
  assert.equal(inferTurnRoutingTask({ promptText: 'Fix bug in server.ts' }), 'coding');
  assert.equal(inferTurnRoutingTask({ promptText: 'Summarize this history essay' }), 'chat');

  const fastRouted = resolveRoutedModel({
    task: 'fast',
    activeModel: 'qwen2.5:14b',
    settings: BASE_SETTINGS,
  });
  assert.equal(fastRouted.routed, true);
  assert.equal(fastRouted.model, 'qwen2.5:1.5b');
});

test('SQLite store persists sessions, files, routines, KV and supports FTS5 full-text search', () => {
  const store = new FoundrySqliteStore(':memory:');
  try {
    const sampleSession: StudioSession = {
      id: 'sess-1',
      title: 'SQLite Migration Plan',
      updatedAt: 1700000000000,
      model: 'qwen2.5:14b',
      files: {
        'src/db.ts': {
          path: 'src/db.ts',
          language: 'typescript',
          content: 'export const dbEngine = "sqlite";',
          updatedAt: 1700000000000,
          createdBy: 'model',
        },
      },
      messages: [
        {
          id: 'm1',
          role: 'user',
          content: 'How do we configure WAL mode and FTS5 full-text indexing in node:sqlite?',
          createdAt: 1700000000000,
        },
      ],
      artifactVersions: {},
    };

    store.saveSessions([sampleSession as unknown as Record<string, unknown> & { id: string }]);
    store.saveKv('foundry_theme_v1', 'dark');
    store.saveRoutines([
      { id: 'r1', name: 'Daily Digest', enabled: true, nextRunAt: 1700000005000, prompt: 'Summarize' },
    ]);

    const state = store.getFullState();
    assert.equal(state.engine, 'sqlite');
    assert.equal(state.sessions.length, 1);
    assert.equal(state.routines.length, 1);
    assert.equal(state.kv['foundry_theme_v1'], 'dark');

    const hits = store.searchHistory('FTS5 indexing');
    assert.equal(hits.length, 1);
    assert.equal(hits[0].sessionId, 'sess-1');
    assert.match(hits[0].snippet, /FTS5/);

    const localHits = searchSessionsLocally('WAL FTS5', [sampleSession]);
    assert.equal(localHits.length, 1);
    assert.equal(localHits[0].messageId, 'm1');
  } finally {
    store.close();
  }
});
