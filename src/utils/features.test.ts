import test from 'node:test';
import assert from 'node:assert/strict';
import type { ChatMessage, InferenceSettings, StudioSession, WorkspaceFile } from '../types/harness';
import {
  buildHarnessSystemPrompt,
  buildHarnessTurnContext,
  parseAssistantResponse,
  shouldApplyInlineWorkspaceMutation,
} from './harnessParser';
import { normalizeFollowUpList, parseFollowUpSuggestions } from './followUps';
import { ensureNodeSystemCaCertificates, formatNetworkOrTlsError } from '../../server/lib/webTools';
import {
  buildMultiLineToolOutputDigest,
  computeContextBudget,
  paginateNumberedLines,
  pruneHistoricalToolMessages,
  truncateToolOutputSmart,
  validateToolCallArguments,
} from './contextBudget';
import {
  AGENT_TOOL_DEFINITIONS,
  executeWorkspaceTool,
  filterActiveAgentTools,
  formatAskUserAnswersForModel,
  normalizeAskUserQuestions,
  normalizeNativeToolCall,
  parseXmlToolCalls,
  runLiveOllamaAgentLoop,
} from './agentRunner';
import {
  detectSubAgentFileConflicts,
  extractSubAgentTrace,
  formatSubAgentBatchReport,
  normalizeSubAgentTasks,
} from './subAgents';
import { BUILT_IN_SKILLS } from './skillStore';
import {
  applyOpenAiSseChunk,
  convertWireMessagesToOpenAi,
  createOpenAiSseState,
  finalizeOpenAiToolCalls,
} from './openaiClient';
import { inferTurnRoutingTask, resolveRoutedModel } from './modelRouting';
import { normalizeSafeOpenAiBase } from '../../server/lib/localSecurity';
import { FoundrySqliteStore } from '../../server/lib/sqliteStore';
import { searchSessionsLocally } from './persistence';
import { normalizeFilePath } from './workspaceTree';
import {
  buildCompactionPrompt,
  estimateConversationTokens,
  planContextCompaction,
} from './contextCompaction';
import { chunkWorkspaceFile } from './embeddings';
import {
  buildMcpToolName,
  formatMcpCallResult,
  isMcpToolName,
  validateMcpServerConfig,
} from '../../server/lib/mcpBridge';
import { mcpToolToSchemaDefinition } from './mcpClient';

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

  // Empty-string replace (line deletion) and empty-string content (empty file) must pass validation
  assert.equal(
    validateToolCallArguments(
      'patch_file',
      { path: 'a.ts', search: 'unused();\n', replace: '' },
      undefined,
      AGENT_TOOL_DEFINITIONS
    ).valid,
    true
  );
  assert.equal(
    validateToolCallArguments(
      'patch_artifact',
      { id: 'art-1', search: 'old line', replace: '' },
      undefined,
      AGENT_TOOL_DEFINITIONS
    ).valid,
    true
  );
  assert.equal(
    validateToolCallArguments('write_file', { path: '__init__.py', content: '' }, undefined, AGENT_TOOL_DEFINITIONS)
      .valid,
    true
  );
  assert.equal(
    validateToolCallArguments(
      'write_artifact',
      { title: 'Interactive Chart', type: 'react', content: 'export default function App() { return null; }' },
      undefined,
      AGENT_TOOL_DEFINITIONS
    ).valid,
    true
  );
  assert.equal(
    validateToolCallArguments('write_artifact', { title: 'Empty' }, undefined, AGENT_TOOL_DEFINITIONS).valid,
    false
  );
  // Missing replace/content or empty search/path must still fail
  assert.equal(
    validateToolCallArguments('patch_file', { path: 'a.ts', search: 'x' }, undefined, AGENT_TOOL_DEFINITIONS).valid,
    false
  );
  assert.equal(
    validateToolCallArguments('patch_file', { path: 'a.ts', search: '', replace: 'y' }, undefined, AGENT_TOOL_DEFINITIONS)
      .valid,
    false
  );

  // routine_create / routine_update accept both string and numeric day_of_week, reject booleans
  assert.equal(
    validateToolCallArguments(
      'routine_create',
      { name: 'Weekly check', prompt: 'Summarize updates', cadence: 'weekly', day_of_week: 1 },
      undefined,
      AGENT_TOOL_DEFINITIONS
    ).valid,
    true
  );
  assert.equal(
    validateToolCallArguments(
      'routine_update',
      { target: 'Weekly check', day_of_week: 'monday' },
      undefined,
      AGENT_TOOL_DEFINITIONS
    ).valid,
    true
  );
  assert.equal(
    validateToolCallArguments(
      'routine_create',
      { name: 'Weekly check', prompt: 'Summarize updates', cadence: 'weekly', day_of_week: true },
      undefined,
      AGENT_TOOL_DEFINITIONS
    ).valid,
    false
  );
  assert.equal(
    validateToolCallArguments(
      'code_intel',
      { action: 'repo_map', path_filter: 'src/', max_files: 50, run_tsc: false, max_results: 20 },
      undefined,
      AGENT_TOOL_DEFINITIONS
    ).valid,
    true
  );
  assert.equal(
    validateToolCallArguments(
      'terminal',
      { action: 'read', id: 'term-1', name: 'dev', since_offset: 128, tail_lines: 60 },
      undefined,
      AGENT_TOOL_DEFINITIONS
    ).valid,
    true
  );
  assert.equal(
    validateToolCallArguments(
      'inspect_browser',
      {
        url: 'http://localhost:3000',
        width: 1440,
        height: 900,
        wait_ms: 500,
        actions: [{ type: 'click', selector: 'button#start' }, { type: 'wait', ms: 250 }],
      },
      undefined,
      AGENT_TOOL_DEFINITIONS
    ).valid,
    true
  );

  // Every tool parameter across AGENT_TOOL_DEFINITIONS has a description, and every array schema defines items
  for (const tool of AGENT_TOOL_DEFINITIONS) {
    assert.ok(tool.function.description && tool.function.description.trim().length > 0, `${tool.function.name} description`);
    const props = (tool.function.parameters?.properties || {}) as Record<
      string,
      { type?: string; description?: string; items?: Record<string, unknown> } | undefined
    >;
    for (const [propName, prop] of Object.entries(props)) {
      if (!prop) continue;
      assert.ok(
        prop.description && prop.description.trim().length > 0,
        `${tool.function.name}.${propName} missing description`
      );
      if (prop.type === 'array') {
        assert.ok(
          prop.items && typeof prop.items === 'object',
          `${tool.function.name}.${propName} array schema missing items`
        );
      }
    }
  }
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

  // llama-server emits `timings` (including cache_n and predicted_per_second) when OpenAI `usage` is absent
  const llamaState = createOpenAiSseState();
  applyOpenAiSseChunk(llamaState, {
    choices: [{ delta: { content: 'Aurora' }, finish_reason: 'stop' }],
    timings: {
      prompt_n: 512,
      predicted_n: 128,
      predicted_per_second: 64.26,
      cache_n: 384,
    },
  });
  assert.equal(llamaState.promptTokens, 512);
  assert.equal(llamaState.completionTokens, 128);
  assert.equal(llamaState.predictedPerSecond, 64.3);
  assert.equal(llamaState.cachedPromptTokens, 384);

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

