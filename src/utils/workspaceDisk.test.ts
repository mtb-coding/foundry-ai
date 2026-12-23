import test from 'node:test';
import assert from 'node:assert/strict';
import type { WorkspaceFile } from '../types/harness';
import { executeWorkspaceTool, type ToolExecutionContext } from './agentRunner';
import {
  applyDiskChanges,
  toDiskFile,
  withoutPaths,
  type DiskChanges,
  type WorkspaceDiskAccess,
} from './workspaceDisk';

/** A linked folder held in memory. `memory` is Foundry's copy, which may be stale. */
function setup(onDisk: Record<string, string>, memory: Record<string, string> = onDisk) {
  const folder = new Map(Object.entries(onDisk));
  const files: Record<string, WorkspaceFile> = Object.fromEntries(
    Object.entries(memory).map(([p, content]) => [p, toDiskFile(p, content)])
  );
  let writeError = '';
  let omitted = 0;
  const external: Array<[string, string | null]> = [];
  const disk: WorkspaceDiskAccess = {
    read: async (p) =>
      p === '.env'
        ? { status: 'protected', error: 'It may hold secrets.' }
        : folder.has(p)
        ? { status: 'ok', content: folder.get(p) as string }
        : { status: 'missing' },
    sync: async (): Promise<DiskChanges> => ({
      changed: Object.fromEntries(folder),
      removed: Object.keys(files).filter((p) => !folder.has(p)),
    }),
    onExternalChange: (p, content) => external.push([p, content]),
    omittedCount: () => omitted,
  };
  const ctx: ToolExecutionContext = {
    files,
    diskRoot: '/repo',
    disk,
    onUpsertFile: async (p, content) => {
      if (writeError) return { ok: false, error: writeError };
      folder.set(p, content);
      return { ok: true };
    },
    onDeleteFile: async (p) => {
      folder.delete(p);
      return { ok: true };
    },
  };
  return {
    ctx, files, folder, external,
    failWrites: (error: string) => (writeError = error),
    setOmitted: (n: number) => (omitted = n),
    run: (name: string, args: Record<string, unknown>) => executeWorkspaceTool(name, args, ctx),
  };
}

test('read_file returns the current disk content, including files that were not loaded', async () => {
  const t = setup({ 'a.ts': 'edited in VS Code', 'deep/unloaded.ts': 'hello' }, { 'a.ts': 'stale' });
  assert.match((await t.run('read_file', { path: 'a.ts' })).output, /edited in VS Code/);
  assert.match((await t.run('read_file', { path: 'deep/unloaded.ts' })).output, /hello/);
  assert.deepEqual(t.external, [['a.ts', 'edited in VS Code'], ['deep/unloaded.ts', 'hello']]);
});

test('read_file reports files deleted outside Foundry and never returns protected files', async () => {
  const t = setup({}, { 'gone.ts': 'x' });
  assert.match((await t.run('read_file', { path: 'gone.ts' })).output, /deleted outside Foundry/);
  assert.equal(t.files['gone.ts'], undefined);
  assert.match((await t.run('read_file', { path: '.env' })).output, /may hold secrets/);
});

test('write_file refuses to overwrite an edit the model has not seen, then succeeds', async () => {
  const t = setup({ 'a.ts': 'user edit' }, { 'a.ts': 'old' });
  const first = await t.run('write_file', { path: 'a.ts', content: 'model version' });
  assert.equal(first.status, 'error');
  assert.match(first.output, /changed on disk/);
  assert.equal(t.folder.get('a.ts'), 'user edit');

  assert.equal((await t.run('write_file', { path: 'a.ts', content: 'model version' })).status, 'completed');
  assert.equal(t.folder.get('a.ts'), 'model version');
});

test('write_file refuses to replace unloaded and protected files but creates new ones', async () => {
  const t = setup({ 'big.ts': 'existing' }, {});
  assert.match((await t.run('write_file', { path: 'big.ts', content: 'x' })).output, /wasn't loaded/);
  assert.equal((await t.run('write_file', { path: '.env', content: 'x' })).status, 'error');
  assert.equal((await t.run('write_file', { path: 'new.ts', content: 'x' })).status, 'completed');
  assert.equal(t.folder.get('big.ts'), 'existing');
});

test('patch_file keeps edits made on disk, even while waiting for approval', async () => {
  const t = setup({ 'a.ts': 'one\ntwo\nthree' }, { 'a.ts': 'one\ntwo' });
  t.ctx.requestPatchApproval = async () => {
    t.folder.set('a.ts', 'one\ntwo\nthree\nfour');
    return true;
  };
  const res = await t.run('patch_file', { path: 'a.ts', search: 'one', replace: 'ONE' });
  assert.equal(res.status, 'completed');
  assert.equal(t.folder.get('a.ts'), 'ONE\ntwo\nthree\nfour');
});

test('delete_file refuses when the file changed on disk', async () => {
  const t = setup({ 'a.ts': 'user edit' }, { 'a.ts': 'old' });
  assert.equal((await t.run('delete_file', { path: 'a.ts' })).status, 'error');
  assert.equal(t.folder.has('a.ts'), true);
  assert.equal((await t.run('delete_file', { path: 'a.ts' })).status, 'completed');
  assert.equal(t.folder.has('a.ts'), false);
});

test('a failed save is reported to the model as an error', async () => {
  const t = setup({ 'a.ts': 'x' });
  t.failWrites('EACCES: permission denied');
  const res = await t.run('write_file', { path: 'a.ts', content: 'y' });
  assert.equal(res.status, 'error');
  assert.match(res.output, /Could not save a\.ts.*EACCES/);
});

test('run_command loads the files it changed and lists them', async () => {
  const t = setup({ 'a.ts': 'x', 'old.ts': 'x', 'same.ts': 'x' });
  t.ctx.execCommand = async () => {
    t.folder.set('a.ts', 'formatted');
    t.folder.set('gen/out.ts', 'generated');
    t.folder.delete('old.ts');
    return { exitCode: 0, stdout: 'done', stderr: '' };
  };
  const res = await t.run('run_command', { command: 'npm run format' });
  assert.match(res.output, /updated a\.ts\nupdated gen\/out\.ts\ndeleted old\.ts/);
  assert.doesNotMatch(res.output, /same\.ts/);
  assert.equal(t.files['a.ts'].content, 'formatted');
  assert.equal(t.files['old.ts'], undefined);
});

test('list_files says how many files are not loaded', async () => {
  const t = setup({ 'a.ts': 'x' });
  assert.doesNotMatch((await t.run('list_files', {})).output, /not loaded/);
  t.setOmitted(37);
  assert.match((await t.run('list_files', {})).output, /37 more files .* not loaded/);
});

test('the revert baseline follows outside edits except to files the agent already wrote', () => {
  const before = {
    'a.ts': toDiskFile('a.ts', 'old a'),
    'b.ts': toDiskFile('b.ts', 'old b'),
    'c.ts': toDiskFile('c.ts', 'old c'),
  };
  const changes = { changed: { 'a.ts': 'user edit', 'b.ts': 'agent output' }, removed: ['c.ts'] };
  applyDiskChanges(before, withoutPaths(changes, new Set(['b.ts', 'c.ts'])));
  assert.equal(before['a.ts'].content, 'user edit');
  assert.equal(before['b.ts'].content, 'old b');
  assert.equal(before['c.ts'].content, 'old c');
});
