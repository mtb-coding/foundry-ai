import fs from 'fs';
import path from 'path';

export type DeleteWorkspaceResult = {
  status: number;
  body: { ok: boolean; error?: string };
};

export type SafeWritePathResult =
  | { ok: true; target: string; resolvedRoot: string }
  | { ok: false; status: number; error: string };

export function isUnsafeRelativePath(relPath: string): boolean {
  const raw = relPath.trim();
  if (!raw) return true;
  if (path.isAbsolute(raw)) return true;
  if (raw.startsWith('/') || raw.startsWith('\\')) return true;
  if (/^[a-zA-Z]:[\\/]/.test(raw)) return true;
  if (raw.includes('\0')) return true;
  return raw.replace(/\\/g, '/').split('/').some((part) => part === '..');
}

function isStrictlyInside(root: string, candidate: string): boolean {
  return candidate.startsWith(root + path.sep);
}

/**
 * Resolves a workspace-relative write path while guaranteeing that neither
 * the target nor any existing parent directory is a symlink escaping rootDir.
 */
export function resolveSafeWritePath(directory: string, relPath: string): SafeWritePathResult {
  const dir = directory.trim();
  const rel = relPath.trim();
  if (!dir || !rel) {
    return { ok: false, status: 400, error: 'directory and path are required.' };
  }
  if (isUnsafeRelativePath(rel)) {
    return { ok: false, status: 403, error: 'Path escapes bound workspace directory.' };
  }

  let resolvedRoot: string;
  try {
    resolvedRoot = fs.realpathSync(path.resolve(dir));
    if (!fs.statSync(resolvedRoot).isDirectory()) {
      return { ok: false, status: 404, error: 'Directory not found.' };
    }
  } catch {
    return { ok: false, status: 404, error: 'Directory not found.' };
  }

  const cleanRel = rel.replace(/\\/g, '/').replace(/^\/+/, '');
  const segments = cleanRel.split('/').filter((s) => s && s !== '.');
  if (segments.length === 0) {
    return { ok: false, status: 403, error: 'Cannot write to the workspace root.' };
  }

  const joined = path.resolve(resolvedRoot, cleanRel);
  if (joined === resolvedRoot || !isStrictlyInside(resolvedRoot, joined)) {
    return { ok: false, status: 403, error: 'Path escapes bound workspace directory.' };
  }

  // Walk every segment from root to target and verify existing entries/symlinks stay inside resolvedRoot
  let current = resolvedRoot;
  for (let i = 0; i < segments.length; i++) {
    current = path.join(current, segments[i]);
    let lst: fs.Stats;
    try {
      lst = fs.lstatSync(current);
    } catch {
      // Non-existent intermediate directory or new file — remaining path is safely inside resolvedRoot
      break;
    }

    if (lst.isSymbolicLink()) {
      try {
        const real = fs.realpathSync(current);
        if (real === resolvedRoot || !isStrictlyInside(resolvedRoot, real)) {
          return { ok: false, status: 403, error: 'Path escapes bound workspace directory.' };
        }
        // Refuse writing over a symlink directly at the leaf to avoid symlink redirection races
        if (i === segments.length - 1) {
          return { ok: false, status: 403, error: 'Cannot overwrite symbolic links.' };
        }
      } catch {
        return { ok: false, status: 403, error: 'Path escapes bound workspace directory.' };
      }
    } else if (i === segments.length - 1 && lst.isDirectory()) {
      return { ok: false, status: 400, error: 'Target path is a directory.' };
    }
  }

  return { ok: true, target: joined, resolvedRoot };
}

export function deleteWorkspaceFile(directory: string, relPath: string): DeleteWorkspaceResult {
  const dir = directory.trim();
  const rel = relPath.trim();
  if (!dir || !rel) {
    return { status: 400, body: { ok: false, error: 'directory and path are required.' } };
  }
  if (isUnsafeRelativePath(rel)) {
    return { status: 403, body: { ok: false, error: 'Path escapes bound workspace directory.' } };
  }

  let resolvedRoot: string;
  try {
    resolvedRoot = fs.realpathSync(path.resolve(dir));
  } catch {
    return { status: 404, body: { ok: false, error: 'Directory not found.' } };
  }

  const cleanRel = rel.replace(/\\/g, '/').replace(/^\/+/, '');
  const joined = path.resolve(resolvedRoot, cleanRel);

  if (joined === resolvedRoot) {
    return { status: 403, body: { ok: false, error: 'Cannot delete the workspace root.' } };
  }
  if (!isStrictlyInside(resolvedRoot, joined)) {
    return { status: 403, body: { ok: false, error: 'Path escapes bound workspace directory.' } };
  }

  let lst: fs.Stats;
  try {
    lst = fs.lstatSync(joined);
  } catch {
    return { status: 404, body: { ok: false, error: 'File not found.' } };
  }

  if (lst.isDirectory()) {
    return { status: 400, body: { ok: false, error: 'Cannot delete directories.' } };
  }

  try {
    const realTarget = fs.realpathSync(joined);
    if (realTarget === resolvedRoot) {
      return { status: 403, body: { ok: false, error: 'Cannot delete the workspace root.' } };
    }
    if (!isStrictlyInside(resolvedRoot, realTarget)) {
      return { status: 403, body: { ok: false, error: 'Path escapes bound workspace directory.' } };
    }
    if (fs.statSync(realTarget).isDirectory()) {
      return { status: 400, body: { ok: false, error: 'Cannot delete directories.' } };
    }
  } catch {
    if (lst.isSymbolicLink()) {
      const link = fs.readlinkSync(joined);
      const resolvedLink = path.resolve(path.dirname(joined), link);
      if (resolvedLink === resolvedRoot || !isStrictlyInside(resolvedRoot, resolvedLink)) {
        return { status: 403, body: { ok: false, error: 'Path escapes bound workspace directory.' } };
      }
    } else {
      return { status: 404, body: { ok: false, error: 'File not found.' } };
    }
  }

  try {
    fs.unlinkSync(joined);
    return { status: 200, body: { ok: true } };
  } catch (err) {
    return {
      status: 500,
      body: { ok: false, error: err instanceof Error ? err.message : 'Delete failed' },
    };
  }
}