test('Startup context budget stays lean (<15% of 32K) while keeping static prompt and active tool filtering accurate', () => {
  const activeTools = filterActiveAgentTools({
    workspaceReadOnly: false,
    webToolsEnabled: true,
    semanticSearchEnabled: false,
    memoryEnabled: true,
    routinesEnabled: true,
    hasEnabledSkills: true,
    skillsWriteEnabled: true,
    readImageEnabled: false,
    compactContextEnabled: true,
    allowSubAgents: true,
  });
  const planTools = filterActiveAgentTools({
    workspaceReadOnly: true,
    webToolsEnabled: true,
    semanticSearchEnabled: false,
    memoryEnabled: true,
    routinesEnabled: true,
    hasEnabledSkills: true,
    skillsWriteEnabled: true,
    readImageEnabled: false,
    compactContextEnabled: true,
    allowSubAgents: true,
  });

  const activeNames = activeTools.map((t) => t.function.name);
  const planNames = planTools.map((t) => t.function.name);
  assert.equal(activeNames.includes('semantic_search'), false);
  assert.equal(activeNames.includes('read_image'), false);
  assert.equal(activeNames.includes('write_file'), true);
  assert.equal(planNames.includes('write_file'), false);
  assert.equal(planNames.includes('patch_file'), false);
  assert.equal(planNames.includes('delete_file'), false);
  assert.equal(planNames.includes('run_command'), false);
  assert.equal(planNames.includes('read_file'), true);
  assert.equal(planNames.includes('spawn_subagents'), true);

  const disabledWorkspaceTools = filterActiveAgentTools({
    workspaceAccessDisabled: true,
    webToolsEnabled: true,
    memoryEnabled: true,
  });
  const disabledNames = disabledWorkspaceTools.map((t) => t.function.name);
  assert.equal(disabledNames.includes('inspect_browser'), false);
  assert.equal(disabledNames.includes('terminal'), false);
  assert.equal(disabledNames.includes('code_intel'), false);
  assert.equal(disabledNames.includes('web_search'), true);

  const staticSys = buildHarnessSystemPrompt('standard', '', {}, true, {
    skills: BUILT_IN_SKILLS,
    memoryEnabled: true,
    webToolsEnabled: true,
    subAgentsEnabled: true,
    visionSupported: false,
  });

  const budget = computeContextBudget({
    systemPrompt: staticSys,
    tools: activeTools,
    messages: [],
    numCtx: 32768,
  });

  // Previously empty conversations started at 7,078 / 32,768 tokens (22%)
  assert.ok(budget.totalUsed < 4500, `Expected startup tokens < 4500, got ${budget.totalUsed}`);
  assert.ok(budget.percentUsed < 15, `Expected startup percent < 15%, got ${budget.percentUsed}%`);
  // Proactive memory saving & tool workflow disambiguation present in static prompt
  assert.match(staticSys, /Prefer tool calls .* over inline <foundry_\*> tags/i);
  assert.match(staticSys, /Proactively call memory_write/i);
  assert.match(staticSys, /Proactively save durable user preferences/i);
  assert.match(staticSys, /write_skill\/delete_skill only for reusable multi-step/i);
  assert.match(staticSys, /Call compact_context only when/i);
  assert.match(staticSys, /Use routine_\* tools only when/i);
});

test('Plan Mode inline workspace mutation guard blocks foundry_file and foundry_patch writes', () => {
  assert.deepEqual(
    shouldApplyInlineWorkspaceMutation({ readOnly: true, autoApplyFiles: true, isFinal: false }),
    { allowFileWrites: false, allowPatches: false }
  );
  assert.deepEqual(
    shouldApplyInlineWorkspaceMutation({ readOnly: true, autoApplyFiles: true, isFinal: true }),
    { allowFileWrites: false, allowPatches: false }
  );
  assert.deepEqual(
    shouldApplyInlineWorkspaceMutation({ readOnly: false, autoApplyFiles: false, isFinal: false }),
    { allowFileWrites: false, allowPatches: true }
  );
  assert.deepEqual(
    shouldApplyInlineWorkspaceMutation({ readOnly: false, autoApplyFiles: true, isFinal: true }),
    { allowFileWrites: true, allowPatches: true }
  );
});

