import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  commitGitChanges,
  createSubAgentWorktree,
  discardGitFile,
  getGitDiff,
  getGitStatus,
  isValidGitBranchName,
  parseGitPorcelainStatus,
  removeSubAgentWorktree,
  sanitizeGitRelativePath,
  stageGitFiles,
  switchGitBranch,
  unstageGitFiles,
} from './gitManager';

test('isValidGitBranchName and sanitizeGitRelativePath block flag and traversal injections', () => {
  assert.equal(isValidGitBranchName('feature/login-flow'), true);
  assert.equal(isValidGitBranchName('--upload-pack=evil'), false);
  assert.equal(isValidGitBranchName('a..b'), false);
  assert.equal(isValidGitBranchName('bad branch'), false);

  const root = '/tmp/repo-root';
  assert.equal(sanitizeGitRelativePath(root, 'src/app.ts'), 'src/app.ts');
  assert.equal(sanitizeGitRelativePath(root, '../../etc/passwd'), null);
});

test('parseGitPorcelainStatus extracts branch, ahead/behind, staged, unstaged, and untracked files', () => {
  const sample = [
    '## main...origin/main [ahead 2, behind 1]',
    'M  src/a.ts',
    ' M src/b.ts',
    'MM src/c.ts',
    '?? notes.md',
  ].join('\n');
  const parsed = parseGitPorcelainStatus(sample);
  assert.equal(parsed.branch, 'main');
  assert.equal(parsed.upstream, 'origin/main');
  assert.equal(parsed.ahead, 2);
  assert.equal(parsed.behind, 1);
  assert.equal(parsed.files.length, 4);
  assert.equal(parsed.files[0].staged, true);
  assert.equal(parsed.files[0].unstaged, false);
  assert.equal(parsed.files[1].staged, false);
  assert.equal(parsed.files[1].unstaged, true);
  assert.equal(parsed.files[2].staged, true);
  assert.equal(parsed.files[2].unstaged, true);
  assert.equal(parsed.files[3].untracked, true);
});

test('Git manager performs real stage, commit, diff, branch switch, and isolated sub-agent worktree lifecycle', () => {
  const tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'foundry-git-test-'));
  try {
    execFileSync('git', ['init', '-b', 'main'], { cwd: tmpRepo, stdio: 'ignore' });
    fs.writeFileSync(path.join(tmpRepo, 'README.md'), '# Test Repo\n', 'utf-8');

    const st1 = getGitStatus(tmpRepo);
    assert.equal(st1.isRepo, true);
    assert.equal(st1.files.length, 1);
    assert.equal(st1.files[0].untracked, true);

    assert.equal(stageGitFiles(tmpRepo, ['README.md']).ok, true);
    const unstageRes = unstageGitFiles(tmpRepo, ['README.md']);
    assert.equal(unstageRes.ok, true);
    assert.equal(stageGitFiles(tmpRepo, ['README.md']).ok, true);

    const commitRes = commitGitChanges(tmpRepo, 'Initial commit');
    assert.equal(commitRes.ok, true);
    assert.ok(commitRes.commitHash);

    // Edit file & verify diff
    fs.writeFileSync(path.join(tmpRepo, 'README.md'), '# Test Repo\nUpdated line\n', 'utf-8');
    const diffRes = getGitDiff(tmpRepo, { filePath: 'README.md' });
    assert.equal(diffRes.ok, true);
    assert.match(diffRes.diff, /\+Updated line/);

    // Branch creation
    assert.equal(switchGitBranch(tmpRepo, 'feat/demo', true).ok, true);
    assert.equal(getGitStatus(tmpRepo).branch, 'feat/demo');

    // Isolated sub-agent worktree
    const wtRes = createSubAgentWorktree(tmpRepo, 'refactor');
    assert.equal(wtRes.ok, true);
    assert.ok(wtRes.worktree);
    assert.equal(fs.existsSync(wtRes.worktree!.worktreePath), true);

    // Edit inside isolated worktree without polluting main repo
    fs.writeFileSync(path.join(wtRes.worktree!.worktreePath, 'worker.txt'), 'isolated', 'utf-8');
    assert.equal(fs.existsSync(path.join(tmpRepo, 'worker.txt')), false);

    const cleanup = removeSubAgentWorktree(
      wtRes.worktree!.repoRoot,
      wtRes.worktree!.worktreePath,
      wtRes.worktree!.branchName
    );
    assert.equal(cleanup.ok, true);
    assert.match(cleanup.diffSummary, /worker\.txt/);
    assert.equal(fs.existsSync(wtRes.worktree!.worktreePath), false);
  } finally {
    fs.rmSync(tmpRepo, { recursive: true, force: true });
  }
});

test('getGitDiff blocks untracked symlink outside repo and discardGitFile unlinks symlink without deleting target', () => {
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'foundry-git-symlink-'));
  const repoDir = path.join(tmpBase, 'repo');
  const outsideFile = path.join(tmpBase, 'outside-secret.txt');
  fs.mkdirSync(repoDir);
  fs.writeFileSync(outsideFile, 'TOP_SECRET_VALUE', 'utf-8');
  try {
    execFileSync('git', ['init', '-b', 'main'], { cwd: repoDir, stdio: 'ignore' });
    const linkPath = path.join(repoDir, 'leak.txt');
    fs.symlinkSync(outsideFile, linkPath);

    const diffRes = getGitDiff(repoDir, { filePath: 'leak.txt' });
    assert.equal(diffRes.ok, false);
    assert.doesNotMatch(diffRes.diff, /TOP_SECRET_VALUE/);

    const discardRes = discardGitFile(repoDir, 'leak.txt');
    assert.equal(discardRes.ok, true);
    assert.equal(fs.existsSync(linkPath), false);
    assert.equal(fs.existsSync(outsideFile), true);
    assert.equal(fs.readFileSync(outsideFile, 'utf-8'), 'TOP_SECRET_VALUE');
  } finally {
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
});
