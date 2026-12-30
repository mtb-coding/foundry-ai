import type {
  InferenceSettings,
  MemoryEntry,
  ModelProfile,
  Routine,
  RoutineRun,
  SkillEntry,
  StudioProject,
  StudioSession,
} from '../types/harness';
import { foundryAuthHeaders } from './foundryAuth';
import {
  createSessionSaver,
  mergeUnsavedSessions,
  type SessionSaveProblem,
} from './sessionSaver';
import type { ThemePreference } from './studioTheme';

export interface HistorySearchHit {
  sessionId: string;
  sessionTitle: string;
  messageId: string;
  role: string;
  snippet: string;
  timestamp: number;
}

export interface HydratedPersistenceState {
  engine: 'sqlite' | 'indexeddb' | 'localstorage';
  ftsEnabled: boolean;
  sessions?: StudioSession[];
  /** IDs in `sessions` that the server does not hold in this version yet. */
  unsavedSessionIds?: string[];
  routines?: Routine[];
  routineRuns?: RoutineRun[];
  settings?: Partial<InferenceSettings>;
  memories?: MemoryEntry[];
  projects?: StudioProject[];
  skills?: SkillEntry[];
  profiles?: ModelProfile[];
  activeSessionId?: string;
  theme?: ThemePreference;
  themePreset?: string;
}

const IDB_NAME = 'foundry-studio-db';
const IDB_STORE = 'kv';
const IDB_VERSION = 1;

let cachedIdbPromise: Promise<IDBDatabase | null> | null = null;

function openIndexedDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  if (cachedIdbPromise) return cachedIdbPromise;
  cachedIdbPromise = new Promise((resolve) => {
    try {
      const req = indexedDB.open(IDB_NAME, IDB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          db.createObjectStore(IDB_STORE);
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        db.onclose = () => {
          cachedIdbPromise = null;
        };
        db.onversionchange = () => {
          try {
            db.close();
          } catch {
            // ignore
          }
          cachedIdbPromise = null;
        };
        resolve(db);
      };
      req.onerror = () => {
        cachedIdbPromise = null;
        resolve(null);
      };
    } catch {
      cachedIdbPromise = null;
      resolve(null);
    }
  });
  return cachedIdbPromise;
}

