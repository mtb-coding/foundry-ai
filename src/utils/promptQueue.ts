import type { QuotedExcerpt, UploadedAttachment } from '../types/harness';

export type QueuedPromptMode = 'queue' | 'steer';

export interface QueuedPrompt {
  id: string;
  text: string;
  attachments: UploadedAttachment[];
  quotes: QuotedExcerpt[];
  createdAt: number;
  mode?: QueuedPromptMode;
}

export type SessionPromptQueues = Record<string, QueuedPrompt[]>;

export function getSessionQueue(
  queues: SessionPromptQueues,
  sessionId: string
): QueuedPrompt[] {
  return queues[sessionId] || [];
}

export function enqueuePrompt(
  queues: SessionPromptQueues,
  sessionId: string,
  input: {
    text: string;
    attachments?: UploadedAttachment[];
    quotes?: QuotedExcerpt[];
    id?: string;
    createdAt?: number;
    mode?: QueuedPromptMode;
  }
): { queues: SessionPromptQueues; item: QueuedPrompt | null } {
  const trimmed = input.text.trim();
  const attachments = input.attachments ? [...input.attachments] : [];
  const quotes = input.quotes ? [...input.quotes] : [];
  if (!trimmed && attachments.length === 0 && quotes.length === 0) {
    return { queues, item: null };
  }
  const item: QueuedPrompt = {
    id: input.id || `qp-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    text: trimmed,
    attachments,
    quotes,
    createdAt: input.createdAt ?? Date.now(),
    mode: input.mode === 'steer' ? 'steer' : 'queue',
  };
  const prev = queues[sessionId] || [];
  return {
    queues: {
      ...queues,
      [sessionId]: [...prev, item],
    },
    item,
  };
}

export function toggleQueuedPromptMode(
  queues: SessionPromptQueues,
  sessionId: string,
  itemId: string
): SessionPromptQueues {
  const list = queues[sessionId];
  if (!list || list.length === 0) return queues;
  let changed = false;
  const nextList = list.map((item) => {
    if (item.id !== itemId) return item;
    changed = true;
    return {
      ...item,
      mode: item.mode === 'steer' ? ('queue' as const) : ('steer' as const),
    };
  });
  if (!changed) return queues;
  return {
    ...queues,
    [sessionId]: nextList,
  };
}

export function consumeSteeringPrompts(
  queues: SessionPromptQueues,
  sessionId: string
): { queues: SessionPromptQueues; items: QueuedPrompt[] } {
  const list = queues[sessionId];
  if (!list || list.length === 0) {
    return { queues, items: [] };
  }
  const steerItems: QueuedPrompt[] = [];
  const remaining: QueuedPrompt[] = [];
  for (const item of list) {
    if (item.mode === 'steer') {
      steerItems.push(item);
    } else {
      remaining.push(item);
    }
  }
  if (steerItems.length === 0) {
    return { queues, items: [] };
  }
  const nextQueues = { ...queues };
  if (remaining.length > 0) {
    nextQueues[sessionId] = remaining;
  } else {
    delete nextQueues[sessionId];
  }
  return { queues: nextQueues, items: steerItems };
}

export function formatSteeringPromptText(item: QueuedPrompt): string {
  const parts: string[] = [];
  if (item.text.trim()) {
    parts.push(item.text.trim());
  }
  if (item.quotes.length > 0) {
    for (const q of item.quotes) {
      const snippet = q.text.trim();
      if (snippet) {
        parts.push(`> ${snippet}`);
      }
    }
  }
  if (item.attachments.length > 0) {
    const names = item.attachments.map((a) => a.name).filter(Boolean);
    if (names.length > 0) {
      parts.push(`[Attached files: ${names.join(', ')}]`);
    }
  }
  return parts.join('\n').trim();
}

export function dequeuePrompt(
  queues: SessionPromptQueues,
  sessionId: string
): { queues: SessionPromptQueues; item: QueuedPrompt | null } {
  const list = queues[sessionId];
  if (!list || list.length === 0) {
    return { queues, item: null };
  }
  const [first, ...rest] = list;
  const nextQueues = { ...queues };
  if (rest.length > 0) {
    nextQueues[sessionId] = rest;
  } else {
    delete nextQueues[sessionId];
  }
  return { queues: nextQueues, item: first };
}

export function removeQueuedPrompt(
  queues: SessionPromptQueues,
  sessionId: string,
  itemId: string
): { queues: SessionPromptQueues; removed: QueuedPrompt | null } {
  const list = queues[sessionId];
  if (!list || list.length === 0) {
    return { queues, removed: null };
  }
  const removed = list.find((q) => q.id === itemId) || null;
  if (!removed) return { queues, removed: null };
  const rest = list.filter((q) => q.id !== itemId);
  const nextQueues = { ...queues };
  if (rest.length > 0) {
    nextQueues[sessionId] = rest;
  } else {
    delete nextQueues[sessionId];
  }
  return { queues: nextQueues, removed };
}

export function moveQueuedPromptUp(
  queues: SessionPromptQueues,
  sessionId: string,
  itemId: string
): SessionPromptQueues {
  const list = queues[sessionId];
  if (!list || list.length < 2) return queues;
  const idx = list.findIndex((q) => q.id === itemId);
  if (idx <= 0) return queues;
  const next = [...list];
  [next[idx - 1], next[idx]] = [next[idx], next[idx - 1]];
  return {
    ...queues,
    [sessionId]: next,
  };
}

export function moveQueuedPromptDown(
  queues: SessionPromptQueues,
  sessionId: string,
  itemId: string
): SessionPromptQueues {
  const list = queues[sessionId];
  if (!list || list.length < 2) return queues;
  const idx = list.findIndex((q) => q.id === itemId);
  if (idx < 0 || idx >= list.length - 1) return queues;
  const next = [...list];
  [next[idx], next[idx + 1]] = [next[idx + 1], next[idx]];
  return {
    ...queues,
    [sessionId]: next,
  };
}

export function clearSessionQueue(
  queues: SessionPromptQueues,
  sessionId: string
): SessionPromptQueues {
  if (!queues[sessionId]) return queues;
  const next = { ...queues };
  delete next[sessionId];
  return next;
}

export const PROMPT_QUEUE_STORAGE_KEY = 'foundry.promptQueues.v1';

export function loadPromptQueues(storage?: Pick<Storage, 'getItem'>): SessionPromptQueues {
  try {
    const store = storage ?? (typeof localStorage !== 'undefined' ? localStorage : undefined);
    if (!store) return {};
    const raw = store.getItem(PROMPT_QUEUE_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const result: SessionPromptQueues = {};
    for (const [sid, list] of Object.entries(parsed as Record<string, unknown>)) {
      if (!Array.isArray(list)) continue;
      const validItems = list
        .filter(
          (item): item is QueuedPrompt =>
            Boolean(
              item &&
                typeof item === 'object' &&
                typeof (item as QueuedPrompt).id === 'string' &&
                typeof (item as QueuedPrompt).text === 'string' &&
                Array.isArray((item as QueuedPrompt).attachments) &&
                Array.isArray((item as QueuedPrompt).quotes)
            )
        )
        .map((item) => ({
          ...item,
          mode: item.mode === 'steer' ? ('steer' as const) : ('queue' as const),
        }));
      if (validItems.length > 0) {
        result[sid] = validItems;
      }
    }
    return result;
  } catch {
    return {};
  }
}

export function savePromptQueues(
  queues: SessionPromptQueues,
  storage?: Pick<Storage, 'setItem' | 'removeItem'>
): void {
  try {
    const store = storage ?? (typeof localStorage !== 'undefined' ? localStorage : undefined);
    if (!store) return;
    const pruned: SessionPromptQueues = {};
    for (const [sid, list] of Object.entries(queues)) {
      if (Array.isArray(list) && list.length > 0) {
        pruned[sid] = list;
      }
    }
    if (Object.keys(pruned).length === 0) {
      store.removeItem(PROMPT_QUEUE_STORAGE_KEY);
    } else {
      store.setItem(PROMPT_QUEUE_STORAGE_KEY, JSON.stringify(pruned));
    }
  } catch {
    // Ignore storage quota errors
  }
}

