import type { ChatMessage, MessageVersionGroup } from '../types/harness';

export interface MessageVersionInfo {
  groupId: string;
  index: number;
  total: number;
}

/**
 * Starts a new inline version branch at `startIndex` (used for both user message edits
 * and assistant regenerations). The existing live tail from `startIndex` onward is saved
 * into the active slot so switching versions later restores downstream turns losslessly.
 */
export function createVersionBranch(params: {
  messages: ChatMessage[];
  versionGroups?: Record<string, MessageVersionGroup>;
  startIndex: number;
  newTail: ChatMessage[];
  groupIdSeed?: string;
}): {
  messages: ChatMessage[];
  versionGroups: Record<string, MessageVersionGroup>;
  groupId: string;
} {
  const { messages, startIndex, newTail } = params;
  const groups: Record<string, MessageVersionGroup> = { ...(params.versionGroups || {}) };

  if (startIndex < 0 || startIndex >= messages.length || newTail.length === 0) {
    return {
      messages,
      versionGroups: groups,
      groupId: '',
    };
  }

  const anchor = messages[startIndex];
  const groupId =
    anchor.versionGroupId && groups[anchor.versionGroupId]
      ? anchor.versionGroupId
      : params.groupIdSeed || `vg-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

  const currentTail = messages.slice(startIndex).map((m, idx) =>
    idx === 0 ? { ...m, versionGroupId: groupId } : m
  );
  const taggedNewTail = newTail.map((m, idx) =>
    idx === 0 ? { ...m, versionGroupId: groupId } : m
  );

  const existing = groups[groupId];
  let branches: ChatMessage[][];
  if (existing) {
    branches = existing.branches.map((b) => [...b]);
    const activeSlot = Math.max(0, Math.min(existing.activeIndex, branches.length - 1));
    branches[activeSlot] = currentTail;
    branches.push(taggedNewTail);
  } else {
    branches = [currentTail, taggedNewTail];
  }

  const nextIndex = branches.length - 1;
  groups[groupId] = {
    id: groupId,
    activeIndex: nextIndex,
    branches,
  };

  return {
    messages: [...messages.slice(0, startIndex), ...taggedNewTail],
    versionGroups: groups,
    groupId,
  };
}

/**
 * Switches an inline version group to `targetIndex`, saving the current live tail
 * back into its active slot before swapping in the requested branch.
 */
export function switchMessageVersion(params: {
  messages: ChatMessage[];
  versionGroups?: Record<string, MessageVersionGroup>;
  groupId: string;
  targetIndex: number;
}): {
  messages: ChatMessage[];
  versionGroups: Record<string, MessageVersionGroup>;
  changed: boolean;
} {
  const { messages, groupId, targetIndex } = params;
  const groups: Record<string, MessageVersionGroup> = { ...(params.versionGroups || {}) };
  const group = groups[groupId];
  if (!group || group.branches.length < 2) {
    return { messages, versionGroups: groups, changed: false };
  }
  if (targetIndex < 0 || targetIndex >= group.branches.length || targetIndex === group.activeIndex) {
    return { messages, versionGroups: groups, changed: false };
  }

  const anchorIdx = messages.findIndex((m) => m.versionGroupId === groupId);
  if (anchorIdx < 0) {
    return { messages, versionGroups: groups, changed: false };
  }

  const nextBranches = group.branches.map((b) => [...b]);
  nextBranches[group.activeIndex] = messages.slice(anchorIdx).map((m, i) =>
    i === 0 ? { ...m, versionGroupId: groupId } : m
  );

  const restoredTail = nextBranches[targetIndex].map((m, i) =>
    i === 0 ? { ...m, versionGroupId: groupId } : m
  );

  groups[groupId] = {
    ...group,
    activeIndex: targetIndex,
    branches: nextBranches,
  };

  return {
    messages: [...messages.slice(0, anchorIdx), ...restoredTail],
    versionGroups: groups,
    changed: true,
  };
}

/**
 * Version switcher metadata (`index` is 0-based) for groups with at least 2 versions. Memoize the
 * result so unchanged messages receive the same object on every render.
 */
export function getVersionInfoByGroup(
  versionGroups?: Record<string, MessageVersionGroup>
): Record<string, MessageVersionInfo> {
  const byGroup: Record<string, MessageVersionInfo> = {};
  for (const [groupId, group] of Object.entries(versionGroups || {})) {
    if (group.branches.length < 2) continue;
    byGroup[groupId] = {
      groupId: group.id,
      index: Math.max(0, Math.min(group.activeIndex, group.branches.length - 1)),
      total: group.branches.length,
    };
  }
  return byGroup;
}

