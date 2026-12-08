import type { StudioSession } from '../types/harness';

export interface ToggleIncognitoResult {
  sessions: StudioSession[];
  activeSessionId: string;
  enteringIncognito: boolean;
  /** Non-incognito session ID to return to when toggling incognito off later. */
  returnSessionId: string | null;
  /** Any removed incognito session IDs (so queues/timers can be cleaned up). */
  removedSessionIds: string[];
}

/**
 * Pure state transition for the single-session Incognito toggle.
 * - Guarantees at most ONE temporary incognito session can ever exist.
 * - Clicking while in a normal session enters a single incognito session and records returnSessionId.
 * - Clicking while already in incognito exits cleanly back to the previous normal session and discards the temporary session.
 */
export function toggleIncognitoSession(params: {
  sessions: StudioSession[];
  activeSessionId: string;
  returnSessionId: string | null;
  createIncognitoSession: () => StudioSession;
  createFallbackSession: () => StudioSession;
}): ToggleIncognitoResult {
  const {
    sessions,
    activeSessionId,
    returnSessionId,
    createIncognitoSession,
    createFallbackSession,
  } = params;

  const active = sessions.find((s) => s.id === activeSessionId) || sessions[0];
  const currentlyIncognito = Boolean(active?.incognito);

  if (currentlyIncognito) {
    const removedSessionIds = sessions.filter((s) => s.incognito).map((s) => s.id);
    const nonIncognito = sessions.filter((s) => !s.incognito);
    if (nonIncognito.length === 0) {
      const fallback = createFallbackSession();
      return {
        sessions: [fallback],
        activeSessionId: fallback.id,
        enteringIncognito: false,
        returnSessionId: null,
        removedSessionIds,
      };
    }
    const returnTarget =
      (returnSessionId && nonIncognito.find((s) => s.id === returnSessionId)) ||
      nonIncognito[0];
    return {
      sessions: nonIncognito,
      activeSessionId: returnTarget.id,
      enteringIncognito: false,
      returnSessionId: null,
      removedSessionIds,
    };
  }

  // Entering incognito: enforce at most 1 incognito session (reuse if one already exists, else create)
  const existingIncognito = sessions.find((s) => s.incognito);
  const nonIncognito = sessions.filter((s) => !s.incognito);
  const savedReturnId = active && !active.incognito ? active.id : nonIncognito[0]?.id || null;

  if (existingIncognito) {
    const extraRemoved = sessions
      .filter((s) => s.incognito && s.id !== existingIncognito.id)
      .map((s) => s.id);
    return {
      sessions: [existingIncognito, ...nonIncognito],
      activeSessionId: existingIncognito.id,
      enteringIncognito: true,
      returnSessionId: savedReturnId,
      removedSessionIds: extraRemoved,
    };
  }

  const freshIncognito: StudioSession = {
    ...createIncognitoSession(),
    title: 'Incognito',
    incognito: true,
  };

  return {
    sessions: [freshIncognito, ...nonIncognito],
    activeSessionId: freshIncognito.id,
    enteringIncognito: true,
    returnSessionId: savedReturnId,
    removedSessionIds: [],
  };
}
