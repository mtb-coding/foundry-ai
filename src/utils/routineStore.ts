import type {
  Routine,
  RoutineCadence,
  RoutineOfflinePolicy,
  RoutineRun,
} from '../types/harness';

export const ROUTINES_STORAGE_KEY = 'foundry_routines_v1';
export const ROUTINE_RUNS_STORAGE_KEY = 'foundry_routine_runs_v1';
export const MAX_ROUTINE_RUNS = 60;

export const DAY_OF_WEEK_LABELS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;
export const DAY_OF_WEEK_FULL_LABELS = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
] as const;

export interface RoutineInput {
  id?: string;
  name: string;
  prompt: string;
  cadence: RoutineCadence;
  hour?: number;
  minute?: number;
  dayOfWeek?: number;
  model?: string;
  enabled?: boolean;
  offlinePolicy?: RoutineOfflinePolicy;
  source?: 'user' | 'model';
}

export function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(num)));
}

export function normalizeCadence(value: unknown): RoutineCadence {
  const clean = String(value || '')
    .trim()
    .toLowerCase();
  if (clean === 'hourly' || clean === 'hour' || clean === 'every_hour') return 'hourly';
  if (clean === 'weekly' || clean === 'week' || clean === 'every_week') return 'weekly';
  return 'daily';
}

export function normalizeOfflinePolicy(value: unknown): RoutineOfflinePolicy {
  const clean = String(value || '')
    .trim()
    .toLowerCase();
  if (clean === 'skip' || clean === 'cancel' || clean === 'cancelled') return 'skip';
  return 'queue';
}

export function parseDayOfWeek(value: unknown, fallback = 1): number {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return clampInt(value, 0, 6, fallback);
  }
  const clean = String(value ?? '')
    .trim()
    .toLowerCase();
  if (!clean) return fallback;
  if (/^[0-6]$/.test(clean)) return Number(clean);
  const idx = DAY_OF_WEEK_FULL_LABELS.findIndex(
    (d, i) => d.toLowerCase() === clean || DAY_OF_WEEK_LABELS[i].toLowerCase() === clean.slice(0, 3)
  );
  return idx >= 0 ? idx : fallback;
}

/**
 * Computes the next strictly-future local timestamp (ms) matching the given schedule.
 */
export function computeNextRunAt(
  schedule: Pick<Routine, 'cadence' | 'hour' | 'minute' | 'dayOfWeek'>,
  fromMs = Date.now()
): number {
  const minute = clampInt(schedule.minute, 0, 59, 0);
  const hour = clampInt(schedule.hour, 0, 23, 9);
  const dayOfWeek = clampInt(schedule.dayOfWeek, 0, 6, 1);

  const base = new Date(fromMs);

  if (schedule.cadence === 'hourly') {
    const candidate = new Date(base.getTime());
    candidate.setSeconds(0, 0);
    candidate.setMinutes(minute);
    if (candidate.getTime() <= fromMs) {
      candidate.setHours(candidate.getHours() + 1);
    }
    return candidate.getTime();
  }

  if (schedule.cadence === 'daily') {
    const candidate = new Date(base.getTime());
    candidate.setSeconds(0, 0);
    candidate.setHours(hour, minute, 0, 0);
    if (candidate.getTime() <= fromMs) {
      candidate.setDate(candidate.getDate() + 1);
    }
    return candidate.getTime();
  }

  // Weekly
  const candidate = new Date(base.getTime());
  candidate.setSeconds(0, 0);
  candidate.setHours(hour, minute, 0, 0);
  const currentDay = candidate.getDay();
  let deltaDays = (dayOfWeek - currentDay + 7) % 7;
  if (deltaDays === 0 && candidate.getTime() <= fromMs) {
    deltaDays = 7;
  }
  candidate.setDate(candidate.getDate() + deltaDays);
  return candidate.getTime();
}

export function pad2(n: number): string {
  return String(Math.max(0, Math.trunc(n))).padStart(2, '0');
}

export function formatRoutineSchedule(
  routine: Pick<Routine, 'cadence' | 'hour' | 'minute' | 'dayOfWeek'>
): string {
  const mm = pad2(routine.minute);
  const hh = pad2(routine.hour);
  if (routine.cadence === 'hourly') {
    return `Hourly at :${mm}`;
  }
  if (routine.cadence === 'daily') {
    return `Daily at ${hh}:${mm}`;
  }
  const day = DAY_OF_WEEK_LABELS[clampInt(routine.dayOfWeek, 0, 6, 1)];
  return `Weekly · ${day} at ${hh}:${mm}`;
}

export function formatRelativeTime(targetMs: number, nowMs = Date.now()): string {
  const diffSec = Math.round((targetMs - nowMs) / 1000);
  const abs = Math.abs(diffSec);
  if (abs < 45) return diffSec >= 0 ? 'in <1m' : 'just now';
  const mins = Math.round(abs / 60);
  if (mins < 60) return diffSec >= 0 ? `in ${mins}m` : `${mins}m ago`;
  const hrs = Math.round(mins / 60);
  if (hrs < 36) return diffSec >= 0 ? `in ${hrs}h` : `${hrs}h ago`;
  const days = Math.round(hrs / 24);
  return diffSec >= 0 ? `in ${days}d` : `${days}d ago`;
}

