import test from 'node:test';
import assert from 'node:assert/strict';
import type { WorkspaceFile } from '../types/harness';
import {
  buildSideBySideDiff,
  cloneWorkspaceSnapshot,
  diffWorkspaceSnapshots,
  keepChangedFiles,
  planTurnRevert,
  summarizeWorkspaceDiff,
  trimSessionSnapshots,
} from './workspaceCheckpoints';

function makeFile(path: string, content: string): WorkspaceFile {
  return {
    path,
    content,
    language: 'typescript',
    updatedAt: 1000,
    createdBy: 'model',
  };
}

test('cloneWorkspaceSnapshot creates an isolated copy unaffected by later mutations', () => {
  const original: Record<string, WorkspaceFile> = {
    'src/app.ts': makeFile('src/app.ts', 'const a = 1;'),
  };
  const snapshot = cloneWorkspaceSnapshot(original);
  original['src/app.ts'].content = 'const a = 2;';
  original['src/new.ts'] = makeFile('src/new.ts', 'export {};');

  assert.equal(snapshot['src/app.ts'].content, 'const a = 1;');
  assert.equal(snapshot['src/new.ts'], undefined);
});

test('diffWorkspaceSnapshots detects added, modified, and deleted files with line totals', () => {
  const before = {
    'src/keep.ts': makeFile('src/keep.ts', 'line1\nline2'),
    'src/edit.ts': makeFile('src/edit.ts', 'const x = 1;\nconst y = 2;'),
    'src/old.ts': makeFile('src/old.ts', 'deprecated()\nbye()'),
  };
  const after = {
    'src/keep.ts': makeFile('src/keep.ts', 'line1\nline2'),
    'src/edit.ts': makeFile('src/edit.ts', 'const x = 1;\nconst y = 99;\nconst z = 3;'),
    'src/added.ts': makeFile('src/added.ts', 'export const ok = true;'),
  };

  const diff = diffWorkspaceSnapshots(before, after);
  assert.equal(diff.length, 3);
  assert.deepEqual(
    diff.map((d) => [d.path, d.status]),
    [
      ['src/added.ts', 'added'],
      ['src/edit.ts', 'modified'],
      ['src/old.ts', 'deleted'],
    ]
  );

  const summary = summarizeWorkspaceDiff(diff);
  assert.equal(summary.fileCount, 3);
  assert.equal(summary.addedFiles, 1);
  assert.equal(summary.modifiedFiles, 1);
  assert.equal(summary.deletedFiles, 1);
  assert.equal(summary.addedLines, 3);
  assert.equal(summary.removedLines, 3);
});

test('buildSideBySideDiff aligns removals and additions into balanced left/right rows', () => {
  const rows = buildSideBySideDiff('alpha\nbeta\ngamma', 'alpha\nbeta-new\ndelta\ngamma');
  assert.equal(rows[0].leftType, 'same');
  assert.equal(rows[0].rightType, 'same');
  assert.equal(rows[0].leftLineNum, 1);
  assert.equal(rows[0].rightLineNum, 1);

  assert.equal(rows[1].leftType, 'remove');
  assert.equal(rows[1].leftText, 'beta');
  assert.equal(rows[1].rightType, 'add');
  assert.equal(rows[1].rightText, 'beta-new');

  assert.equal(rows[2].leftType, 'empty');
  assert.equal(rows[2].leftLineNum, null);
  assert.equal(rows[2].rightType, 'add');
  assert.equal(rows[2].rightText, 'delta');

  assert.equal(rows[3].leftType, 'same');
  assert.equal(rows[3].leftText, 'gamma');
  assert.equal(rows[3].rightLineNum, 4);
});