test('Node system CA trust helper loads merged root certificates safely without disabling TLS', () => {
  const result = ensureNodeSystemCaCertificates({ force: true, env: {} });
  assert.equal(typeof result.applied, 'boolean');
  assert.equal(typeof result.totalCerts, 'number');
  if (result.applied) {
    assert.ok(result.totalCerts >= result.defaultCerts);
  }
});

test('Parallel sub-agents populate chronological tool trace, modified files, and edit overlap warnings', async () => {
  const files: Record<string, WorkspaceFile> = {
    'shared.ts': {
      path: 'shared.ts',
      language: 'typescript',
      content: 'export const v = 1;\n',
      updatedAt: 1,
      createdBy: 'user',
    },
  };

  // Pure helpers check
  const trace = extractSubAgentTrace([
    { id: '1', name: 'read_file', arguments: { path: 'shared.ts' }, status: 'completed', durationMs: 12 },
    { id: '2', name: 'write_file', arguments: { path: 'shared.ts', content: 'x' }, status: 'running' },
  ]);
  assert.equal(trace.steps.length, 2);
  assert.equal(trace.steps[0].target, 'shared.ts');
  assert.equal(trace.activeTool, 'write_file · shared.ts');

  const conflicts = detectSubAgentFileConflicts([
    {
      id: 'a',
      role: 'Agent A',
      task: 'Update shared.ts',
      mode: 'edit',
      model: 'qwen2.5:14b',
      status: 'completed',
      toolCount: 1,
      modifiedFiles: ['shared.ts'],
    },
    {
      id: 'b',
      role: 'Agent B',
      task: 'Also update shared.ts',
      mode: 'edit',
      model: 'qwen2.5:14b',
      status: 'completed',
      toolCount: 1,
      modifiedFiles: ['shared.ts'],
    },
  ]);
  assert.deepEqual(conflicts.get('shared.ts'), ['Agent A', 'Agent B']);

  const report = formatSubAgentBatchReport([
    {
      id: 'a',
      role: 'Agent A',
      task: 'Update shared.ts',
      mode: 'edit',
      model: 'qwen2.5:14b',
      status: 'completed',
      toolCount: 1,
      modifiedFiles: ['shared.ts'],
      summary: 'Updated A',
    },
    {
      id: 'b',
      role: 'Agent B',
      task: 'Also update shared.ts',
      mode: 'edit',
      model: 'qwen2.5:14b',
      status: 'completed',
      toolCount: 1,
      modifiedFiles: ['shared.ts'],
      summary: 'Updated B',
    },
  ]);
  assert.match(report, /Parallel Edit Overlap Warning/);
  assert.match(report, /edited: shared\.ts/);

  // End-to-end parallel edit sub-agents in agent loop
  let parentTurn = 0;
  const subTurns = new Map<string, number>();
  const loopRes = await runLiveOllamaAgentLoop({
    model: 'qwen2.5:14b',
    messages: [{ id: 'u1', role: 'user', content: 'Edit shared.ts in parallel', createdAt: 1 }],
    settings: BASE_SETTINGS,
    workspaceFiles: files,
    planMode: false,
    signal: new AbortController().signal,
    onUpdate: () => {},
    onUpsertFile: (filePath, content, language) => {
      files[filePath] = {
        path: filePath,
        content,
        language: language || 'typescript',
        updatedAt: Date.now(),
        createdBy: 'model',
      };
    },
    execCommand: async () => ({ exitCode: 0, stdout: '', stderr: '' }),
    streamTurn: async ({ wireMessages }) => {
      const lastUser = [...wireMessages].reverse().find((m) => m.role === 'user')?.content || '';
      const roleMatch = lastUser.match(/role="([^"]+)"/);
      if (roleMatch) {
        const role = roleMatch[1];
        const count = (subTurns.get(role) || 0) + 1;
        subTurns.set(role, count);
        if (count === 1) {
          return {
            text: '',
            thinking: '',
            toolCalls: [
              {
                function: {
                  name: 'write_file',
                  arguments: { path: 'shared.ts', content: `export const v = "${role}";\n` },
                },
              },
            ],
            stats: {},
          };
        }
        return {
          text: `${role} updated shared.ts.`,
          thinking: `Checking shared.ts for ${role}.`,
          toolCalls: [],
          stats: {},
        };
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
                    { role: 'Worker One', task: 'Edit shared.ts', mode: 'edit' },
                    { role: 'Worker Two', task: 'Edit shared.ts too', mode: 'edit' },
                  ],
                },
              },
            },
          ],
          stats: {},
        };
      }
      return { text: 'Both sub-agents finished.', thinking: '', toolCalls: [], stats: {} };
    },
  });

  const subStep = loopRes.steps.find((s) => s.name === 'spawn_subagents');
  assert.ok(subStep);
  assert.equal(subStep.subAgents?.length, 2);
  for (const sa of subStep.subAgents || []) {
    assert.equal(sa.status, 'completed');
    assert.ok(typeof sa.startedAt === 'number');
    assert.deepEqual(sa.modifiedFiles, ['shared.ts']);
    assert.equal(sa.steps?.length, 1);
    assert.equal(sa.steps?.[0].name, 'write_file');
    assert.equal(sa.steps?.[0].target, 'shared.ts');
    assert.equal(sa.toolSteps?.length, 1);
    assert.equal(sa.toolSteps?.[0].name, 'write_file');
    assert.match(sa.fullText || '', /updated shared\.ts/);
    assert.match(sa.thinking || '', /Checking shared\.ts/);
    assert.match(sa.conflictWarning || '', /shared\.ts/);
  }
});

