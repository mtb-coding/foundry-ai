import type { StudioSession } from '../types/harness';
import type { SessionSearchResult } from './sessionBackup';

export interface SessionDateGroup {
  key: string;
  label: string;
  pinned?: boolean;
  items: SessionSearchResult[];
}

const MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
] as const;

/**
 * Returns the best available "last used" epoch timestamp (ms) for a session.
 * Prefers `updatedAt`, falling back to the latest message `createdAt`.
 */
export function getSessionLastUsedAt(session: StudioSession): number {
  if (typeof session.updatedAt === 'number' && Number.isFinite(session.updatedAt) && session.updatedAt > 0) {
    return session.updatedAt;
  }
  let latestMsg = 0;
  if (Array.isArray(session.messages)) {
    for (const msg of session.messages) {
      if (typeof msg.createdAt === 'number' && msg.createdAt > latestMsg) {
        latestMsg = msg.createdAt;
      }
    }
  }
  return latestMsg;
}

function calendarDayIndex(date: Date): number {
  // Using UTC on local Y/M/D avoids daylight-saving-time 23h/25h drift.
  return Math.floor(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86_400_000);
}

/**
 * Maps a session's last-used timestamp to a natural chronological sidebar bucket:
 * "Today", "Yesterday", "Earlier this week", "Earlier this month",
 * "<Month>" (earlier month in the current year, e.g. "July", "June"),
 * "Last year", or "<YYYY>" (e.g. "2024", "2023").
 */
export function classifyLastUsedBucket(
  timestampMs: number,
  nowMs: number = Date.now()
): { key: string; label: string } {
  if (!Number.isFinite(timestampMs) || timestampMs <= 0) {
    return { key: 'older', label: 'Older' };
  }

  const now = new Date(nowMs);
  const date = new Date(timestampMs);
  const diffDays = calendarDayIndex(now) - calendarDayIndex(date);

  if (diffDays <= 0) {
    return { key: 'today', label: 'Today' };
  }
  if (diffDays === 1) {
    return { key: 'yesterday', label: 'Yesterday' };
  }
  if (diffDays <= 6) {
    return { key: 'earlier-this-week', label: 'Earlier this week' };
  }

  const nowYear = now.getFullYear();
  const nowMonth = now.getMonth();
  const dateYear = date.getFullYear();
  const dateMonth = date.getMonth();

  if (dateYear === nowYear) {
    if (dateMonth === nowMonth) {
      return { key: 'earlier-this-month', label: 'Earlier this month' };
    }
    const monthLabel = MONTH_NAMES[dateMonth] ?? 'Earlier this year';
    return {
      key: `month-${dateYear}-${String(dateMonth + 1).padStart(2, '0')}`,
      label: monthLabel,
    };
  }

  if (dateYear === nowYear - 1) {
    return { key: 'last-year', label: 'Last year' };
  }

  return {
    key: `year-${dateYear}`,
    label: String(dateYear),
  };
}

/**
 * Groups filtered/sorted sessions into Pinned (at top) followed by chronological
 * last-used date buckets, guaranteeing newest-first ordering inside every group.
 */
export function groupSessionsByLastUsed(
  results: readonly SessionSearchResult[],
  nowMs: number = Date.now()
): SessionDateGroup[] {
  if (results.length === 0) return [];

  const pinnedItems: SessionSearchResult[] = [];
  const unpinnedItems: SessionSearchResult[] = [];

  for (const item of results) {
    if (item.session.pinned) {
      pinnedItems.push(item);
    } else {
      unpinnedItems.push(item);
    }
  }

  const byLastUsedDesc = (a: SessionSearchResult, b: SessionSearchResult) =>
    getSessionLastUsedAt(b.session) - getSessionLastUsedAt(a.session);

  pinnedItems.sort(byLastUsedDesc);
  unpinnedItems.sort(byLastUsedDesc);

  const groups: SessionDateGroup[] = [];
  if (pinnedItems.length > 0) {
    groups.push({
      key: 'pinned',
      label: 'Pinned',
      pinned: true,
      items: pinnedItems,
    });
  }

  const bucketMap = new Map<string, SessionDateGroup>();
  for (const item of unpinnedItems) {
    const ts = getSessionLastUsedAt(item.session);
    const bucket = classifyLastUsedBucket(ts, nowMs);
    let group = bucketMap.get(bucket.key);
    if (!group) {
      group = { key: bucket.key, label: bucket.label, items: [] };
      bucketMap.set(bucket.key, group);
      groups.push(group);
    }
    group.items.push(item);
  }

  return groups;
}
