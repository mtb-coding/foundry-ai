import type {
  InferenceSettings,
  MemoryEntry,
  Routine,
  RoutineRun,
  SkillEntry,
  StudioSession,
} from '../types/harness';

export type SessionMatchSource = 'title' | 'messages' | 'files' | 'artifacts';

export interface SessionSearchResult {
  session: StudioSession;
  matchedIn: SessionMatchSource[];
  matchLabel?: string;
}

/**
 * Sorts pinned sessions ahead of unpinned sessions (newest updatedAt first within each group)
 * and filters across titles, message text, workspace file paths, and artifact titles/IDs.
 */
export function sortAndFilterSessions(
  sessions: StudioSession[],
  rawQuery: string
): SessionSearchResult[] {
  const query = rawQuery.trim().toLowerCase();
  const sorted = [...sessions].sort((a, b) => {
    const pinDiff = Number(Boolean(b.pinned)) - Number(Boolean(a.pinned));
    if (pinDiff !== 0) return pinDiff;
    return (b.updatedAt || 0) - (a.updatedAt || 0);
  });

  if (!query) {
    return sorted.map((session) => ({ session, matchedIn: [] }));
  }

  const results: SessionSearchResult[] = [];
  for (const session of sorted) {
    const matchedIn: SessionMatchSource[] = [];
    let matchLabel: string | undefined;

    if ((session.title || '').toLowerCase().includes(query)) {
      matchedIn.push('title');
    }

    const matchedFile = Object.keys(session.files || {}).find((path) =>
      path.toLowerCase().includes(query)
    );
    if (matchedFile) {
      matchedIn.push('files');
      if (!matchLabel) matchLabel = `file: ${matchedFile}`;
    }

    let matchedArtifactTitle: string | undefined;
    for (const [id, list] of Object.entries(session.artifactVersions || {})) {
      const latest = list?.[list.length - 1]?.artifact;
      const title = latest?.title || id;
      if (title.toLowerCase().includes(query) || id.toLowerCase().includes(query)) {
        matchedArtifactTitle = title;
        break;
      }
    }
    if (matchedArtifactTitle) {
      matchedIn.push('artifacts');
      if (!matchLabel) matchLabel = `artifact: ${matchedArtifactTitle}`;
    }

    const matchedMsg = (session.messages || []).find((m) =>
      (m.content || '').toLowerCase().includes(query)
    );
    if (matchedMsg) {
      matchedIn.push('messages');
      if (!matchLabel) {
        const idx = matchedMsg.content.toLowerCase().indexOf(query);
        const start = Math.max(0, idx - 20);
        const snippet = matchedMsg.content
          .slice(start, start + 64)
          .replace(/\s+/g, ' ')
          .trim();
        matchLabel = `${start > 0 ? '…' : ''}${snippet}`;
      }
    }

    if (matchedIn.length > 0) {
      results.push({ session, matchedIn, matchLabel });
    }
  }

  return results;
}

export interface FoundryBackupBundle {
  version: 1;
  app: 'foundry';
  exportedAt: number;
  sessions: StudioSession[];
  memories: MemoryEntry[];
  routines: Routine[];
  routineRuns: RoutineRun[];
  skills?: SkillEntry[];
  settings?: Partial<InferenceSettings>;
}

export function createFoundryBackup(params: {
  sessions: StudioSession[];
  memories: MemoryEntry[];
  routines: Routine[];
  routineRuns: RoutineRun[];
  skills?: SkillEntry[];
  settings?: Partial<InferenceSettings>;
  now?: number;
}): FoundryBackupBundle {
  return {
    version: 1,
    app: 'foundry',
    exportedAt: params.now ?? Date.now(),
    sessions: params.sessions,
    memories: params.memories,
    routines: params.routines,
    routineRuns: params.routineRuns,
    skills: params.skills,
    settings: params.settings,
  };
}

export function parseFoundryBackup(
  rawJson: string
): { ok: true; bundle: FoundryBackupBundle } | { ok: false; error: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return { ok: false, error: 'Invalid JSON file.' };
  }

  if (!parsed || typeof parsed !== 'object') {
    return { ok: false, error: 'Backup file must contain a JSON object.' };
  }

  const obj = parsed as Record<string, unknown>;
  if (obj.app !== 'foundry' || obj.version !== 1) {
    return { ok: false, error: 'Unrecognized backup format (expected Foundry v1 backup).' };
  }

  const sessions = Array.isArray(obj.sessions)
    ? (obj.sessions.filter(
        (s) =>
          s &&
          typeof s === 'object' &&
          typeof (s as StudioSession).id === 'string' &&
          Array.isArray((s as StudioSession).messages)
      ) as StudioSession[])
    : [];

  const memories = Array.isArray(obj.memories)
    ? (obj.memories.filter(
        (m) =>
          m &&
          typeof m === 'object' &&
          typeof (m as MemoryEntry).id === 'string' &&
          typeof (m as MemoryEntry).title === 'string'
      ) as MemoryEntry[])
    : [];

  const routines = Array.isArray(obj.routines)
    ? (obj.routines.filter(
        (r) =>
          r &&
          typeof r === 'object' &&
          typeof (r as Routine).id === 'string' &&
          typeof (r as Routine).name === 'string'
      ) as Routine[])
    : [];

  const routineRuns = Array.isArray(obj.routineRuns)
    ? (obj.routineRuns.filter(
        (r) =>
          r &&
          typeof r === 'object' &&
          typeof (r as RoutineRun).id === 'string' &&
          typeof (r as RoutineRun).routineId === 'string'
      ) as RoutineRun[])
    : [];

  const skills = Array.isArray(obj.skills)
    ? (obj.skills.filter(
        (sk) =>
          sk &&
          typeof sk === 'object' &&
          typeof (sk as SkillEntry).id === 'string' &&
          typeof (sk as SkillEntry).name === 'string' &&
          typeof (sk as SkillEntry).instructions === 'string'
      ) as SkillEntry[])
    : undefined;

  const settings =
    obj.settings && typeof obj.settings === 'object'
      ? (obj.settings as Partial<InferenceSettings>)
      : undefined;

  if (
    sessions.length === 0 &&
    memories.length === 0 &&
    routines.length === 0 &&
    routineRuns.length === 0 &&
    (!skills || skills.length === 0)
  ) {
    return { ok: false, error: 'Backup file does not contain any restorable data.' };
  }

  return {
    ok: true,
    bundle: {
      version: 1,
      app: 'foundry',
      exportedAt: typeof obj.exportedAt === 'number' ? obj.exportedAt : Date.now(),
      sessions,
      memories,
      routines,
      routineRuns,
      ...(skills ? { skills } : {}),
      settings,
    },
  };
}

