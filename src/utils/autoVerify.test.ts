import test from 'node:test';
import assert from 'node:assert/strict';
import type { ChatMessage, InferenceSettings, WorkspaceFile } from '../types/harness';
import {
  alreadyRanSameVerifyAfterLastEdit,
  buildAutoVerifyFeedbackMessage,
  hasWorkspaceMutationSince,
  resolveAutoVerifyPlan,
  truncateVerifyOutput,
  verifyWorkspaceStatic,
} from './autoVerify';
import { executeWorkspaceTool, runLiveOllamaAgentLoop } from './agentRunner';
import { getDefaultSkills } from './skillStore';

const BASE_SETTINGS: InferenceSettings = {
  endpoint: 'http://127.0.0.1:11434',
  transport: 'proxy',
  demoMode: false,
  agentMode: true,
  maxAgentSteps: 6,
  requirePatchApproval: false,
  requireCommandApproval: false,
  requireDeleteApproval: false,
  autoVerifyEnabled: true,
  autoVerifyCommand: 'npm test',
  autoVerifyMaxRetries: 2,
  temperature: 0.2,
  topP: 0.9,
  topK: 40,
  numCtx: 16384,
  maxTokens: 4096,
  systemPreset: 'standard',
  customSystemPrompt: '',
  autoApplyFiles: true,
  autoOpenArtifact: true,
  embeddingModel: '',
  ragEnabled: false,
  ragTopK: 4,
  autoCompact: false,
  compactThresholdRatio: 0.8,
  memoryEnabled: false,
  webToolsEnabled: false,
  thinkEnabled: false,
  maxThinkingTokens: 0,
};

test('truncateVerifyOutput preserves both head and tail failure details', () => {
  const longText = `HEADER_INFO\n${'x'.repeat(500)}\nFINAL_ASSERTION_FAILED: expected 4 to equal 5`;
  const truncated = truncateVerifyOutput(longText, 120);
  assert.match(truncated, /HEADER_INFO/);
  assert.match(truncated, /truncated/);
  assert.match(truncated, /FINAL_ASSERTION_FAILED/);
});

test('hasWorkspaceMutationSince and alreadyRanSameVerifyAfterLastEdit track edit/verify order', () => {
  const steps = [
    { id: '1', name: 'write_file', arguments: { path: 'a.ts' }, status: 'completed' as const },
    { id: '2', name: 'run_command', arguments: { command: 'npm test' }, status: 'completed' as const },
  ];
  assert.equal(hasWorkspaceMutationSince(steps, 0), true);
  assert.equal(hasWorkspaceMutationSince(steps, 1), false);
  assert.equal(alreadyRanSameVerifyAfterLastEdit(steps, 'npm test'), true);
  assert.equal(alreadyRanSameVerifyAfterLastEdit(steps, 'npm run build'), false);
});

test('executeWorkspaceTool read_skill lists and loads enabled skills', async () => {
  const skills = getDefaultSkills();
  const listRes = await executeWorkspaceTool(
    'read_skill',
    { name: '*' },
    { files: {}, onUpsertFile: () => {}, skills }
  );
  assert.equal(listRes.status, 'completed');
  assert.match(listRes.output, /frontend-craft/);

  const detailRes = await executeWorkspaceTool(
    'read_skill',
    { name: 'test-driven-fix' },
    { files: {}, onUpsertFile: () => {}, skills }
  );
  assert.equal(detailRes.status, 'completed');
  assert.match(detailRes.output, /Test-Driven Bug Fix/);
  assert.match(detailRes.output, /patch_file/);
});