test('buildSideBySideDiff treats added files with blank lines as pure additions without phantom left lines', () => {
  const rows = buildSideBySideDiff('', 'line1\n\nline3');
  assert.equal(rows.length, 3);
  assert.ok(rows.every((r) => r.leftType === 'empty' && r.leftLineNum === null));
  assert.ok(rows.every((r) => r.rightType === 'add'));
  assert.deepEqual(
    rows.map((r) => r.rightLineNum),
    [1, 2, 3]
  );
});

const files = (entries: Record<string, string>): Record<string, WorkspaceFile> =>
  Object.fromEntries(Object.entries(entries).map(([p, content]) => [p, makeFile(p, content)]));

test('keepChangedFiles drops files that are the same in both snapshots', () => {
  const { before, after } = keepChangedFiles(
    files({ 'keep.ts': 'same', 'edit.ts': 'old', 'gone.ts': 'bye' }),
    files({ 'keep.ts': 'same', 'edit.ts': 'new', 'added.ts': 'hi' })
  );
  assert.deepEqual(Object.keys(before).sort(), ['edit.ts', 'gone.ts']);
  assert.deepEqual(Object.keys(after).sort(), ['added.ts', 'edit.ts']);
});

test('planTurnRevert undoes only the files the turn changed', () => {
  const plan = planTurnRevert(
    files({ 'edit.ts': 'old', 'gone.ts': 'bye' }),
    files({ 'edit.ts': 'new', 'added.ts': 'hi' }),
    files({ 'edit.ts': 'new', 'added.ts': 'hi', 'README.md': 'unrelated' })
  );
  assert.deepEqual(plan.remove, ['added.ts']);
  assert.deepEqual(Object.keys(plan.restore).sort(), ['edit.ts', 'gone.ts']);
  assert.equal(plan.restore['edit.ts'].content, 'old');
  assert.deepEqual(plan.skipped, []);
});

test('planTurnRevert never removes files of a folder linked after the turn', () => {
  const plan = planTurnRevert(
    {},
    files({ 'src/types/kanban.ts': 'generated' }),
    files({ 'README.md': '# precious', 'src/main.ts': 'export const x = 1;' })
  );
  assert.deepEqual(plan, { restore: {}, remove: [], skipped: [] });
});

test('planTurnRevert skips files that changed again after the turn', () => {
  const plan = planTurnRevert(
    files({ 'a.ts': 'v1' }),
    files({ 'a.ts': 'v2', 'b.ts': 'new' }),
    files({ 'a.ts': 'v3', 'b.ts': 'edited by hand' })
  );
  assert.deepEqual(plan, { restore: {}, remove: [], skipped: ['a.ts', 'b.ts'] });
});

test('trimSessionSnapshots shrinks full snapshots from older versions', () => {
  const session = {
    id: 's',
    title: 's',
    updatedAt: 1,
    model: 'm',
    files: {},
    artifactVersions: {},
    messages: [
      {
        id: 'm1',
        role: 'assistant' as const,
        content: '',
        createdAt: 1,
        workspaceBefore: files({ 'a.ts': '1', 'big.ts': 'same' }),
        workspaceAfter: files({ 'a.ts': '2', 'big.ts': 'same' }),
      },
    ],
  };
  const [trimmed] = trimSessionSnapshots([session]);
  assert.deepEqual(Object.keys(trimmed.messages[0].workspaceBefore || {}), ['a.ts']);
  assert.deepEqual(Object.keys(trimmed.messages[0].workspaceAfter || {}), ['a.ts']);
  assert.equal(trimSessionSnapshots([trimmed])[0], trimmed);
});
test('keepChangedFiles can leave out files the turn did not write', () => {
  const { before, after } = keepChangedFiles(
    files({ 'agent.ts': 'old', 'user.ts': 'old' }),
    files({ 'agent.ts': 'new', 'user.ts': 'edited by the user meanwhile' }),
    new Set(['agent.ts'])
  );
  assert.deepEqual(Object.keys(before), ['agent.ts']);
  assert.deepEqual(Object.keys(after), ['agent.ts']);
});
