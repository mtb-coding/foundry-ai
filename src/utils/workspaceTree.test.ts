import test from 'node:test';
import assert from 'node:assert/strict';
import { buildFileTree, computeLineDiff, formatBytes, normalizeFilePath } from './workspaceTree';
import type { WorkspaceFile } from '../types/harness';

test('normalizeFilePath strips leading slashes and normalizes separators', () => {
  assert.equal(normalizeFilePath('/src\\components//App.tsx'), 'src/components/App.tsx');
});

test('buildFileTree creates sorted folder hierarchy with folders before files', () => {
  const files: Record<string, WorkspaceFile> = {
    'README.md': { path: 'README.md', content: '# Hi', language: 'markdown', updatedAt: 1, createdBy: 'user' },
    'src/App.tsx': { path: 'src/App.tsx', content: '', language: 'tsx', updatedAt: 1, createdBy: 'model' },
    'src/utils/calc.ts': { path: 'src/utils/calc.ts', content: '', language: 'typescript', updatedAt: 1, createdBy: 'model' },
  };

  const tree = buildFileTree(files);
  assert.equal(tree.length, 2);
  assert.equal(tree[0].name, 'src');
  assert.equal(tree[0].kind, 'folder');
  assert.equal(tree[1].name, 'README.md');
  assert.equal(tree[1].kind, 'file');
  assert.equal(tree[0].children?.[0].name, 'utils');
  assert.equal(tree[0].children?.[1].name, 'App.tsx');
});

test('computeLineDiff accurately marks added and removed lines', () => {
  const oldText = 'const a = 1;\nconst b = 2;\nconst c = 3;';
  const newText = 'const a = 1;\nconst b = 20;\nconst c = 3;\nconst d = 4;';
  const diff = computeLineDiff(oldText, newText);

  const removes = diff.filter((d) => d.type === 'remove');
  const adds = diff.filter((d) => d.type === 'add');
  assert.equal(removes.length, 1);
  assert.equal(removes[0].text, 'const b = 2;');
  assert.equal(adds.length, 2);
  assert.equal(adds[0].text, 'const b = 20;');
  assert.equal(adds[1].text, 'const d = 4;');
});

test('formatBytes formats bytes cleanly', () => {
  assert.equal(formatBytes(512), '512 B');
  assert.equal(formatBytes(2048), '2.0 KB');
});