test('Schema-aware coercion, OpenAI tool_call_id & XML fallback safety, path guards, and prompt/tool parity', async () => {
  // 1. XML/stringified booleans, numbers, and arrays coerce cleanly without touching string params
  const boolCoerce = validateToolCallArguments(
    'search_code',
    { query: 'foo', case_sensitive: 'false', max_results: '15' },
    undefined,
    AGENT_TOOL_DEFINITIONS
  );
  assert.equal(boolCoerce.valid, true);
  assert.strictEqual(boolCoerce.coercedArgs?.case_sensitive, false);
  assert.strictEqual(boolCoerce.coercedArgs?.max_results, 15);

  const arrayCoerce = validateToolCallArguments(
    'spawn_subagents',
    { tasks: '[{"role":"Audit","task":"Check routes","mode":"readonly"}]' },
    undefined,
    AGENT_TOOL_DEFINITIONS
  );
  assert.equal(arrayCoerce.valid, true);
  assert.equal(Array.isArray(arrayCoerce.coercedArgs?.tasks), true);

  const stringPreserved = validateToolCallArguments(
    'write_file',
    { path: 'flag.txt', content: 'false' },
    undefined,
    AGENT_TOOL_DEFINITIONS
  );
  assert.equal(stringPreserved.valid, true);
  assert.strictEqual(stringPreserved.coercedArgs?.content, 'false');

  // 2. OpenAI streaming preserves real server tool_call IDs and wraps orphan XML-fallback tool results
  const sse = createOpenAiSseState();
  applyOpenAiSseChunk(sse, {
    choices: [
      {
        delta: {
          tool_calls: [{ index: 0, id: 'call_real_99', function: { name: 'read_file', arguments: '{"path":"a.ts"}' } }],
        },
      },
    ],
  });
  const finalized = finalizeOpenAiToolCalls(sse);
  assert.equal(finalized[0].id, 'call_real_99');

  const openAiNativeWire = convertWireMessagesToOpenAi([
    { role: 'assistant', content: '', tool_calls: finalized },
    { role: 'tool', content: '1 | const a = 1;' },
  ]);
  assert.equal((openAiNativeWire[0].tool_calls as Array<{ id: string }>)[0].id, 'call_real_99');
  assert.equal(openAiNativeWire[1].role, 'tool');
  assert.equal(openAiNativeWire[1].tool_call_id, 'call_real_99');

  const openAiXmlFallbackWire = convertWireMessagesToOpenAi([
    { role: 'assistant', content: '<tool_call><function=read_file><parameter=path>a.ts</parameter></function></tool_call>' },
    { role: 'tool', content: '1 | const a = 1;' },
  ]);
  assert.equal(openAiXmlFallbackWire[1].role, 'user');
  assert.match(String(openAiXmlFallbackWire[1].content), /<tool_result>/);

  // 3. Path normalization strips ./ and ., list_files/find_files respect folder boundaries, write_file blocks ..
  assert.equal(normalizeFilePath('./src/App.tsx'), 'src/App.tsx');
  assert.equal(normalizeFilePath('.'), '');

  const wsFiles: Record<string, WorkspaceFile> = {
    'src/app.ts': { path: 'src/app.ts', language: 'typescript', content: 'export const a = 1;', updatedAt: 1, createdBy: 'user' },
    'src-old/legacy.ts': { path: 'src-old/legacy.ts', language: 'typescript', content: 'export const old = 1;', updatedAt: 1, createdBy: 'user' },
  };
  const listed = await executeWorkspaceTool('list_files', { directory: './src' }, { files: wsFiles, onUpsertFile: () => {} });
  assert.equal(listed.status, 'completed');
  assert.match(listed.output, /src\/app\.ts/);
  assert.doesNotMatch(listed.output, /src-old\/legacy\.ts/);

  const readDotSlash = await executeWorkspaceTool('read_file', { path: './src/app.ts' }, { files: wsFiles, onUpsertFile: () => {} });
  assert.equal(readDotSlash.status, 'completed');
  assert.match(readDotSlash.output, /export const a = 1/);

  const traversalWrite = await executeWorkspaceTool(
    'write_file',
    { path: '../escape.txt', content: 'nope' },
    { files: wsFiles, onUpsertFile: () => {} }
  );
  assert.equal(traversalWrite.status, 'error');

  // 4. runLiveOllamaAgentLoop syncs system prompt tool list 1:1 with activeTools (e.g. inside sub-agents/routines)
  let capturedSystemPrompt = '';
  let capturedToolNames: string[] = [];
  await runLiveOllamaAgentLoop({
    model: 'qwen2.5:7b',
    messages: [{ id: 'u1', role: 'user', content: 'Check files', createdAt: 1 }],
    settings: BASE_SETTINGS,
    workspaceFiles: wsFiles,
    enableFindFiles: true,
    allowSubAgents: false,
    signal: new AbortController().signal,
    onUpdate: () => {},
    onUpsertFile: () => {},
    execCommand: async () => ({ exitCode: 0, stdout: '', stderr: '' }),
    streamTurn: async ({ wireMessages, tools }) => {
      capturedSystemPrompt = wireMessages[0]?.content || '';
      capturedToolNames = ((tools || []) as Array<{ function: { name: string } }>).map((t) => t.function.name);
      return { text: 'Checked.', thinking: '', toolCalls: [], stats: {} };
    },
  });
  assert.equal(capturedToolNames.includes('find_files'), true);
  assert.equal(capturedToolNames.includes('compact_context'), false);
  assert.equal(capturedToolNames.includes('routine_create'), false);
  assert.equal(capturedToolNames.includes('write_skill'), false);
  assert.match(capturedSystemPrompt, /\bfind_files\b/);
  assert.doesNotMatch(capturedSystemPrompt, /\bcompact_context\b/);
  assert.doesNotMatch(capturedSystemPrompt, /\broutine_create\b/);
  assert.doesNotMatch(capturedSystemPrompt, /\bwrite_skill\b/);
});

