import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { listWorkspaceFiles, readWorkspaceText, syncWorkspace } from './workspaceScan';

function withFolder<T>(
  files: Record<string, string | Buffer>,
  run: (root: string, write: (rel: string, content: string | Buffer) => void) => Promise<T>
): Promise<T> {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'foundry-scan-test-')));
  const write = (rel: string, content: string | Buffer) => {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), content);
  };
  for (const [rel, content] of Object.entries(files)) write(rel, content);
  return run(root, write).finally(() => fs.rmSync(root, { recursive: true, force: true }));
}

test('a scan loads more than 400 files and reports what it leaves out', async () => {
  const many = Object.fromEntries(
    Array.from({ length: 900 }, (_, i) => [`src/deep/dir/file${i}.ts`, `export const n = ${i};`])
  );
  await withFolder({ ...many, 'README.md': '# hi', 'zz.ts': 'z' }, async (root) => {
    const all = await syncWorkspace(root);
    assert.equal(Object.keys(all.changed).length, 902);
    assert.equal(all.omitted, 0);

    const capped = await syncWorkspace(root, {}, { maxFiles: 10, maxTotalBytes: 1e9, maxFileBytes: 1e6 });
    assert.equal(Object.keys(capped.changed).length, 10);
    assert.equal(capped.omitted, 892);
    // Shallow files win over a deep directory that sorts first.
    assert.ok(capped.changed['README.md'] && capped.changed['zz.ts']);
  });
});

test('a scan stops at the total size limit and skips oversized and binary files', async () => {
  await withFolder(
    { 'a.ts': 'x'.repeat(100), 'b.ts': 'x'.repeat(100), 'big.log': 'x'.repeat(500), 'data.db': Buffer.from([1, 0, 2]) },
    async (root) => {
      const res = await syncWorkspace(root, {}, { maxFiles: 100, maxTotalBytes: 150, maxFileBytes: 400 });
      assert.deepEqual(Object.keys(res.changed), ['a.ts']);
      assert.deepEqual(Object.keys(res.stamps), ['a.ts']);
      assert.equal(res.omitted, 2);
    }
  );
});

test('a scan follows .gitignore, and works in a folder that a parent repository ignores', async () => {
  await withFolder(
    {
      '.gitignore': 'generated/\n/ignored-project/\n',
      'src/a.ts': 'a',
      'generated/huge.ts': 'g',
      '.env': 'SECRET=1',
      'node_modules/x/index.js': 'x',
      'ignored-project/main.ts': 'm',
    },
    async (root) => {
      execFileSync('git', ['init', '-q'], { cwd: root });
      assert.deepEqual(await listWorkspaceFiles(root), ['.gitignore', 'src/a.ts']);
      assert.deepEqual(await listWorkspaceFiles(path.join(root, 'ignored-project')), ['main.ts']);
      // A nested repository is listed by Git as one directory.
      execFileSync('git', ['init', '-q'], { cwd: path.join(root, 'src') });
      assert.deepEqual(await listWorkspaceFiles(root), ['.gitignore', 'src/a.ts']);
    }
  );
});

test('a sync returns only what changed since the last stamps', async () => {
  await withFolder({ 'a.ts': '1', 'b.ts': '1', 'c.ts': '1' }, async (root, write) => {
    const first = await syncWorkspace(root);
    assert.deepEqual((await syncWorkspace(root, first.stamps)).changed, {});

    write('a.ts', 'edited');
    write('new.ts', 'n');
    fs.rmSync(path.join(root, 'b.ts'));
    const next = await syncWorkspace(root, first.stamps);
    assert.deepEqual(next.changed, { 'a.ts': 'edited', 'new.ts': 'n' });
    assert.deepEqual(next.removed, ['b.ts']);
    assert.deepEqual(Object.keys(next.stamps).sort(), ['a.ts', 'c.ts', 'new.ts']);
  });
});

test('known paths outside the folder are never read', async () => {
  await withFolder({ 'inside/a.ts': 'a', 'secret.txt': 'secret' }, async (root) => {
    const inside = path.join(root, 'inside');
    const res = await syncWorkspace(inside, { '../secret.txt': '' });
    assert.deepEqual(res.changed, { 'a.ts': 'a' });
    assert.deepEqual(res.removed, []);
    assert.equal(readWorkspaceText(inside, '../secret.txt').status, 'unreadable');
  });
});

test('readWorkspaceText separates missing, protected, binary and readable files', async () => {
  await withFolder({ 'a.ts': 'a', '.env': 'K=1', 'b.dat': Buffer.from([0, 1]) }, async (root) => {
    assert.deepEqual(readWorkspaceText(root, 'a.ts'), { status: 'ok', content: 'a' });
    assert.equal(readWorkspaceText(root, 'nope/x.ts').status, 'missing');
    assert.equal(readWorkspaceText(root, '.env').status, 'protected');
    assert.equal(readWorkspaceText(root, 'b.dat').status, 'unreadable');
  });
});