test('runLiveOllamaAgentLoop runs auto-verify after edits, feeds failure back to model, and passes after auto-fix', async () => {
  const messages: ChatMessage[] = [
    { id: 'u1', role: 'user', content: 'Fix add()', createdAt: 1 },
  ];
  const files: Record<string, WorkspaceFile> = {
    'src/math.ts': {
      path: 'src/math.ts',
      content: 'export const add = (a: number, b: number) => a - b;',
      language: 'typescript',
      updatedAt: 1,
      createdBy: 'user',
    },
  };

  let modelTurn = 0;
  let receivedFeedbackPrompt = '';
  const mockStreamTurn = async (params: { wireMessages: Array<{ role: string; content: string }> }) => {
    modelTurn += 1;
    if (modelTurn === 1) {
      // Model introduces a buggy edit first
      return {
        text: 'Updating add()',
        thinking: '',
        toolCalls: [
          {
            function: {
              name: 'patch_file',
              arguments: {
                path: 'src/math.ts',
                search: 'a - b',
                replace: 'a * b',
              },
            },
          },
        ],
        stats: {},
      };
    }
    if (modelTurn === 2) {
      // Model thinks it is done -> triggers auto_verify #1 (which will fail!)
      return {
        text: 'Updated add().',
        thinking: '',
        toolCalls: [],
        stats: {},
      };
    }
    if (modelTurn === 3) {
      // Model receives auto-verify failure message and fixes the bug
      receivedFeedbackPrompt = params.wireMessages[params.wireMessages.length - 1]?.content || '';
      return {
        text: 'Fixing multiplication bug to addition.',
        thinking: '',
        toolCalls: [
          {
            function: {
              name: 'patch_file',
              arguments: {
                path: 'src/math.ts',
                search: 'a * b',
                replace: 'a + b',
              },
            },
          },
        ],
        stats: {},
      };
    }
    // Model finishes -> triggers auto_verify #2 (which passes!)
    return {
      text: 'Fixed add() and verified all tests pass.',
      thinking: '',
      toolCalls: [],
      stats: {},
    };
  };

  let verifyCalls = 0;
  const result = await runLiveOllamaAgentLoop({
    model: 'qwen2.5-coder:32b',
    messages,
    settings: BASE_SETTINGS,
    workspaceFiles: files,
    signal: new AbortController().signal,
    onUpdate: () => {},
    onUpsertFile: (path, content) => {
      files[path] = { ...files[path], content };
    },
    execCommand: async (command, currentFiles) => {
      verifyCalls += 1;
      assert.equal(command, 'npm test');
      const ok = currentFiles['src/math.ts'].content.includes('a + b');
      return ok
        ? { exitCode: 0, stdout: '1/1 tests passed', stderr: '' }
        : { exitCode: 1, stdout: '', stderr: 'AssertionError: expected 5 got 6' };
    },
    streamTurn: mockStreamTurn as never,
  });

  assert.equal(verifyCalls, 2);
  assert.match(receivedFeedbackPrompt, /Auto-Verify Failed/);
  assert.match(receivedFeedbackPrompt, /AssertionError: expected 5 got 6/);
  assert.equal(files['src/math.ts'].content, 'export const add = (a: number, b: number) => a + b;');
  const verifySteps = result.steps.filter((s) => s.name === 'auto_verify');
  assert.equal(verifySteps.length, 2);
  assert.equal(verifySteps[0].status, 'error');
  assert.equal(verifySteps[1].status, 'completed');
  assert.equal(result.interruption, undefined);
});

test('runLiveOllamaAgentLoop skips auto-verify when turn made no workspace edits', async () => {
  const messages: ChatMessage[] = [
    { id: 'u1', role: 'user', content: 'Explain this repo', createdAt: 1 },
  ];
  let verifyCalls = 0;
  const result = await runLiveOllamaAgentLoop({
    model: 'qwen2.5-coder:32b',
    messages,
    settings: BASE_SETTINGS,
    workspaceFiles: {},
    signal: new AbortController().signal,
    onUpdate: () => {},
    onUpsertFile: () => {},
    execCommand: async () => {
      verifyCalls += 1;
      return { exitCode: 0, stdout: 'ok', stderr: '' };
    },
    streamTurn: (async () => ({
      text: 'This repo contains utilities.',
      thinking: '',
      toolCalls: [],
      stats: {},
    })) as never,
  });

  assert.equal(verifyCalls, 0);
  assert.equal(result.steps.length, 0);
  assert.equal(result.text, 'This repo contains utilities.');
});

test('buildAutoVerifyFeedbackMessage includes command, exit code, and attempt counter', () => {
  const msg = buildAutoVerifyFeedbackMessage({
    command: 'npx tsc --noEmit',
    exitCode: 2,
    stdout: '',
    stderr: 'src/app.ts(10,5): error TS2322',
    attempt: 1,
    maxRetries: 2,
  });
  assert.match(msg, /Attempt 1 of 3/);
  assert.match(msg, /npx tsc --noEmit/);
  assert.match(msg, /TS2322/);
});

