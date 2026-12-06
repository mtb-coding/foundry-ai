import type { WorkspaceFile } from '../types/harness';
import { computeLineDiff } from './workspaceTree';

export interface WorkspaceFileDiffEntry {
  path: string;
  status: 'added' | 'modified' | 'deleted';
  beforeContent: string;
  afterContent: string;
  addedLines: number;
  removedLines: number;
}

export interface SideBySideDiffRow {
  leftLineNum: number | null;
  leftText: string;
  leftType: 'same' | 'remove' | 'empty';
  rightLineNum: number | null;
  rightText: string;
  rightType: 'same' | 'add' | 'empty';
}

/**
 * Produces an immutable shallow clone of each WorkspaceFile entry so later edits
 * never mutate historical checkpoints.
 */
export function cloneWorkspaceSnapshot(
  files: Record<string, WorkspaceFile> | undefined
): Record<string, WorkspaceFile> {
  const out: Record<string, WorkspaceFile> = {};
  if (!files) return out;
  for (const [path, file] of Object.entries(files)) {
    if (!file) continue;
    out[path] = { ...file };
  }
  return out;
}

/**
 * Computes added, modified, and deleted workspace files between two snapshots.
 */
export function diffWorkspaceSnapshots(
  before: Record<string, WorkspaceFile> | undefined,
  after: Record<string, WorkspaceFile> | undefined
): WorkspaceFileDiffEntry[] {
  const prevMap = before || {};
  const nextMap = after || {};
  const allPaths = Array.from(new Set([...Object.keys(prevMap), ...Object.keys(nextMap)])).sort();
  const entries: WorkspaceFileDiffEntry[] = [];

  for (const path of allPaths) {
    const prevFile = prevMap[path];
    const nextFile = nextMap[path];

    if (!prevFile && nextFile) {
      const addedLines = nextFile.content ? nextFile.content.split('\n').length : 0;
      entries.push({
        path,
        status: 'added',
        beforeContent: '',
        afterContent: nextFile.content,
        addedLines,
        removedLines: 0,
      });
      continue;
    }

    if (prevFile && !nextFile) {
      const removedLines = prevFile.content ? prevFile.content.split('\n').length : 0;
      entries.push({
        path,
        status: 'deleted',
        beforeContent: prevFile.content,
        afterContent: '',
        addedLines: 0,
        removedLines,
      });
      continue;
    }

    if (prevFile && nextFile && prevFile.content !== nextFile.content) {
      const lines = computeLineDiff(prevFile.content, nextFile.content);
      let addedLines = 0;
      let removedLines = 0;
      for (const l of lines) {
        if (l.type === 'add') addedLines += 1;
        else if (l.type === 'remove') removedLines += 1;
      }
      entries.push({
        path,
        status: 'modified',
        beforeContent: prevFile.content,
        afterContent: nextFile.content,
        addedLines,
        removedLines,
      });
    }
  }

  return entries;
}

export function summarizeWorkspaceDiff(entries: WorkspaceFileDiffEntry[]): {
  fileCount: number;
  addedFiles: number;
  modifiedFiles: number;
  deletedFiles: number;
  addedLines: number;
  removedLines: number;
} {
  let addedFiles = 0;
  let modifiedFiles = 0;
  let deletedFiles = 0;
  let addedLines = 0;
  let removedLines = 0;
  for (const e of entries) {
    if (e.status === 'added') addedFiles += 1;
    else if (e.status === 'modified') modifiedFiles += 1;
    else deletedFiles += 1;
    addedLines += e.addedLines;
    removedLines += e.removedLines;
  }
  return {
    fileCount: entries.length,
    addedFiles,
    modifiedFiles,
    deletedFiles,
    addedLines,
    removedLines,
  };
}

/**
 * Converts a unified line diff into aligned side-by-side rows by pairing
 * contiguous removal and addition runs on opposite sides.
 */
export function buildSideBySideDiff(beforeText: string, afterText: string): SideBySideDiffRow[] {
  const diff = computeLineDiff(beforeText, afterText);
  const rows: SideBySideDiffRow[] = [];
  let leftNum = 1;
  let rightNum = 1;

  let i = 0;
  while (i < diff.length) {
    if (diff[i].type === 'context') {
      rows.push({
        leftLineNum: leftNum++,
        leftText: diff[i].text,
        leftType: 'same',
        rightLineNum: rightNum++,
        rightText: diff[i].text,
        rightType: 'same',
      });
      i += 1;
      continue;
    }

    const removes: string[] = [];
    const adds: string[] = [];
    while (i < diff.length && diff[i].type !== 'context') {
      if (diff[i].type === 'remove') removes.push(diff[i].text);
      else adds.push(diff[i].text);
      i += 1;
    }

    const pairedCount = Math.max(removes.length, adds.length);
    for (let k = 0; k < pairedCount; k++) {
      const hasLeft = k < removes.length;
      const hasRight = k < adds.length;
      rows.push({
        leftLineNum: hasLeft ? leftNum++ : null,
        leftText: hasLeft ? removes[k] : '',
        leftType: hasLeft ? 'remove' : 'empty',
        rightLineNum: hasRight ? rightNum++ : null,
        rightText: hasRight ? adds[k] : '',
        rightType: hasRight ? 'add' : 'empty',
      });
    }
  }

  return rows;
}