test('Audit #1 & #7: SQLite incremental session writes skip unchanged rows and sync normalized routine runs', () => {
  const store = new FoundrySqliteStore(':memory:');
  try {
    const s1: StudioSession = {
      id: 'sess-inc-1',
      title: 'Session One',
      updatedAt: 1000,
      model: 'qwen2.5:7b',
      messages: [{ id: 'm1', role: 'user', content: 'Hello world', createdAt: 1000 }],
      files: {},
      artifactVersions: {},
    };
    const s2: StudioSession = {
      id: 'sess-inc-2',
      title: 'Session Two',
      updatedAt: 2000,
      model: 'qwen2.5:7b',
      messages: [{ id: 'm2', role: 'user', content: 'Second session', createdAt: 2000 }],
      files: {},
      artifactVersions: {},
    };

    const first = store.saveSessions([
      s1 as unknown as Record<string, unknown> & { id: string },
      s2 as unknown as Record<string, unknown> & { id: string },
    ]);
    assert.equal(first.updated, 2);
    assert.equal(first.skipped, 0);

    // Identical save should skip both sessions
    const second = store.saveSessions([
      s1 as unknown as Record<string, unknown> & { id: string },
      s2 as unknown as Record<string, unknown> & { id: string },
    ]);
    assert.equal(second.updated, 0);
    assert.equal(second.skipped, 2);

    // Modifying only s2 updates 1 and skips 1
    const s2Updated: StudioSession = { ...s2, title: 'Session Two Edited', updatedAt: 3000 };
    const third = store.saveSessions([
      s1 as unknown as Record<string, unknown> & { id: string },
      s2Updated as unknown as Record<string, unknown> & { id: string },
    ]);
    assert.equal(third.updated, 1);
    assert.equal(third.skipped, 1);

    // Background routine run persistence normalizes & mirrors to KV + getRoutineRuns()
    store.recordRoutineRun(
      'rt-daily',
      {
        id: 'run-bg-1',
        routineId: 'rt-daily',
        routineName: 'Daily Digest',
        prompt: 'Summarize recent notes',
        status: 'completed',
        trigger: 'scheduled',
        startedAt: 5000,
        completedAt: 5400,
        output: 'All systems nominal.',
        model: 'qwen2.5:7b',
      },
      {
        id: 'rt-daily',
        name: 'Daily Digest',
        prompt: 'Summarize recent notes',
        enabled: true,
        lastRunAt: 5400,
        lastStatus: 'completed',
      }
    );
    const runs = store.getRoutineRuns(10);
    assert.equal(runs.length, 1);
    assert.equal(runs[0].id, 'run-bg-1');
    assert.equal(runs[0].routineId, 'rt-daily');
    assert.equal(runs[0].routineName, 'Daily Digest');
    assert.equal(runs[0].trigger, 'scheduled');
    assert.equal(runs[0].completedAt, 5400);

    const kv = store.getAllKv();
    const kvRuns = kv['foundry_routine_runs_v1'] as Array<{ id: string }>;
    assert.ok(Array.isArray(kvRuns));
    assert.equal(kvRuns[0]?.id, 'run-bg-1');
  } finally {
    store.close();
  }
});

test('Audit #4: Compaction excludes historical agentSteps, accounts for overheadTokens, and generalizes summary prompt', () => {
  const msgs: ChatMessage[] = [
    { id: 'u1', role: 'user', content: 'Hello', createdAt: 1 },
    {
      id: 'a1',
      role: 'assistant',
      content: 'Done!',
      createdAt: 2,
      agentSteps: [
        {
          id: 'st-1',
          name: 'read_file',
          arguments: { path: 'big.txt' },
          status: 'completed',
          output: 'x'.repeat(20_000),
        },
      ],
    },
    { id: 'u2', role: 'user', content: 'Next question', createdAt: 3 },
    { id: 'a2', role: 'assistant', content: 'Answer', createdAt: 4 },
  ];

  const tokensWithoutOverhead = estimateConversationTokens(msgs);
  assert.ok(
    tokensWithoutOverhead < 500,
    `Historical agentSteps should not bloat estimateConversationTokens (got ${tokensWithoutOverhead})`
  );

  const planWithOverhead = planContextCompaction({
    messages: msgs,
    numCtx: 8192,
    thresholdRatio: 0.7,
    keepRecentCount: 2,
    overheadTokens: 6000,
  });
  assert.equal(planWithOverhead.needsCompaction, true);
  assert.ok(planWithOverhead.estimatedTokens >= 6000);

  const prompt = buildCompactionPrompt(undefined, msgs.slice(0, 2));
  assert.doesNotMatch(prompt, /software-engineering/i);
  assert.match(prompt, /working notes/i);
});

test('Audit #5: Model routing does not misroute ordinary prose with abbreviations or domains to coding', () => {
  assert.equal(
    inferTurnRoutingTask({ promptText: 'Write a memo, e.g. summarizing Q3 results and Dr. Lee feedback.' }),
    'chat'
  );
  assert.equal(
    inferTurnRoutingTask({ promptText: 'Check google.com and i.e. compare pricing tiers for v2.0.' }),
    'chat'
  );
  assert.equal(
    inferTurnRoutingTask({ promptText: 'Explain what happened in 1998. Also list 3 books.' }),
    'chat'
  );
  assert.equal(inferTurnRoutingTask({ promptText: 'Fix the TypeScript bug in src/server.ts' }), 'coding');
  assert.equal(
    inferTurnRoutingTask({ promptText: 'Refactor utils/parser.py to handle edge cases' }),
    'coding'
  );
});