test('executeWorkspaceTool write_skill and delete_skill let models create, update, read, and delete skills', async () => {
  const { findSkillByTarget, upsertSkillEntry } = await import('./skillStore');
  let store = getDefaultSkills();
  const skillActions = {
    list: () => store,
    write: (input: Parameters<typeof upsertSkillEntry>[1]) => {
      const res = upsertSkillEntry(store, input);
      store = res.skills;
      return { saved: res.saved };
    },
    remove: (target: string) => {
      const found = findSkillByTarget(store, target);
      if (!found) return { deleted: null };
      store = store.filter((s) => s.id !== found.id);
      return { deleted: found };
    },
  };

  const created = await executeWorkspaceTool(
    'write_skill',
    {
      name: 'SQL Optimization',
      slug: 'sql-opt',
      description: 'Optimize SQL queries and indexes.',
      instructions: '# SQL Optimization\nCheck EXPLAIN plans and avoid N+1 queries.',
      always_active: false,
    },
    { files: {}, onUpsertFile: () => {}, skillActions }
  );
  assert.equal(created.status, 'completed');
  assert.match(created.output, /\/sql-opt/);

  const readBack = await executeWorkspaceTool(
    'read_skill',
    { name: 'sql-opt' },
    { files: {}, onUpsertFile: () => {}, skillActions }
  );
  assert.equal(readBack.status, 'completed');
  assert.match(readBack.output, /Check EXPLAIN plans/);

  const deleted = await executeWorkspaceTool(
    'delete_skill',
    { target: 'sql-opt' },
    { files: {}, onUpsertFile: () => {}, skillActions }
  );
  assert.equal(deleted.status, 'completed');
  assert.match(deleted.output, /Deleted skill/);
  assert.equal(findSkillByTarget(store, 'sql-opt'), undefined);
});

test('executeWorkspaceTool write_skill edits existing skills in place with partial updates and no duplicates', async () => {
  const { findSkillByTarget, upsertSkillEntry } = await import('./skillStore');
  let store = getDefaultSkills();
  const initialCount = store.length;
  const skillActions = {
    list: () => store,
    write: (input: Parameters<typeof upsertSkillEntry>[1]) => {
      const res = upsertSkillEntry(store, input);
      store = res.skills;
      return { saved: res.saved, updatedExisting: res.updatedExisting };
    },
    remove: (target: string) => {
      const found = findSkillByTarget(store, target);
      if (!found) return { deleted: null };
      store = store.filter((s) => s.id !== found.id);
      return { deleted: found };
    },
  };

  // Partial update by target slug: only toggle always_active without clobbering instructions
  const originalInstructions = findSkillByTarget(store, 'frontend-craft')!.instructions;
  const editByTarget = await executeWorkspaceTool(
    'write_skill',
    { target: 'frontend-craft', always_active: true },
    { files: {}, onUpsertFile: () => {}, skillActions }
  );
  assert.equal(editByTarget.status, 'completed');
  assert.match(editByTarget.output, /Updated skill/);
  assert.equal(store.length, initialCount);
  const edited = findSkillByTarget(store, 'frontend-craft')!;
  assert.equal(edited.alwaysActive, true);
  assert.equal(edited.instructions, originalInstructions);

  // Edit by exact human name (without slug) should also update in place instead of creating a duplicate
  const editByName = await executeWorkspaceTool(
    'write_skill',
    {
      name: 'Frontend UI Craft',
      instructions: `${originalInstructions}\n5. Enforce 4.5:1 text contrast.`,
    },
    { files: {}, onUpsertFile: () => {}, skillActions }
  );
  assert.equal(editByName.status, 'completed');
  assert.match(editByName.output, /Updated skill/);
  assert.equal(store.length, initialCount);
  assert.match(findSkillByTarget(store, 'frontend-craft')!.instructions, /4\.5:1 text contrast/);
});

test('verifyWorkspaceStatic checks TS/TSX/JSON syntax and relative imports', () => {
  const cleanFiles: Record<string, WorkspaceFile> = {
    'src/types.ts': {
      path: 'src/types.ts',
      content: 'export interface Item { id: string; }',
      language: 'typescript',
      updatedAt: 1,
      createdBy: 'model',
    },
    'src/App.tsx': {
      path: 'src/App.tsx',
      content: "import React from 'react';\nimport type { Item } from './types';\nexport default function App() { const x: Item = { id: '1' }; return <div>{x.id}</div>; }",
      language: 'tsx',
      updatedAt: 1,
      createdBy: 'model',
    },
    'data/config.json': {
      path: 'data/config.json',
      content: '{"ok": true}',
      language: 'json',
      updatedAt: 1,
      createdBy: 'model',
    },
  };
  const ok = verifyWorkspaceStatic(cleanFiles);
  assert.equal(ok.exitCode, 0);
  assert.match(ok.stdout, /Verified 3 files/);

  const brokenFiles: Record<string, WorkspaceFile> = {
    'src/App.tsx': {
      path: 'src/App.tsx',
      content: "import { missing } from './nope';\nexport default function App() { return <div>{missing}</div>; }",
      language: 'tsx',
      updatedAt: 1,
      createdBy: 'model',
    },
    'src/Bad.tsx': {
      path: 'src/Bad.tsx',
      content: 'export default function Bad() { return <div><span></div>; }',
      language: 'tsx',
      updatedAt: 1,
      createdBy: 'model',
    },
  };
  const fail = verifyWorkspaceStatic(brokenFiles);
  assert.equal(fail.exitCode, 1);
  assert.match(fail.stderr, /Unresolved relative import "\.\/nope"/);
  assert.match(fail.stderr, /src\/Bad\.tsx: Syntax error/);
});

