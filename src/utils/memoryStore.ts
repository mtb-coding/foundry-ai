import type { MemoryEntry } from '../types/harness';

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

export function formatMemoriesForSystemPrompt(
  memories: MemoryEntry[],
  sessionId: string,
  maxChars = 3500
): string {
  const active = filterActiveMemories(memories, sessionId);
  if (active.length === 0) return '';

  const lines: string[] = [];
  let total = 0;
  for (const mem of active) {
    const scopeTag = mem.scope === 'global' ? 'global' : 'project';
    const entry = `- [${scopeTag}] **${mem.title}** (id: ${mem.id}): ${mem.content}`;
    if (total + entry.length > maxChars && lines.length > 0) break;
    lines.push(entry);
    total += entry.length;
  }

  return `<persistent_memory>\nSaved user & project memory across sessions:\n${lines.join('\n')}\n</persistent_memory>`;
}
