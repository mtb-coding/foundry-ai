import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { buildSafeSubprocessEnv } from './localSecurity';
import { isSensitiveWorkspaceFile, isUnsafeRelativePath } from './workspacePaths';

const IGNORED_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  '.next',
  '__pycache__',
  '.venv',
  'venv',
  '.playwright-cli',
]);

export const BINARY_EXTS = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.pdf', '.zip', '.tar', '.gz',
  '.exe', '.dll', '.so', '.dylib', '.bin', '.woff', '.woff2', '.ttf', '.mp3', '.mp4',
]);

export interface WorkspaceScanLimits {
  maxFiles: number;
  maxTotalBytes: number;
  maxFileBytes: number;
}

export const WORKSPACE_SCAN_LIMITS: WorkspaceScanLimits = {
  maxFiles: 2_000,
  maxTotalBytes: 16 * 1024 * 1024,
  maxFileBytes: 512 * 1024,
};

const MAX_SINGLE_READ_BYTES = 2 * 1024 * 1024;
const IO_BATCH = 64;

export interface WorkspaceSyncResult {
  /** Text of every file that is new or whose stamp differs from the caller's. */
  changed: Record<string, string>;
  /** Current stamp of every loaded file, to pass back as `known` next time. */
  stamps: Record<string, string>;
  /** Known paths that no longer exist. */
  removed: string[];
  /** Files left out because of a size or count limit. */
  omitted: number;
}

export type WorkspaceTextResult =
  | { status: 'ok'; content: string }
  | { status: 'missing' }
  | { status: 'protected'; error: string }
  | { status: 'unreadable'; error: string };

function isCandidate(rel: string): boolean {
  const parts = rel.split('/');
  if (parts.slice(0, -1).some((part) => IGNORED_DIRS.has(part))) return false;
  if (BINARY_EXTS.has(path.extname(rel).toLowerCase())) return false;
  return !isSensitiveWorkspaceFile(rel);
}

