export interface ChatSearchMessage {
  id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
}

export interface InChatMatch {
  messageId: string;
  role: 'user' | 'assistant' | 'system';
  snippet: string;
  matchCount: number;
}

export const DRAFT_STORAGE_KEY = 'foundry_composer_drafts_v1';
const MAX_STORED_DRAFTS = 40;

/**
 * Returns true when a scrollable container is close enough to the bottom
 * that streaming output should keep following automatically.
 */
export function isNearScrollBottom(
  scrollTop: number,
  clientHeight: number,
  scrollHeight: number,
  thresholdPx = 96
): boolean {
  const distanceFromBottom = scrollHeight - (scrollTop + clientHeight);
  return distanceFromBottom <= thresholdPx;
}

export interface ScrollFollowDecision {
  autoFollow: boolean;
  showJumpButton: boolean;
}

/**
 * Pure scroll-follow state transition for streaming chat containers.
 * - Any intentional upward scroll (`scrollTop < prevScrollTop - 2`) immediately
 *   detaches auto-follow so new streamed tokens never yank the viewport back down.
 * - Once detached, auto-follow only re-attaches when the user scrolls back
 *   down within `reattachThresholdPx` (default 24px) of the true bottom.
 * - `showJumpButton` uses a slightly wider threshold so minor 1-line jitter
 *   doesn't flicker the Jump to latest button.
 */
export function computeScrollFollowState(params: {
  scrollTop: number;
  prevScrollTop: number;
  clientHeight: number;
  scrollHeight: number;
  wasAutoFollowing: boolean;
  isProgrammaticScroll: boolean;
  reattachThresholdPx?: number;
  jumpButtonThresholdPx?: number;
}): ScrollFollowDecision {
  const {
    scrollTop,
    prevScrollTop,
    clientHeight,
    scrollHeight,
    wasAutoFollowing,
    isProgrammaticScroll,
    reattachThresholdPx = 24,
    jumpButtonThresholdPx = 80,
  } = params;

  const distanceFromBottom = Math.max(0, scrollHeight - (scrollTop + clientHeight));
  const isAtBottom = distanceFromBottom <= reattachThresholdPx;
  const scrolledUpward = scrollTop < prevScrollTop - 2;

  if (isProgrammaticScroll) {
    return {
      autoFollow: wasAutoFollowing,
      showJumpButton: !wasAutoFollowing && distanceFromBottom > jumpButtonThresholdPx,
    };
  }

  if (scrolledUpward) {
    return {
      autoFollow: false,
      showJumpButton: distanceFromBottom > jumpButtonThresholdPx,
    };
  }

  if (isAtBottom) {
    return {
      autoFollow: true,
      showJumpButton: false,
    };
  }

  return {
    autoFollow: wasAutoFollowing && distanceFromBottom <= reattachThresholdPx,
    showJumpButton: distanceFromBottom > jumpButtonThresholdPx,
  };
}

/**
 * Finds all messages inside the active thread containing a case-insensitive
 * match for `query`, returning ordered match descriptors with short context snippets.
 */
export function findInChatMatches(
  messages: ChatSearchMessage[],
  query: string
): InChatMatch[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [];

  const matches: InChatMatch[] = [];
  for (const msg of messages) {
    const content = msg.content || '';
    const lower = content.toLowerCase();
    const firstIdx = lower.indexOf(needle);
    if (firstIdx === -1) continue;

    let count = 0;
    let pos = 0;
    while (true) {
      const idx = lower.indexOf(needle, pos);
      if (idx === -1) break;
      count++;
      pos = idx + needle.length;
    }

    const start = Math.max(0, firstIdx - 28);
    const end = Math.min(content.length, firstIdx + needle.length + 48);
    const prefix = start > 0 ? '…' : '';
    const suffix = end < content.length ? '…' : '';
    const snippet = `${prefix}${content.slice(start, end).replace(/\s+/g, ' ').trim()}${suffix}`;

    matches.push({
      messageId: msg.id,
      role: msg.role,
      snippet,
      matchCount: count,
    });
  }

  return matches;
}

export interface DraftStorageAdapter {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function getDefaultStorage(): DraftStorageAdapter | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    // ignore storage access errors
  }
  return null;
}

export function loadDraftMap(storage: DraftStorageAdapter | null = getDefaultStorage()): Record<string, string> {
  if (!storage) return {};
  try {
    const raw = storage.getItem(DRAFT_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const clean: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof k === 'string' && typeof v === 'string' && v.length > 0) {
        clean[k] = v;
      }
    }
    return clean;
  } catch {
    return {};
  }
}

export function saveDraftForSession(
  sessionId: string,
  text: string,
  storage: DraftStorageAdapter | null = getDefaultStorage()
): Record<string, string> {
  const map = loadDraftMap(storage);
  if (!sessionId) return map;

  if (text.length === 0) {
    delete map[sessionId];
  } else {
    map[sessionId] = text;
    // Cap stored drafts to keep localStorage lean
    const keys = Object.keys(map);
    if (keys.length > MAX_STORED_DRAFTS) {
      for (const oldKey of keys.slice(0, keys.length - MAX_STORED_DRAFTS)) {
        if (oldKey !== sessionId) delete map[oldKey];
      }
    }
  }

  if (storage) {
    try {
      storage.setItem(DRAFT_STORAGE_KEY, JSON.stringify(map));
    } catch {
      // ignore quota errors
    }
  }
  return map;
}

export function clearDraftForSession(
  sessionId: string,
  storage: DraftStorageAdapter | null = getDefaultStorage()
): Record<string, string> {
  return saveDraftForSession(sessionId, '', storage);
}
