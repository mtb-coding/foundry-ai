import type { WorkspaceFile } from '../types/harness';

export interface FileTreeNode {
  name: string;
  path: string;
  kind: 'folder' | 'file';
  children?: FileTreeNode[];
  file?: WorkspaceFile;
}

export interface DiffLine {
  type: 'context' | 'add' | 'remove';
  oldLine?: number;
  newLine?: number;
  text: string;
}

export function normalizeFilePath(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/\\/g, '/')
    .replace(/\/{2,}/g, '/')
    .replace(/^(?:\.\/)+/, '')
    .replace(/^\/+/, '');
  return cleaned === '.' ? '' : cleaned;
}

export function buildFileTree(files: Record<string, WorkspaceFile>): FileTreeNode[] {
  const root: FileTreeNode[] = [];

  const ensureFolder = (nodes: FileTreeNode[], name: string, fullPath: string): FileTreeNode => {
    let existing = nodes.find((n) => n.kind === 'folder' && n.name === name);
    if (!existing) {
      existing = { name, path: fullPath, kind: 'folder', children: [] };
      nodes.push(existing);
    }
    return existing;
  };

  const sortedPaths = Object.keys(files).sort((a, b) => a.localeCompare(b));

  for (const rawPath of sortedPaths) {
    const clean = normalizeFilePath(rawPath);
    if (!clean) continue;
    const parts = clean.split('/');
    let currentLevel = root;
    let accum = '';

    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      accum = accum ? `${accum}/${part}` : part;
      const isLast = i === parts.length - 1;
      if (isLast) {
        currentLevel.push({
          name: part,
          path: clean,
          kind: 'file',
          file: files[rawPath],
        });
      } else {
        const folder = ensureFolder(currentLevel, part, accum);
        currentLevel = folder.children!;
      }
    }
  }

  const sortNodes = (nodes: FileTreeNode[]) => {
    nodes.sort((a, b) => {
      if (a.kind !== b.kind) return a.kind === 'folder' ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
    for (const node of nodes) {
      if (node.children) sortNodes(node.children);
    }
  };

  sortNodes(root);
  return root;
}

/**
 * Computes a clean LCS-based line diff between previous and current file contents.
 */
export function computeLineDiff(oldText: string, newText: string): DiffLine[] {
  const a = oldText.length === 0 ? [] : oldText.split('\n');
  const b = newText.length === 0 ? [] : newText.split('\n');
  const m = a.length;
  const n = b.length;

  // Guard against huge files by falling back to simple block diff
  if (m * n > 250000) {
    const out: DiffLine[] = [];
    a.forEach((text, i) => out.push({ type: 'remove', oldLine: i + 1, text }));
    b.forEach((text, i) => out.push({ type: 'add', newLine: i + 1, text }));
    return out;
  }

  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      if (a[i] === b[j]) {
        dp[i][j] = dp[i + 1][j + 1] + 1;
      } else {
        dp[i][j] = Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
  }

  const result: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      result.push({ type: 'context', oldLine: i + 1, newLine: j + 1, text: a[i] });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      result.push({ type: 'remove', oldLine: i + 1, text: a[i] });
      i++;
    } else {
      result.push({ type: 'add', newLine: j + 1, text: b[j] });
      j++;
    }
  }

  while (i < m) {
    result.push({ type: 'remove', oldLine: i + 1, text: a[i] });
    i++;
  }
  while (j < n) {
    result.push({ type: 'add', newLine: j + 1, text: b[j] });
    j++;
  }

  return result;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
}