async function idbGet<T = unknown>(key: string): Promise<T | null> {
  const db = await openIndexedDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).get(key);
      req.onsuccess = () => resolve((req.result as T) ?? null);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function idbSet(key: string, value: unknown): Promise<void> {
  const db = await openIndexedDb();
  if (!db) return;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).put(value, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

async function idbUpdate<T>(key: string, update: (current: T | null) => T): Promise<void> {
  const db = await openIndexedDb();
  if (!db) return;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      const store = tx.objectStore(IDB_STORE);
      const req = store.get(key);
      req.onsuccess = () => {
        store.put(update((req.result as T) ?? null), key);
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
}

const UNSAVED_SESSIONS_KEY = 'foundry_unsaved_sessions_v1';
const UNSAVED_TRACKING_KEY = 'foundry_unsaved_tracking_v1';

/**
 * Sessions the browser holds that the server never confirmed. Versions without tracking
 * dropped failed saves silently, so the first load also checks the full browser copy.
 */
async function readUnsavedSessions(): Promise<StudioSession[]> {
  const stashed = Object.values(
    (await idbGet<Record<string, StudioSession>>(UNSAVED_SESSIONS_KEY)) || {}
  );
  if (await idbGet<boolean>(UNSAVED_TRACKING_KEY)) return stashed;
  const browserCopy = (await idbGet<StudioSession[]>(PERSISTENCE_KEYS.sessions)) || [];
  await idbSet(UNSAVED_TRACKING_KEY, true);
  return [...(Array.isArray(browserCopy) ? browserCopy : []), ...stashed];
}

function readLegacyLocalStorageJson<T>(key: string): T | null {
  if (typeof localStorage === 'undefined') return null;
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export const PERSISTENCE_KEYS = {
  settings: 'foundry_settings_v1',
  sessions: 'foundry_sessions_v1',
  activeSessionId: 'foundry_active_session_v1',
  memories: 'foundry_memories_v1',
  routines: 'foundry_routines_v1',
  routineRuns: 'foundry_routine_runs_v1',
  projects: 'foundry.projects.v1',
  skills: 'foundry.skills.v1',
  profiles: 'foundry.customProfiles.v1',
  theme: 'foundry_theme_v1',
  themePreset: 'foundry_theme_preset_v1',
  activeModel: 'foundry-active-model',
} as const;

let serverStorageAvailable: boolean | null = null;

/**
 * Hydrates persisted state from SQLite on the Foundry backend (preferred), falling back
 * to IndexedDB, and automatically migrating any legacy localStorage records on first run.
 */
export async function hydratePersistenceState(): Promise<HydratedPersistenceState> {
  const legacySessions = readLegacyLocalStorageJson<StudioSession[]>(PERSISTENCE_KEYS.sessions);
  const legacyRoutines = readLegacyLocalStorageJson<Routine[]>(PERSISTENCE_KEYS.routines);
  const legacyRoutineRuns = readLegacyLocalStorageJson<RoutineRun[]>(PERSISTENCE_KEYS.routineRuns);
  const legacyKv: Record<string, unknown> = {};
  const legacySettings = readLegacyLocalStorageJson<Partial<InferenceSettings>>(PERSISTENCE_KEYS.settings);
  if (legacySettings) legacyKv[PERSISTENCE_KEYS.settings] = legacySettings;
  const legacyMemories = readLegacyLocalStorageJson<MemoryEntry[]>(PERSISTENCE_KEYS.memories);
  if (legacyMemories) legacyKv[PERSISTENCE_KEYS.memories] = legacyMemories;
  if (legacyRoutineRuns) legacyKv[PERSISTENCE_KEYS.routineRuns] = legacyRoutineRuns;
  const legacyProjects = readLegacyLocalStorageJson<StudioProject[]>(PERSISTENCE_KEYS.projects);
  if (legacyProjects) legacyKv[PERSISTENCE_KEYS.projects] = legacyProjects;
  const legacySkills = readLegacyLocalStorageJson<SkillEntry[]>(PERSISTENCE_KEYS.skills);
  if (legacySkills) legacyKv[PERSISTENCE_KEYS.skills] = legacySkills;
  const legacyProfiles = readLegacyLocalStorageJson<ModelProfile[]>(PERSISTENCE_KEYS.profiles);
  if (legacyProfiles) legacyKv[PERSISTENCE_KEYS.profiles] = legacyProfiles;
  if (typeof localStorage !== 'undefined') {
    const activeId = localStorage.getItem(PERSISTENCE_KEYS.activeSessionId);
    if (activeId) legacyKv[PERSISTENCE_KEYS.activeSessionId] = activeId;
    const theme = localStorage.getItem(PERSISTENCE_KEYS.theme);
    if (theme === 'light' || theme === 'dark') legacyKv[PERSISTENCE_KEYS.theme] = theme;
  }

  // 1. Try server-side SQLite first
  try {
    const res = await fetch('/api/storage/state', {
      headers: { ...foundryAuthHeaders() },
    });
    if (res.ok) {
      let data = (await res.json()) as {
        ok?: boolean;
        ftsEnabled?: boolean;
        sessions?: StudioSession[];
        routines?: Routine[];
        kv?: Record<string, unknown>;
      };
      if (data.ok) {
        serverStorageAvailable = true;
        const needsMigration =
          ((!data.sessions || data.sessions.length === 0) && legacySessions && legacySessions.length > 0) ||
          ((!data.routines || data.routines.length === 0) && legacyRoutines && legacyRoutines.length > 0) ||
          (Object.keys(data.kv || {}).length === 0 && Object.keys(legacyKv).length > 0);

        if (needsMigration) {
          const migRes = await fetch('/api/storage/migrate', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...foundryAuthHeaders() },
            body: JSON.stringify({
              sessions: legacySessions || undefined,
              routines: legacyRoutines || undefined,
              kv: legacyKv,
            }),
          });
          if (migRes.ok) {
            const migData = (await migRes.json()) as typeof data;
            if (migData.ok) data = migData;
          }
        }

        const kv = data.kv || {};
        const { sessions, recoveredIds } = mergeUnsavedSessions(
          Array.isArray(data.sessions) ? data.sessions : [],
          await readUnsavedSessions()
        );
        return {
          engine: 'sqlite',
          ftsEnabled: Boolean(data.ftsEnabled),
          sessions: sessions.length > 0 ? sessions : undefined,
          unsavedSessionIds: recoveredIds,
          routines: Array.isArray(data.routines) ? data.routines : undefined,
          routineRuns: Array.isArray(kv[PERSISTENCE_KEYS.routineRuns])
            ? (kv[PERSISTENCE_KEYS.routineRuns] as RoutineRun[])
            : undefined,
          settings: kv[PERSISTENCE_KEYS.settings] as Partial<InferenceSettings> | undefined,
          memories: Array.isArray(kv[PERSISTENCE_KEYS.memories])
            ? (kv[PERSISTENCE_KEYS.memories] as MemoryEntry[])
            : undefined,
          projects: Array.isArray(kv[PERSISTENCE_KEYS.projects])
            ? (kv[PERSISTENCE_KEYS.projects] as StudioProject[])
            : undefined,
          skills: Array.isArray(kv[PERSISTENCE_KEYS.skills])
            ? (kv[PERSISTENCE_KEYS.skills] as SkillEntry[])
            : undefined,
          profiles: Array.isArray(kv[PERSISTENCE_KEYS.profiles])
            ? (kv[PERSISTENCE_KEYS.profiles] as ModelProfile[])
            : undefined,
          activeSessionId:
            typeof kv[PERSISTENCE_KEYS.activeSessionId] === 'string'
              ? (kv[PERSISTENCE_KEYS.activeSessionId] as string)
              : undefined,
          theme:
            kv[PERSISTENCE_KEYS.theme] === 'light' ||
            kv[PERSISTENCE_KEYS.theme] === 'dark' ||
            kv[PERSISTENCE_KEYS.theme] === 'system'
              ? (kv[PERSISTENCE_KEYS.theme] as ThemePreference)
              : undefined,
          themePreset:
            typeof kv[PERSISTENCE_KEYS.themePreset] === 'string'
              ? (kv[PERSISTENCE_KEYS.themePreset] as string)
              : undefined,
        };
      }
    }
  } catch {
    serverStorageAvailable = false;
  }

  // 2. Fall back to IndexedDB (no 5 MB localStorage cap)
  try {
    const idbSessions = await idbGet<StudioSession[]>(PERSISTENCE_KEYS.sessions);
    const idbRoutines = await idbGet<Routine[]>(PERSISTENCE_KEYS.routines);
    const idbRoutineRuns = await idbGet<RoutineRun[]>(PERSISTENCE_KEYS.routineRuns);
    const idbSettings = await idbGet<Partial<InferenceSettings>>(PERSISTENCE_KEYS.settings);
    const idbMemories = await idbGet<MemoryEntry[]>(PERSISTENCE_KEYS.memories);
    const idbProjects = await idbGet<StudioProject[]>(PERSISTENCE_KEYS.projects);
    const idbSkills = await idbGet<SkillEntry[]>(PERSISTENCE_KEYS.skills);
    const idbProfiles = await idbGet<ModelProfile[]>(PERSISTENCE_KEYS.profiles);
    const idbActiveId = await idbGet<string>(PERSISTENCE_KEYS.activeSessionId);
    const idbTheme = await idbGet<ThemePreference>(PERSISTENCE_KEYS.theme);
    const idbThemePreset = await idbGet<string>(PERSISTENCE_KEYS.themePreset);

    if (!idbSessions && legacySessions && legacySessions.length > 0) {
      await idbSet(PERSISTENCE_KEYS.sessions, legacySessions);
    }
    if (!idbRoutines && legacyRoutines && legacyRoutines.length > 0) {
      await idbSet(PERSISTENCE_KEYS.routines, legacyRoutines);
    }

    return {
      engine: typeof indexedDB !== 'undefined' ? 'indexeddb' : 'localstorage',
      ftsEnabled: false,
      sessions: idbSessions || legacySessions || undefined,
      routines: idbRoutines || legacyRoutines || undefined,
      routineRuns: idbRoutineRuns || legacyRoutineRuns || undefined,
      settings: idbSettings || legacySettings || undefined,
      memories: idbMemories || legacyMemories || undefined,
      projects: idbProjects || legacyProjects || undefined,
      skills: idbSkills || legacySkills || undefined,
      profiles: idbProfiles || legacyProfiles || undefined,
      activeSessionId: idbActiveId || (legacyKv[PERSISTENCE_KEYS.activeSessionId] as string | undefined),
      theme: idbTheme || (legacyKv[PERSISTENCE_KEYS.theme] as ThemePreference | undefined),
      themePreset:
        idbThemePreset ||
        (typeof legacyKv[PERSISTENCE_KEYS.themePreset] === 'string'
          ? (legacyKv[PERSISTENCE_KEYS.themePreset] as string)
          : undefined),
    };
  } catch {
    return {
      engine: 'localstorage',
      ftsEnabled: false,
    };
  }
}

let sessionProblemListener: ((problem: SessionSaveProblem | null) => void) | null = null;

export function onSessionSaveProblem(
  listener: (problem: SessionSaveProblem | null) => void
): () => void {
  sessionProblemListener = listener;
  return () => {
    if (sessionProblemListener === listener) sessionProblemListener = null;
  };
}

const sessionSaver = createSessionSaver({
  post: async ({ body }) => {
    try {
      const res = await fetch('/api/storage/sessions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...foundryAuthHeaders() },
        body,
      });
      if (res.ok) {
        serverStorageAvailable = true;
        return { ok: true, status: res.status };
      }
      const data = (await res.json().catch(() => null)) as { error?: string } | null;
      return { ok: false, status: res.status, error: data?.error || `HTTP ${res.status}` };
    } catch (err) {
      return { ok: false, status: 0, error: err instanceof Error ? err.message : undefined };
    }
  },
  stashUnsaved: (sessions) =>
    idbUpdate<Record<string, StudioSession>>(UNSAVED_SESSIONS_KEY, (current) => ({
      ...(current || {}),
      ...Object.fromEntries(sessions.map((s) => [s.id, s])),
    })),
  dropUnsaved: (ids) =>
    idbUpdate<Record<string, StudioSession>>(UNSAVED_SESSIONS_KEY, (current) => {
      const next = { ...(current || {}) };
      for (const id of ids) delete next[id];
      return next;
    }),
  onProblem: (problem) => sessionProblemListener?.(problem),
});

