import type { StudioSession } from '../types/harness';

export interface SessionSaveRequest {
  /** JSON body for POST /api/storage/sessions. */
  body: string;
}

export interface SessionSaveResponse {
  ok: boolean;
  /** HTTP status, or 0 when the server could not be reached. */
  status: number;
  error?: string;
}

export interface SessionSaveProblem {
  reason: 'too_large' | 'unreachable' | 'error';
  sessionTitles: string[];
  detail?: string;
}

export interface SessionSaverDeps {
  post: (request: SessionSaveRequest) => Promise<SessionSaveResponse>;
  /** Stores unsaved sessions in the browser so a reload can recover them. */
  stashUnsaved: (sessions: StudioSession[]) => Promise<void>;
  dropUnsaved: (sessionIds: string[]) => Promise<void>;
  onProblem: (problem: SessionSaveProblem | null) => void;
  scheduleRetry?: (retry: () => void) => void;
  maxBatchChars?: number;
}

export interface SessionSaver {
  /** Records sessions the server already holds, so they are not sent again until they change. */
  markSaved: (sessions: readonly StudioSession[]) => void;
  save: (sessions: StudioSession[]) => Promise<void>;
}

const DEFAULT_MAX_BATCH_CHARS = 8_000_000;
const RETRY_DELAY_MS = 15_000;

/**
 * Saves only the sessions that changed since the server last confirmed them, and deletes
 * only sessions this tab knew about and then removed. Sending the full list instead would
 * let a stale tab delete sessions another tab created.
 *
 * Sessions are compared by reference, which relies on session state being immutable.
 */
export function createSessionSaver(deps: SessionSaverDeps): SessionSaver {
  const maxBatchChars = deps.maxBatchChars ?? DEFAULT_MAX_BATCH_CHARS;
  const scheduleRetry =
    deps.scheduleRetry ?? ((retry: () => void) => void setTimeout(retry, RETRY_DELAY_MS));

  const saved = new Map<string, StudioSession>();
  const stashedIds = new Set<string>();
  const rejectedAsTooLarge = new Map<string, StudioSession>();
  let queued: StudioSession[] | null = null;
  let latest: StudioSession[] = [];
  let inFlight = false;
  let retryPending = false;

  const buildBatches = (dirty: StudioSession[]) => {
    const batches: Array<{ sessions: StudioSession[]; parts: string[] }> = [];
    let size = 0;
    for (const session of dirty) {
      const part = JSON.stringify(session);
      const current = batches[batches.length - 1];
      if (current && size + part.length <= maxBatchChars) {
        current.sessions.push(session);
        current.parts.push(part);
        size += part.length;
      } else {
        batches.push({ sessions: [session], parts: [part] });
        size = part.length;
      }
    }
    return batches;
  };

  const saveOnce = async (sessions: StudioSession[]): Promise<void> => {
    const currentIds = new Set(sessions.map((s) => s.id));
    const changed = sessions.filter((s) => saved.get(s.id) !== s);
    const tooLarge = changed.filter((s) => rejectedAsTooLarge.get(s.id) === s);
    const dirty = changed.filter((s) => rejectedAsTooLarge.get(s.id) !== s);
    const deletedIds = Array.from(saved.keys()).filter((id) => !currentIds.has(id));

    const abandoned = Array.from(stashedIds).filter((id) => !currentIds.has(id));
    if (abandoned.length > 0) {
      abandoned.forEach((id) => stashedIds.delete(id));
      await deps.dropUnsaved(abandoned);
    }
    if (dirty.length > 0) {
      dirty.forEach((s) => stashedIds.add(s.id));
      await deps.stashUnsaved(dirty);
    }

    const failed: StudioSession[] = [];
    let failure: SessionSaveResponse | null = null;

    for (const batch of buildBatches(dirty)) {
      // The server may hold a newer copy of a session this tab never confirmed.
      const ifNewer = batch.sessions.filter((s) => !saved.has(s.id)).map((s) => s.id);
      const response = await deps.post({
        body: `{"sessions":[${batch.parts.join(',')}],"ifNewer":${JSON.stringify(ifNewer)}}`,
      });
      if (response.ok) {
        for (const session of batch.sessions) {
          saved.set(session.id, session);
          rejectedAsTooLarge.delete(session.id);
          stashedIds.delete(session.id);
        }
        await deps.dropUnsaved(batch.sessions.map((s) => s.id));
      } else if (response.status === 413) {
        for (const session of batch.sessions) {
          rejectedAsTooLarge.set(session.id, session);
          tooLarge.push(session);
        }
      } else {
        failed.push(...batch.sessions);
        failure = response;
      }
    }

    if (deletedIds.length > 0) {
      const response = await deps.post({ body: JSON.stringify({ sessions: [], deletedIds }) });
      if (response.ok) {
        deletedIds.forEach((id) => saved.delete(id));
      } else {
        failure = failure ?? response;
      }
    }

    if (failure) {
      deps.onProblem({
        reason: failure.status === 0 ? 'unreachable' : 'error',
        sessionTitles: failed.map((s) => s.title || 'Untitled'),
        detail: failure.error,
      });
      if (!retryPending) {
        retryPending = true;
        scheduleRetry(() => {
          retryPending = false;
          void save(latest);
        });
      }
    } else if (tooLarge.length > 0) {
      deps.onProblem({
        reason: 'too_large',
        sessionTitles: tooLarge.map((s) => s.title || 'Untitled'),
      });
    } else {
      deps.onProblem(null);
    }
  };

  const save = async (sessions: StudioSession[]): Promise<void> => {
    latest = sessions;
    queued = sessions;
    if (inFlight) return;
    inFlight = true;
    try {
      while (queued !== null) {
        const next: StudioSession[] = queued;
        queued = null;
        await saveOnce(next);
      }
    } finally {
      inFlight = false;
    }
  };

  return {
    markSaved: (sessions) => {
      for (const session of sessions) saved.set(session.id, session);
    },
    save,
  };
}

/**
 * Combines the server's sessions with copies the browser could not confirm as saved.
 * An unsaved copy wins unless the server has a newer version of that session.
 */
export function mergeUnsavedSessions(
  serverSessions: readonly StudioSession[],
  unsaved: readonly StudioSession[]
): { sessions: StudioSession[]; recoveredIds: string[] } {
  const recovered = new Map<string, StudioSession>();
  const serverById = new Map(serverSessions.map((s) => [s.id, s]));
  for (const session of unsaved) {
    if (!session?.id || !Array.isArray(session.messages)) continue;
    const stored = serverById.get(session.id);
    if (stored && (stored.updatedAt || 0) > (session.updatedAt || 0)) continue;
    recovered.set(session.id, session);
  }
  if (recovered.size === 0) return { sessions: [...serverSessions], recoveredIds: [] };

  const merged = serverSessions.map((s) => recovered.get(s.id) ?? s);
  for (const session of recovered.values()) {
    if (!serverById.has(session.id)) merged.push(session);
  }
  merged.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  return { sessions: merged, recoveredIds: Array.from(recovered.keys()) };
}
