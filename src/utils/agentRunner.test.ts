import test from 'node:test';
import assert from 'node:assert/strict';
import { executeWorkspaceTool, parseXmlToolCalls, runLiveOllamaAgentLoop } from './agentRunner';
import type { AgentRound, ChatMessage, InferenceSettings, WorkspaceFile } from '../types/harness';
import { buildOllamaMessagesPayload, type NativeToolCall, type OllamaWireMessage } from './ollamaClient';

test('parseXmlToolCalls extracts tool_call JSON payloads', () => {
  const text = `Checking files...\n<tool_call>{"name": "read_file", "arguments": {"path": "src/App.tsx"}}</tool_call>`;
  const calls = parseXmlToolCalls(text);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].name, 'read_file');
  assert.equal(calls[0].arguments.path, 'src/App.tsx');
});

test('executeWorkspaceTool handles list_files, read_file, search_code, and patch_file', async () => {
  const files: Record<string, WorkspaceFile> = {
    'src/calc.ts': {
      path: 'src/calc.ts',
      content: 'export function add(a: number, b: number) {\n  return a + b;\n}',
      language: 'typescript',
      updatedAt: 1,
      createdBy: 'user',
    },
  };

  let upsertedPath = '';
  const ctx = {
    files,
    onUpsertFile: (p: string) => {
      upsertedPath = p;
    },
  };

  const listRes = await executeWorkspaceTool('list_files', {}, ctx);
  assert.equal(listRes.status, 'completed');
  assert.match(listRes.output, /src\/calc\.ts/);

  const searchRes = await executeWorkspaceTool('search_code', { query: 'return a + b' }, ctx);
  assert.equal(searchRes.status, 'completed');
  assert.match(searchRes.output, /src\/calc\.ts:2:/);

  const patchRes = await executeWorkspaceTool(
    'patch_file',
    { path: 'src/calc.ts', search: 'return a + b;', replace: 'return a + b + 0;' },
    ctx
  );
  assert.equal(patchRes.status, 'completed');
  assert.equal(upsertedPath, 'src/calc.ts');
  assert.match(files['src/calc.ts'].content, /return a \+ b \+ 0;/);
});

test('executeWorkspaceTool respects command approval rejection', async () => {
  const res = await executeWorkspaceTool(
    'run_command',
    { command: 'rm -rf .' },
    {
      files: {},
      onUpsertFile: () => {},
      requestCommandApproval: async () => false,
    }
  );
  assert.equal(res.status, 'rejected');
});

test('executeWorkspaceTool runs semantic_search when semanticSearch callback is provided', async () => {
  const res = await executeWorkspaceTool(
    'semantic_search',
    { query: 'add numbers', top_k: 2 },
    {
      files: {},
      onUpsertFile: () => {},
      semanticSearch: async () => [
        {
          path: 'src/calc.ts',
          startLine: 1,
          endLine: 3,
          score: 0.92,
          snippet: 'export function add',
          text: 'export function add(a: number, b: number) { return a + b; }',
        },
      ],
    }
  );
  assert.equal(res.status, 'completed');
  assert.match(res.output, /src\/calc\.ts:1-3 \(92%\)/);
});

test('executeWorkspaceTool handles memory_write, memory_read, and memory_delete', async () => {
  const store: import('../types/harness').MemoryEntry[] = [];
  const memoryActions = {
    read: (query?: string) =>
      query
        ? store.filter((m) =>
            `${m.title} ${m.content}`.toLowerCase().includes(query.toLowerCase())
          )
        : store,
    write: (title: string, content: string, scope: 'global' | 'session') => {
      const entry: import('../types/harness').MemoryEntry = {
        id: `mem-${store.length + 1}`,
        scope,
        title,
        content,
        createdAt: 1,
        updatedAt: 1,
        source: 'model',
      };
      store.push(entry);
      return entry;
    },
    remove: (target: string) => {
      const idx = store.findIndex((m) => m.id === target || m.title === target);
      if (idx === -1) return false;
      store.splice(idx, 1);
      return true;
    },
  };

  const writeRes = await executeWorkspaceTool(
    'memory_write',
    { title: 'Test Framework', content: 'Always use node:test', scope: 'global' },
    { files: {}, onUpsertFile: () => {}, memoryActions }
  );
  assert.equal(writeRes.status, 'completed');
  assert.match(writeRes.output, /Saved global memory/);

  const readRes = await executeWorkspaceTool(
    'memory_read',
    { query: 'node:test' },
    { files: {}, onUpsertFile: () => {}, memoryActions }
  );
  assert.equal(readRes.status, 'completed');
  assert.match(readRes.output, /Test Framework/);

  const delRes = await executeWorkspaceTool(
    'memory_delete',
    { target: 'Test Framework' },
    { files: {}, onUpsertFile: () => {}, memoryActions }
  );
  assert.equal(delRes.status, 'completed');
  assert.equal(store.length, 0);
});


