import test from 'node:test';
import assert from 'node:assert/strict';
import { executeWorkspaceTool, parseXmlToolCalls } from './agentRunner';
import type { WorkspaceFile } from '../types/harness';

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