test('Audit #8: Context budget calibrates totalUsed from latest promptEvalCount when available', () => {
  const uncalibrated = computeContextBudget({
    systemPrompt: 'You are helpful.',
    messages: [
      { id: 'u1', role: 'user', content: 'Hi', createdAt: 1 },
      { id: 'a1', role: 'assistant', content: 'Hello!', createdAt: 2 },
    ],
    numCtx: 32768,
  });
  assert.equal(uncalibrated.calibrated, false);

  const calibrated = computeContextBudget({
    systemPrompt: 'You are helpful.',
    messages: [
      { id: 'u1', role: 'user', content: 'Hi', createdAt: 1 },
      {
        id: 'a1',
        role: 'assistant',
        content: 'Hello there, how can I help?',
        createdAt: 2,
        stats: { promptEvalCount: 4200, evalCount: 20 },
      },
    ],
    numCtx: 32768,
  });
  assert.equal(calibrated.calibrated, true);
  assert.equal(calibrated.lastPromptEvalCount, 4200);
  assert.ok(calibrated.totalUsed >= 4200, `Expected calibrated totalUsed >= 4200, got ${calibrated.totalUsed}`);
});

test('Audit #9: Structure-aware chunking splits on code declarations and Markdown headings', () => {
  const tsCode = [
    ...Array.from({ length: 18 }, (_, i) => `const header_${i} = ${i};`),
    'export function alphaHelper(x: number) {',
    ...Array.from({ length: 22 }, (_, i) => `  const a${i} = x + ${i};`),
    '  return a0;',
    '}',
    'export class BetaService {',
    ...Array.from({ length: 22 }, (_, i) => `  field${i} = ${i};`),
    '}',
  ].join('\n');

  const chunks = chunkWorkspaceFile('src/service.ts', tsCode);
  assert.ok(chunks.length >= 2, `Expected multiple structure-aware chunks, got ${chunks.length}`);
  const betaChunk = chunks.find((c) => c.text.includes('export class BetaService'));
  assert.ok(betaChunk, 'Expected BetaService declaration to be present in a chunk');
  assert.ok(
    betaChunk.text.trimStart().startsWith('export class BetaService'),
    `Expected BetaService chunk to start at declaration boundary, got: ${betaChunk.text.slice(0, 60)}`
  );

  const mdDoc = [
    '# Overview',
    ...Array.from({ length: 25 }, (_, i) => `Overview paragraph line ${i}`),
    '## Installation',
    ...Array.from({ length: 25 }, (_, i) => `Install step ${i}`),
  ].join('\n');
  const mdChunks = chunkWorkspaceFile('README.md', mdDoc);
  assert.ok(mdChunks.length >= 2);
  assert.ok(mdChunks.some((c) => c.text.trimStart().startsWith('## Installation')));
});