function makeFile(path: string, content: string): WorkspaceFile {
  return {
    path,
    content,
    language: 'plaintext',
    updatedAt: 1,
    createdBy: 'user',
  };
}

const BASE_SETTINGS: InferenceSettings = {
  endpoint: 'http://127.0.0.1:11434',
  transport: 'proxy',
  demoMode: false,
  agentMode: true,
  maxAgentSteps: 6,
  requirePatchApproval: false,
  requireCommandApproval: true,
  requireDeleteApproval: true,
  autoVerifyEnabled: false,
  autoVerifyCommand: 'npm test',
  autoVerifyMaxRetries: 2,
  temperature: 0.4,
  topP: 0.9,
  topK: 40,
  numCtx: 32768,
  maxTokens: 4096,
  systemPreset: 'standard',
  customSystemPrompt: '',
  autoApplyFiles: true,
  autoOpenArtifact: true,
  embeddingModel: '',
  ragEnabled: false,
  ragTopK: 4,
  autoCompact: false,
  compactThresholdRatio: 0.72,
  memoryEnabled: false,
  webToolsEnabled: true,
  thinkEnabled: false,
  maxThinkingTokens: 0,
};

test('executeWorkspaceTool deletes a workspace file after approval', async () => {
  const files: Record<string, WorkspaceFile> = {
    'notes.txt': makeFile('notes.txt', 'hello'),
  };
  let deleted = '';
  const res = await executeWorkspaceTool(
    'delete_file',
    { path: 'notes.txt' },
    {
      files,
      onUpsertFile: () => {},
      requestDeleteApproval: async () => true,
      onDeleteFile: (p) => {
        deleted = p;
      },
    }
  );
  assert.equal(res.status, 'completed');
  assert.equal(files['notes.txt'], undefined);
  assert.equal(deleted, 'notes.txt');
});

test('executeWorkspaceTool keeps the file when delete approval is rejected', async () => {
  const files: Record<string, WorkspaceFile> = {
    'notes.txt': makeFile('notes.txt', 'hello'),
  };
  let deleted = '';
  const res = await executeWorkspaceTool(
    'delete_file',
    { path: 'notes.txt' },
    {
      files,
      onUpsertFile: () => {},
      requestDeleteApproval: async () => false,
      onDeleteFile: (p) => {
        deleted = p;
      },
    }
  );
  assert.equal(res.status, 'rejected');
  assert.equal(files['notes.txt']?.content, 'hello');
  assert.equal(deleted, '');
});

test('executeWorkspaceTool rejects missing and escaping delete_file paths', async () => {
  const files: Record<string, WorkspaceFile> = {
    'notes.txt': makeFile('notes.txt', 'hello'),
  };
  const missing = await executeWorkspaceTool(
    'delete_file',
    { path: 'gone.txt' },
    { files, onUpsertFile: () => {} }
  );
  assert.equal(missing.status, 'error');
  assert.match(missing.output, /not found/i);

  const traversal = await executeWorkspaceTool(
    'delete_file',
    { path: '../notes.txt' },
    { files, onUpsertFile: () => {} }
  );
  assert.equal(traversal.status, 'error');
  assert.match(traversal.output, /Invalid file path/i);
  assert.equal(files['notes.txt']?.content, 'hello');
});