/** Records sessions loaded from the server, so only later changes are sent back. */
export function markSessionsSaved(sessions: readonly StudioSession[]): void {
  sessionSaver.markSaved(sessions);
}

export async function persistSessions(sessions: StudioSession[]): Promise<void> {
  await idbSet(PERSISTENCE_KEYS.sessions, sessions);
  await sessionSaver.save(sessions);
}

export async function persistRoutines(routines: Routine[]): Promise<void> {
  void idbSet(PERSISTENCE_KEYS.routines, routines);
  if (serverStorageAvailable !== false) {
    try {
      const res = await fetch('/api/storage/routines', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...foundryAuthHeaders() },
        body: JSON.stringify({ routines }),
      });
      if (res.ok) {
        serverStorageAvailable = true;
      }
    } catch {
      // Ignore offline write
    }
  }
}

export async function fetchServerRoutinesState(): Promise<{
  routines: Routine[];
  routineRuns: RoutineRun[];
} | null> {
  if (serverStorageAvailable === false) return null;
  try {
    const res = await fetch('/api/storage/routines', {
      headers: { ...foundryAuthHeaders() },
    });
    if (!res.ok) return null;
    const data = (await res.json()) as {
      ok?: boolean;
      routines?: Routine[];
      routineRuns?: RoutineRun[];
    };
    if (!data.ok || !Array.isArray(data.routines)) return null;
    return {
      routines: data.routines,
      routineRuns: Array.isArray(data.routineRuns) ? data.routineRuns : [],
    };
  } catch {
    return null;
  }
}

