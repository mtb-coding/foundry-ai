import type { WorkspaceFile } from '../types/harness';
import { inferLanguageFromPath } from './harnessParser';

export interface DiskOpResult {
  ok: boolean;
  error?: string;
}

/** Differences between the linked folder and Foundry's copy. */
export interface DiskChanges {
  changed: Record<string, string>;
  removed: string[];
}

export type DiskTextResult =
  | { status: 'ok'; content: string }
  | { status: 'missing' }
  /** Exists, but its content is withheld because it may hold secrets. */
  | { status: 'protected'; error: string }
  | { status: 'unreadable'; error: string }
  /** Foundry's copy is the only valid one, for example because saving it to disk failed. */
  | { status: 'not_on_disk' };

/** Lets agent tools work with the linked folder's current state instead of a stale copy. */
export interface WorkspaceDiskAccess {
  read: (path: string) => Promise<DiskTextResult>;
  /** Loads everything that changed on disk since the last sync. */
  sync: () => Promise<DiskChanges>;
  /** Tells the app that a tool found a different version on disk. `null` means it is gone. */
  onExternalChange: (path: string, content: string | null) => void;
  omittedCount: () => number;
}

export type DiskRefresh =
  | { state: 'same' | 'changed' | 'loaded' | 'removed' | 'missing' }
  | { state: 'protected' | 'unreadable'; error: string };

export function hasDiskChanges(changes: DiskChanges): boolean {
  return changes.removed.length > 0 || Object.keys(changes.changed).length > 0;
}

export function toDiskFile(path: string, content: string, previous?: WorkspaceFile): WorkspaceFile {
  return {
    path,
    content,
    language: inferLanguageFromPath(path),
    updatedAt: Date.now(),
    createdBy: 'disk',
    ...(previous?.previousContent !== undefined
      ? { previousContent: previous.previousContent }
      : {}),
  };
}

/** Applies disk changes in place and returns only the ones that differed. */
export function applyDiskChanges(
  files: Record<string, WorkspaceFile>,
  changes: DiskChanges
): DiskChanges {
  const applied: DiskChanges = { changed: {}, removed: [] };
  for (const [path, content] of Object.entries(changes.changed)) {
    if (files[path]?.content === content) continue;
    files[path] = toDiskFile(path, content, files[path]);
    applied.changed[path] = content;
  }
  for (const path of changes.removed) {
    if (!files[path]) continue;
    delete files[path];
    applied.removed.push(path);
  }
  return applied;
}

export function withoutPaths(changes: DiskChanges, paths: ReadonlySet<string>): DiskChanges {
  return {
    changed: Object.fromEntries(
      Object.entries(changes.changed).filter(([path]) => !paths.has(path))
    ),
    removed: changes.removed.filter((path) => !paths.has(path)),
  };
}

/** Brings one file in `files` up to date with the disk and reports what was found. */
export async function refreshFromDisk(
  path: string,
  files: Record<string, WorkspaceFile>,
  disk: WorkspaceDiskAccess
): Promise<DiskRefresh> {
  const res = await disk.read(path);
  const existing = files[path];
  switch (res.status) {
    case 'ok':
      if (existing?.content === res.content) return { state: 'same' };
      files[path] = toDiskFile(path, res.content, existing);
      disk.onExternalChange(path, res.content);
      return { state: existing ? 'changed' : 'loaded' };
    case 'missing':
      if (!existing) return { state: 'missing' };
      delete files[path];
      disk.onExternalChange(path, null);
      return { state: 'removed' };
    case 'not_on_disk':
      return { state: existing ? 'same' : 'missing' };
    default:
      return { state: res.status, error: res.error };
  }
}

export function describeDiskChanges(changes: DiskChanges, limit = 20): string {
  const lines = [
    ...Object.keys(changes.changed).map((path) => `updated ${path}`),
    ...changes.removed.map((path) => `deleted ${path}`),
  ];
  if (lines.length === 0) return '';
  const shown = lines.slice(0, limit).join('\n');
  return `Files changed on disk:\n${shown}${
    lines.length > limit ? `\n... and ${lines.length - limit} more` : ''
  }`;
}