test('runLiveOllamaAgentLoop deletes a file after a mock model calls delete_file and it is approved', async () => {
  const files: Record<string, WorkspaceFile> = {
    'notes.txt': makeFile('notes.txt', 'hello'),
  };
  let deleted = '';
  let turn = 0;
  const result = await runLiveOllamaAgentLoop({
    model: 'fake',
    messages: [
      {
        id: 'u1',
        role: 'user',
        content: 'Delete notes.txt',
        createdAt: 1,
      },
    ],
    settings: BASE_SETTINGS,
    workspaceFiles: files,
    signal: new AbortController().signal,
    onUpdate: () => {},
    onUpsertFile: () => {},
    onDeleteFile: (p) => {
      deleted = p;
      delete files[p];
    },
    execCommand: async () => ({ exitCode: 0, stdout: '', stderr: '' }),
    requestDeleteApproval: async () => true,
    streamTurn: async () => {
      turn += 1;
      if (turn === 1) {
        return {
          text: '',
          thinking: '',
          toolCalls: [{ function: { name: 'delete_file', arguments: { path: 'notes.txt' } } }],
          stats: {},
        };
      }
      return { text: 'Deleted notes.txt.', thinking: '', toolCalls: [], stats: {} };
    },
  });

  assert.equal(files['notes.txt'], undefined);
  assert.equal(deleted, 'notes.txt');
  assert.equal(result.steps[0]?.name, 'delete_file');
  assert.equal(result.steps[0]?.status, 'completed');
  assert.match(result.text, /Deleted notes\.txt/);
});

test('runLiveOllamaAgentLoop keeps the file when a mock delete_file call is rejected', async () => {
  const files: Record<string, WorkspaceFile> = {
    'notes.txt': makeFile('notes.txt', 'hello'),
  };
  let deleted = '';
  let turn = 0;
  const result = await runLiveOllamaAgentLoop({
    model: 'fake',
    messages: [
      {
        id: 'u1',
        role: 'user',
        content: 'Delete notes.txt',
        createdAt: 1,
      },
    ],
    settings: BASE_SETTINGS,
    workspaceFiles: files,
    signal: new AbortController().signal,
    onUpdate: () => {},
    onUpsertFile: () => {},
    onDeleteFile: (p) => {
      deleted = p;
    },
    execCommand: async () => ({ exitCode: 0, stdout: '', stderr: '' }),
    requestDeleteApproval: async () => false,
    streamTurn: async () => {
      turn += 1;
      if (turn === 1) {
        return {
          text: '',
          thinking: '',
          toolCalls: [{ function: { name: 'delete_file', arguments: { path: 'notes.txt' } } }],
          stats: {},
        };
      }
      return { text: 'I did not delete the file.', thinking: '', toolCalls: [], stats: {} };
    },
  });

  assert.equal(files['notes.txt']?.content, 'hello');
  assert.equal(deleted, '');
  assert.equal(result.steps[0]?.status, 'rejected');
});

function runLoopWithScript(
  script: Array<{ text: string; thinking: string; toolCalls: NativeToolCall[] }>,
  messages: ChatMessage[] = [{ id: 'u1', role: 'user', content: 'Go', createdAt: 1 }]
) {
  const files: Record<string, WorkspaceFile> = { 'a.txt': makeFile('a.txt', 'hello') };
  const wireSnapshots: OllamaWireMessage[][] = [];
  const updates: Array<{ text: string; thinking?: string; rounds?: AgentRound[] }> = [];
  let turn = 0;
  const done = runLiveOllamaAgentLoop({
    model: 'fake',
    messages,
    settings: BASE_SETTINGS,
    workspaceFiles: files,
    signal: new AbortController().signal,
    onUpdate: (text, _steps, _stats, thinking, rounds) =>
      updates.push({ text, thinking: thinking?.thinking, rounds }),
    onUpsertFile: () => {},
    execCommand: async () => ({ exitCode: 0, stdout: '', stderr: '' }),
    streamTurn: async ({ wireMessages }) => {
      wireSnapshots.push(JSON.parse(JSON.stringify(wireMessages)));
      const next = script[turn++];
      return { ...next, stats: {} };
    },
  });
  return { done, wireSnapshots, updates };
}