export async function fetchServerRoutines(): Promise<Routine[] | null> {
  const state = await fetchServerRoutinesState();
  return state ? state.routines : null;
}

export async function persistKv(key: string, value: unknown): Promise<void> {
  void idbSet(key, value);
  if (serverStorageAvailable !== false) {
    try {
      await fetch(`/api/storage/kv/${encodeURIComponent(key)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...foundryAuthHeaders() },
        body: JSON.stringify({ value }),
      });
    } catch {
      // Ignore offline write
    }
  }
}

/**
 * Local in-memory full-text search fallback across all sessions and messages.
 */
export function searchSessionsLocally(
  query: string,
  sessions: readonly StudioSession[],
  limit = 25
): HistorySearchHit[] {
  const trimmed = query.trim();
  if (!trimmed) return [];
  const terms = trimmed
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
  if (terms.length === 0) return [];

  const hits: HistorySearchHit[] = [];
  for (const session of sessions) {
    const titleLower = (session.title || '').toLowerCase();
    for (const msg of session.messages || []) {
      const content = msg.content || '';
      const haystack = `${titleLower}\n${content.toLowerCase()}`;
      if (terms.every((t) => haystack.includes(t))) {
        const clean = content.replace(/\s+/g, ' ').trim();
        const firstIdx = clean.toLowerCase().indexOf(terms[0]);
        const start = firstIdx > 45 ? firstIdx - 45 : 0;
        const end = Math.min(clean.length, start + 180);
        const snippet = `${start > 0 ? '…' : ''}${clean.slice(start, end)}${end < clean.length ? '…' : ''}`;
        hits.push({
          sessionId: session.id,
          sessionTitle: session.title || 'Untitled',
          messageId: msg.id,
          role: msg.role,
          snippet: snippet || session.title,
          timestamp: msg.createdAt || session.updatedAt,
        });
      }
    }
  }

  return hits.sort((a, b) => b.timestamp - a.timestamp).slice(0, limit);
}

/**
 * Queries SQLite FTS5 on the server when available, falling back seamlessly to local full-text search.
 */
export async function searchHistoryFullText(
  query: string,
  fallbackSessions: readonly StudioSession[],
  limit = 25
): Promise<HistorySearchHit[]> {
  const trimmed = query.trim();
  if (!trimmed) return [];

  if (serverStorageAvailable !== false) {
    try {
      const res = await fetch(
        `/api/storage/search?q=${encodeURIComponent(trimmed)}&limit=${encodeURIComponent(String(limit))}`,
        { headers: { ...foundryAuthHeaders() } }
      );
      if (res.ok) {
        const data = (await res.json()) as { ok?: boolean; hits?: HistorySearchHit[] };
        if (data.ok && Array.isArray(data.hits)) {
          return data.hits;
        }
      }
    } catch {
      // Fall through to local search
    }
  }

  return searchSessionsLocally(trimmed, fallbackSessions, limit);
}