test('resolveAutoVerifyPlan auto-detects project scripts or falls back to built-in static verification', () => {
  const withPkgTest: Record<string, WorkspaceFile> = {
    'package.json': {
      path: 'package.json',
      content: JSON.stringify({ scripts: { test: 'vitest run' } }),
      language: 'json',
      updatedAt: 1,
      createdBy: 'user',
    },
  };
  assert.deepEqual(resolveAutoVerifyPlan('auto', withPkgTest), {
    mode: 'command',
    command: 'npm test',
  });

  const withPkgBuildOnly: Record<string, WorkspaceFile> = {
    'package.json': {
      path: 'package.json',
      content: JSON.stringify({ scripts: { test: 'echo "Error: no test specified" && exit 1', build: 'vite build' } }),
      language: 'json',
      updatedAt: 1,
      createdBy: 'user',
    },
  };
  assert.deepEqual(resolveAutoVerifyPlan('auto', withPkgBuildOnly), {
    mode: 'command',
    command: 'npm run build',
  });

  const virtualTsx: Record<string, WorkspaceFile> = {
    'src/App.tsx': {
      path: 'src/App.tsx',
      content: 'export default function App() { return <div />; }',
      language: 'tsx',
      updatedAt: 1,
      createdBy: 'model',
    },
  };
  assert.deepEqual(resolveAutoVerifyPlan('auto', virtualTsx), {
    mode: 'static',
    command: 'static syntax & import check',
  });

  assert.deepEqual(resolveAutoVerifyPlan('npx tsc --noEmit', virtualTsx), {
    mode: 'command',
    command: 'npx tsc --noEmit',
  });
});

test('runLiveOllamaAgentLoop auto-verifies <foundry_file> and React <artifact> after all code is written and loops to fix syntax errors', async () => {
  const messages: ChatMessage[] = [
    { id: 'u1', role: 'user', content: 'Build a counter component', createdAt: 1 },
  ];
  const files: Record<string, WorkspaceFile> = {};
  let turn = 0;
  let capturedFeedback = '';

  const mockStreamTurn = async (params: { wireMessages: Array<{ role: string; content: string }> }) => {
    turn += 1;
    if (turn === 1) {
      // Model emits a broken TSX file in <foundry_file>
      return {
        text: `Created the counter:\n<foundry_file path="src/Counter.tsx">\nexport default function Counter() { return <div><span>unclosed</div>; }\n</foundry_file>`,
        thinking: '',
        toolCalls: [],
        stats: {},
      };
    }
    capturedFeedback = params.wireMessages[params.wireMessages.length - 1]?.content || '';
    return {
      text: `Fixed the JSX tag:\n<foundry_file path="src/Counter.tsx">\nexport default function Counter() { return <div><span>fixed</span></div>; }\n</foundry_file>`,
      thinking: '',
      toolCalls: [],
      stats: {},
    };
  };

  const result = await runLiveOllamaAgentLoop({
    model: 'qwen2.5-coder:32b',
    messages,
    settings: { ...BASE_SETTINGS, autoVerifyEnabled: true, autoVerifyCommand: 'auto' },
    workspaceFiles: files,
    signal: new AbortController().signal,
    onUpdate: () => {},
    onUpsertFile: (path, content) => {
      files[path] = {
        path,
        content,
        language: 'tsx',
        updatedAt: Date.now(),
        createdBy: 'model',
      };
    },
    execCommand: async () => ({ exitCode: 0, stdout: 'ok', stderr: '' }),
    streamTurn: mockStreamTurn as never,
  });

  assert.equal(turn, 2);
  assert.match(capturedFeedback, /Auto-Verify Failed/);
  assert.match(capturedFeedback, /Syntax error/);
  const verifySteps = result.steps.filter((s) => s.name === 'auto_verify');
  assert.equal(verifySteps.length, 2);
  assert.equal(verifySteps[0].status, 'error');
  assert.equal(verifySteps[1].status, 'completed');
  assert.match(result.text, /<span>fixed<\/span>/);
});