const READ_CALL: NativeToolCall = { function: { name: 'read_file', arguments: { path: 'a.txt' } } };

test('runLiveOllamaAgentLoop keeps every round\'s thinking and text', async () => {
  const { done, updates } = runLoopWithScript([
    { text: 'Let me look.', thinking: 'first thoughts', toolCalls: [READ_CALL] },
    { text: 'The file says hello.', thinking: 'second thoughts', toolCalls: [] },
  ]);
  const result = await done;

  assert.equal(result.rounds.length, 1);
  assert.equal(result.rounds[0].thinking, 'first thoughts');
  assert.equal(result.rounds[0].text, 'Let me look.');
  assert.deepEqual(result.rounds[0].stepIds, [result.steps[0].id]);
  assert.equal(result.thinking, 'second thoughts');
  assert.equal(result.text, 'The file says hello.');
  assert.equal(updates[updates.length - 1].rounds?.length, 1);
});

test('runLiveOllamaAgentLoop sends thinking back on assistant messages within the loop', async () => {
  const { done, wireSnapshots } = runLoopWithScript([
    { text: '', thinking: 'plan the read', toolCalls: [READ_CALL] },
    { text: 'Done.', thinking: 'wrap up', toolCalls: [] },
  ]);
  await done;

  const second = wireSnapshots[1];
  const assistant = second.find((m) => m.role === 'assistant');
  assert.equal(assistant?.thinking, 'plan the read');
  assert.ok(assistant?.tool_calls?.length);
  assert.equal(wireSnapshots[0].some((m) => m.thinking), false);
});

test('runLiveOllamaAgentLoop leaves a no-tool reply with no rounds and no wire thinking', async () => {
  const { done, wireSnapshots } = runLoopWithScript([
    { text: 'Hi there.', thinking: 'quick thought', toolCalls: [] },
  ]);
  const result = await done;

  assert.deepEqual(result.rounds, []);
  assert.deepEqual(result.steps, []);
  assert.equal(result.text, 'Hi there.');
  assert.equal(result.thinking, 'quick thought');
  assert.equal(wireSnapshots.length, 1);
});

test('buildOllamaMessagesPayload does not send thinking from earlier turns', () => {
  const wire = buildOllamaMessagesPayload(
    [
      { id: 'u1', role: 'user', content: 'Q1', createdAt: 1 },
      {
        id: 'a1',
        role: 'assistant',
        content: 'A1',
        thinking: 'old thoughts',
        agentRounds: [{ thinking: 'older round', text: 'step text', stepIds: ['s1'] }],
        createdAt: 2,
      },
      { id: 'u2', role: 'user', content: 'Q2', createdAt: 3 },
    ],
    BASE_SETTINGS,
    {}
  );

  assert.equal(wire.some((m) => m.thinking !== undefined), false);
  assert.equal(JSON.stringify(wire).includes('old thoughts'), false);
  assert.equal(JSON.stringify(wire).includes('older round'), false);
});

test('executeWorkspaceTool handles web_search, fetch_url, and compact_context', async () => {
  const webActions = {
    search: async (query: string) => ({
      ok: true,
      query,
      provider: 'duckduckgo-html',
      results: [
        {
          title: 'Ollama API',
          url: 'https://github.com/ollama/ollama/blob/main/docs/api.md',
          snippet: 'Local LLM REST API reference.',
        },
      ],
    }),
    fetchUrl: async (url: string) => ({
      ok: true,
      url,
      finalUrl: url,
      title: 'Ollama API',
      markdown: '# Ollama API\n\nPOST /api/chat',
      truncated: false,
    }),
  };

  const searchRes = await executeWorkspaceTool(
    'web_search',
    { query: 'ollama api' },
    { files: {}, onUpsertFile: () => {}, webActions }
  );
  assert.equal(searchRes.status, 'completed');
  assert.match(searchRes.output, /Ollama API/);
  assert.match(searchRes.output, /https:\/\/github\.com\/ollama\/ollama/);

  const fetchRes = await executeWorkspaceTool(
    'fetch_url',
    { url: 'https://github.com/ollama/ollama/blob/main/docs/api.md' },
    { files: {}, onUpsertFile: () => {}, webActions }
  );
  assert.equal(fetchRes.status, 'completed');
  assert.match(fetchRes.output, /POST \/api\/chat/);

  const disabledSearch = await executeWorkspaceTool(
    'web_search',
    { query: 'ollama api' },
    { files: {}, onUpsertFile: () => {} }
  );
  assert.equal(disabledSearch.status, 'error');

  let receivedFocus = '';
  const compactRes = await executeWorkspaceTool(
    'compact_context',
    { keep_recent: 3, focus: 'preserve auth routes' },
    {
      files: {},
      onUpsertFile: () => {},
      compactContext: async (opts) => {
        receivedFocus = opts?.focus || '';
        return {
          compacted: true,
          messagesCompacted: 4,
          compactedSummary: 'Compacted summary covering auth routes.',
          compactedMessageCount: 4,
          message: 'Compacted 4 earlier messages.',
        };
      },
    }
  );
  assert.equal(compactRes.status, 'completed');
  assert.equal(receivedFocus, 'preserve auth routes');
  assert.match(compactRes.output, /Compacted 4 earlier messages/);
});

