import fs from 'fs';
import path from 'path';

export type DeleteWorkspaceResult = {
  status: number;
  body: { ok: boolean; error?: string };
};

export function isUnsafeRelativePath(relPath: string): boolean {
  const raw = relPath.trim();
  if (!raw) return true;
  if (path.isAbsolute(raw)) return true;
  if (raw.startsWith('/') || raw.startsWith('\\')) return true;
  if (/^[a-zA-Z]:[\\/]/.test(raw)) return true;
  if (raw.includes('\0')) return true;
  return raw.replace(/\\/g, '/').split('/').some((part) => part === '..');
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
  if (!joined.startsWith(resolvedRoot + path.sep)) {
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
    if (!realTarget.startsWith(resolvedRoot + path.sep)) {
      return { status: 403, body: { ok: false, error: 'Path escapes bound workspace directory.' } };
    }
    if (fs.statSync(realTarget).isDirectory()) {
      return { status: 400, body: { ok: false, error: 'Cannot delete directories.' } };
    }
  } catch {
    if (lst.isSymbolicLink()) {
      const link = fs.readlinkSync(joined);
      const resolvedLink = path.resolve(path.dirname(joined), link);
      if (resolvedLink === resolvedRoot || !resolvedLink.startsWith(resolvedRoot + path.sep)) {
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
