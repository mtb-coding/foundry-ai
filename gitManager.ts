import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildSafeSubprocessEnv } from './localSecurity';

export interface GitFileStatus {
  path: string;
  indexStatus: string;
  workTreeStatus: string;
  staged: boolean;
  unstaged: boolean;
  untracked: boolean;
  origPath?: string;
}

export interface GitCommitInfo {
  hash: string;
  shortHash: string;
  subject: string;
  author: string;
  relativeDate: string;
}

export interface GitRepoStatus {
  isRepo: boolean;
  repoRoot: string;
  branch: string;
  upstream?: string;
  ahead: number;
  behind: number;
  files: GitFileStatus[];
  branches: string[];
  recentCommits: GitCommitInfo[];
  clean: boolean;
}

export interface SubAgentWorktreeInfo {
  worktreePath: string;
  branchName: string;
  repoRoot: string;
  label: string;
}

const WORKTREE_BASE_DIR = path.join(os.tmpdir(), 'foundry-git-worktrees');

/**
 * Validates a git branch name against safe characters and blocks flag injection
 * or ref traversal sequences.
 */
export function isValidGitBranchName(name: string): boolean {
  const clean = (name || '').trim();
  if (!clean || clean.length > 80) return false;
  if (clean.startsWith('-') || clean.startsWith('/') || clean.endsWith('/')) return false;
  if (clean.includes('..') || clean.includes('@{') || clean.includes('//') || clean.endsWith('.lock')) {
    return false;
  }
  return /^[A-Za-z0-9._/-]+$/.test(clean);
}

/**
 * Confines a relative path strictly inside `repoRoot` and blocks flag-like paths.
 */
export function sanitizeGitRelativePath(repoRoot: string, rawPath: string): string | null {
  const trimmed = (rawPath || '').trim().replace(/\\/g, '/').replace(/^\/+/, '');
  if (!trimmed || trimmed.includes('\0')) return null;
  const resolvedRoot = path.resolve(repoRoot);
  const resolvedTarget = path.resolve(resolvedRoot, trimmed);
  if (
    resolvedTarget !== resolvedRoot &&
    !resolvedTarget.startsWith(resolvedRoot + path.sep)
  ) {
    return null;
  }
  return path.relative(resolvedRoot, resolvedTarget).replace(/\\/g, '/');
}