test('Audit #10: Multi-line in-loop tool pruning preserves recent 3 results verbatim and digests older large outputs into multiple lines', () => {
  const longOutput = [
    'Header line 1: Search results for TypeScript compiler API',
    'Header line 2: Found 40 matching entries',
    'https://typescriptlang.org/docs/handbook/compiler-api',
    ...Array.from(
      { length: 60 },
      (_, i) => `detail row ${i}: normal verbose log line with filler content ${'a'.repeat(50)}`
    ),
    'export function createProgram(files: string[]) {',
    'Error: TS2304 cannot find name Foo',
    'Footer summary: 40 items processed in 120ms',
    'Done.',
  ].join('\n');

  const digest = buildMultiLineToolOutputDigest('web_search', longOutput);
  const digestLines = digest.split('\n');
  assert.ok(digestLines.length >= 5, `Digest must be multi-line, got ${digestLines.length} lines`);
  assert.ok(digest.length < longOutput.length / 2, 'Digest should significantly compact verbose output');
  assert.match(digest, /\[Earlier web_search output condensed/);
  assert.match(digest, /typescriptlang\.org/);
  assert.match(digest, /TS2304|Footer summary/);

  const wire: Array<{ role: 'system' | 'user' | 'assistant' | 'tool'; content: string; tool_name?: string }> = [
    { role: 'system', content: 'sys' },
    { role: 'user', content: 'go' },
    { role: 'tool', tool_name: 'read_file', content: longOutput }, // older -> pruned
    { role: 'tool', tool_name: 'read_file', content: longOutput }, // recent #3 -> verbatim
    { role: 'tool', tool_name: 'read_file', content: longOutput }, // recent #2 -> verbatim
    { role: 'tool', tool_name: 'read_file', content: longOutput }, // recent #1 -> verbatim
  ];
  const pruned = pruneHistoricalToolMessages(wire, { keepRecentCount: 3 });
  assert.equal(pruned.prunedCount, 1);
  assert.ok(pruned.messages[2].content.startsWith('[Earlier read_file output condensed'));
  assert.equal(pruned.messages[3].content, longOutput);
  assert.equal(pruned.messages[4].content, longOutput);
  assert.equal(pruned.messages[5].content, longOutput);
});

test('Audit #6 & #11: run_command forwards timeout_sec and streams live chunks into step.streamingOutput', async () => {
  let receivedTimeout: number | undefined;
  const observedStreamingOutputs: string[] = [];

  await runLiveOllamaAgentLoop({
    model: 'qwen2.5:7b',
    messages: [{ id: 'u1', role: 'user', content: 'Run tests', createdAt: 1 }],
    settings: { ...BASE_SETTINGS, requireCommandApproval: false },
    workspaceFiles: {},
    signal: new AbortController().signal,
    onUpdate: (_acc, steps) => {
      const running = steps.find((s) => s.name === 'run_command' && s.streamingOutput);
      if (running?.streamingOutput) {
        observedStreamingOutputs.push(running.streamingOutput);
      }
    },
    onUpsertFile: () => {},
    execCommand: async (_cmd, _files, _diskRoot, opts) => {
      receivedTimeout = opts?.timeoutSec;
      opts?.onChunk?.('stdout', 'line 1\n');
      await new Promise((r) => setTimeout(r, 95));
      opts?.onChunk?.('stderr', 'warn 2\n');
      return { exitCode: 0, stdout: 'line 1\n', stderr: 'warn 2\n' };
    },
    streamTurn: (() => {
      let turn = 0;
      return async () => {
        turn += 1;
        if (turn === 1) {
          return {
            text: '',
            thinking: '',
            toolCalls: [
              {
                function: {
                  name: 'run_command',
                  arguments: { command: 'npm test', timeout_sec: 45 },
                },
              },
            ],
            stats: {},
          };
        }
        return { text: 'Tests passed.', thinking: '', toolCalls: [], stats: {} };
      };
    })(),
  });

  assert.equal(receivedTimeout, 45);
  assert.ok(
    observedStreamingOutputs.some((s) => s.includes('line 1') && s.includes('warn 2')),
    `Expected live streamed stdout+stderr in step.streamingOutput, got ${JSON.stringify(observedStreamingOutputs)}`
  );
});

test('Audit #12: MCP helpers validate configs, namespace tools safely, and merge into active agent tools', () => {
  assert.equal(buildMcpToolName('GitHub-Server', 'list_issues'), 'mcp__github_server__list_issues');
  assert.equal(isMcpToolName('mcp__github_server__list_issues'), true);
  assert.equal(isMcpToolName('read_file'), false);

  const metaCheck = validateMcpServerConfig({
    id: 'bad-http',
    name: 'Metadata',
    transport: 'http',
    enabled: true,
    url: 'http://169.254.169.254/latest/meta-data/',
  });
  assert.equal(metaCheck.ok, false);
  assert.match(metaCheck.error || '', /metadata|blocked/i);

  const stdioCheck = validateMcpServerConfig({
    id: 'bad-stdio',
    name: 'Shell Inject',
    transport: 'stdio',
    enabled: true,
    command: 'npx; rm -rf /',
  });
  assert.equal(stdioCheck.ok, false);
  assert.match(stdioCheck.error || '', /shell|executable|operator|metacharacter|invalid/i);

  const goodCheck = validateMcpServerConfig({
    id: 'good-stdio',
    name: 'Filesystem',
    transport: 'stdio',
    enabled: true,
    command: 'npx',
    args: ['-y', '@modelcontextprotocol/server-filesystem', '.'],
  });
  assert.equal(goodCheck.ok, true);

  const formatted = formatMcpCallResult({
    content: [{ type: 'text', text: 'Issue #42: Fix login' }],
  });
  assert.match(formatted, /Issue #42/);

  const descriptor = {
    serverId: 'gh',
    serverName: 'GitHub',
    originalName: 'list_issues',
    namespacedName: 'mcp__github__list_issues',
    description: 'List repo issues',
    inputSchema: { type: 'object', properties: { repo: { type: 'string' } }, required: ['repo'] },
  };
  const schemaDef = mcpToolToSchemaDefinition(descriptor);
  assert.equal(schemaDef.function.name, 'mcp__github__list_issues');
  assert.deepEqual(schemaDef.function.parameters?.required, ['repo']);

  const active = filterActiveAgentTools({ mcpTools: [descriptor] });
  assert.ok(active.some((t) => t.function.name === 'mcp__github__list_issues'));
});

test('Audit #13: ask_user normalizes questions, pauses agent loop for answers, and resumes cleanly', async () => {
  const normalized = normalizeAskUserQuestions({
    title: 'Project Preferences',
    questions: [
      { id: 'framework', question: 'Which framework?', options: ['React', 'Vue'], multi_select: false },
      { id: 'features', question: 'Which extras?', options: ['Auth', 'Tests'], multi_select: true },
    ],
  });
  assert.equal(normalized.questions.length, 2);
  assert.equal(normalized.questions[0].id, 'framework');
  assert.equal(normalized.questions[1].multiSelect, true);

  const formatted = formatAskUserAnswersForModel(normalized.questions, {
    framework: 'React',
    features: 'Auth, Tests; Dark mode',
  });
  assert.equal(formatted.status, 'completed');
  assert.match(formatted.output, /React/);
  assert.match(formatted.output, /Auth, Tests/);
  assert.match(formatted.output, /Dark mode/);

  let receivedClarificationToolReply = '';
  const result = await runLiveOllamaAgentLoop({
    model: 'qwen2.5:7b',
    messages: [{ id: 'u1', role: 'user', content: 'Build a dashboard', createdAt: 1 }],
    settings: BASE_SETTINGS,
    workspaceFiles: {},
    signal: new AbortController().signal,
    onUpdate: () => {},
    onUpsertFile: () => {},
    execCommand: async () => ({ exitCode: 0, stdout: '', stderr: '' }),
    requestUserClarification: async (req) => {
      assert.equal(req.questions.length, 1);
      return { [req.questions[0].id]: 'SQLite' };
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
              {
                function: {
                  name: 'ask_user',
                  arguments: {
                    questions: [{ id: 'db', question: 'Which database?', options: ['SQLite', 'Postgres'] }],
                  },
                },
              },
            ],
            stats: {},
          };
        }
        const toolMsg = wireMessages.find((m) => m.role === 'tool');
        receivedClarificationToolReply = toolMsg?.content || '';
        return { text: 'Proceeding with SQLite.', thinking: '', toolCalls: [], stats: {} };
      };
    })(),
  });

  assert.match(receivedClarificationToolReply, /SQLite/);
  assert.equal(result.text, 'Proceeding with SQLite.');
  const askStep = result.steps.find((s) => s.name === 'ask_user');
  assert.equal(askStep?.status, 'completed');
  assert.deepEqual(askStep?.askUserAnswers, { db: 'SQLite' });
});