test('runLiveOllamaAgentLoop refreshes wireMessages after compact_context and hides disabled web tools', async () => {
  const files: Record<string, WorkspaceFile> = {};
  const wireSnapshots: OllamaWireMessage[][] = [];
  const toolNameSnapshots: string[][] = [];
  let turn = 0;

  const history: ChatMessage[] = [
    { id: 'm1', role: 'user', content: 'OLD_TURN_ONE', createdAt: 1 },
    { id: 'm2', role: 'assistant', content: 'OLD_REPLY_ONE', createdAt: 2 },
    { id: 'm3', role: 'user', content: 'OLD_TURN_TWO', createdAt: 3 },
    { id: 'm4', role: 'assistant', content: 'OLD_REPLY_TWO', createdAt: 4 },
    { id: 'm5', role: 'user', content: 'LATEST_TASK', createdAt: 5 },
  ];

  const result = await runLiveOllamaAgentLoop({
    model: 'fake',
    messages: history,
    settings: BASE_SETTINGS,
    workspaceFiles: files,
    signal: new AbortController().signal,
    onUpdate: () => {},
    onUpsertFile: () => {},
    execCommand: async () => ({ exitCode: 0, stdout: '', stderr: '' }),
    compactContext: async () => ({
      compacted: true,
      messagesCompacted: 4,
      compactedSummary: 'Preserved summary of turns 1 and 2.',
      compactedMessageCount: 4,
      message: 'Compacted 4 older messages.',
    }),
    streamTurn: async ({ wireMessages, tools }) => {
      wireSnapshots.push(JSON.parse(JSON.stringify(wireMessages)));
      toolNameSnapshots.push(
        (tools || []).map((t) => (t as { function: { name: string } }).function.name)
      );
      turn += 1;
      if (turn === 1) {
        return {
          text: '',
          thinking: '',
          toolCalls: [{ function: { name: 'compact_context', arguments: { keep_recent: 2 } } }],
          stats: {},
        };
      }
      return { text: 'Context compacted and ready.', thinking: '', toolCalls: [], stats: {} };
    },
  });

  assert.equal(result.steps[0]?.name, 'compact_context');
  assert.equal(result.steps[0]?.status, 'completed');
  assert.equal(toolNameSnapshots[0].includes('compact_context'), true);
  assert.equal(toolNameSnapshots[0].includes('web_search'), false);
  assert.equal(toolNameSnapshots[0].includes('fetch_url'), false);

  // Round 1 saw OLD_TURN_ONE; Round 2 should have compacted it out and injected the summary
  assert.equal(JSON.stringify(wireSnapshots[0]).includes('OLD_TURN_ONE'), true);
  assert.equal(JSON.stringify(wireSnapshots[1]).includes('OLD_TURN_ONE'), false);
  assert.equal(JSON.stringify(wireSnapshots[1]).includes('Preserved summary of turns 1 and 2.'), true);
  assert.equal(JSON.stringify(wireSnapshots[1]).includes('LATEST_TASK'), true);
});

