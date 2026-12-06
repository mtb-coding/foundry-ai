import type { ArtifactVersion } from '../types/harness';
import { computeLineDiff } from './workspaceTree';

export interface VersionDiffSummary {
  added: number;
  removed: number;
  unchanged: number;
}

export function summarizeVersionDiff(prevContent: string, nextContent: string): VersionDiffSummary {
  const lines = computeLineDiff(prevContent, nextContent);
  let added = 0;
  let removed = 0;
  let unchanged = 0;
  for (const line of lines) {
    if (line.type === 'add') added += 1;
    else if (line.type === 'remove') removed += 1;
    else unchanged += 1;
  }
  return { added, removed, unchanged };
}

/**
 * Non-destructively restores an earlier artifact version by appending a new latest revision.
 */
export function createRestoredVersion(
  versions: ArtifactVersion[],
  sourceIndex: number,
  now = Date.now()
): ArtifactVersion[] {
  if (sourceIndex < 0 || sourceIndex >= versions.length) return versions;
  const source = versions[sourceIndex];
  const nextVersionNumber = (versions[versions.length - 1]?.version ?? versions.length) + 1;

  const restored: ArtifactVersion = {
    version: nextVersionNumber,
    timestamp: now,
    messageId: `restore-${source.version}-${now}`,
    label: `Restored from v${source.version}`,
    source: 'restore',
    artifact: {
      ...source.artifact,
      isStreaming: false,
    },
  };

  return [...versions, restored];
}

/**
 * Appends a manual user edit from the Studio Split/Code editor as a new artifact revision.
 */
export function createEditedVersion(
  versions: ArtifactVersion[],
  baseIndex: number,
  nextContent: string,
  now = Date.now()
): ArtifactVersion[] {
  if (baseIndex < 0 || baseIndex >= versions.length) return versions;
  const base = versions[baseIndex];
  if (base.artifact.content === nextContent) return versions;

  const nextVersionNumber = (versions[versions.length - 1]?.version ?? versions.length) + 1;
  const edited: ArtifactVersion = {
    version: nextVersionNumber,
    timestamp: now,
    messageId: `edit-${nextVersionNumber}-${now}`,
    label: 'Manual edit',
    source: 'edit',
    artifact: {
      ...base.artifact,
      content: nextContent,
      isStreaming: false,
    },
  };

  return [...versions, edited];
}