test('Feature #3: fine-grained approval rules auto-allow, enforce deny-over-allow, block shell chaining, and apply mid-turn', async () => {
  const dynamicRules: Array<{
    id: string;
    tool: 'command' | 'patch' | 'delete' | 'mcp' | 'browser';
    pattern: string;
    action: 'allow' | 'deny';
    scope: 'session' | 'persistent';
    createdAt: number;
  }> = [
    {
      id: 'r-allow-npm',
      tool: 'command',
      pattern: 'npm test*',
      action: 'allow',
      scope: 'persistent',
      createdAt: 1,
    },
    {
      id: 'r-deny-rm',
      tool: 'command',
      pattern: '*rm -rf*',
      action: 'deny',
      scope: 'persistent',
      createdAt: 2,
    },
  ];

  const promptedCommands: string[] = [];
  const executedCommands: string[] = [];

  const result = await runLiveOllamaAgentLoop({
    model: 'qwen2.5:7b',
    messages: [{ id: 'u-rules', role: 'user', content: 'Run checks', createdAt: 1 }],
    settings: { ...BASE_SETTINGS, requireCommandApproval: true, maxAgentSteps: 6 },
    workspaceFiles: {},
    signal: new AbortController().signal,
    onUpdate: () => {},
    onUpsertFile: () => {},
    getApprovalRules: () => dynamicRules,
    requestCommandApproval: async (command, _stepId) => {
      promptedCommands.push(command);
      if (command.startsWith('git status')) {
        dynamicRules.push({
          id: 'r-session-git',
          tool: 'command',
          pattern: 'git status*',
          action: 'allow',
          scope: 'session',
          createdAt: 3,
        });
        return true;
      }
      return false;
    },
    execCommand: async (command) => {
      executedCommands.push(command);
      return { exitCode: 0, stdout: `ran: ${command}`, stderr: '' };
    },
    streamTurn: (() => {
      let turn = 0;
      return async () => {
        turn += 1;
        if (turn === 1) {
          return {
            text: '',
            thinking: '',
            toolCalls: [
              { function: { name: 'run_command', arguments: { command: 'npm test -- --run' } } },
              { function: { name: 'run_command', arguments: { command: 'npm test && rm -rf /tmp/x' } } },
              { function: { name: 'run_command', arguments: { command: 'git status -s' } } },
            ],
            stats: {},
          };
        }
        if (turn === 2) {
          return {
            text: '',
            thinking: '',
            toolCalls: [
              { function: { name: 'run_command', arguments: { command: 'git status --porcelain' } } },
              { function: { name: 'run_command', arguments: { command: 'npm test && echo pwned' } } },
            ],
            stats: {},
          };
        }
        return { text: 'Checks finished.', thinking: '', toolCalls: [], stats: {} };
      };
    })(),
  });

  assert.equal(result.text, 'Checks finished.');
  assert.deepEqual(executedCommands, ['npm test -- --run', 'git status -s', 'git status --porcelain']);
  assert.deepEqual(promptedCommands, ['git status -s', 'npm test && echo pwned']);
  const deniedStep = result.steps.find((s) => s.arguments?.command === 'npm test && rm -rf /tmp/x');
  assert.equal(deniedStep?.status, 'rejected');
  assert.match(deniedStep?.output || '', /Blocked by approval rule/i);
});

test('Feature #4: Deep Research Mode injects turn directive without altering static system prompt and boosts step budget', async () => {
  let capturedSystemStandard = '';
  let capturedSystemResearch = '';
  let capturedResearchContext = '';
  let standardTools: string[] = [];
  let researchTools: string[] = [];

  const runCapture = async (deepResearchMode: boolean) => {
    let seenTurns = 0;
    return runLiveOllamaAgentLoop({
      model: 'qwen2.5:7b',
      messages: [{ id: 'u-dr', role: 'user', content: 'Compare SQLite vs DuckDB', createdAt: 1 }],
      settings: { ...BASE_SETTINGS, maxAgentSteps: 4, webToolsEnabled: true },
      workspaceFiles: {},
      deepResearchMode,
      signal: new AbortController().signal,
      onUpdate: () => {},
      onUpsertFile: () => {},
      execCommand: async () => ({ exitCode: 0, stdout: '', stderr: '' }),
      webActions: {
        search: async (q) => ({
          ok: true,
          provider: 'test',
          query: q,
          results: [{ title: 'Docs', url: 'https://example.com', snippet: 'Benchmark data' }],
        }),
        fetchUrl: async (url) => ({
          ok: true,
          url,
          title: 'Docs',
          contentType: 'text/plain',
          content: 'Full benchmark report',
          truncated: false,
          charCount: 21,
        }),
      },
      streamTurn: async ({ wireMessages, tools }) => {
        seenTurns += 1;
        if (seenTurns === 1) {
          const names = (tools || []).map((t) =>
            (t as { function?: { name?: string } })?.function?.name || ''
          );
          if (deepResearchMode) {
            capturedSystemResearch = wireMessages[0]?.content || '';
            capturedResearchContext = wireMessages[1]?.content || '';
            researchTools = names;
          } else {
            capturedSystemStandard = wireMessages[0]?.content || '';
            standardTools = names;
          }
        }
        if (deepResearchMode && seenTurns <= 6) {
          return {
            text: '',
            thinking: '',
            toolCalls: [{ function: { name: 'web_search', arguments: { query: `query ${seenTurns}` } } }],
            stats: {},
          };
        }
        return { text: `Done in ${seenTurns} turns.`, thinking: '', toolCalls: [], stats: {} };
      },
    });
  };

  await runCapture(false);
  const resResearch = await runCapture(true);

  assert.equal(capturedSystemResearch, capturedSystemStandard);
  assert.equal(standardTools.includes('spawn_subagents'), true);
  assert.equal(researchTools.includes('spawn_subagents'), false);
  assert.match(capturedResearchContext, /<deep_research_mode>/);
  assert.match(capturedResearchContext, /web_search/);
  assert.match(capturedResearchContext, /fetch_url/);
  assert.equal(resResearch.text, 'Done in 7 turns.');
  assert.equal(resResearch.steps.filter((s) => s.name === 'web_search').length, 6);
});