test('runLiveOllamaAgentLoop lets the model search snippets first and then browse a returned URL via fetch_url', async () => {
  const files: Record<string, WorkspaceFile> = {};
  const fetchedUrls: string[] = [];
  const toolResponsesSeen: string[] = [];
  let turn = 0;

  const result = await runLiveOllamaAgentLoop({
    model: 'fake',
    messages: [{ id: 'm1', role: 'user', content: 'Look up React useEffect cleanup docs', createdAt: 1 }],
    settings: BASE_SETTINGS,
    workspaceFiles: files,
    signal: new AbortController().signal,
    onUpdate: () => {},
    onUpsertFile: () => {},
    execCommand: async () => ({ exitCode: 0, stdout: '', stderr: '' }),
    webActions: {
      search: async (query) => ({
        ok: true,
        query,
        provider: 'stackoverflow+mdn',
        results: [
          {
            title: 'Synchronizing with Effects',
            url: 'https://react.dev/learn/synchronizing-with-effects',
            snippet: 'Return a cleanup function from useEffect to cancel subscriptions.',
          },
        ],
      }),
      fetchUrl: async (url) => {
        fetchedUrls.push(url);
        return {
          ok: true,
          url,
          finalUrl: url,
          title: 'Synchronizing with Effects',
          markdown: '# Cleanup\n```tsx\nreturn () => controller.abort();\n```',
          truncated: false,
        };
      },
    },
    streamTurn: async ({ wireMessages }) => {
      turn += 1;
      const lastToolMsg = [...wireMessages].reverse().find((m) => m.role === 'tool');
      if (lastToolMsg) toolResponsesSeen.push(lastToolMsg.content);

      if (turn === 1) {
        return {
          text: '',
          thinking: '',
          toolCalls: [{ function: { name: 'web_search', arguments: { query: 'react useEffect cleanup' } } }],
          stats: {},
        };
      }
      if (turn === 2) {
        assert.match(lastToolMsg?.content || '', /https:\/\/react\.dev\/learn\/synchronizing-with-effects/);
        assert.match(lastToolMsg?.content || '', /fetch_url/);
        return {
          text: '',
          thinking: '',
          toolCalls: [
            {
              function: {
                name: 'fetch_url',
                arguments: { url: 'https://react.dev/learn/synchronizing-with-effects' },
              },
            },
          ],
          stats: {},
        };
      }
      assert.match(lastToolMsg?.content || '', /controller\.abort\(\)/);
      return {
        text: 'Use `return () => controller.abort();` inside useEffect.',
        thinking: '',
        toolCalls: [],
        stats: {},
      };
    },
  });

  assert.deepEqual(
    result.steps.map((s) => s.name),
    ['web_search', 'fetch_url']
  );
  assert.deepEqual(fetchedUrls, ['https://react.dev/learn/synchronizing-with-effects']);
  assert.equal(toolResponsesSeen.length, 2);
  assert.match(result.text, /controller\.abort/);
});

test('runLiveOllamaAgentLoop reports max_steps interruption when tool rounds hit maxAgentSteps', async () => {
  const files: Record<string, WorkspaceFile> = {
    'src/index.ts': { path: 'src/index.ts', content: 'export const ok = true;', language: 'ts', updatedAt: 1, createdBy: 'user' },
  };
  const result = await runLiveOllamaAgentLoop({
    model: 'fake',
    messages: [{ id: 'm1', role: 'user', content: 'Keep inspecting files', createdAt: 1 }],
    settings: { ...BASE_SETTINGS, maxAgentSteps: 2 },
    workspaceFiles: files,
    signal: new AbortController().signal,
    onUpdate: () => {},
    onUpsertFile: () => {},
    execCommand: async () => ({ exitCode: 0, stdout: '', stderr: '' }),
    streamTurn: async () => ({
      text: '',
      thinking: '',
      toolCalls: [{ function: { name: 'list_files', arguments: {} } }],
      stats: {},
    }),
  });

  assert.equal(result.steps.length, 2);
  assert.equal(result.interruption?.kind, 'max_steps');
  assert.match(result.interruption?.reason || '', /2 tool-calling rounds/i);
});