function runGit(cwd: string, args: string[], timeoutMs = 15_000): {
  ok: boolean;
  stdout: string;
  stderr: string;
} {
  try {
    const stdout = execFileSync('git', args, {
      cwd,
      encoding: 'utf-8',
      timeout: timeoutMs,
      maxBuffer: 4 * 1024 * 1024,
      env: {
        ...buildSafeSubprocessEnv(process.env),
        GIT_TERMINAL_PROMPT: '0',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { ok: true, stdout: stdout || '', stderr: '' };
  } catch (err: any) {
    return {
      ok: false,
      stdout: typeof err?.stdout === 'string' ? err.stdout : '',
      stderr: typeof err?.stderr === 'string' ? err.stderr : err?.message || 'git command failed',
    };
  }
}

/**
 * Parses `git status --porcelain=v1 -b` output into structured branch, ahead/behind,
 * and file status entries.
 */
export function parseGitPorcelainStatus(porcelain: string): {
  branch: string;
  upstream?: string;
  ahead: number;
  behind: number;
  files: GitFileStatus[];
} {
  const lines = porcelain.split(/\r?\n/).filter((l) => l.length > 0);
  let branch = 'HEAD';
  let upstream: string | undefined;
  let ahead = 0;
  let behind = 0;
  const files: GitFileStatus[] = [];

  for (const line of lines) {
    if (line.startsWith('## ')) {
      const header = line.slice(3).trim();
      const bracketMatch = header.match(/\[(.+?)\]$/);
      const branchPart = bracketMatch ? header.slice(0, bracketMatch.index).trim() : header;
      if (branchPart.startsWith('No commits yet on ')) {
        branch = branchPart.slice('No commits yet on '.length).trim();
      } else if (branchPart.includes('...')) {
        const [localB, remoteB] = branchPart.split('...');
        branch = localB.trim();
        upstream = remoteB.trim();
      } else {
        branch = branchPart.replace(/\s*\(no branch.*\)$/, '').trim() || 'HEAD';
      }
      if (bracketMatch) {
        const meta = bracketMatch[1];
        const aMatch = meta.match(/ahead (\d+)/);
        const bMatch = meta.match(/behind (\d+)/);
        if (aMatch) ahead = Number(aMatch[1]);
        if (bMatch) behind = Number(bMatch[1]);
      }
      continue;
    }

    if (line.length < 4) continue;
    const x = line[0];
    const y = line[1];
    const rawPath = line.slice(3);
    let filePath = rawPath;
    let origPath: string | undefined;
    if (rawPath.includes(' -> ')) {
      const [from, to] = rawPath.split(' -> ');
      origPath = from.replace(/^"|"$/g, '');
      filePath = to.replace(/^"|"$/g, '');
    } else {
      filePath = rawPath.replace(/^"|"$/g, '');
    }

    const untracked = x === '?' && y === '?';
    const staged = !untracked && x !== ' ' && x !== '?';
    const unstaged = !untracked && y !== ' ' && y !== '?';

    files.push({
      path: filePath,
      indexStatus: x,
      workTreeStatus: y,
      staged,
      unstaged,
      untracked,
      ...(origPath ? { origPath } : {}),
    });
  }

  return { branch, upstream, ahead, behind, files };
}

export function resolveGitRepoRoot(cwd: string): string | null {
  const res = runGit(cwd, ['rev-parse', '--show-toplevel']);
  if (!res.ok) return null;
  const root = res.stdout.trim();
  return root && fs.existsSync(root) ? path.resolve(root) : null;
}

export function getGitStatus(cwd: string): GitRepoStatus {
  const repoRoot = resolveGitRepoRoot(cwd);
  if (!repoRoot) {
    return {
      isRepo: false,
      repoRoot: path.resolve(cwd),
      branch: '',
      ahead: 0,
      behind: 0,
      files: [],
      branches: [],
      recentCommits: [],
      clean: true,
    };
  }

  const statusRes = runGit(repoRoot, ['status', '--porcelain=v1', '-b', '-uall']);
  const parsed = parseGitPorcelainStatus(statusRes.ok ? statusRes.stdout : '');

  const branchRes = runGit(repoRoot, ['branch', '--format=%(refname:short)']);
  const branches = branchRes.ok
    ? branchRes.stdout
        .split(/\r?\n/)
        .map((b) => b.trim())
        .filter(Boolean)
    : [];

  const logRes = runGit(repoRoot, [
    'log',
    '-n',
    '8',
    '--pretty=format:%H%x1f%h%x1f%s%x1f%an%x1f%cr',
  ]);
  const recentCommits: GitCommitInfo[] = logRes.ok
    ? logRes.stdout
        .split(/\r?\n/)
        .filter(Boolean)
        .map((row) => {
          const [hash, shortHash, subject, author, relativeDate] = row.split('\x1f');
          return {
            hash: hash || '',
            shortHash: shortHash || '',
            subject: subject || '',
            author: author || '',
            relativeDate: relativeDate || '',
          };
        })
    : [];

  return {
    isRepo: true,
    repoRoot,
    branch: parsed.branch,
    upstream: parsed.upstream,
    ahead: parsed.ahead,
    behind: parsed.behind,
    files: parsed.files,
    branches,
    recentCommits,
    clean: parsed.files.length === 0,
  };
}

export function getGitDiff(
  cwd: string,
  options?: { filePath?: string; staged?: boolean }
): { ok: boolean; diff: string; error?: string } {
  const repoRoot = resolveGitRepoRoot(cwd);
  if (!repoRoot) return { ok: false, diff: '', error: 'Not a Git repository.' };

  const args = ['diff', '--no-color'];
  if (options?.staged) args.push('--cached');

  if (options?.filePath) {
    const safeRel = sanitizeGitRelativePath(repoRoot, options.filePath);
    if (!safeRel) return { ok: false, diff: '', error: 'Invalid file path.' };
    // Check if untracked file — show its contents as an added diff preview
    if (!options?.staged) {
      const st = runGit(repoRoot, ['status', '--porcelain=v1', '--', safeRel]);
      if (st.ok && st.stdout.startsWith('?? ')) {
        const abs = path.resolve(repoRoot, safeRel);
        try {
          const realRoot = fs.realpathSync(repoRoot);
          const lstat = fs.lstatSync(abs);
          if (lstat.isSymbolicLink()) {
            const realTarget = fs.realpathSync(abs);
            if (!realTarget.startsWith(realRoot + path.sep)) {
              return { ok: false, diff: '', error: 'Symlink points outside repository root.' };
            }
          }
          const realAbs = fs.realpathSync(abs);
          if (realAbs.startsWith(realRoot + path.sep) && fs.statSync(realAbs).isFile()) {
            const content = fs.readFileSync(realAbs, 'utf-8').slice(0, 40_000);
            const addedLines = content
              .split(/\r?\n/)
              .map((l) => `+${l}`)
              .join('\n');
            return {
              ok: true,
              diff: `--- /dev/null\n+++ b/${safeRel}\n@@ -0,0 +1,${content.split(/\r?\n/).length} @@\n${addedLines}`,
            };
          }
        } catch {
          return { ok: false, diff: '', error: 'Unable to read untracked file safely.' };
        }
      }
    }
    args.push('--', safeRel);
  }

  const res = runGit(repoRoot, args);
  if (!res.ok) return { ok: false, diff: '', error: res.stderr.trim() || 'git diff failed' };
  return { ok: true, diff: res.stdout };
}

export function stageGitFiles(
  cwd: string,
  paths?: string[]
): { ok: boolean; error?: string } {
  const repoRoot = resolveGitRepoRoot(cwd);
  if (!repoRoot) return { ok: false, error: 'Not a Git repository.' };

  if (!paths || paths.length === 0) {
    const res = runGit(repoRoot, ['add', '-A']);
    return res.ok ? { ok: true } : { ok: false, error: res.stderr.trim() };
  }

  const safePaths: string[] = [];
  for (const p of paths) {
    const safe = sanitizeGitRelativePath(repoRoot, p);
    if (!safe) return { ok: false, error: `Invalid file path: ${p}` };
    safePaths.push(safe);
  }

  const res = runGit(repoRoot, ['add', '--', ...safePaths]);
  return res.ok ? { ok: true } : { ok: false, error: res.stderr.trim() };
}

export function unstageGitFiles(
  cwd: string,
  paths?: string[]
): { ok: boolean; error?: string } {
  const repoRoot = resolveGitRepoRoot(cwd);
  if (!repoRoot) return { ok: false, error: 'Not a Git repository.' };

  // Check if HEAD exists (initial commit repo uses rm --cached)
  const hasHead = runGit(repoRoot, ['rev-parse', '--verify', 'HEAD']).ok;

  if (!paths || paths.length === 0) {
    const res = hasHead
      ? runGit(repoRoot, ['reset', 'HEAD'])
      : runGit(repoRoot, ['rm', '-r', '--cached', '.']);
    return res.ok ? { ok: true } : { ok: false, error: res.stderr.trim() };
  }

  const safePaths: string[] = [];
  for (const p of paths) {
    const safe = sanitizeGitRelativePath(repoRoot, p);
    if (!safe) return { ok: false, error: `Invalid file path: ${p}` };
    safePaths.push(safe);
  }

  const res = hasHead
    ? runGit(repoRoot, ['reset', 'HEAD', '--', ...safePaths])
    : runGit(repoRoot, ['rm', '--cached', '--', ...safePaths]);
  return res.ok ? { ok: true } : { ok: false, error: res.stderr.trim() };
}

export function discardGitFile(
  cwd: string,
  filePath: string
): { ok: boolean; error?: string } {
  const repoRoot = resolveGitRepoRoot(cwd);
  if (!repoRoot) return { ok: false, error: 'Not a Git repository.' };

  const safe = sanitizeGitRelativePath(repoRoot, filePath);
  if (!safe) return { ok: false, error: 'Invalid file path.' };

  const st = runGit(repoRoot, ['status', '--porcelain=v1', '--', safe]);
  if (st.ok && st.stdout.startsWith('?? ')) {
    const abs = path.resolve(repoRoot, safe);
    try {
      const realRoot = fs.realpathSync(repoRoot);
      const realParent = fs.realpathSync(path.dirname(abs));
      if (realParent !== realRoot && !realParent.startsWith(realRoot + path.sep)) {
        return { ok: false, error: 'Refusing to discard path outside repository root.' };
      }
      const lstat = fs.lstatSync(abs);
      if (lstat.isSymbolicLink()) {
        fs.unlinkSync(abs);
      } else {
        fs.rmSync(abs, { recursive: true, force: true });
      }
      return { ok: true };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : 'Unable to discard untracked path.',
      };
    }
  }

  const res = runGit(repoRoot, ['checkout', '--', safe]);
  return res.ok ? { ok: true } : { ok: false, error: res.stderr.trim() };
}

export function commitGitChanges(
  cwd: string,
  message: string
): { ok: boolean; commitHash?: string; output?: string; error?: string } {
  const repoRoot = resolveGitRepoRoot(cwd);
  if (!repoRoot) return { ok: false, error: 'Not a Git repository.' };

  const cleanMsg = (message || '').trim();
  if (!cleanMsg) return { ok: false, error: 'Commit message cannot be empty.' };
  if (cleanMsg.length > 4000) return { ok: false, error: 'Commit message is too long.' };

  // Ensure git user.name / user.email fallback in clean sandbox repos without modifying global config
  const hasName = runGit(repoRoot, ['config', '--get', 'user.name']).ok;
  const hasEmail = runGit(repoRoot, ['config', '--get', 'user.email']).ok;
  const args: string[] = [];
  if (!hasName) args.push('-c', 'user.name=Foundry');
  if (!hasEmail) args.push('-c', 'user.email=foundry@local');
  args.push('commit', '-m', cleanMsg);

  const res = runGit(repoRoot, args);
  if (!res.ok) {
    return { ok: false, error: (res.stderr || res.stdout).trim() || 'git commit failed' };
  }
  const head = runGit(repoRoot, ['rev-parse', '--short', 'HEAD']);
  return {
    ok: true,
    commitHash: head.ok ? head.stdout.trim() : undefined,
    output: res.stdout.trim(),
  };
}

export function switchGitBranch(
  cwd: string,
  branch: string,
  create = false
): { ok: boolean; error?: string } {
  const repoRoot = resolveGitRepoRoot(cwd);
  if (!repoRoot) return { ok: false, error: 'Not a Git repository.' };

  const cleanBranch = (branch || '').trim();
  if (!isValidGitBranchName(cleanBranch)) {
    return { ok: false, error: `Invalid branch name: "${branch}".` };
  }

  const args = create ? ['checkout', '-b', cleanBranch] : ['checkout', cleanBranch];
  const res = runGit(repoRoot, args);
  return res.ok ? { ok: true } : { ok: false, error: res.stderr.trim() || 'git checkout failed' };
}

/**
 * Creates an isolated temporary `git worktree` for a parallel sub-agent so edits
 * and test runs happen in a clean isolated checkout without touching the main working tree.
 */
export function createSubAgentWorktree(
  cwd: string,
  label = 'worker'
): { ok: boolean; worktree?: SubAgentWorktreeInfo; error?: string } {
  const repoRoot = resolveGitRepoRoot(cwd);
  if (!repoRoot) return { ok: false, error: 'Not a Git repository.' };

  const hasHead = runGit(repoRoot, ['rev-parse', '--verify', 'HEAD']).ok;
  if (!hasHead) {
    return { ok: false, error: 'Repository has no commits yet; commit at least once to use worktrees.' };
  }

  fs.mkdirSync(WORKTREE_BASE_DIR, { recursive: true });
  const slug = label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 20) || 'agent';
  const suffix = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  const branchName = `foundry-wt/${slug}-${suffix}`;
  const worktreePath = path.join(WORKTREE_BASE_DIR, `${slug}-${suffix}`);

  const res = runGit(repoRoot, ['worktree', 'add', '-b', branchName, worktreePath, 'HEAD']);
  if (!res.ok) {
    return { ok: false, error: res.stderr.trim() || 'Failed to create git worktree.' };
  }

  return {
    ok: true,
    worktree: {
      worktreePath,
      branchName,
      repoRoot,
      label,
    },
  };
}

/**
 * Removes a temporary sub-agent worktree and deletes its ephemeral branch, strictly
 * verifying the path lives inside `WORKTREE_BASE_DIR`.
 */
export function removeSubAgentWorktree(
  repoRoot: string,
  worktreePath: string,
  branchName?: string
): { ok: boolean; diffSummary: string; error?: string } {
  const resolvedBase = path.resolve(WORKTREE_BASE_DIR);
  const resolvedTarget = path.resolve(worktreePath);
  if (!resolvedTarget.startsWith(resolvedBase + path.sep)) {
    return { ok: false, diffSummary: '', error: 'Refusing to remove worktree outside Foundry temp directory.' };
  }

  let diffSummary = '';
  if (fs.existsSync(resolvedTarget)) {
    const stat = runGit(resolvedTarget, ['status', '--porcelain=v1']);
    if (stat.ok) diffSummary = stat.stdout.trim();
  }

  const rmRes = runGit(repoRoot, ['worktree', 'remove', '--force', resolvedTarget]);
  if (!rmRes.ok && fs.existsSync(resolvedTarget)) {
    fs.rmSync(resolvedTarget, { recursive: true, force: true });
    runGit(repoRoot, ['worktree', 'prune']);
  }

  if (branchName && branchName.startsWith('foundry-wt/') && isValidGitBranchName(branchName)) {
    runGit(repoRoot, ['branch', '-D', branchName]);
  }

  return { ok: true, diffSummary };
}
