import type {
  Routine,
  RoutineCadence,
  RoutineOfflinePolicy,
  RoutineRun,
  RoutineWorkspaceScope,
  StudioSession,
  WorkspaceFile,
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
  workspaceScope?: RoutineWorkspaceScope;
  workspaceSessionId?: string;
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

export function normalizeWorkspaceScope(value: unknown): RoutineWorkspaceScope {
  const clean = String(value || '')
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');
  if (
    clean === 'all_readonly' ||
    clean === 'all_read_only' ||
    clean === 'all' ||
    clean === 'all_sessions' ||
    clean === 'readonly' ||
    clean === 'read_only'
  ) {
    return 'all_readonly';
  }
  if (clean === 'session' || clean === 'specific' || clean === 'specific_session' || clean === 'linked') {
    return 'session';
  }
  return 'none';
}

export function formatRoutineWorkspaceScope(
  routine: Pick<Routine, 'workspaceScope' | 'workspaceSessionId'>,
  sessions: Array<Pick<StudioSession, 'id' | 'title'>> = []
): string {
  const scope = normalizeWorkspaceScope(routine.workspaceScope);
  if (scope === 'all_readonly') {
    return 'All sessions (read-only)';
  }
  if (scope === 'session') {
    if (!routine.workspaceSessionId) return 'Linked session (not selected)';
    const matched = sessions.find((s) => s.id === routine.workspaceSessionId);
    return matched ? `Session: ${matched.title}` : 'Linked session (missing)';
  }
  return 'No workspace access';
}

function slugifySessionTitle(title: string): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 36);
  return slug || 'session';
}

export interface ResolvedRoutineWorkspace {
  scope: RoutineWorkspaceScope;
  files: Record<string, WorkspaceFile>;
  readOnly: boolean;
  accessDisabled: boolean;
  linkedSessionId?: string;
  linkedSessionTitle?: string;
  sessionCount: number;
  fileCount: number;
  /** Human-readable & model-readable summary of workspace access. */
  scopeNote: string;
}

/**
 * Resolves the workspace files and permissions exposed to a routine at execution time.
 */
