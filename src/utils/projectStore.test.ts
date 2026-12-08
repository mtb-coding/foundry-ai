import test from 'node:test';
import assert from 'node:assert/strict';
import type { WorkspaceFile } from '../types/harness';
import {
  PROJECTS_STORAGE_KEY,
  buildProjectContextBlock,
  createProject,
  deleteProject,
  loadProjects,
  mergeProjectAndSessionFiles,
  saveProjects,
  upsertProject,
} from './projectStore';

function makeFile(path: string, content: string): WorkspaceFile {
  return {
    path,
    content,
    language: 'typescript',
    updatedAt: 1,
    createdBy: 'user',
  };
}

test('createProject, upsertProject, deleteProject, and storage persistence work cleanly', () => {
  const backing = new Map<string, string>();
  const mockStorage = {
    getItem: (k: string) => backing.get(k) ?? null,
    setItem: (k: string, v: string) => {
      backing.set(k, v);
    },
  };

  const p1 = createProject({
    id: 'proj-1',
    name: '  Foundry Core  ',
    description: 'Core architecture work',
    instructions: 'Always prefer TypeScript strict mode.',
    color: 'emerald',
    now: 1000,
  });
  assert.equal(p1.name, 'Foundry Core');
  assert.equal(p1.color, 'emerald');

  let list = upsertProject([], p1);
  assert.equal(list.length, 1);

  const p1Updated = { ...p1, name: 'Foundry Core v2' };
  list = upsertProject(list, p1Updated);
  assert.equal(list.length, 1);
  assert.equal(list[0].name, 'Foundry Core v2');

  saveProjects(list, mockStorage);
  assert.ok(backing.has(PROJECTS_STORAGE_KEY));

  const reloaded = loadProjects(mockStorage);
  assert.equal(reloaded.length, 1);
  assert.equal(reloaded[0].id, 'proj-1');
  assert.equal(reloaded[0].instructions, 'Always prefer TypeScript strict mode.');

  list = deleteProject(list, 'proj-1');
  assert.equal(list.length, 0);
});

test('buildProjectContextBlock formats description, instructions, and shared file list', () => {
  assert.equal(buildProjectContextBlock(undefined), '');

  const emptyProj = createProject({ id: 'p-empty', name: 'Empty' });
  assert.equal(buildProjectContextBlock(emptyProj), '');

  const proj = createProject({
    id: 'p-full',
    name: 'Design System',
    description: 'UI tokens and components',
    instructions: 'Use Tailwind v4 tokens only.',
    files: {
      'tokens.json': makeFile('tokens.json', '{"color":"blue"}'),
      'README.md': makeFile('README.md', '# Design System'),
    },
  });

  const block = buildProjectContextBlock(proj);
  assert.match(block, /\[ACTIVE PROJECT: Design System\]/);
  assert.match(block, /Project Summary: UI tokens and components/);
  assert.match(block, /Use Tailwind v4 tokens only\./);
  assert.match(block, /tokens\.json/);
  assert.match(block, /README\.md/);
});

test('mergeProjectAndSessionFiles gives session files precedence over project baseline files', () => {
  const proj = createProject({
    id: 'p-files',
    name: 'API',
    files: {
      'spec.md': makeFile('spec.md', 'project baseline'),
      'shared.ts': makeFile('shared.ts', 'export const a = 1;'),
    },
  });
  const sessionFiles: Record<string, WorkspaceFile> = {
    'spec.md': makeFile('spec.md', 'session override'),
    'local.ts': makeFile('local.ts', 'export const b = 2;'),
  };

  const merged = mergeProjectAndSessionFiles(proj, sessionFiles);
  assert.equal(merged['spec.md'].content, 'session override');
  assert.equal(merged['shared.ts'].content, 'export const a = 1;');
  assert.equal(merged['local.ts'].content, 'export const b = 2;');
});
