import fs from 'fs';
import os from 'os';
import path from 'path';

export type DeleteWorkspaceResult = {
  status: number;
  body: { ok: boolean; error?: string };
};

export type SafeWritePathResult =
  | { ok: true; target: string; resolvedRoot: string }
  | { ok: false; status: number; error: string };

const SENSITIVE_HOME_SUBDIRS = [
  '.ssh',
  '.gnupg',
  '.aws',
  '.kube',
  '.docker',
  '.azure',
  '.pki',
  '.config/gcloud',
  '.config/gh',
];

const SENSITIVE_POSIX_PREFIXES = [
  '/etc',
  '/private/etc',
  '/proc',
  '/sys',
  '/dev',
  '/boot',
  '/root',
  '/var/run',
  '/private/var/run',
];

const SENSITIVE_WIN_PREFIXES = [
  'c:/windows',
  'c:/program files',
  'c:/program files (x86)',
  'c:/programdata',
];

function normalizeForCompare(p: string): string {
  const unified = p.replace(/\\/g, '/').replace(/\/+$/, '');
  return unified || '/';
}

function isSameOrInsidePrefix(candidate: string, prefix: string, caseInsensitive = false): boolean {
  const c = caseInsensitive ? candidate.toLowerCase() : candidate;
  const p = caseInsensitive ? prefix.toLowerCase() : prefix;
  return c === p || c.startsWith(`${p}/`);
}

/**
 * Blocks binding, writing, deleting, or running commands inside OS system roots
 * or well-known credential directories (e.g. ~/.ssh, ~/.aws, /etc, C:\Windows),
 * while preserving normal user project folders and persisted diskRoot sessions.
 */
export function isSensitiveSystemDirectory(rawDir: string, homeDir = os.homedir()): boolean {
  const norm = normalizeForCompare(rawDir);
  if (norm === '/' || /^[a-zA-Z]:$/.test(norm)) {
    return true;
  }
  for (const prefix of SENSITIVE_POSIX_PREFIXES) {
    if (isSameOrInsidePrefix(norm, prefix, false)) return true;
  }
  for (const prefix of SENSITIVE_WIN_PREFIXES) {
    if (isSameOrInsidePrefix(norm, prefix, true)) return true;
  }
  if (homeDir) {
    const normHome = normalizeForCompare(homeDir);
    const ci = /^[a-zA-Z]:/.test(normHome) || process.platform === 'win32';
    for (const sub of SENSITIVE_HOME_SUBDIRS) {
      if (isSameOrInsidePrefix(norm, `${normHome}/${sub}`, ci)) {
        return true;
      }
    }
  }
  return false;
}

const SAFE_ENV_TEMPLATE_NAMES = new Set([
  '.env.example',
  '.env.sample',
  '.env.template',
  '.env.dist',
]);

const SENSITIVE_EXACT_FILENAMES = new Set([
  '.env',
  '.npmrc',
  '.netrc',
  '.pypirc',
  '.git-credentials',
  '.htpasswd',
  'id_rsa',
  'id_ed25519',
  'id_ecdsa',
  'id_dsa',
  'credentials.json',
  'secrets.json',
  'secrets.yaml',
  'secrets.yml',
]);

const SENSITIVE_FILE_EXTS = new Set([
  '.pem',
  '.key',
  '.p12',
  '.pfx',
  '.jks',
  '.keystore',
  '.tfstate',
]);

/**
 * Returns true for common secret/credential files (such as .env, private keys,
 * cloud service-account JSONs, and token rc files) that should be excluded from
 * automatic workspace directory scans while still permitting safe templates like .env.example.
 */
export function isSensitiveWorkspaceFile(relPath: string): boolean {
  const normalized = relPath.replace(/\\/g, '/').trim();
  if (!normalized) return false;
  const base = normalized.split('/').pop()?.toLowerCase() || '';
  if (!base) return false;
  if (SAFE_ENV_TEMPLATE_NAMES.has(base)) return false;
  if (SENSITIVE_EXACT_FILENAMES.has(base)) return true;
  if (base.startsWith('.env.')) return true;
  if (base.endsWith('.tfstate.backup')) return true;
  if (/^service[-_]?account.*\.json$/i.test(base)) return true;
  const dot = base.lastIndexOf('.');
  if (dot > 0 && SENSITIVE_FILE_EXTS.has(base.slice(dot))) {
    return true;
  }
  return false;
}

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

  if (isSensitiveSystemDirectory(resolvedRoot)) {
    return { ok: false, status: 403, error: 'Access to sensitive system or credential directories is blocked.' };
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

  if (isSensitiveSystemDirectory(resolvedRoot)) {
    return {
      status: 403,
      body: { ok: false, error: 'Access to sensitive system or credential directories is blocked.' },
    };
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