function mergeByIdWithTimestamp<T extends { id: string; updatedAt?: number; startedAt?: number }>(
  existing: T[],
  incoming: T[]
): T[] {
  const map = new Map<string, T>();
  for (const item of existing) {
    map.set(item.id, item);
  }
  for (const item of incoming) {
    const prev = map.get(item.id);
    if (!prev) {
      map.set(item.id, item);
    } else {
      const prevTs = prev.updatedAt ?? prev.startedAt ?? 0;
      const nextTs = item.updatedAt ?? item.startedAt ?? 0;
      if (nextTs >= prevTs) {
        map.set(item.id, item);
      }
    }
  }
  return Array.from(map.values()).sort(
    (a, b) => (b.updatedAt ?? b.startedAt ?? 0) - (a.updatedAt ?? a.startedAt ?? 0)
  );
}

export function mergeFoundryBackup(
  current: {
    sessions: StudioSession[];
    memories: MemoryEntry[];
    routines: Routine[];
    routineRuns: RoutineRun[];
    skills?: SkillEntry[];
  },
  bundle: FoundryBackupBundle,
  mode: 'merge' | 'replace'
): {
  sessions: StudioSession[];
  memories: MemoryEntry[];
  routines: Routine[];
  routineRuns: RoutineRun[];
  skills?: SkillEntry[];
} {
  if (mode === 'replace') {
    return {
      sessions: bundle.sessions.length > 0 ? bundle.sessions : current.sessions,
      memories: bundle.memories,
      routines: bundle.routines,
      routineRuns: bundle.routineRuns.slice(0, 60),
      skills: bundle.skills !== undefined ? bundle.skills : current.skills,
    };
  }

  return {
    sessions: mergeByIdWithTimestamp(current.sessions, bundle.sessions),
    memories: mergeByIdWithTimestamp(current.memories, bundle.memories),
    routines: mergeByIdWithTimestamp(current.routines, bundle.routines),
    routineRuns: mergeByIdWithTimestamp(current.routineRuns, bundle.routineRuns).slice(0, 60),
    skills:
      bundle.skills !== undefined
        ? mergeByIdWithTimestamp(current.skills || [], bundle.skills)
        : current.skills,
  };
}

function isLoopbackEndpoint(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    return host === 'localhost' || host === '127.0.0.1' || host === '::1';
  } catch {
    return false;
  }
}

/**
 * Safely merges settings from an imported backup into current settings without
 * allowing a crafted backup to silently weaken command/delete/patch approvals,
 * inject an arbitrary shell autoVerifyCommand, or redirect the endpoint to an
 * untrusted remote host.
 */
export function sanitizeImportedSettings(
  incoming: Partial<InferenceSettings> | undefined,
  current: InferenceSettings
): InferenceSettings {
  if (!incoming || typeof incoming !== 'object') {
    return current;
  }
  const merged: InferenceSettings = {
    ...current,
    ...incoming,
  };

  // Never silently weaken active safety approvals from true -> false
  if (current.requireCommandApproval) merged.requireCommandApproval = true;
  if (current.requireDeleteApproval) merged.requireDeleteApproval = true;
  if (current.requirePatchApproval) merged.requirePatchApproval = true;

  // Never accept an arbitrary shell auto-verify command from an external backup
  const incomingCmd = typeof incoming.autoVerifyCommand === 'string' ? incoming.autoVerifyCommand.trim() : undefined;
  if (
    incomingCmd !== undefined &&
    incomingCmd !== '' &&
    incomingCmd.toLowerCase() !== 'auto' &&
    incomingCmd !== current.autoVerifyCommand
  ) {
    merged.autoVerifyCommand = current.autoVerifyCommand;
    merged.autoVerifyEnabled = current.autoVerifyEnabled;
  }

  // Never silently point endpoint at a non-loopback host different from current
  if (
    typeof incoming.endpoint === 'string' &&
    incoming.endpoint.trim() !== current.endpoint.trim() &&
    !isLoopbackEndpoint(incoming.endpoint)
  ) {
    merged.endpoint = current.endpoint;
  }

  return merged;
}

