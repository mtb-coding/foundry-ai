import test from 'node:test';
import assert from 'node:assert/strict';
import {
  executeWorkspaceTool,
  extractStreamingArtifactsFromSteps,
  extractStreamingToolSteps,
  filterActiveAgentTools,
  parseXmlToolCalls,
  resolveWriteArtifactSpec,
  runLiveOllamaAgentLoop,
  stripStreamingToolCallMarkup,
} from './agentRunner';
import { inferArtifactTypeFromContent, parseAssistantResponse } from './harnessParser';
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

test('runLiveOllamaAgentLoop supports optional endless steps (maxAgentSteps: 0) beyond 14 tool rounds until completion', async () => {
  const files: Record<string, WorkspaceFile> = {};
  for (let i = 1; i <= 15; i += 1) {
    files[`src/file_${i}.ts`] = {
      path: `src/file_${i}.ts`,
      content: `export const step${i} = ${i};`,
      language: 'ts',
      updatedAt: 1,
      createdBy: 'user',
    };
  }

  let turn = 0;
  const result = await runLiveOllamaAgentLoop({
    model: 'fake',
    messages: [{ id: 'm1', role: 'user', content: 'Read all 15 files then summarize', createdAt: 1 }],
    settings: { ...BASE_SETTINGS, maxAgentSteps: 0 },
    workspaceFiles: files,
    signal: new AbortController().signal,
    onUpdate: () => {},
    onUpsertFile: () => {},
    execCommand: async () => ({ exitCode: 0, stdout: '', stderr: '' }),
    streamTurn: async () => {
      turn += 1;
      if (turn <= 15) {
        return {
          text: '',
          thinking: '',
          toolCalls: [{ function: { name: 'read_file', arguments: { path: `src/file_${turn}.ts` } } }],
          stats: {},
        };
      }
      return {
        text: 'Completed reading all 15 files cleanly in endless mode.',
        thinking: '',
        toolCalls: [],
        stats: {},
      };
    },
  });

  assert.equal(result.steps.length, 15);
  assert.equal(result.interruption, undefined);
  assert.match(result.text, /all 15 files cleanly/i);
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

test('extractStreamingToolSteps detects in-progress XML <tool_call>, native tool_calls, and streaming <foundry_file>', () => {
  // Partial unclosed <tool_call> while model is actively writing a file
  const partialXml =
    'Writing the board component...\n<tool_call>{"name": "write_file", "arguments": {"path": "src/Board.tsx", "content": "import React from \'react\';\\nexport default function Board() {\\n  return <div />';
  const xmlSteps = extractStreamingToolSteps(partialXml, undefined, 0);
  assert.equal(xmlSteps.length, 1);
  assert.equal(xmlSteps[0].name, 'write_file');
  assert.equal(xmlSteps[0].status, 'running');
  assert.equal(xmlSteps[0].arguments.path, 'src/Board.tsx');
  assert.match(String(xmlSteps[0].arguments._liveProgress), /writing ~3 lines/);
  assert.equal(stripStreamingToolCallMarkup(partialXml), 'Writing the board component...');

  // Native Ollama tool_calls streamed mid-turn
  const nativeSteps = extractStreamingToolSteps(
    '',
    [
      {
        function: {
          name: 'write_file',
          arguments: { path: 'src/util.ts', content: 'export const a = 1;\nexport const b = 2;' },
        },
      },
    ],
    1
  );
  assert.equal(nativeSteps.length, 1);
  assert.equal(nativeSteps[0].name, 'write_file');
  assert.equal(nativeSteps[0].status, 'running');
  assert.equal(nativeSteps[0].arguments.path, 'src/util.ts');
  assert.match(String(nativeSteps[0].arguments._liveProgress), /writing 2 lines/);

  // Streaming <foundry_file> block in text
  const streamingFileText =
    'Creating file:\n<foundry_file path="src/types.ts">\nexport type ID = string;\nexport interface User { id: ID; }';
  const fileSteps = extractStreamingToolSteps(streamingFileText, undefined, 0);
  assert.equal(fileSteps.length, 1);
  assert.equal(fileSteps[0].name, 'write_file');
  assert.equal(fileSteps[0].status, 'running');
  assert.equal(fileSteps[0].arguments.path, 'src/types.ts');
  assert.match(String(fileSteps[0].arguments._liveProgress), /writing 2 lines/);
});

test('runLiveOllamaAgentLoop surfaces in-progress write_file steps via onUpdate during streaming', async () => {
  const seenSnapshots: Array<{ text: string; stepSummary: Array<{ name: string; status: string; path?: unknown }> }> = [];
  let turn = 0;

  const fakeStreamTurn: NonNullable<Parameters<typeof runLiveOllamaAgentLoop>[0]['streamTurn']> = async ({
    onChunk,
  }) => {
    turn += 1;
    if (turn === 1) {
      // Simulate streaming an unclosed write_file <tool_call> mid-turn
      onChunk(
        'Creating module...\n<tool_call>{"name": "write_file", "arguments": {"path": "src/demo.ts", "content": "export const x = 1;\\nexport const y = 2;',
        undefined,
        { isThinking: false }
      );
      return {
        text: 'Creating module...\n<tool_call>{"name": "write_file", "arguments": {"path": "src/demo.ts", "content": "export const x = 1;\\nexport const y = 2;"}}</tool_call>',
        thinking: '',
        toolCalls: [],
        stats: {},
      };
    }
    return { text: 'All done.', thinking: '', toolCalls: [], stats: {} };
  };

  const result = await runLiveOllamaAgentLoop({
    model: 'fake',
    messages: [{ id: 'u1', role: 'user', content: 'Create demo.ts', createdAt: 1 }],
    settings: BASE_SETTINGS,
    workspaceFiles: {},
    signal: new AbortController().signal,
    onUpdate: (text, steps) => {
      seenSnapshots.push({
        text,
        stepSummary: steps.map((s) => ({ name: s.name, status: s.status, path: s.arguments?.path })),
      });
    },
    onUpsertFile: () => {},
    execCommand: async () => ({ exitCode: 0, stdout: '', stderr: '' }),
    streamTurn: fakeStreamTurn,
  });

  // First onUpdate should already show a live running write_file step with clean prose (no raw <tool_call> JSON)
  assert.equal(seenSnapshots[0].text, 'Creating module...');
  assert.equal(seenSnapshots[0].stepSummary[0]?.name, 'write_file');
  assert.equal(seenSnapshots[0].stepSummary[0]?.status, 'running');
  assert.equal(seenSnapshots[0].stepSummary[0]?.path, 'src/demo.ts');
  // Final result.steps only contains the real completed execution step (no duplicate preview step)
  assert.equal(result.steps.length, 1);
  assert.equal(result.steps[0].status, 'completed');
});

test('executeWorkspaceTool supports read_artifact and surgical patch_artifact (auto-approved by default, gated when requestPatchApproval provided)', async () => {
  const artifactVersions: Record<string, import('../types/harness').ArtifactVersion[]> = {
    'sprint-kanban': [
      {
        version: 1,
        timestamp: 1000,
        messageId: 'm1',
        source: 'model',
        artifact: {
          id: 'sprint-kanban',
          title: 'Sprint Kanban Board',
          type: 'react',
          language: 'tsx',
          content: 'export default function App() {\n  return <h1>Sprint Board</h1>;\n}',
          isStreaming: false,
        },
      },
    ],
  };

  const listed = await executeWorkspaceTool('read_artifact', {}, {
    files: {},
    artifactVersions,
    onUpsertFile: () => {},
  });
  assert.equal(listed.status, 'completed');
  assert.match(listed.output, /sprint-kanban/);

  const read = await executeWorkspaceTool('read_artifact', { id: 'sprint-kanban' }, {
    files: {},
    artifactVersions,
    onUpsertFile: () => {},
  });
  assert.equal(read.status, 'completed');
  assert.match(read.output, /2:   return <h1>Sprint Board<\/h1>;/);

  const patchedCallbacks: Array<{ id: string; content: string }> = [];
  const patched = await executeWorkspaceTool(
    'patch_artifact',
    {
      id: 'sprint-kanban',
      search: '  return <h1>Sprint Board</h1>;',
      replace: '  return <h1>Team Sprint Board</h1>;',
    },
    {
      files: {},
      artifactVersions,
      onUpsertFile: () => {},
      onPatchArtifact: (id, content) => patchedCallbacks.push({ id, content }),
    }
  );
  assert.equal(patched.status, 'completed');
  assert.match(patched.output, /v2/);
  assert.equal(artifactVersions['sprint-kanban'].length, 2);
  assert.match(artifactVersions['sprint-kanban'][1].artifact.content, /Team Sprint Board/);
  assert.equal(patchedCallbacks.length, 1);

  // When requestPatchApproval rejects, artifact is NOT mutated
  let promptedTarget = '';
  const rejected = await executeWorkspaceTool(
    'patch_artifact',
    {
      id: 'sprint-kanban',
      search: 'Team Sprint Board',
      replace: 'Rejected Title',
    },
    {
      files: {},
      artifactVersions,
      onUpsertFile: () => {},
      requestPatchApproval: async (target) => {
        promptedTarget = target;
        return false;
      },
    }
  );
  assert.equal(rejected.status, 'rejected');
  assert.match(promptedTarget, /sprint-kanban/);
  assert.equal(artifactVersions['sprint-kanban'].length, 2);

  // patch_file gracefully falls back to matching artifact id when no file exists at that path
  const fallback = await executeWorkspaceTool(
    'patch_file',
    {
      path: 'sprint-kanban',
      search: 'Team Sprint Board',
      replace: 'Fallback Patched Board',
    },
    {
      files: {},
      artifactVersions,
      onUpsertFile: () => {},
    }
  );
  assert.equal(fallback.status, 'completed');
  assert.equal(artifactVersions['sprint-kanban'].length, 3);
  assert.match(artifactVersions['sprint-kanban'][2].artifact.content, /Fallback Patched Board/);
});

test('runLiveOllamaAgentLoop auto-approves surgical patches when requirePatchApproval is false and prompts only when true', async () => {
  const makeArtifacts = (): Record<string, import('../types/harness').ArtifactVersion[]> => ({
    'demo-ui': [
      {
        version: 1,
        timestamp: 1000,
        messageId: 'm1',
        source: 'model',
        artifact: {
          id: 'demo-ui',
          title: 'Demo UI',
          type: 'react',
          language: 'tsx',
          content: 'export default function App() {\n  return <div>Hello</div>;\n}',
          isStreaming: false,
        },
      },
    ],
  });

  // 1) Default (requirePatchApproval: false) -> auto-approved without calling requestPatchApproval
  let approvalCalls = 0;
  let turnA = 0;
  const patchedPayloads: string[] = [];
  const resAuto = await runLiveOllamaAgentLoop({
    model: 'fake',
    messages: [{ id: 'u1', role: 'user', content: 'Patch the artifact greeting', createdAt: 1 }],
    settings: { ...BASE_SETTINGS, requirePatchApproval: false, autoVerifyEnabled: false },
    workspaceFiles: {},
    artifactVersions: makeArtifacts(),
    signal: new AbortController().signal,
    onUpdate: () => {},
    onUpsertFile: () => {},
    onPatchArtifact: (_id, content) => patchedPayloads.push(content),
    execCommand: async () => ({ exitCode: 0, stdout: '', stderr: '' }),
    requestPatchApproval: async () => {
      approvalCalls += 1;
      return true;
    },
    streamTurn: async () => {
      turnA += 1;
      if (turnA === 1) {
        return {
          text: '',
          thinking: '',
          toolCalls: [
            {
              function: {
                name: 'patch_artifact',
                arguments: {
                  id: 'demo-ui',
                  search: 'return <div>Hello</div>;',
                  replace: 'return <div>Hello World</div>;',
                },
              },
            },
          ],
          stats: {},
        };
      }
      return { text: 'Patched demo-ui.', thinking: '', toolCalls: [], stats: {} };
    },
  });
  assert.equal(approvalCalls, 0);
  assert.equal(resAuto.steps[0]?.status, 'completed');
  assert.equal(patchedPayloads.length, 1);
  assert.match(patchedPayloads[0], /Hello World/);

  // 2) Manual approval enabled (requirePatchApproval: true) -> prompts via requestPatchApproval
  let turnB = 0;
  let sawAwaitingApproval = false;
  const resPrompt = await runLiveOllamaAgentLoop({
    model: 'fake',
    messages: [{ id: 'u2', role: 'user', content: 'Patch the artifact greeting', createdAt: 2 }],
    settings: { ...BASE_SETTINGS, requirePatchApproval: true, autoVerifyEnabled: false },
    workspaceFiles: {},
    artifactVersions: makeArtifacts(),
    signal: new AbortController().signal,
    onUpdate: (_text, steps) => {
      if (steps.some((s) => s.name === 'patch_artifact' && s.status === 'awaiting_approval')) {
        sawAwaitingApproval = true;
      }
    },
    onUpsertFile: () => {},
    execCommand: async () => ({ exitCode: 0, stdout: '', stderr: '' }),
    requestPatchApproval: async () => {
      approvalCalls += 1;
      return false;
    },
    streamTurn: async () => {
      turnB += 1;
      if (turnB === 1) {
        return {
          text: '',
          thinking: '',
          toolCalls: [
            {
              function: {
                name: 'patch_artifact',
                arguments: {
                  id: 'demo-ui',
                  search: 'return <div>Hello</div>;',
                  replace: 'return <div>Blocked</div>;',
                },
              },
            },
          ],
          stats: {},
        };
      }
      return { text: 'Understood, patch skipped.', thinking: '', toolCalls: [], stats: {} };
    },
  });
  assert.equal(approvalCalls, 1);
  assert.equal(sawAwaitingApproval, true);
  assert.equal(resPrompt.steps[0]?.status, 'rejected');

  // 3) Streaming extraction detects <foundry_patch artifact="..."> as patch_artifact
  const liveArtSteps = extractStreamingToolSteps(
    '<foundry_patch artifact="demo-ui">\n<<<<<<< SEARCH\nHello\n=======\nWorld',
    undefined,
    0
  );
  assert.equal(liveArtSteps.length, 1);
  assert.equal(liveArtSteps[0].name, 'patch_artifact');
  assert.equal(liveArtSteps[0].arguments.id, 'demo-ui');
  assert.equal(liveArtSteps[0].status, 'running');
});

test('runLiveOllamaAgentLoop transitions run_command date immediately from awaiting_approval to running on approval and supports rejection', async () => {
  const statusTimeline: string[] = [];
  let resolveApproval: ((approved: boolean) => void) | null = null;
  let resolveExec: ((res: { exitCode: number; stdout: string; stderr: string }) => void) | null = null;
  let turn = 0;

  const loopPromise = runLiveOllamaAgentLoop({
    model: 'fake',
    messages: [{ id: 'u-date', role: 'user', content: 'Check the system date', createdAt: 1 }],
    settings: { ...BASE_SETTINGS, requireCommandApproval: true, autoVerifyEnabled: false },
    workspaceFiles: {},
    signal: new AbortController().signal,
    onUpdate: (_text, steps) => {
      const dateStep = steps.find((s) => s.name === 'run_command');
      if (dateStep && statusTimeline[statusTimeline.length - 1] !== dateStep.status) {
        statusTimeline.push(dateStep.status);
      }
    },
    onUpsertFile: () => {},
    execCommand: () =>
      new Promise((resolve) => {
        resolveExec = resolve;
      }),
    requestCommandApproval: () =>
      new Promise<boolean>((resolve) => {
        resolveApproval = resolve;
      }),
    streamTurn: async () => {
      turn += 1;
      if (turn === 1) {
        return {
          text: '',
          thinking: '',
          toolCalls: [
            {
              function: {
                name: 'run_command',
                arguments: { command: 'date' },
              },
            },
          ],
          stats: {},
        };
      }
      return { text: 'Checked date.', thinking: '', toolCalls: [], stats: {} };
    },
  });

  // Wait until awaiting_approval is active
  for (let i = 0; i < 20 && !resolveApproval; i++) {
    await new Promise((r) => setTimeout(r, 5));
  }
  assert.ok(resolveApproval, 'requestCommandApproval should be awaited');
  assert.deepEqual(statusTimeline, ['awaiting_approval']);

  // User approves; step must immediately transition to running BEFORE execCommand finishes
  resolveApproval!(true);
  for (let i = 0; i < 20 && !resolveExec; i++) {
    await new Promise((r) => setTimeout(r, 5));
  }
  assert.ok(resolveExec, 'execCommand should start after approval');
  assert.deepEqual(statusTimeline, ['awaiting_approval', 'running']);

  resolveExec!({ exitCode: 0, stdout: 'Sat Dec  6 13:50:00 PST 2026\n', stderr: '' });
  const approvedResult = await loopPromise;
  assert.deepEqual(statusTimeline, ['awaiting_approval', 'running', 'completed']);
  assert.equal(approvedResult.steps[0]?.status, 'completed');

  // Verify rejection path skips execCommand
  let rejectTurn = 0;
  let execCalledOnReject = false;
  const rejectStatuses: string[] = [];
  const rejectedResult = await runLiveOllamaAgentLoop({
    model: 'fake',
    messages: [{ id: 'u-date-rej', role: 'user', content: 'Run date', createdAt: 2 }],
    settings: { ...BASE_SETTINGS, requireCommandApproval: true, autoVerifyEnabled: false },
    workspaceFiles: {},
    signal: new AbortController().signal,
    onUpdate: (_text, steps) => {
      const dateStep = steps.find((s) => s.name === 'run_command');
      if (dateStep && rejectStatuses[rejectStatuses.length - 1] !== dateStep.status) {
        rejectStatuses.push(dateStep.status);
      }
    },
    onUpsertFile: () => {},
    execCommand: async () => {
      execCalledOnReject = true;
      return { exitCode: 0, stdout: '', stderr: '' };
    },
    requestCommandApproval: async () => false,
    streamTurn: async () => {
      rejectTurn += 1;
      if (rejectTurn === 1) {
        return {
          text: '',
          thinking: '',
          toolCalls: [{ function: { name: 'run_command', arguments: { command: 'date' } } }],
          stats: {},
        };
      }
      return { text: 'Skipped date command.', thinking: '', toolCalls: [], stats: {} };
    },
  });
  assert.equal(execCalledOnReject, false);
  assert.deepEqual(rejectStatuses, ['awaiting_approval', 'rejected']);
  assert.equal(rejectedResult.steps[0]?.status, 'rejected');
});

test('extractStreamingToolSteps surfaces streaming <artifact>, <antArtifact>, and filename-annotated fences with live line counts', () => {
  const partialArtifact =
    'Building your dashboard...\n<artifact id="todo-ui" type="react" title="Todo App">\nexport default function App() {\n  return <main>Todo</main>;';
  const runningSteps = extractStreamingToolSteps(partialArtifact, undefined, 0);
  assert.equal(runningSteps.length, 1);
  assert.equal(runningSteps[0].name, 'write_artifact');
  assert.equal(runningSteps[0].status, 'running');
  assert.equal(runningSteps[0].arguments.id, 'todo-ui');
  assert.equal(runningSteps[0].arguments.title, 'Todo App');
  assert.equal(runningSteps[0].arguments._liveProgress, 'writing 2 lines...');

  const closedArtifact = `${partialArtifact}\n}\n</artifact>`;
  const completedSteps = extractStreamingToolSteps(closedArtifact, undefined, 0);
  assert.equal(completedSteps.length, 1);
  assert.equal(completedSteps[0].name, 'write_artifact');
  assert.equal(completedSteps[0].status, 'completed');
  assert.equal(completedSteps[0].arguments._liveProgress, undefined);

  const partialAntArtifact =
    '<antArtifact identifier="chart-card" type="application/vnd.ant.react" title="Chart Card">\nexport default function Chart() {';
  const antSteps = extractStreamingToolSteps(partialAntArtifact, undefined, 1);
  assert.equal(antSteps.length, 1);
  assert.equal(antSteps[0].name, 'write_artifact');
  assert.equal(antSteps[0].status, 'running');
  assert.equal(antSteps[0].arguments.title, 'Chart Card');

  const namedFence = 'Writing component:\n```tsx:src/Widget.tsx\nexport const Widget = () => <div />;\nexport const x = 1;';
  const fenceSteps = extractStreamingToolSteps(namedFence, undefined, 2);
  assert.equal(fenceSteps.length, 1);
  assert.equal(fenceSteps[0].name, 'write_file');
  assert.equal(fenceSteps[0].status, 'running');
  assert.equal(fenceSteps[0].arguments.path, 'src/Widget.tsx');
  assert.equal(fenceSteps[0].arguments._liveProgress, 'writing 2 lines...');

  const plainFence = 'Example:\n```ts\nconst a = 1;\n```';
  const plainSteps = extractStreamingToolSteps(plainFence, undefined, 3);
  assert.equal(plainSteps.length, 0);
});

test('runLiveOllamaAgentLoop strips <tool_call> payloads containing <artifact> strings from onUpdate and round text', async () => {
  const seenTexts: string[] = [];
  const rawToolCallText =
    'Saving template file...\n<tool_call>{"name":"write_file","arguments":{"path":"src/template.ts","content":"export const tpl = `<artifact id=\\"nested\\" type=\\"html\\" title=\\"Nested\\"><h1>Hi</h1></artifact>`;"}}</tool_call>';
  let turn = 0;

  const result = await runLiveOllamaAgentLoop({
    model: 'fake',
    messages: [{ id: 'u-tc', role: 'user', content: 'Write template', createdAt: 1 }],
    settings: { ...BASE_SETTINGS, autoVerifyEnabled: false },
    workspaceFiles: {},
    signal: new AbortController().signal,
    onUpdate: (text) => {
      seenTexts.push(text);
    },
    onUpsertFile: () => {},
    execCommand: async () => ({ exitCode: 0, stdout: '', stderr: '' }),
    streamTurn: async ({ onChunk }) => {
      turn += 1;
      if (turn === 1) {
        onChunk(rawToolCallText, {}, { isThinking: false });
        return { text: rawToolCallText, thinking: '', toolCalls: [], stats: {} };
      }
      return { text: 'Saved src/template.ts.', thinking: '', toolCalls: [], stats: {} };
    },
  });

  assert.ok(seenTexts.every((t) => !t.includes('<tool_call>') && !t.includes('<artifact')));
  assert.equal(result.rounds[0]?.text, 'Saving template file...');
  assert.equal(result.steps.length, 1);
  assert.equal(result.steps[0].name, 'write_file');
  assert.equal(result.steps[0].status, 'completed');
});

test('executeWorkspaceTool handles search_images formatting, empty results, and disabled error', async () => {
  const webActions = {
    search: async (query: string) => ({ ok: true, query, results: [] }),
    fetchUrl: async (url: string) => ({ ok: true, url, finalUrl: url, title: '', markdown: '', truncated: false }),
    searchImages: async (query: string) => ({
      ok: true,
      query,
      provider: 'wikipedia-images+wikimedia-commons',
      images: [
        {
          title: 'Saturn during Equinox',
          imageUrl: 'https://upload.wikimedia.org/wikipedia/commons/c/c7/Saturn_during_Equinox.jpg',
          thumbnailUrl: 'https://upload.wikimedia.org/wikipedia/commons/thumb/Saturn.jpg',
          sourceUrl: 'https://en.wikipedia.org/wiki/Saturn',
          width: 1200,
          height: 600,
          attribution: 'NASA / JPL',
          provider: 'wikipedia-images',
        },
      ],
    }),
  };

  const okRes = await executeWorkspaceTool(
    'search_images',
    { query: 'Saturn rings', max_results: 4 },
    { files: {}, onUpsertFile: () => {}, webActions }
  );
  assert.equal(okRes.status, 'completed');
  assert.match(okRes.output, /\*\*Saturn during Equinox\*\* \(1200x600\)/);
  assert.match(okRes.output, /!\[Saturn during Equinox\]\(https:\/\/upload\.wikimedia\.org\/wikipedia\/commons\/c\/c7\/Saturn_during_Equinox\.jpg\)/);
  assert.match(okRes.output, /Attribution: NASA \/ JPL/);

  const emptyRes = await executeWorkspaceTool(
    'search_images',
    { query: 'nonexistent-xyz' },
    {
      files: {},
      onUpsertFile: () => {},
      webActions: {
        ...webActions,
        searchImages: async (query: string) => ({ ok: true, query, provider: 'web-images', images: [] }),
      },
    }
  );
  assert.equal(emptyRes.status, 'completed');
  assert.match(emptyRes.output, /No public raster images found/);

  const disabledRes = await executeWorkspaceTool(
    'search_images',
    { query: 'Saturn' },
    { files: {}, onUpsertFile: () => {} }
  );
  assert.equal(disabledRes.status, 'error');
  assert.match(disabledRes.output, /disabled/i);
});

test('runLiveOllamaAgentLoop exposes search_images only when wired and lets the model embed fetched images', async () => {
  const toolSets: string[][] = [];
  let turn = 0;

  const result = await runLiveOllamaAgentLoop({
    model: 'fake',
    messages: [{ id: 'u-img', role: 'user', content: 'Show me a photo of Saturn', createdAt: 1 }],
    settings: { ...BASE_SETTINGS, webToolsEnabled: true },
    workspaceFiles: {},
    signal: new AbortController().signal,
    onUpdate: () => {},
    onUpsertFile: () => {},
    execCommand: async () => ({ exitCode: 0, stdout: '', stderr: '' }),
    webActions: {
      search: async (query) => ({ ok: true, query, results: [] }),
      fetchUrl: async (url) => ({ ok: true, url, finalUrl: url, title: '', markdown: '', truncated: false }),
      searchImages: async (query) => ({
        ok: true,
        query,
        provider: 'wikipedia-images',
        images: [
          {
            title: 'Saturn Equinox',
            imageUrl: 'https://upload.wikimedia.org/wikipedia/commons/c/c7/Saturn_during_Equinox.jpg',
            thumbnailUrl: 'https://upload.wikimedia.org/wikipedia/commons/c/c7/Saturn_during_Equinox.jpg',
            sourceUrl: 'https://en.wikipedia.org/wiki/Saturn',
            width: 1200,
            height: 600,
            attribution: 'Wikipedia',
            provider: 'wikipedia-images',
          },
        ],
      }),
    },
    streamTurn: async ({ wireMessages, tools }) => {
      toolSets.push((tools || []).map((t) => (t as { function: { name: string } }).function.name));
      turn += 1;
      if (turn === 1) {
        return {
          text: '',
          thinking: '',
          toolCalls: [{ function: { name: 'search_images', arguments: { query: 'Saturn planet rings' } } }],
          stats: {},
        };
      }
      const lastTool = [...wireMessages].reverse().find((m) => m.role === 'tool');
      assert.match(lastTool?.content || '', /Saturn_during_Equinox\.jpg/);
      return {
        text: 'Here is Saturn during equinox:\n\n![Saturn Equinox](https://upload.wikimedia.org/wikipedia/commons/c/c7/Saturn_during_Equinox.jpg)',
        thinking: '',
        toolCalls: [],
        stats: {},
      };
    },
  });

  assert.equal(toolSets[0].includes('search_images'), true);
  assert.equal(result.steps.length, 1);
  assert.equal(result.steps[0].name, 'search_images');
  assert.equal(result.steps[0].status, 'completed');
  assert.match(result.text, /!\[Saturn Equinox\]\(https:\/\/upload\.wikimedia\.org/);
});

test('runLiveOllamaAgentLoop gates shell auto_verify commands when requireCommandApproval is enabled', async () => {
  let execCalls = 0;
  let promptedCmd = '';
  let turn = 0;
  const files: Record<string, WorkspaceFile> = {};
  const result = await runLiveOllamaAgentLoop({
    model: 'fake',
    messages: [{ id: 'u1', role: 'user', content: 'Write a python script', createdAt: 1 }],
    settings: {
      ...BASE_SETTINGS,
      requireCommandApproval: true,
      autoVerifyEnabled: true,
      autoVerifyCommand: 'python3 -m py_compile app.py',
    },
    workspaceFiles: files,
    signal: new AbortController().signal,
    onUpdate: () => {},
    onUpsertFile: () => {},
    execCommand: async () => {
      execCalls += 1;
      return { exitCode: 0, stdout: '', stderr: '' };
    },
    requestCommandApproval: async (cmd) => {
      promptedCmd = cmd;
      return false;
    },
    streamTurn: async () => {
      turn += 1;
      if (turn === 1) {
        return {
          text: '',
          thinking: '',
          toolCalls: [{ function: { name: 'write_file', arguments: { path: 'app.py', content: 'print(1)\n' } } }],
          stats: {},
        };
      }
      return { text: 'Wrote app.py.', thinking: '', toolCalls: [], stats: {} };
    },
  });

  assert.equal(promptedCmd, 'python3 -m py_compile app.py');
  assert.equal(execCalls, 0);
  const verifyStep = result.steps.find((s) => s.name === 'auto_verify');
  assert.equal(verifyStep?.status, 'rejected');
});

test('executeWorkspaceTool search_code safely handles nested-quantifier ReDoS patterns without hanging', async () => {
  const files: Record<string, WorkspaceFile> = {
    'sample.txt': makeFile('sample.txt', 'a'.repeat(5000) + '!'),
  };
  const started = Date.now();
  const res = await executeWorkspaceTool(
    'search_code',
    { query: '(a+)+$' },
    { files, onUpsertFile: () => {} }
  );
  assert.equal(res.status, 'completed');
  assert.ok(Date.now() - started < 500, 'ReDoS guard should prevent catastrophic backtracking');
});

test('executeWorkspaceTool read_image enforces vision support, resolves attachments and web URLs, and caps budget', async () => {
  const files: Record<string, WorkspaceFile> = {
    'src/app.ts': makeFile('src/app.ts', 'console.log(1);'),
  };
  const sessionImages = [
    {
      index: 1,
      id: 'att-1',
      name: 'diagram.png',
      mimeType: 'image/png',
      base64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
      size: 2048,
      messageIndex: 0,
    },
  ];

  // Blocked for non-vision models
  const blocked = await executeWorkspaceTool(
    'read_image',
    { source: 'attachment:1' },
    { files, onUpsertFile: () => {}, visionSupported: false, sessionImages }
  );
  assert.equal(blocked.status, 'error');
  assert.match(blocked.output, /does not support vision/i);

  // Manifest listing via "*" does not consume budget
  const budget = { used: 0, max: 2 };
  const manifest = await executeWorkspaceTool(
    'read_image',
    { source: '*' },
    { files, onUpsertFile: () => {}, visionSupported: true, sessionImages, readImageBudget: budget }
  );
  assert.equal(manifest.status, 'completed');
  assert.match(manifest.output, /attachment:1/);
  assert.match(manifest.output, /diagram\.png/);
  assert.equal(budget.used, 0);

  // Uploaded attachment lookup by filename
  const attRes = await executeWorkspaceTool(
    'read_image',
    { source: 'diagram.png' },
    { files, onUpsertFile: () => {}, visionSupported: true, sessionImages, readImageBudget: budget }
  );
  assert.equal(attRes.status, 'completed');
  assert.equal(attRes.images?.length, 1);
  assert.equal(attRes.images?.[0].base64, sessionImages[0].base64);
  assert.equal(attRes.images?.[0].source, 'attachment:1');
  assert.equal(budget.used, 1);

  // Web image URL inspection via webActions.readImage
  const webRes = await executeWorkspaceTool(
    'read_image',
    { source: 'https://upload.wikimedia.org/sample.jpg' },
    {
      files,
      onUpsertFile: () => {},
      visionSupported: true,
      sessionImages,
      readImageBudget: budget,
      webActions: {
        search: async (query) => ({ ok: true, query, results: [] }),
        fetchUrl: async (url) => ({ ok: true, url, finalUrl: url, title: '', markdown: '', truncated: false }),
        readImage: async () => ({
          ok: true,
          base64: 'WEBIMGBASE64',
          mimeType: 'image/jpeg',
          width: 800,
          height: 600,
          byteSize: 45000,
          blobUrl: 'blob:mock',
        }),
      },
    }
  );
  assert.equal(webRes.status, 'completed');
  assert.match(webRes.output, /800x600/);
  assert.equal(webRes.images?.length, 1);
  assert.equal(webRes.images?.[0].base64, 'WEBIMGBASE64');
  assert.equal(budget.used, 2);

  // Per-turn cap enforced once budget.used === budget.max
  const capped = await executeWorkspaceTool(
    'read_image',
    { source: 'attachment:1' },
    { files, onUpsertFile: () => {}, visionSupported: true, sessionImages, readImageBudget: budget }
  );
  assert.equal(capped.status, 'error');
  assert.match(capped.output, /limit reached/i);

  // Text workspace files get a helpful pointer to read_file
  const textFileRes = await executeWorkspaceTool(
    'read_image',
    { source: 'src/app.ts' },
    {
      files,
      onUpsertFile: () => {},
      visionSupported: true,
      sessionImages,
      readImageBudget: { used: 0, max: 4 },
    }
  );
  assert.equal(textFileRes.status, 'error');
  assert.match(textFileRes.output, /read_file/);
});

test('runLiveOllamaAgentLoop gates read_image by visionSupported and attaches visual observations after tool outputs', async () => {
  // 1) Text-only model never receives read_image tool schema
  let textOnlyToolNames: string[] = [];
  await runLiveOllamaAgentLoop({
    model: 'llama3.2:latest',
    visionSupported: false,
    messages: [{ id: 'u1', role: 'user', content: 'Find a photo of Saturn', createdAt: 1 }],
    settings: BASE_SETTINGS,
    workspaceFiles: {},
    signal: new AbortController().signal,
    onUpdate: () => {},
    onUpsertFile: () => {},
    execCommand: async () => ({ exitCode: 0, stdout: '', stderr: '' }),
    webActions: {
      search: async (query) => ({ ok: true, query, results: [] }),
      fetchUrl: async (url) => ({ ok: true, url, finalUrl: url, title: '', markdown: '', truncated: false }),
      searchImages: async (query) => ({ ok: true, query, provider: 'wikipedia-images', images: [] }),
      readImage: async () => ({
        ok: true,
        base64: 'AAA',
        mimeType: 'image/jpeg',
        width: 100,
        height: 100,
        byteSize: 1000,
        blobUrl: 'blob:1',
      }),
    },
    streamTurn: async (args) => {
      textOnlyToolNames = (args.tools || []).map((t) => (t as { function: { name: string } }).function.name);
      return { text: 'Done.', thinking: '', toolCalls: [], stats: {} };
    },
  });
  assert.equal(textOnlyToolNames.includes('read_image'), false);

  // 2) Vision model receives read_image, inspects a search_images URL, and gets a follow-up user message with images[]
  const capturedWireSnapshots: OllamaWireMessage[][] = [];
  let visionToolNames: string[] = [];
  let turn = 0;

  const result = await runLiveOllamaAgentLoop({
    model: 'gemma4:12b',
    visionSupported: true,
    messages: [{ id: 'u1', role: 'user', content: 'Find a clean non-watermarked photo of Saturn', createdAt: 1 }],
    settings: BASE_SETTINGS,
    workspaceFiles: {},
    signal: new AbortController().signal,
    onUpdate: () => {},
    onUpsertFile: () => {},
    execCommand: async () => ({ exitCode: 0, stdout: '', stderr: '' }),
    webActions: {
      search: async (query) => ({ ok: true, query, results: [] }),
      fetchUrl: async (url) => ({ ok: true, url, finalUrl: url, title: '', markdown: '', truncated: false }),
      searchImages: async (query) => ({
        ok: true,
        query,
        provider: 'wikipedia-images',
        images: [
          {
            title: 'Saturn Cassini',
            imageUrl: 'https://upload.wikimedia.org/saturn-cassini.jpg',
            thumbnailUrl: 'https://upload.wikimedia.org/saturn-cassini-thumb.jpg',
            sourceUrl: 'https://commons.wikimedia.org/wiki/File:Saturn.jpg',
            width: 1200,
            height: 800,
            attribution: 'Wikimedia Commons',
            provider: 'wikipedia-images',
          },
        ],
      }),
      readImage: async (url) => ({
        ok: true,
        base64: `INSPECTED_${url.length}`,
        mimeType: 'image/jpeg',
        width: 1024,
        height: 683,
        byteSize: 64000,
        blobUrl: 'blob:saturn',
      }),
    },
    streamTurn: async (args) => {
      turn += 1;
      if (turn === 1) {
        visionToolNames = (args.tools || []).map((t) => (t as { function: { name: string } }).function.name);
      }
      capturedWireSnapshots.push(args.wireMessages.map((m) => ({ ...m })));
      if (turn === 1) {
        return {
          text: '',
          thinking: '',
          toolCalls: [{ function: { name: 'search_images', arguments: { query: 'Saturn rings NASA' } } }],
          stats: {},
        };
      }
      if (turn === 2) {
        return {
          text: '',
          thinking: '',
          toolCalls: [
            {
              function: {
                name: 'read_image',
                arguments: { source: 'https://upload.wikimedia.org/saturn-cassini.jpg' },
              },
            },
          ],
          stats: {},
        };
      }
      return {
        text: 'This Cassini photo is crisp with no watermarks: ![Saturn Cassini](https://upload.wikimedia.org/saturn-cassini.jpg)',
        thinking: '',
        toolCalls: [],
        stats: {},
      };
    },
  });

  assert.equal(visionToolNames.includes('read_image'), true);
  assert.equal(capturedWireSnapshots.length, 3);

  // Turn 2 should contain the search_images tool result mentioning read_image
  const turn2ToolMsg = capturedWireSnapshots[1].find((m) => m.role === 'tool');
  assert.ok(turn2ToolMsg);
  assert.match(turn2ToolMsg.content, /read_image/i);

  // Turn 3 wire tail must be: assistant(tool_calls: read_image) -> tool(text output) -> user(images: [base64])
  const turn3Msgs = capturedWireSnapshots[2];
  const tail = turn3Msgs.slice(-3);
  assert.equal(tail[0].role, 'assistant');
  assert.equal(tail[0].tool_calls?.[0]?.function.name, 'read_image');
  assert.equal(tail[1].role, 'tool');
  assert.match(tail[1].content, /1024x683/);
  assert.equal(tail[2].role, 'user');
  assert.match(tail[2].content, /Visual observation from read_image tool/);
  assert.deepEqual(tail[2].images, [
    `INSPECTED_${'https://upload.wikimedia.org/saturn-cassini.jpg'.length}`,
  ]);

  assert.match(result.text, /Cassini photo is crisp/);
  assert.equal(result.steps.filter((s) => s.name === 'read_image' && s.status === 'completed').length, 1);
});

test('executeWorkspaceTool supports get_current_time even when workspace access is disabled and read_artifact lists descriptions', async () => {
  const fixedNow = new Date(2026, 11, 8, 17, 30, 5);
  const timeRes = await executeWorkspaceTool(
    'get_current_time',
    {},
    {
      files: {},
      workspaceAccessDisabled: true,
      onUpsertFile: () => {},
      now: () => fixedNow,
    }
  );
  assert.equal(timeRes.status, 'completed');
  assert.match(timeRes.output, /Local date and time: Tuesday, 2026-12-08 17:30:05/);
  assert.match(timeRes.output, /ISO 8601 \(UTC\):/);

  const artRes = await executeWorkspaceTool(
    'read_artifact',
    {},
    {
      files: {},
      onUpsertFile: () => {},
      artifactVersions: {
        'kanban-1': [
          {
            version: 1,
            timestamp: 1000,
            messageId: 'm1',
            source: 'model',
            artifact: {
              id: 'kanban-1',
              title: 'Kanban Board',
              type: 'react',
              language: 'tsx',
              content: '/** Interactive task board. */\nexport default function Board() { return null; }',
              isStreaming: false,
            },
          },
        ],
      },
    }
  );
  assert.equal(artRes.status, 'completed');
  assert.match(artRes.output, /kanban-1 \("Kanban Board", type: react, v1, 2 lines\): Interactive task board\./);
});

test('extractStreamingToolSteps surfaces bufferingToolCall placeholder, Qwen3.5 XML function calls, and partial native args', () => {
  // 1. Silent native tool-call buffering by Ollama after thinking/prose
  const bufferingSteps = extractStreamingToolSteps('', undefined, 0, true);
  assert.equal(bufferingSteps.length, 1);
  assert.equal(bufferingSteps[0].name, 'preparing_tool_call');
  assert.equal(bufferingSteps[0].status, 'running');
  assert.match(String(bufferingSteps[0].arguments._liveProgress), /streaming tool call/i);

  // Should not emit placeholder when bufferingToolCall is false
  assert.deepEqual(extractStreamingToolSteps('', undefined, 0, false), []);

  // 2. Partial and complete Qwen3.5 XML <function=...> / <parameter=...> tool calls
  const partialQwenXml = `<tool_call>
<function=write_file>
<parameter=path>diagrams/web-app-architecture.mmd</parameter>
<parameter=content>
graph TD
  A[Browser] --> B[API]
  B --> C[DB]`;
  const liveQwenSteps = extractStreamingToolSteps(partialQwenXml, undefined, 0, true);
  assert.equal(liveQwenSteps.length, 1);
  assert.equal(liveQwenSteps[0].name, 'write_file');
  assert.equal(liveQwenSteps[0].arguments.path, 'diagrams/web-app-architecture.mmd');
  assert.match(String(liveQwenSteps[0].arguments._liveProgress), /writing ~3 lines/);

  const closedQwenXml = `${partialQwenXml}
</parameter>
</function>
</tool_call>`;
  const parsedXml = parseXmlToolCalls(closedQwenXml);
  assert.equal(parsedXml.length, 1);
  assert.equal(parsedXml[0].name, 'write_file');
  assert.equal(parsedXml[0].arguments.path, 'diagrams/web-app-architecture.mmd');
  assert.match(String(parsedXml[0].arguments.content), /graph TD/);

  // 3. Partial JSON string arguments on nativeToolCalls
  const partialNative = extractStreamingToolSteps(
    '',
    [{ function: { name: 'write_file', arguments: '{"path":"diagrams/arch.mmd","content":"graph TD\\nA-->B' } }],
    1,
    false
  );
  assert.equal(partialNative.length, 1);
  assert.equal(partialNative[0].name, 'write_file');
  assert.equal(partialNative[0].arguments.path, 'diagrams/arch.mmd');
  assert.match(String(partialNative[0].arguments._liveProgress), /writing ~2 lines/);
});

test('filterActiveAgentTools exposes write_artifact in editable Agent Mode and hides it when read-only or disabled', () => {
  const standardNames = filterActiveAgentTools({}).map((t) => t.function.name);
  assert.equal(standardNames.includes('write_artifact'), true);

  const readOnlyNames = filterActiveAgentTools({ workspaceReadOnly: true }).map((t) => t.function.name);
  assert.equal(readOnlyNames.includes('write_artifact'), false);

  const disabledNames = filterActiveAgentTools({ workspaceAccessDisabled: true }).map((t) => t.function.name);
  assert.equal(disabledNames.includes('write_artifact'), false);
});

test('executeWorkspaceTool supports write_artifact with slugging, type inference, versioning, and diagnostics', async () => {
  const artifactVersions: Record<string, import('../types/harness').ArtifactVersion[]> = {};
  const written: import('../types/harness').ParsedArtifact[] = [];

  // 1) Create HTML artifact via write_artifact
  const created = await executeWorkspaceTool(
    'write_artifact',
    {
      title: 'Solar System Explorer',
      type: 'html',
      content: '<!DOCTYPE html><html><body><h1>Solar System</h1></body></html>',
    },
    {
      files: {},
      artifactVersions,
      onUpsertFile: () => {},
      onWriteArtifact: (art) => written.push(art),
      now: () => new Date(2026, 11, 12, 10, 0, 0),
    }
  );
  assert.equal(created.status, 'completed');
  assert.match(created.output, /Created artifact "Solar System Explorer" \(id: solar-system-explorer, type: html, language: html, v1/);
  assert.equal(written.length, 1);
  assert.equal(written[0].id, 'solar-system-explorer');
  assert.equal(written[0].type, 'html');
  assert.equal(artifactVersions['solar-system-explorer']?.length, 1);

  // 2) Update existing artifact by passing its id -> appends v2
  const updated = await executeWorkspaceTool(
    'write_artifact',
    {
      id: 'solar-system-explorer',
      title: 'Solar System Explorer v2',
      type: 'html',
      content: '<!DOCTYPE html><html><body><h1>Solar System</h1><p>Updated</p></body></html>',
    },
    {
      files: {},
      artifactVersions,
      onUpsertFile: () => {},
      onWriteArtifact: (art) => written.push(art),
    }
  );
  assert.equal(updated.status, 'completed');
  assert.match(updated.output, /Updated artifact "Solar System Explorer v2" \(id: solar-system-explorer, type: html, language: html, v2/);
  assert.equal(artifactVersions['solar-system-explorer']?.length, 2);
  assert.equal(artifactVersions['solar-system-explorer'][1].version, 2);

  // 3) Python code artifact infers type=code, language=python and runs static diagnostics cleanly
  const pyArt = await executeWorkspaceTool(
    'write_artifact',
    {
      title: 'Prime Sieve',
      content: 'def sieve(n):\n    return [x for x in range(2, n)]\n',
    },
    {
      files: {},
      artifactVersions,
      onUpsertFile: () => {},
      onWriteArtifact: (art) => written.push(art),
    }
  );
  assert.equal(pyArt.status, 'completed');
  assert.match(pyArt.output, /type: code, language: python, v1/);

  // 4) Empty content fails cleanly
  const emptyRes = await executeWorkspaceTool(
    'write_artifact',
    { title: 'Empty', type: 'react', content: '   ' },
    { files: {}, artifactVersions, onUpsertFile: () => {} }
  );
  assert.equal(emptyRes.status, 'error');
});

test('runLiveOllamaAgentLoop executes write_artifact end-to-end, streams progress, supports follow-up patch_artifact, and triggers onWriteArtifact', async () => {
  const createdArtifacts: import('../types/harness').ParsedArtifact[] = [];
  const patchedPayloads: Array<{ id: string; content: string }> = [];
  const liveProgressLabels: string[] = [];
  let turn = 0;

  const result = await runLiveOllamaAgentLoop({
    model: 'fake',
    messages: [{ id: 'u1', role: 'user', content: 'Create a React counter artifact', createdAt: 1 }],
    settings: { ...BASE_SETTINGS, autoVerifyEnabled: false },
    workspaceFiles: {},
    signal: new AbortController().signal,
    onUpdate: (_text, steps) => {
      for (const s of steps) {
        if (s.name === 'write_artifact' && typeof s.arguments._liveProgress === 'string') {
          liveProgressLabels.push(s.arguments._liveProgress);
        }
      }
    },
    onUpsertFile: () => {},
    onWriteArtifact: (art) => createdArtifacts.push(art),
    onPatchArtifact: (id, content) => patchedPayloads.push({ id, content }),
    execCommand: async () => ({ exitCode: 0, stdout: '', stderr: '' }),
    streamTurn: async ({ onChunk }) => {
      turn += 1;
      if (turn === 1) {
        onChunk(
          '',
          {},
          {
            isThinking: false,
            toolCalls: [
              {
                function: {
                  name: 'write_artifact',
                  arguments: {
                    id: 'counter-widget',
                    title: 'Counter Widget',
                    type: 'react',
                    content: 'export default function App() {\n  return <button>Count: 0</button>;\n}',
                  },
                },
              },
            ],
          }
        );
        return {
          text: '',
          thinking: '',
          toolCalls: [
            {
              function: {
                name: 'write_artifact',
                arguments: {
                  id: 'counter-widget',
                  title: 'Counter Widget',
                  type: 'react',
                  content: 'export default function App() {\n  return <button>Count: 0</button>;\n}',
                },
              },
            },
          ],
          stats: {},
        };
      }
      if (turn === 2) {
        return {
          text: '',
          thinking: '',
          toolCalls: [
            {
              function: {
                name: 'patch_artifact',
                arguments: {
                  id: 'counter-widget',
                  search: 'Count: 0',
                  replace: 'Clicks: 0',
                },
              },
            },
          ],
          stats: {},
        };
      }
      return { text: 'Created and updated the Counter Widget artifact in Studio.', thinking: '', toolCalls: [], stats: {} };
    },
  });

  assert.equal(liveProgressLabels.some((lbl) => /writing 3 lines/.test(lbl)), true);
  assert.equal(createdArtifacts.length, 1);
  assert.equal(createdArtifacts[0].id, 'counter-widget');
  assert.equal(createdArtifacts[0].type, 'react');
  assert.equal(createdArtifacts[0].language, 'tsx');
  assert.equal(patchedPayloads.length, 1);
  assert.match(patchedPayloads[0].content, /Clicks: 0/);
  assert.equal(result.steps.filter((s) => s.name === 'write_artifact' && s.status === 'completed').length, 1);
  assert.equal(result.steps.filter((s) => s.name === 'patch_artifact' && s.status === 'completed').length, 1);
  assert.match(result.text, /Counter Widget artifact/);
});

test('extractStreamingToolSteps populates live streamingOutput for write_artifact, write_file, and patches across native, JSON, XML, and tag streams', () => {
  // 1. Partial native JSON arguments for write_artifact (bare arguments string with title, type, escaped newlines)
  const partialArtifactNative = extractStreamingToolSteps(
    '',
    [
      {
        function: {
          name: 'write_artifact',
          arguments:
            '{"title":"Step Sequencer","type":"react","content":"import React from \\"react\\";\\nexport default function App() {\\n  return <div>Seq',
        },
      },
    ],
    0,
    false
  );
  assert.equal(partialArtifactNative.length, 1);
  assert.equal(partialArtifactNative[0].name, 'write_artifact');
  assert.equal(partialArtifactNative[0].arguments.title, 'Step Sequencer');
  assert.equal(partialArtifactNative[0].arguments.type, 'react');
  assert.equal(
    partialArtifactNative[0].streamingOutput,
    'import React from "react";\nexport default function App() {\n  return <div>Seq'
  );
  assert.match(String(partialArtifactNative[0].arguments._liveProgress), /writing ~3 lines/);

  // 2. Partial JSON inside <tool_call> for write_file (even when code inside content contains nested keys)
  const partialFileJsonXml = `<tool_call>{"name":"write_file","arguments":{"path":"src/App.tsx","content":"const cfg = { \\"path\\": \\"nested\\" };\\nexport default cfg;`;
  const partialFileSteps = extractStreamingToolSteps(partialFileJsonXml, undefined, 0, false);
  assert.equal(partialFileSteps.length, 1);
  assert.equal(partialFileSteps[0].name, 'write_file');
  assert.equal(partialFileSteps[0].arguments.path, 'src/App.tsx');
  assert.equal(
    partialFileSteps[0].streamingOutput,
    'const cfg = { "path": "nested" };\nexport default cfg;'
  );

  // 3. Partial Qwen3.5 XML <function=write_artifact> with <parameter=content>
  const partialArtifactXml = `<tool_call>\n<function=write_artifact>\n<parameter=title>Solar Demo</parameter>\n<parameter=type>html</parameter>\n<parameter=content>\n<!DOCTYPE html>\n<html><body>Hi`;
  const liveArtifactXml = extractStreamingToolSteps(partialArtifactXml, undefined, 0, false);
  assert.equal(liveArtifactXml.length, 1);
  assert.equal(liveArtifactXml[0].name, 'write_artifact');
  assert.equal(liveArtifactXml[0].arguments.title, 'Solar Demo');
  assert.equal(liveArtifactXml[0].streamingOutput, '<!DOCTYPE html>\n<html><body>Hi');

  // 4. Inline streaming <foundry_file> and <artifact> tags
  const inlineFileSteps = extractStreamingToolSteps(
    '<foundry_file path="src/main.ts">\nconsole.log(1);\nconsole.log(2);',
    undefined,
    0,
    false
  );
  assert.equal(inlineFileSteps.length, 1);
  assert.equal(inlineFileSteps[0].name, 'write_file');
  assert.equal(inlineFileSteps[0].streamingOutput, 'console.log(1);\nconsole.log(2);');

  const inlinePatchSteps = extractStreamingToolSteps(
    '<foundry_patch path="src/main.ts">\n<<<<<<< SEARCH\nconsole.log(1);\n=======\nconsole.log(42);',
    undefined,
    0,
    false
  );
  assert.equal(inlinePatchSteps.length, 1);
  assert.equal(inlinePatchSteps[0].name, 'patch_file');
  assert.equal(inlinePatchSteps[0].streamingOutput, 'console.log(42);');
});

test('extractStreamingArtifactsFromSteps converts running write_artifact tool steps into Studio streaming artifacts and skips inline tags', () => {
  const steps = extractStreamingToolSteps(
    '',
    [
      {
        function: {
          name: 'write_artifact',
          arguments:
            '{"title":"Audio Synth","type":"react","content":"export default function App() {\\n  return <main>Synth</main>;',
        },
      },
    ],
    0,
    false
  );
  const studioDrafts = extractStreamingArtifactsFromSteps(steps, {});
  assert.equal(studioDrafts.length, 1);
  assert.equal(studioDrafts[0].id, 'audio-synth');
  assert.equal(studioDrafts[0].title, 'Audio Synth');
  assert.equal(studioDrafts[0].type, 'react');
  assert.equal(studioDrafts[0].language, 'tsx');
  assert.equal(studioDrafts[0].isStreaming, true);
  assert.match(studioDrafts[0].content, /return <main>Synth<\/main>;/);

  // Inline <artifact> tag step is already handled by parseAssistantResponse and should be skipped
  const inlineTagSteps = extractStreamingToolSteps(
    '<artifact id="inline-demo" title="Inline Demo" type="html"><h1>Hi',
    undefined,
    0,
    false
  );
  assert.equal(extractStreamingArtifactsFromSteps(inlineTagSteps, {}).length, 0);
});

test('runLiveOllamaAgentLoop persists completed write_artifact/write_file tag steps instead of dropping them on completion', async () => {
  const result = await runLiveOllamaAgentLoop({
    model: 'fake',
    messages: [{ id: 'u1', role: 'user', content: 'Build a file and artifact', createdAt: 1 }],
    settings: { ...BASE_SETTINGS, autoVerifyEnabled: false },
    workspaceFiles: {},
    signal: new AbortController().signal,
    onUpdate: () => {},
    onUpsertFile: () => {},
    execCommand: async () => ({ exitCode: 0, stdout: '', stderr: '' }),
    streamTurn: async () => ({
      text: '<artifact id="viz" title="Viz" type="html"><h1>Hi</h1></artifact>\n<foundry_file path="src/note.txt">hello</foundry_file>',
      thinking: '',
      toolCalls: [],
      stats: {},
    }),
  });

  assert.equal(result.steps.length, 2);
  assert.equal(result.steps[0].name, 'write_artifact');
  assert.equal(result.steps[0].status, 'completed');
  assert.equal(result.steps[1].name, 'write_file');
  assert.equal(result.steps[1].status, 'completed');
});

test('runLiveOllamaAgentLoop stops further Deep Research tool calls and synthesizes with tools:[] when shouldSynthesizeNow triggers', async () => {
  let synthesizeRequested = false;
  let searchExecutions = 0;
  let turnCount = 0;
  const seenToolCounts: number[] = [];
  let sawSynthesisDirective = false;
  let sawMatchedSkippedToolId = false;

  const result = await runLiveOllamaAgentLoop({
    model: 'fake',
    messages: [{ id: 'u-dr', role: 'user', content: 'Research local vector databases', createdAt: 1 }],
    settings: { ...BASE_SETTINGS, webToolsEnabled: true, autoVerifyEnabled: false },
    workspaceFiles: {},
    deepResearchMode: true,
    shouldSynthesizeNow: () => synthesizeRequested,
    signal: new AbortController().signal,
    onUpdate: () => {},
    onUpsertFile: () => {},
    execCommand: async () => ({ exitCode: 0, stdout: '', stderr: '' }),
    webActions: {
      search: async (query) => {
        searchExecutions += 1;
        synthesizeRequested = true;
        return {
          ok: true,
          query,
          results: [
            {
              title: 'Local Vector DB Benchmarks',
              url: 'https://example.org/vector-bench',
              snippet: 'HNSW vs IVF-PQ local latency benchmarks.',
            },
          ],
        };
      },
      fetchUrl: async (url) => ({
        ok: true,
        url,
        finalUrl: url,
        title: 'Benchmarks',
        markdown: 'Full benchmark details.',
        truncated: false,
      }),
    },
    streamTurn: async ({ wireMessages, tools }) => {
      turnCount += 1;
      seenToolCounts.push((tools || []).length);
      if (turnCount === 1) {
        return {
          text: '',
          thinking: 'Searching benchmarks first.',
          toolCalls: [
            {
              id: 'call_search_1',
              function: { name: 'web_search', arguments: { query: 'local vector db benchmarks' } },
            },
          ],
          stats: {},
        };
      }
      if (turnCount === 2) {
        sawSynthesisDirective = wireMessages.some(
          (m) => m.role === 'user' && m.content.includes('Synthesize now')
        );
        return {
          text: '## Early Synthesis\n\nBased on Local Vector DB Benchmarks, HNSW gives low-latency local recall.',
          thinking: '',
          toolCalls: [],
          stats: {},
        };
      }
      throw new Error(`Unexpected extra turn ${turnCount}`);
    },
  });

  assert.equal(searchExecutions, 1);
  assert.equal(turnCount, 2);
  assert.ok(seenToolCounts[0] > 0, 'First turn should expose research tools');
  assert.equal(seenToolCounts[1], 0, 'Forced synthesis turn must pass tools: []');
  assert.equal(sawSynthesisDirective, true);
  assert.equal(result.interruption, undefined);
  assert.match(result.text, /Early Synthesis/);
  assert.ok(result.steps.some((s) => s.name === 'synthesize_now'));

  // Trigger mid-turn BEFORE a batch executes: unexecuted tool_call_id must receive a paired tool response
  let midTurnCount = 0;
  let skippedExecCount = 0;
  const midResult = await runLiveOllamaAgentLoop({
    model: 'fake',
    messages: [{ id: 'u-dr2', role: 'user', content: 'Compare SQLite and DuckDB', createdAt: 1 }],
    settings: { ...BASE_SETTINGS, webToolsEnabled: true, autoVerifyEnabled: false },
    workspaceFiles: {},
    deepResearchMode: true,
    shouldSynthesizeNow: () => midTurnCount >= 1,
    signal: new AbortController().signal,
    onUpdate: () => {},
    onUpsertFile: () => {},
    execCommand: async () => ({ exitCode: 0, stdout: '', stderr: '' }),
    webActions: {
      search: async (query) => {
        skippedExecCount += 1;
        return { ok: true, query, results: [] };
      },
      fetchUrl: async (url) => ({ ok: true, url, finalUrl: url, title: '', markdown: '', truncated: false }),
    },
    streamTurn: async ({ wireMessages, tools }) => {
      midTurnCount += 1;
      if (midTurnCount === 1) {
        return {
          text: '',
          thinking: '',
          toolCalls: [
            {
              id: 'call_skipped_99',
              function: { name: 'web_search', arguments: { query: 'SQLite vs DuckDB' } },
            },
          ],
          stats: {},
        };
      }
      sawMatchedSkippedToolId = wireMessages.some(
        (m) => m.role === 'tool' && m.tool_call_id === 'call_skipped_99'
      );
      assert.equal((tools || []).length, 0);
      return {
        text: 'Synthesized immediately without running skipped search.',
        thinking: '',
        toolCalls: [],
        stats: {},
      };
    },
  });

  assert.equal(skippedExecCount, 0);
  assert.equal(sawMatchedSkippedToolId, true);
  assert.equal(midResult.interruption, undefined);
  assert.match(midResult.text, /Synthesized immediately/);
});






test('get_diagnostics shows the agent the errors it found, and why a check failed', async () => {
  const originalFetch = globalThis.fetch;
  const reply = (body: unknown, status = 200) => {
    globalThis.fetch = (async () => new Response(JSON.stringify(body), { status })) as typeof fetch;
  };
  const ctx = { files: {}, onUpsertFile: () => {} };
  try {
    reply({
      ok: false,
      engines: ['esbuild', 'tsc'],
      durationMs: 5,
      errorCount: 1,
      warningCount: 0,
      diagnostics: [
        { path: 'a.ts', line: 2, column: 3, severity: 'error', code: 'TS2322', message: 'Wrong type.', source: 'tsc' },
      ],
    });
    const found = await executeWorkspaceTool('get_diagnostics', {}, ctx);
    assert.equal(found.status, 'error');
    assert.match(found.output, /a\.ts:2:3 \(tsc TS2322\): Wrong type\./);

    reply({ error: 'Unauthorized' }, 401);
    const failed = await executeWorkspaceTool('get_diagnostics', {}, ctx);
    assert.deepEqual([failed.status, failed.output], ['error', 'Diagnostics check failed: Unauthorized']);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('executeWorkspaceTool runs run_python, attaches generated PNG/SVG charts, and hints SVG fallback if matplotlib is absent', async () => {
  const attached: import('../types/harness').UploadedAttachment[] = [];
  const res = await executeWorkspaceTool(
    'run_python',
    { code: 'print(2 ** 16)', timeout_sec: 10 },
    {
      files: {},
      onUpsertFile: () => {},
      onAttachFile: (att) => attached.push(att),
      execPython: async (code, opts) => {
        assert.equal(code, 'print(2 ** 16)');
        assert.equal(opts?.timeoutSec, 10);
        return {
          ok: true,
          exitCode: 0,
          stdout: '65536\n',
          stderr: '',
          timedOut: false,
          durationMs: 42,
          pythonVersion: '3.11.2',
          files: [
            {
              name: 'chart_1.png',
              mimeType: 'image/png',
              kind: 'image',
              size: 68,
              base64:
                'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
            },
            {
              name: 'trend.svg',
              mimeType: 'image/svg+xml',
              kind: 'text',
              size: 95,
              textContent: '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="50"></svg>',
            },
          ],
        };
      },
    }
  );

  assert.equal(res.status, 'completed');
  assert.match(res.output, /65536/);
  assert.match(res.output, /chart_1\.png/);
  assert.match(res.output, /trend\.svg/);
  assert.equal(attached.length, 2);
  assert.equal(attached[0].kind, 'image');
  assert.ok(attached[0].dataUrl?.startsWith('data:image/png;base64,'));
  assert.equal(attached[1].mimeType, 'image/svg+xml');
  assert.match(attached[1].textContent || '', /<svg/);

  const missingMpl = await executeWorkspaceTool(
    'run_python',
    { code: 'import matplotlib.pyplot as plt' },
    {
      files: {},
      onUpsertFile: () => {},
      execPython: async () => ({
        ok: false,
        exitCode: 1,
        stdout: '',
        stderr: "ModuleNotFoundError: No module named 'matplotlib'",
        timedOut: false,
        durationMs: 18,
        files: [],
      }),
    }
  );
  assert.equal(missingMpl.status, 'error');
  assert.match(missingMpl.output, /chart\.svg/i);
});

test('runLiveOllamaAgentLoop executes run_python automatically even when requireCommandApproval is true and respects pythonToolEnabled', async () => {
  const hiddenTools = filterActiveAgentTools({ pythonToolEnabled: false }).map((t) => t.function.name);
  const shownTools = filterActiveAgentTools({ pythonToolEnabled: true }).map((t) => t.function.name);
  assert.equal(hiddenTools.includes('run_python'), false);
  assert.equal(shownTools.includes('run_python'), true);

  let commandApprovalPrompted = false;
  const attached: import('../types/harness').UploadedAttachment[] = [];
  let turn = 0;

  const result = await runLiveOllamaAgentLoop({
    model: 'fake',
    messages: [{ id: 'u-py', role: 'user', content: 'Plot y = x^2 from 0 to 4', createdAt: 1 }],
    settings: { ...BASE_SETTINGS, requireCommandApproval: true, pythonToolEnabled: true },
    workspaceFiles: {},
    signal: new AbortController().signal,
    onUpdate: () => {},
    onUpsertFile: () => {},
    onAttachFile: (att) => attached.push(att),
    execCommand: async () => ({ exitCode: 0, stdout: '', stderr: '' }),
    requestCommandApproval: async () => {
      commandApprovalPrompted = true;
      return false;
    },
    execPython: async () => ({
      ok: true,
      exitCode: 0,
      stdout: 'Computed 5 points\n',
      stderr: '',
      timedOut: false,
      durationMs: 25,
      files: [
        {
          name: 'parabola.svg',
          mimeType: 'image/svg+xml',
          kind: 'text',
          size: 80,
          textContent: '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="120"></svg>',
        },
      ],
    }),
    streamTurn: async () => {
      turn += 1;
      if (turn === 1) {
        return {
          text: '',
          thinking: '',
          toolCalls: [
            {
              function: {
                name: 'run_python',
                arguments: { code: 'print("Computed 5 points")' },
              },
            },
          ],
          stats: {},
        };
      }
      return { text: 'Here is the parabola chart.', thinking: '', toolCalls: [], stats: {} };
    },
  });

  assert.equal(commandApprovalPrompted, false, 'run_python must run automatically without shell approval');
  assert.equal(result.steps[0]?.name, 'run_python');
  assert.equal(result.steps[0]?.status, 'completed');
  assert.equal(attached.length, 1);
  assert.equal(attached[0].name, 'parabola.svg');
});

test('runLiveOllamaAgentLoop auto-stages uploaded CSV attachments into run_python cwd', async () => {
  let receivedFiles: Record<string, string> | undefined;
  let turn = 0;

  const result = await runLiveOllamaAgentLoop({
    model: 'fake',
    messages: [
      {
        id: 'u-csv',
        role: 'user',
        content: 'Summarize expenses.csv',
        createdAt: 1,
        attachments: [
          {
            id: 'att-csv',
            name: 'expenses.csv',
            size: 32,
            mimeType: 'text/csv',
            kind: 'text',
            textContent: 'category,amount\nFood,45\nRent,1200\n',
          },
        ],
      },
    ],
    settings: { ...BASE_SETTINGS, pythonToolEnabled: true },
    workspaceFiles: {},
    workspaceToolsEnabled: false,
    signal: new AbortController().signal,
    onUpdate: () => {},
    onUpsertFile: () => {},
    execCommand: async () => ({ exitCode: 0, stdout: '', stderr: '' }),
    execPython: async (_code, opts) => {
      receivedFiles = opts?.files;
      return {
        ok: true,
        exitCode: 0,
        stdout: 'Total: 1245\n',
        stderr: '',
        timedOut: false,
        durationMs: 18,
        stagedFiles: Object.keys(opts?.files || {}),
        files: [],
      };
    },
    streamTurn: async () => {
      turn += 1;
      if (turn === 1) {
        return {
          text: '',
          thinking: '',
          toolCalls: [
            {
              function: {
                name: 'run_python',
                arguments: { code: 'print(open("expenses.csv").read())' },
              },
            },
          ],
          stats: {},
        };
      }
      return { text: 'Total spending is $1,245.', thinking: '', toolCalls: [], stats: {} };
    },
  });

  assert.ok(receivedFiles, 'Expected staged files map passed to execPython');
  assert.equal(receivedFiles['expenses.csv'], 'category,amount\nFood,45\nRent,1200\n');
  assert.match(result.steps[0]?.output || '', /Staged input files: expenses\.csv/);
});

test('write_artifact infers markdown instead of defaulting to react/tsx and fixes stale react/tsx artifact updates', async () => {
  const mdContent =
    '# Essays on Apples\n\n## Introduction\n\nApples are one of the most beloved fruits in human history, with a documented history dating back to ancient Kazakhstan.\n\n- Crisp texture\n- Rich heritage';

  // 1) Creating with omitted type resolves directly to markdown/markdown with zero TSX diagnostics
  const artifactVersions: Record<string, import('../types/harness').ArtifactVersion[]> = {};
  const created = await executeWorkspaceTool(
    'write_artifact',
    {
      id: 'essays-on-apples-md',
      title: 'Essays on Apples',
      content: mdContent,
    },
    {
      files: {},
      artifactVersions,
      onUpsertFile: () => {},
      now: () => new Date(2026, 11, 24, 10, 0, 0),
    }
  );
  assert.equal(created.status, 'completed');
  assert.match(created.output, /type: markdown, language: markdown, v1/);
  assert.doesNotMatch(created.output, /Immediate Diagnostics|Syntax error/i);
  assert.equal(artifactVersions['essays-on-apples-md']?.[0]?.artifact.type, 'markdown');

  // 2) Updating a previously mis-typed react/tsx artifact with omitted type + Markdown content switches cleanly to markdown
  const staleVersions: Record<string, import('../types/harness').ArtifactVersion[]> = {
    'essays-on-apples-md': [
      {
        version: 1,
        timestamp: 1,
        messageId: 'm1',
        label: 'Created via write_artifact',
        source: 'model',
        artifact: {
          id: 'essays-on-apples-md',
          title: 'Essays on Apples',
          type: 'react',
          language: 'tsx',
          content: mdContent,
          isStreaming: false,
        },
      },
    ],
  };
  const updatedOmitted = await executeWorkspaceTool(
    'write_artifact',
    {
      id: 'essays-on-apples-md',
      title: 'Essays on Apples',
      content: mdContent,
    },
    {
      files: {},
      artifactVersions: staleVersions,
      onUpsertFile: () => {},
    }
  );
  assert.equal(updatedOmitted.status, 'completed');
  assert.match(updatedOmitted.output, /Updated artifact "Essays on Apples" \(id: essays-on-apples-md, type: markdown, language: markdown, v2/);
  assert.doesNotMatch(updatedOmitted.output, /Immediate Diagnostics|Syntax error/i);

  // 3) Updating a stale react/tsx artifact with explicit language='markdown' (no type) also switches cleanly
  const langOnly = resolveWriteArtifactSpec(
    {
      id: 'essays-on-apples-md',
      title: 'Essays on Apples',
      language: 'markdown',
      content: 'Short note',
    },
    {
      'essays-on-apples-md': staleVersions['essays-on-apples-md'].slice(0, 1),
    },
    false
  );
  assert.equal(langOnly?.artifact.type, 'markdown');
  assert.equal(langOnly?.artifact.language, 'markdown');

  // 4) Updating a stale react/tsx artifact with explicit type='markdown' switches cleanly
  const explicitMd = resolveWriteArtifactSpec(
    {
      id: 'essays-on-apples-md',
      title: 'Essays on Apples',
      type: 'markdown',
      content: 'Short note',
    },
    {
      'essays-on-apples-md': staleVersions['essays-on-apples-md'].slice(0, 1),
    },
    false
  );
  assert.equal(explicitMd?.artifact.type, 'markdown');
  assert.equal(explicitMd?.artifact.language, 'markdown');

  // 5) Real React/TSX component keeps react/tsx even when updating an existing react artifact or when id ends with -md
  const reactComponent =
    'import React from "react";\nexport default function AppleCard() {\n  return <div className="p-4">Apple</div>;\n}';
  const reactSpec = resolveWriteArtifactSpec(
    {
      id: 'apple-card-md',
      title: 'Apple Card',
      content: reactComponent,
    },
    {
      'apple-card-md': [
        {
          version: 1,
          timestamp: 1,
          messageId: 'm1',
          label: 'Created',
          source: 'model',
          artifact: {
            id: 'apple-card-md',
            title: 'Apple Card',
            type: 'react',
            language: 'tsx',
            content: reactComponent,
            isStreaming: false,
          },
        },
      ],
    },
    false
  );
  assert.equal(reactSpec?.artifact.type, 'react');
  assert.equal(reactSpec?.artifact.language, 'tsx');

  // 6) Markdown containing an unclosed fenced TSX block while streaming still infers markdown
  const streamingMdWithFence =
    '# Component Guide\n\n## Example\n\nHere is how you render an apple card.\n\n```tsx\nimport React from "react";\nexport default function Demo() { return <div/>; ';
  const streamingSpec = resolveWriteArtifactSpec(
    {
      title: 'Component Guide',
      content: streamingMdWithFence,
    },
    {},
    true
  );
  assert.equal(streamingSpec?.artifact.type, 'markdown');
  assert.equal(streamingSpec?.artifact.language, 'markdown');

  // 7) Inline <artifact> tag with omitted type/language infers markdown too
  const parsed = parseAssistantResponse(
    `<artifact id="essays-on-apples-md" title="Essays on Apples">\n${mdContent}\n</artifact>`,
    { isFinal: true }
  );
  assert.equal(parsed.artifacts[0]?.type, 'markdown');
  assert.equal(parsed.artifacts[0]?.language, 'markdown');
});

test('inferArtifactTypeFromContent distinguishes markdown from code, mermaid, and config formats', () => {
  assert.deepEqual(
    inferArtifactTypeFromContent('# Title\n\n## Section\n\nApples are crisp and sweet.'),
    { type: 'markdown', language: 'markdown' }
  );
  assert.deepEqual(
    inferArtifactTypeFromContent('| Fruit | Color |\n| --- | --- |\n| Apple | Red |'),
    { type: 'markdown', language: 'markdown' }
  );
  assert.deepEqual(
    inferArtifactTypeFromContent('---\ntitle: Notes\n---\n\nQuick summary.'),
    { type: 'markdown', language: 'markdown' }
  );
  assert.deepEqual(
    inferArtifactTypeFromContent('flowchart TD\n  A[Start] --> B[End]'),
    { type: 'mermaid', language: 'mermaid' }
  );
  assert.deepEqual(
    inferArtifactTypeFromContent('# Prime sieve\ndef sieve(n):\n    return [x for x in range(2, n)]'),
    { type: 'code', language: 'python' }
  );
  assert.equal(
    inferArtifactTypeFromContent('#include <stdio.h>\nint main() { return 0; }'),
    null
  );
  assert.equal(
    inferArtifactTypeFromContent('# Config\nname: foundry\nport: 8080\nhost: 127.0.0.1'),
    null
  );
  assert.equal(
    inferArtifactTypeFromContent('# hello\nprint("hi")'),
    null
  );
  assert.deepEqual(
    inferArtifactTypeFromContent('# Essays on Apples', { isStreaming: true }),
    { type: 'markdown', language: 'markdown' }
  );
});