test('runLiveOllamaAgentLoop propagates stream interruption from the final turn', async () => {
  const result = await runLiveOllamaAgentLoop({
    model: 'fake',
    messages: [{ id: 'm1', role: 'user', content: 'Write a long essay', createdAt: 1 }],
    settings: BASE_SETTINGS,
    workspaceFiles: {},
    signal: new AbortController().signal,
    onUpdate: () => {},
    onUpsertFile: () => {},
    execCommand: async () => ({ exitCode: 0, stdout: '', stderr: '' }),
    streamTurn: async () => ({
      text: 'Partial answer before cutoff...',
      thinking: '',
      toolCalls: [],
      stats: { evalCount: 4096 },
      interruption: {
        kind: 'length',
        title: 'Output stopped at token limit',
        reason: 'Reached Max Output Tokens limit.',
      },
    }),
  });

  assert.equal(result.text, 'Partial answer before cutoff...');
  assert.equal(result.interruption?.kind, 'length');
  assert.equal(result.interruption?.title, 'Output stopped at token limit');
});

test('executeWorkspaceTool supports routine_create, routine_list, routine_update, and routine_delete', async () => {
  const {
    upsertRoutineEntry,
    patchRoutineEntry,
    deleteRoutineEntry,
  } = await import('./routineStore');
  let store: import('../types/harness').Routine[] = [];
  const routineActions = {
    list: () => store,
    create: (input: import('./routineStore').RoutineInput) => {
      const res = upsertRoutineEntry(store, input, 1_700_000_000_000);
      store = res.routines;
      return { saved: res.saved, error: res.error };
    },
    update: (target: string, patch: Partial<Omit<import('./routineStore').RoutineInput, 'id'>>) => {
      const res = patchRoutineEntry(store, target, patch, 1_700_000_001_000);
      store = res.routines;
      return { updated: res.updated, error: res.error };
    },
    remove: (target: string) => {
      const res = deleteRoutineEntry(store, target);
      store = res.routines;
      return { deleted: res.deleted };
    },
  };

  const created = await executeWorkspaceTool(
    'routine_create',
    {
      name: 'Morning Digest',
      prompt: 'Summarize recent AI news.',
      cadence: 'daily',
      hour: 8,
      minute: 30,
      offline_policy: 'queue',
    },
    { files: {}, onUpsertFile: () => {}, routineActions }
  );
  assert.equal(created.status, 'completed');
  assert.match(created.output, /Daily at 08:30/);
  assert.equal(store.length, 1);

  const listed = await executeWorkspaceTool(
    'routine_list',
    {},
    { files: {}, onUpsertFile: () => {}, routineActions }
  );
  assert.equal(listed.status, 'completed');
  assert.match(listed.output, /Morning Digest/);

  const updated = await executeWorkspaceTool(
    'routine_update',
    {
      target: 'Morning Digest',
      cadence: 'weekly',
      day_of_week: 'Friday',
      hour: 16,
      minute: 0,
      offline_policy: 'skip',
      enabled: false,
    },
    { files: {}, onUpsertFile: () => {}, routineActions }
  );
  assert.equal(updated.status, 'completed');
  assert.match(updated.output, /Weekly · Fri at 16:00/);
  assert.equal(store[0]?.enabled, false);
  assert.equal(store[0]?.offlinePolicy, 'skip');

  const deleted = await executeWorkspaceTool(
    'routine_delete',
    { target: 'Morning Digest' },
    { files: {}, onUpsertFile: () => {}, routineActions }
  );
  assert.equal(deleted.status, 'completed');
  assert.equal(store.length, 0);
});

