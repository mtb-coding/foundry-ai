import type { MemoryEntry } from '../types/harness';

export const MEMORY_PROMPT_MAX_CHARS = 3500;

export function filterActiveMemories(
  memories: MemoryEntry[],
  sessionId: string
): MemoryEntry[] {
  return memories
    .filter((m) => m.scope === 'global' || (m.scope === 'session' && m.sessionId === sessionId))
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

export function searchMemories(
  memories: MemoryEntry[],
  sessionId: string,
  query?: string
): MemoryEntry[] {
  const scoped = filterActiveMemories(memories, sessionId);
  const q = (query || '').trim().toLowerCase();
  if (!q) return scoped;
  const terms = q.split(/\s+/).filter(Boolean);
  return scoped.filter((m) => {
    const haystack = `${m.title}\n${m.content}`.toLowerCase();
    return terms.some((t) => haystack.includes(t));
  });
}

export function upsertMemoryEntry(
  memories: MemoryEntry[],
  input: {
    id?: string;
    title: string;
    content: string;
    scope: 'global' | 'session';
    sessionId?: string;
    source: 'user' | 'model';
  }
): { memories: MemoryEntry[]; saved: MemoryEntry } {
  const now = Date.now();
  const cleanTitle = input.title.trim() || 'Untitled Note';
  const cleanContent = input.content.trim();

  const existingIdx = memories.findIndex(
    (m) =>
      (input.id && m.id === input.id) ||
      (m.title.toLowerCase() === cleanTitle.toLowerCase() &&
        m.scope === input.scope &&
        (input.scope === 'global' || m.sessionId === input.sessionId))
  );

  if (existingIdx >= 0) {
    const updated: MemoryEntry = {
      ...memories[existingIdx],
      title: cleanTitle,
      content: cleanContent,
      updatedAt: now,
      source: input.source,
    };
    const next = [...memories];
    next[existingIdx] = updated;
    return { memories: next, saved: updated };
  }

  const created: MemoryEntry = {
    id: input.id || `mem-${now}-${Math.random().toString(36).slice(2, 6)}`,
    scope: input.scope,
    sessionId: input.scope === 'session' ? input.sessionId : undefined,
    title: cleanTitle,
    content: cleanContent,
    createdAt: now,
    updatedAt: now,
    source: input.source,
  };
  return { memories: [created, ...memories], saved: created };
}

export function formatMemoryEntryLine(mem: MemoryEntry): string {
  const scopeTag = mem.scope === 'global' ? 'global' : 'project';
  return `- [${scopeTag}] **${mem.title}** (id: ${mem.id}): ${mem.content}`;
}

export function packMemoriesForPrompt(
  ordered: MemoryEntry[],
  maxChars: number,
  options: { relevantIds?: Iterable<string>; extraMaxChars?: number } = {}
): { included: MemoryEntry[]; omitted: number; omittedRelevant: number } {
  const relevant = new Set(options.relevantIds ?? []);
  const included: MemoryEntry[] = [];
  let total = 0;
  for (const mem of ordered) {
    const entry = formatMemoryEntryLine(mem);
    if (total + entry.length > maxChars && included.length > 0) break;
    included.push(mem);
    total += entry.length;
  }

  const includedIds = new Set(included.map((m) => m.id));
  const extraMax = options.extraMaxChars;
  if (extraMax && extraMax > maxChars) {
    const leftoverRelevant = ordered.filter((m) => !includedIds.has(m.id) && relevant.has(m.id));
    for (const mem of leftoverRelevant) {
      const entry = formatMemoryEntryLine(mem);
      if (total + entry.length > extraMax && included.length > 0) break;
      included.push(mem);
      includedIds.add(mem.id);
      total += entry.length;
    }
  }

  const omittedList = ordered.filter((m) => !includedIds.has(m.id));
  return {
    included,
    omitted: omittedList.length,
    omittedRelevant: omittedList.filter((m) => relevant.has(m.id)).length,
  };
}

export function memoriesExceedPromptBudget(
  memories: MemoryEntry[],
  sessionId: string,
  maxChars = MEMORY_PROMPT_MAX_CHARS
): boolean {
  return packMemoriesForPrompt(filterActiveMemories(memories, sessionId), maxChars).omitted > 0;
}

export interface FormatMemoriesOptions {
  agentMode?: boolean;
  /** Relevance-ordered permutation of the active memories. Used only on overflow. */
  ranked?: MemoryEntry[];
  /** Memory ids that cleared the relevance threshold for this message. */
  relevantIds?: Iterable<string>;
}

export function formatOverflowMemoryNote(
  omitted: number,
  omittedRelevant = 0,
  agentMode = false
): string {
  const memoryWord = omitted === 1 ? 'memory' : 'memories';
  let note = `${omitted} more saved ${memoryWord} not shown.`;
  if (omittedRelevant > 0) {
    note = `${omitted} more saved ${memoryWord} not shown (${omittedRelevant} relevant to this message).`;
  }
  if (agentMode) {
    note += ' Use memory_read to search them.';
  }
  return note;
}

export function formatMemoriesForSystemPrompt(
  memories: MemoryEntry[],
  sessionId: string,
  maxChars = MEMORY_PROMPT_MAX_CHARS,
  options: FormatMemoriesOptions = {}
): string {
  const active = filterActiveMemories(memories, sessionId);
  if (active.length === 0) return '';

  const packedDefault = packMemoriesForPrompt(active, maxChars);
  const overflow = packedDefault.omitted > 0;
  if (!overflow) {
    const lines = packedDefault.included.map(formatMemoryEntryLine);
    return `<persistent_memory>\nSaved user & project memory across sessions:\n${lines.join('\n')}\n</persistent_memory>`;
  }

  const ordered = options.ranked && options.ranked.length > 0 ? options.ranked : active;
  const packed = packMemoriesForPrompt(ordered, maxChars, {
    relevantIds: options.relevantIds,
    extraMaxChars: options.agentMode ? undefined : maxChars * 2,
  });

  const lines = packed.included.map(formatMemoryEntryLine);
  let body = `Saved user & project memory across sessions:\n${lines.join('\n')}`;
  if (packed.omitted > 0) {
    body += `\n${formatOverflowMemoryNote(packed.omitted, packed.omittedRelevant, Boolean(options.agentMode))}`;
  }
  return `<persistent_memory>\n${body}\n</persistent_memory>`;
}

/**
 * Formats query-relevant memories that did not fit into the static default-ordered
 * `<persistent_memory>` block, for injection into the latest user turn without
 * invalidating the system prompt KV cache.
 */
export function formatOverflowRelevantMemoriesForTurn(
  memories: MemoryEntry[],
  sessionId: string,
  maxChars = MEMORY_PROMPT_MAX_CHARS,
  options: FormatMemoriesOptions = {}
): string {
  const active = filterActiveMemories(memories, sessionId);
  if (active.length === 0) return '';

  const packedDefault = packMemoriesForPrompt(active, maxChars);
  if (packedDefault.omitted === 0) return '';

  const staticIds = new Set(packedDefault.included.map((m) => m.id));
  const relevantSet = new Set(options.relevantIds ?? []);
  const ordered = options.ranked && options.ranked.length > 0 ? options.ranked : active;

  const extraCandidates = ordered.filter(
    (m) => !staticIds.has(m.id) && (relevantSet.size > 0 ? relevantSet.has(m.id) : false)
  );
  if (extraCandidates.length === 0) return '';

  const budget = options.agentMode ? Math.floor(maxChars * 0.75) : maxChars;
  const lines: string[] = [];
  let total = 0;
  for (const mem of extraCandidates) {
    const line = formatMemoryEntryLine(mem);
    if (total + line.length > budget && lines.length > 0) break;
    lines.push(line);
    total += line.length;
  }

  if (lines.length === 0) return '';
  return `<relevant_memories>\nAdditional saved memories relevant to this message:\n${lines.join('\n')}\n</relevant_memories>`;
}
