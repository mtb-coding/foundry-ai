import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { deleteWorkspaceFile, isUnsafeRelativePath, resolveSafeWritePath } from './workspacePaths';

function makeWorkspace(): { root: string; cleanup: () => void } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'foundry-del-'));
  return {
    root,
    cleanup: () => fs.rmSync(root, { recursive: true, force: true }),
  };
}

test('isUnsafeRelativePath rejects traversal and absolute paths', () => {
  assert.equal(isUnsafeRelativePath('src/app.ts'), false);
  assert.equal(isUnsafeRelativePath('../secret.txt'), true);
  assert.equal(isUnsafeRelativePath('src/../secret.txt'), true);
  assert.equal(isUnsafeRelativePath('/etc/passwd'), true);
  assert.equal(isUnsafeRelativePath('C:\\Windows\\system.ini'), true);
  assert.equal(isUnsafeRelativePath(''), true);
});

test('deleteWorkspaceFile removes a file inside the workspace', () => {
  const { root, cleanup } = makeWorkspace();
  try {
    const target = path.join(root, 'notes.txt');
    fs.writeFileSync(target, 'hello');
    const result = deleteWorkspaceFile(root, 'notes.txt');
    assert.equal(result.status, 200);
    assert.equal(result.body.ok, true);
    assert.equal(fs.existsSync(target), false);
  } finally {
    cleanup();
  }
});

test('deleteWorkspaceFile rejects path traversal', () => {
  const { root, cleanup } = makeWorkspace();
  try {
    const outside = path.join(path.dirname(root), 'outside.txt');
    fs.writeFileSync(outside, 'keep-me');
    const result = deleteWorkspaceFile(root, '../outside.txt');
    assert.equal(result.status, 403);
    assert.equal(result.body.ok, false);
    assert.equal(fs.readFileSync(outside, 'utf-8'), 'keep-me');
    fs.unlinkSync(outside);
  } finally {
    cleanup();
  }
});

test('deleteWorkspaceFile rejects absolute paths', () => {
  const { root, cleanup } = makeWorkspace();
  try {
    const outside = path.join(path.dirname(root), 'absolute-target.txt');
    fs.writeFileSync(outside, 'keep-me');
    const result = deleteWorkspaceFile(root, outside);
    assert.equal(result.status, 403);
    assert.equal(result.body.ok, false);
    assert.equal(fs.existsSync(outside), true);
    fs.unlinkSync(outside);
  } finally {
    cleanup();
  }
});

test('deleteWorkspaceFile rejects the workspace root', () => {
  const { root, cleanup } = makeWorkspace();
  try {
    const result = deleteWorkspaceFile(root, '.');
    assert.equal(result.status, 403);
    assert.match(result.body.error || '', /workspace root|escapes/i);
    assert.equal(fs.existsSync(root), true);
  } finally {
    cleanup();
  }
});

test('deleteWorkspaceFile returns 404 for a missing file', () => {
  const { root, cleanup } = makeWorkspace();
  try {
    const result = deleteWorkspaceFile(root, 'missing.txt');
    assert.equal(result.status, 404);
    assert.equal(result.body.ok, false);
    assert.match(result.body.error || '', /not found/i);
  } finally {
    cleanup();
  }
});

test('deleteWorkspaceFile rejects a symlink that escapes the workspace', () => {
  const { root, cleanup } = makeWorkspace();
  try {
    const outside = path.join(path.dirname(root), 'linked-secret.txt');
    fs.writeFileSync(outside, 'secret');
    fs.symlinkSync(outside, path.join(root, 'escape.txt'));
    const result = deleteWorkspaceFile(root, 'escape.txt');
    assert.equal(result.status, 403);
    assert.equal(fs.existsSync(outside), true);
    assert.equal(fs.lstatSync(path.join(root, 'escape.txt')).isSymbolicLink(), true);
    fs.unlinkSync(outside);
  } finally {
    cleanup();
  }
});

test('deleteWorkspaceFile refuses to delete directories', () => {
  const { root, cleanup } = makeWorkspace();
  try {
    fs.mkdirSync(path.join(root, 'subdir'));
    const result = deleteWorkspaceFile(root, 'subdir');
    assert.equal(result.status, 400);
    assert.equal(fs.existsSync(path.join(root, 'subdir')), true);
  } finally {
    cleanup();
  }
});

test('resolveSafeWritePath allows contained writes and blocks symlink escapes', () => {
  const { root, cleanup } = makeWorkspace();
  const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'foundry-outside-'));
  try {
    const okRes = resolveSafeWritePath(root, 'src/nested/app.ts');
    assert.equal(okRes.ok, true);

    const traversal = resolveSafeWritePath(root, '../escape.txt');
    assert.equal(traversal.ok, false);
    if (!traversal.ok) assert.equal(traversal.status, 403);

    // Symlinked directory pointing outside workspace
    fs.symlinkSync(outsideDir, path.join(root, 'linked-dir'));
    const dirEscape = resolveSafeWritePath(root, 'linked-dir/pwn.txt');
    assert.equal(dirEscape.ok, false);
    if (!dirEscape.ok) assert.equal(dirEscape.status, 403);

    // Symlinked leaf file pointing outside workspace
    const outsideFile = path.join(outsideDir, 'target.txt');
    fs.writeFileSync(outsideFile, 'safe');
    fs.symlinkSync(outsideFile, path.join(root, 'linked-file.txt'));
    const fileEscape = resolveSafeWritePath(root, 'linked-file.txt');
    assert.equal(fileEscape.ok, false);
    if (!fileEscape.ok) assert.equal(fileEscape.status, 403);
  } finally {
    cleanup();
    fs.rmSync(outsideDir, { recursive: true, force: true });
  }
});