test('find_files, filtered search_code, and read-only/isolated workspace guards work accurately', async () => {
  const files = {
    'sessions/kanban__alpha/src/types/kanban.ts': {
      path: 'sessions/kanban__alpha/src/types/kanban.ts',
      content: 'export interface KanbanTask { id: string; }\n// TODO: add due date',
      language: 'typescript',
      updatedAt: 1,
      createdBy: 'model' as const,
    },
    'sessions/audio__beta/src/engine.tsx': {
      path: 'sessions/audio__beta/src/engine.tsx',
      content: 'export const BPM = 120;\n// TODO: add swing control',
      language: 'tsx',
      updatedAt: 1,
      createdBy: 'model' as const,
    },
    'sessions/audio__beta/README.md': {
      path: 'sessions/audio__beta/README.md',
      content: '# Audio Sequencer Notes',
      language: 'markdown',
      updatedAt: 1,
      createdBy: 'user' as const,
    },
  };

  // find_files by glob (*.tsx)
  const tsxRes = await executeWorkspaceTool(
    'find_files',
    { pattern: '*.tsx' },
    { files, workspaceReadOnly: true, onUpsertFile: () => {} }
  );
  assert.equal(tsxRes.status, 'completed');
  assert.match(tsxRes.output, /engine\.tsx/);
  assert.doesNotMatch(tsxRes.output, /kanban\.ts/);

  // find_files by substring
  const subRes = await executeWorkspaceTool(
    'find_files',
    { pattern: 'kanban' },
    { files, workspaceReadOnly: true, onUpsertFile: () => {} }
  );
  assert.equal(subRes.status, 'completed');
  assert.match(subRes.output, /src\/types\/kanban\.ts/);

  // search_code with path_filter
  const filteredSearch = await executeWorkspaceTool(
    'search_code',
    { query: 'TODO', path_filter: '*.ts' },
    { files, workspaceReadOnly: true, onUpsertFile: () => {} }
  );
  assert.equal(filteredSearch.status, 'completed');
  assert.match(filteredSearch.output, /add due date/);
  assert.doesNotMatch(filteredSearch.output, /swing control/);

  // Read-only mode blocks write_file & delete_file
  const blockedWrite = await executeWorkspaceTool(
    'write_file',
    { path: 'sessions/audio__beta/README.md', content: 'hacked' },
    { files, workspaceReadOnly: true, onUpsertFile: () => {} }
  );
  assert.equal(blockedWrite.status, 'error');
  assert.match(blockedWrite.output, /read-only/i);

  // Isolated mode blocks even list_files / find_files
  const blockedFind = await executeWorkspaceTool(
    'find_files',
    { pattern: '*' },
    { files, workspaceAccessDisabled: true, onUpsertFile: () => {} }
  );
  assert.equal(blockedFind.status, 'error');
  assert.match(blockedFind.output, /disabled/i);
});

test('runLiveOllamaAgentLoop omits find_files for single-workspace chat and includes it when enableFindFiles is true', async () => {
  const seenToolSets: string[][] = [];
  const fakeStreamTurn: NonNullable<Parameters<typeof runLiveOllamaAgentLoop>[0]['streamTurn']> = async ({
    tools,
  }) => {
    seenToolSets.push(
      ((tools || []) as Array<{ function: { name: string } }>).map((t) => t.function.name)
    );
    return {
      text: 'Done.',
      thinking: '',
      toolCalls: [],
      stats: {},
    };
  };

  await runLiveOllamaAgentLoop({
    model: 'fake',
    messages: [{ id: 'u1', role: 'user', content: 'Inspect files', createdAt: 1 }],
    settings: BASE_SETTINGS,
    workspaceFiles: {},
    signal: new AbortController().signal,
    onUpdate: () => {},
    onUpsertFile: () => {},
    execCommand: async () => ({ exitCode: 0, stdout: '', stderr: '' }),
    streamTurn: fakeStreamTurn,
  });

  await runLiveOllamaAgentLoop({
    model: 'fake',
    messages: [{ id: 'u2', role: 'user', content: 'Scan routines', createdAt: 2 }],
    settings: BASE_SETTINGS,
    workspaceFiles: {},
    enableFindFiles: true,
    workspaceReadOnly: true,
    signal: new AbortController().signal,
    onUpdate: () => {},
    onUpsertFile: () => {},
    execCommand: async () => ({ exitCode: 0, stdout: '', stderr: '' }),
    streamTurn: fakeStreamTurn,
  });

  assert.equal(seenToolSets.length, 2);
  assert.ok(seenToolSets[0].includes('search_code'));
  assert.ok(!seenToolSets[0].includes('find_files'));
  assert.ok(seenToolSets[1].includes('search_code'));
  assert.ok(seenToolSets[1].includes('find_files'));
});