export function findRoutineByTarget(routines: Routine[], target: string): Routine | undefined {
  const clean = target.trim().toLowerCase();
  if (!clean) return undefined;
  return (
    routines.find((r) => r.id.toLowerCase() === clean) ||
    routines.find((r) => r.name.toLowerCase() === clean) ||
    routines.find((r) => r.name.toLowerCase().includes(clean))
  );
}

export function upsertRoutineEntry(
  routines: Routine[],
  input: RoutineInput,
  now = Date.now()
): { routines: Routine[]; saved: Routine | null; error?: string } {
  const name = input.name.trim();
  const prompt = input.prompt.trim();
  if (!name) return { routines, saved: null, error: 'Routine name is required.' };
  if (!prompt) return { routines, saved: null, error: 'Routine prompt is required.' };

  const cadence = normalizeCadence(input.cadence);
  const hour = clampInt(input.hour, 0, 23, 9);
  const minute = clampInt(input.minute, 0, 59, 0);
  const dayOfWeek = parseDayOfWeek(input.dayOfWeek, 1);
  const offlinePolicy = normalizeOfflinePolicy(input.offlinePolicy);
  const model = input.model?.trim() || undefined;

  const existingIdx = input.id ? routines.findIndex((r) => r.id === input.id) : -1;
  const existing = existingIdx >= 0 ? routines[existingIdx] : undefined;

  const nextRunAt = computeNextRunAt({ cadence, hour, minute, dayOfWeek }, now);

  const saved: Routine = existing
    ? {
        ...existing,
        name: name.slice(0, 80),
        prompt,
        cadence,
        hour,
        minute,
        dayOfWeek,
        model,
        enabled: input.enabled ?? existing.enabled,
        offlinePolicy,
        updatedAt: now,
        nextRunAt,
      }
    : {
        id: `rtn-${now.toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
        name: name.slice(0, 80),
        prompt,
        cadence,
        hour,
        minute,
        dayOfWeek,
        model,
        enabled: input.enabled !== false,
        offlinePolicy,
        createdAt: now,
        updatedAt: now,
        nextRunAt,
        source: input.source || 'user',
      };

  const nextList =
    existingIdx >= 0
      ? routines.map((r, i) => (i === existingIdx ? saved : r))
      : [saved, ...routines];

  return { routines: nextList, saved };
}

export function patchRoutineEntry(
  routines: Routine[],
  target: string,
  patch: Partial<Omit<RoutineInput, 'id'>>,
  now = Date.now()
): { routines: Routine[]; updated: Routine | null; error?: string } {
  const existing = findRoutineByTarget(routines, target);
  if (!existing) {
    return { routines, updated: null, error: `Routine not found: "${target}".` };
  }

  const nextName = patch.name !== undefined ? patch.name.trim() : existing.name;
  const nextPrompt = patch.prompt !== undefined ? patch.prompt.trim() : existing.prompt;
  if (!nextName) return { routines, updated: null, error: 'Routine name cannot be empty.' };
  if (!nextPrompt) return { routines, updated: null, error: 'Routine prompt cannot be empty.' };

  const cadence = patch.cadence !== undefined ? normalizeCadence(patch.cadence) : existing.cadence;
  const hour = patch.hour !== undefined ? clampInt(patch.hour, 0, 23, existing.hour) : existing.hour;
  const minute =
    patch.minute !== undefined ? clampInt(patch.minute, 0, 59, existing.minute) : existing.minute;
  const dayOfWeek =
    patch.dayOfWeek !== undefined ? parseDayOfWeek(patch.dayOfWeek, existing.dayOfWeek) : existing.dayOfWeek;
  const offlinePolicy =
    patch.offlinePolicy !== undefined
      ? normalizeOfflinePolicy(patch.offlinePolicy)
      : existing.offlinePolicy;
  const model = patch.model !== undefined ? patch.model.trim() || undefined : existing.model;
  const enabled = patch.enabled !== undefined ? Boolean(patch.enabled) : existing.enabled;

  const scheduleChanged =
    cadence !== existing.cadence ||
    hour !== existing.hour ||
    minute !== existing.minute ||
    dayOfWeek !== existing.dayOfWeek ||
    (enabled && !existing.enabled);

  const updated: Routine = {
    ...existing,
    name: nextName.slice(0, 80),
    prompt: nextPrompt,
    cadence,
    hour,
    minute,
    dayOfWeek,
    model,
    enabled,
    offlinePolicy,
    updatedAt: now,
    nextRunAt: scheduleChanged
      ? computeNextRunAt({ cadence, hour, minute, dayOfWeek }, now)
      : existing.nextRunAt,
    queuedAt: enabled ? existing.queuedAt : undefined,
  };

  return {
    routines: routines.map((r) => (r.id === existing.id ? updated : r)),
    updated,
  };
}

export function deleteRoutineEntry(
  routines: Routine[],
  target: string
): { routines: Routine[]; deleted: Routine | null } {
  const existing = findRoutineByTarget(routines, target);
  if (!existing) return { routines, deleted: null };
  return {
    routines: routines.filter((r) => r.id !== existing.id),
    deleted: existing,
  };
}

export interface DueEvaluationResult {
  /** Routines that should execute right now (either newly due or previously queued when online). */
  toRun: Array<{ routine: Routine; trigger: 'scheduled' | 'queued_retry' }>;
  /** Routines that became due while Ollama is offline and should be queued. */
  toQueue: Routine[];
  /** Routines that became due while Ollama is offline with policy='skip'. */
  toSkip: Routine[];
}

/**
 * Pure scheduler tick evaluator: decides which enabled routines are due to run,
 * queue, or skip based on current time and Ollama availability.
 */
export function evaluateDueRoutines(params: {
  routines: Routine[];
  now: number;
  canRunModel: boolean;
  runningRoutineIds?: ReadonlySet<string>;
}): DueEvaluationResult {
  const { routines, now, canRunModel, runningRoutineIds } = params;
  const toRun: DueEvaluationResult['toRun'] = [];
  const toQueue: Routine[] = [];
  const toSkip: Routine[] = [];

  for (const routine of routines) {
    if (!routine.enabled) continue;
    if (runningRoutineIds?.has(routine.id)) continue;

    const isDue = routine.nextRunAt <= now;
    const isQueued = typeof routine.queuedAt === 'number';

    if (canRunModel) {
      if (isQueued) {
        toRun.push({ routine, trigger: 'queued_retry' });
      } else if (isDue) {
        toRun.push({ routine, trigger: 'scheduled' });
      }
    } else if (isDue) {
      if (routine.offlinePolicy === 'queue') {
        toQueue.push(routine);
      } else {
        toSkip.push(routine);
      }
    }
  }

  return { toRun, toQueue, toSkip };
}

export function appendRoutineRun(runs: RoutineRun[], run: RoutineRun): RoutineRun[] {
  return [run, ...runs].slice(0, MAX_ROUTINE_RUNS);
}

export function updateRoutineRun(
  runs: RoutineRun[],
  runId: string,
  patch: Partial<RoutineRun>
): RoutineRun[] {
  return runs.map((r) => (r.id === runId ? { ...r, ...patch } : r));
}

export function loadRoutines(storage?: Pick<Storage, 'getItem'>): Routine[] {
  try {
    const store = storage ?? (typeof localStorage !== 'undefined' ? localStorage : undefined);
    if (!store) return [];
    const raw = store.getItem(ROUTINES_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const now = Date.now();
    return parsed
      .filter((item): item is Routine => Boolean(item && typeof item.id === 'string' && typeof item.name === 'string'))
      .map((item) => {
        const cadence = normalizeCadence(item.cadence);
        const hour = clampInt(item.hour, 0, 23, 9);
        const minute = clampInt(item.minute, 0, 59, 0);
        const dayOfWeek = parseDayOfWeek(item.dayOfWeek, 1);
        return {
          ...item,
          cadence,
          hour,
          minute,
          dayOfWeek,
          offlinePolicy: normalizeOfflinePolicy(item.offlinePolicy),
          enabled: item.enabled !== false,
          nextRunAt:
            typeof item.nextRunAt === 'number' && Number.isFinite(item.nextRunAt)
              ? item.nextRunAt
              : computeNextRunAt({ cadence, hour, minute, dayOfWeek }, now),
        };
      });
  } catch {
    return [];
  }
}

export function saveRoutines(routines: Routine[], storage?: Pick<Storage, 'setItem'>): void {
  try {
    const store = storage ?? (typeof localStorage !== 'undefined' ? localStorage : undefined);
    if (!store) return;
    store.setItem(ROUTINES_STORAGE_KEY, JSON.stringify(routines));
  } catch {
    // ignore quota errors
  }
}

export function loadRoutineRuns(storage?: Pick<Storage, 'getItem'>): RoutineRun[] {
  try {
    const store = storage ?? (typeof localStorage !== 'undefined' ? localStorage : undefined);
    if (!store) return [];
    const raw = store.getItem(ROUTINE_RUNS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.slice(0, MAX_ROUTINE_RUNS);
  } catch {
    return [];
  }
}

export function saveRoutineRuns(runs: RoutineRun[], storage?: Pick<Storage, 'setItem'>): void {
  try {
    const store = storage ?? (typeof localStorage !== 'undefined' ? localStorage : undefined);
    if (!store) return;
    store.setItem(ROUTINE_RUNS_STORAGE_KEY, JSON.stringify(runs.slice(0, MAX_ROUTINE_RUNS)));
  } catch {
    // ignore quota errors
  }
}