export function resolveRoutineWorkspace(
  routine: Pick<Routine, 'workspaceScope' | 'workspaceSessionId'>,
  sessions: Array<Pick<StudioSession, 'id' | 'title' | 'updatedAt' | 'files'>>
): ResolvedRoutineWorkspace {
  const scope = normalizeWorkspaceScope(routine.workspaceScope);

  if (scope === 'none') {
    return {
      scope: 'none',
      files: {},
      readOnly: true,
      accessDisabled: true,
      sessionCount: 0,
      fileCount: 0,
      scopeNote:
        'Workspace access is disabled for this routine (isolated from chat session workspaces).',
    };
  }

  if (scope === 'session') {
    const target = routine.workspaceSessionId?.trim();
    const matched = target
      ? sessions.find((s) => s.id === target) ||
        sessions.find((s) => s.title.toLowerCase() === target.toLowerCase())
      : undefined;
    if (!matched) {
      return {
        scope: 'session',
        files: {},
        readOnly: true,
        accessDisabled: false,
        sessionCount: 0,
        fileCount: 0,
        scopeNote:
          'This routine is linked to a chat session that no longer exists (0 files available).',
      };
    }
    const files: Record<string, WorkspaceFile> = { ...matched.files };
    const fileCount = Object.keys(files).length;
    return {
      scope: 'session',
      files,
      readOnly: false,
      accessDisabled: false,
      linkedSessionId: matched.id,
      linkedSessionTitle: matched.title,
      sessionCount: 1,
      fileCount,
      scopeNote: `Workspace access is linked to session "${matched.title}" (${matched.id}) with ${fileCount} file${fileCount === 1 ? '' : 's'}. You can inspect files with list_files, find_files, search_code, and read_file, or update files in this session with write_file / patch_file.`,
    };
  }

  // scope === 'all_readonly'
  const sortedSessions = [...sessions].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  const files: Record<string, WorkspaceFile> = {};
  const sessionLines: string[] = [];
  let sessionsWithFiles = 0;

  for (const session of sortedSessions) {
    const entries = Object.entries(session.files || {});
    const shortId = session.id.replace(/[^a-zA-Z0-9]/g, '').slice(-6) || 'sess';
    const prefix = `sessions/${slugifySessionTitle(session.title)}__${shortId}`;
    if (entries.length > 0) sessionsWithFiles += 1;
    sessionLines.push(`- ${prefix}/  ("${session.title}", ${entries.length} file${entries.length === 1 ? '' : 's'})`);
    for (const [rawPath, file] of entries) {
      const cleanPath = rawPath.replace(/^\/+/, '');
      const virtualPath = `${prefix}/${cleanPath}`;
      files[virtualPath] = {
        ...file,
        path: virtualPath,
      };
    }
  }

  const fileCount = Object.keys(files).length;
  const sessionIndex =
    sessionLines.length > 0
      ? `\nSession workspace directories:\n${sessionLines.join('\n')}`
      : '';
  return {
    scope: 'all_readonly',
    files,
    readOnly: true,
    accessDisabled: false,
    sessionCount: sortedSessions.length,
    fileCount,
    scopeNote: `Read-only workspace access across ALL ${sortedSessions.length} session${sortedSessions.length === 1 ? '' : 's'} (${sessionsWithFiles} with files, ${fileCount} total file${fileCount === 1 ? '' : 's'}). Files are namespaced under sessions/<session-slug>__<id>/<path>. Use list_files, find_files, search_code, and read_file to search and inspect files. File writes and deletions are disabled.${sessionIndex}`,
  };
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
  const workspaceScope = normalizeWorkspaceScope(input.workspaceScope);
  const workspaceSessionId =
    workspaceScope === 'session' ? input.workspaceSessionId?.trim() || undefined : undefined;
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
        workspaceScope,
        workspaceSessionId,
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
        workspaceScope,
        workspaceSessionId,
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
  const workspaceScope =
    patch.workspaceScope !== undefined
      ? normalizeWorkspaceScope(patch.workspaceScope)
      : normalizeWorkspaceScope(existing.workspaceScope);
  const workspaceSessionId =
    workspaceScope === 'session'
      ? patch.workspaceSessionId !== undefined
        ? patch.workspaceSessionId.trim() || undefined
        : existing.workspaceSessionId
      : undefined;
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
    workspaceScope,
    workspaceSessionId,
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
        const workspaceScope = normalizeWorkspaceScope(item.workspaceScope);
        return {
          ...item,
          cadence,
          hour,
          minute,
          dayOfWeek,
          offlinePolicy: normalizeOfflinePolicy(item.offlinePolicy),
          workspaceScope,
          workspaceSessionId:
            workspaceScope === 'session' && typeof item.workspaceSessionId === 'string'
              ? item.workspaceSessionId
              : undefined,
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

export const ROUTINE_LAST_SEEN_KEY = 'foundry-routines-last-seen-v1';
export const ROUTINE_NOTIFICATIONS_KEY = 'foundry-routines-notifications-v1';

export function isRoutineRunUnread(run: RoutineRun, lastSeenAt: number): boolean {
  if (run.status === 'running') return false;
  const ts = run.completedAt ?? run.startedAt;
  return ts > lastSeenAt;
}

export function countUnreadRoutineRuns(runs: RoutineRun[], lastSeenAt: number): number {
  let count = 0;
  for (const run of runs) {
    if (isRoutineRunUnread(run, lastSeenAt)) count += 1;
  }
  return count;
}

/**
 * Computes a last-seen watermark guaranteed to mark all current non-running
 * routine runs as read (even if a run timestamp matches or slightly exceeds `now`).
 */
export function computeLatestSeenTimestamp(
  runs: RoutineRun[],
  now: number = Date.now()
): number {
  let latest = now;
  for (const run of runs) {
    if (run.status === 'running') continue;
    const ts = run.completedAt ?? run.startedAt;
    if (Number.isFinite(ts) && ts > latest) {
      latest = ts;
    }
  }
  return latest;
}

export function loadRoutineLastSeenAt(storage?: Pick<Storage, 'getItem'>): number {
  try {
    const store = storage ?? (typeof localStorage !== 'undefined' ? localStorage : undefined);
    if (!store) return 0;
    const raw = store.getItem(ROUTINE_LAST_SEEN_KEY);
    const num = raw ? Number(raw) : 0;
    return Number.isFinite(num) && num > 0 ? num : 0;
  } catch {
    return 0;
  }
}

export function saveRoutineLastSeenAt(ts: number, storage?: Pick<Storage, 'setItem'>): void {
  try {
    const store = storage ?? (typeof localStorage !== 'undefined' ? localStorage : undefined);
    if (!store) return;
    store.setItem(ROUTINE_LAST_SEEN_KEY, String(Math.max(0, Math.trunc(ts))));
  } catch {
    // ignore
  }
}

export function loadRoutineNotificationsEnabled(storage?: Pick<Storage, 'getItem'>): boolean {
  try {
    const store = storage ?? (typeof localStorage !== 'undefined' ? localStorage : undefined);
    if (!store) return false;
    return store.getItem(ROUTINE_NOTIFICATIONS_KEY) === 'true';
  } catch {
    return false;
  }
}

export function saveRoutineNotificationsEnabled(
  enabled: boolean,
  storage?: Pick<Storage, 'setItem'>
): void {
  try {
    const store = storage ?? (typeof localStorage !== 'undefined' ? localStorage : undefined);
    if (!store) return;
    store.setItem(ROUTINE_NOTIFICATIONS_KEY, enabled ? 'true' : 'false');
  } catch {
    // ignore
  }
}