function walk(root: string, start = ''): string[] {
  const out: string[] = [];
  const pending = [start];
  while (pending.length > 0) {
    const dir = pending.pop() as string;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(path.join(root, dir), { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const rel = dir ? `${dir}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (!IGNORED_DIRS.has(entry.name)) pending.push(rel);
      } else if (entry.isFile()) {
        out.push(rel);
      }
    }
  }
  return out;
}

function listGitFiles(root: string): Promise<string[] | null> {
  return new Promise((resolve) => {
    execFile(
      'git',
      // A repository's own config can make fsmonitor run a program, so turn it off.
      ['-c', 'core.fsmonitor=false', 'ls-files', '-z', '--cached', '--others', '--exclude-standard'],
      {
        cwd: root,
        encoding: 'utf-8',
        maxBuffer: 64 * 1024 * 1024,
        timeout: 15_000,
        windowsHide: true,
        env: { ...buildSafeSubprocessEnv(process.env), GIT_OPTIONAL_LOCKS: '0' },
      },
      (err, stdout) => resolve(err ? null : stdout.split('\0').filter(Boolean))
    );
  });
}

/**
 * Lists loadable text files, shallow paths first so that a limit cuts deep files.
 * Follows .gitignore when the folder is in a Git repository.
 */
export async function listWorkspaceFiles(root: string): Promise<string[]> {
  const listed = await listGitFiles(root);
  // An empty list can mean that a parent repository ignores this whole folder.
  let files = listed && listed.length > 0 ? listed : walk(root);
  if (listed && listed.length > 0) {
    // Submodules and nested repositories are listed as a single directory entry.
    files = files.flatMap((rel) => {
      const clean = rel.replace(/\/+$/, '');
      if (clean.split('/').some((part) => IGNORED_DIRS.has(part))) return [];
      try {
        return fs.lstatSync(path.join(root, clean)).isDirectory() ? walk(root, clean) : [clean];
      } catch {
        return [];
      }
    });
  }
  const depth = (rel: string) => rel.split('/').length;
  return Array.from(new Set(files))
    .filter(isCandidate)
    .sort((a, b) => depth(a) - depth(b) || (a < b ? -1 : a > b ? 1 : 0));
}

/** Resolves a path inside `root`, or returns null when it leaves the folder. */
function resolveInside(root: string, rel: string): string | null {
  if (isUnsafeRelativePath(rel)) return null;
  const full = path.resolve(root, rel);
  try {
    const parent = fs.realpathSync(path.dirname(full));
    return parent === root || parent.startsWith(root + path.sep) ? full : null;
  } catch {
    return full.startsWith(root + path.sep) ? full : null;
  }
}

function isProbablyBinary(buf: Buffer): boolean {
  return buf.subarray(0, 8192).includes(0);
}

async function forEachInBatches<T>(items: T[], run: (item: T) => Promise<void>): Promise<void> {
  for (let i = 0; i < items.length; i += IO_BATCH) {
    await Promise.all(items.slice(i, i + IO_BATCH).map(run));
  }
}

/**
 * Compares the folder with the caller's stamps and returns only what differs.
 * `root` must already be a real path that the caller is allowed to read.
 */
export async function syncWorkspace(
  root: string,
  known: Record<string, string> = {},
  limits: WorkspaceScanLimits = WORKSPACE_SCAN_LIMITS
): Promise<WorkspaceSyncResult> {
  const changed: Record<string, string> = {};
  const stamps: Record<string, string> = {};
  const removed: string[] = [];
  let omitted = 0;

  // Files the caller already holds keep their place, so a limit never drops them.
  const knownPaths = Object.keys(known).filter((rel) => !isSensitiveWorkspaceFile(rel));
  const knownSet = new Set(knownPaths);
  const candidates = [
    ...knownPaths,
    ...(await listWorkspaceFiles(root)).filter((rel) => !knownSet.has(rel)),
  ];

  const stats = new Map<string, fs.Stats>();
  await forEachInBatches(candidates, async (rel) => {
    const full = resolveInside(root, rel);
    if (!full) return;
    try {
      const stat = await fs.promises.lstat(full);
      if (stat.isFile()) stats.set(rel, stat);
    } catch (err) {
      if (knownSet.has(rel) && (err as NodeJS.ErrnoException).code === 'ENOENT') removed.push(rel);
    }
  });

  let fileCount = 0;
  let totalBytes = 0;
  const toRead: string[] = [];
  for (const rel of candidates) {
    const stat = stats.get(rel);
    if (!stat) continue;
    const isKnown = knownSet.has(rel);
    if (
      stat.size > limits.maxFileBytes ||
      (!isKnown && (fileCount >= limits.maxFiles || totalBytes + stat.size > limits.maxTotalBytes))
    ) {
      omitted += 1;
      continue;
    }
    fileCount += 1;
    totalBytes += stat.size;
    stamps[rel] = `${stat.mtimeMs}:${stat.size}`;
    if (known[rel] !== stamps[rel]) toRead.push(rel);
  }

  await forEachInBatches(toRead, async (rel) => {
    try {
      const buf = await fs.promises.readFile(path.join(root, rel));
      if (isProbablyBinary(buf)) delete stamps[rel];
      else changed[rel] = buf.toString('utf-8');
    } catch {
      delete stamps[rel];
    }
  });

  return { changed, stamps, removed, omitted };
}

/** Reads one text file, including files that a scan leaves out because of its limits. */
export function readWorkspaceText(root: string, rel: string): WorkspaceTextResult {
  const full = resolveInside(root, rel);
  if (!full) return { status: 'unreadable', error: 'Path escapes the linked folder.' };
  try {
    const stat = fs.lstatSync(full);
    if (stat.isSymbolicLink()) return { status: 'unreadable', error: 'It is a symbolic link.' };
    if (!stat.isFile()) return { status: 'unreadable', error: 'It is not a file.' };
    if (isSensitiveWorkspaceFile(rel)) {
      return { status: 'protected', error: 'It may hold secrets, so Foundry does not read it.' };
    }
    if (stat.size > MAX_SINGLE_READ_BYTES) {
      return {
        status: 'unreadable',
        error: `It is too large to open (${(stat.size / 1024 / 1024).toFixed(1)} MB, the limit is 2 MB).`,
      };
    }
    const buf = fs.readFileSync(full);
    if (isProbablyBinary(buf)) return { status: 'unreadable', error: 'It is a binary file.' };
    return { status: 'ok', content: buf.toString('utf-8') };
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return { status: 'missing' };
    return { status: 'unreadable', error: err instanceof Error ? err.message : 'Read failed.' };
  }
}
