import type { ArtifactVersion, ChatMessage, StudioSession, WorkspaceFile } from '../types/harness';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const RECORD_LISTS = ['agentSteps', 'attachments'] as const;

function isMessage(value: unknown): value is ChatMessage {
  return (
    isRecord(value) &&
    typeof value.id === 'string' &&
    typeof value.role === 'string' &&
    typeof value.content === 'string' &&
    RECORD_LISTS.every((key) => {
      const list = value[key];
      return list == null || (Array.isArray(list) && list.every(isRecord));
    })
  );
}

function repairMessage(value: Record<string, unknown>, sessionId: string, index: number): ChatMessage {
  const lists = Object.fromEntries(
    RECORD_LISTS.map((key) => {
      const list = value[key];
      return [key, Array.isArray(list) ? list.filter(isRecord) : undefined];
    })
  );
  return {
    ...value,
    ...lists,
    id: typeof value.id === 'string' ? value.id : `${sessionId}-msg-${index}`,
    role: value.role === 'user' ? 'user' : 'assistant',
    content: typeof value.content === 'string' ? value.content : '',
    createdAt: typeof value.createdAt === 'number' ? value.createdAt : 0,
  } as unknown as ChatMessage;
}

function isFile(value: unknown): value is WorkspaceFile {
  return isRecord(value) && typeof value.content === 'string';
}

function isVersionList(value: unknown): value is ArtifactVersion[] {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every(
      (v) => isRecord(v) && isRecord(v.artifact) && typeof v.artifact.content === 'string'
    )
  );
}

function keepValid<T>(
  value: unknown,
  isValid: (entry: unknown) => entry is T
): Record<string, T> {
  if (!isRecord(value)) return {};
  const entries = Object.entries(value);
  if (entries.every(([, entry]) => isValid(entry))) return value as Record<string, T>;
  return Object.fromEntries(entries.filter((entry): entry is [string, T] => isValid(entry[1])));
}

/**
 * Fills in missing fields of a saved session, because one malformed chat would otherwise crash the
 * whole app at startup. Returns the same object when nothing needs repair.
 */
export function repairSession(raw: unknown, index = 0): StudioSession | null {
  if (!isRecord(raw)) return null;
  const id = typeof raw.id === 'string' && raw.id ? raw.id : `sess-recovered-${index}`;
  const messages = !Array.isArray(raw.messages)
    ? []
    : raw.messages.every(isMessage)
    ? raw.messages
    : raw.messages.filter(isRecord).map((message, i) => repairMessage(message, id, i));

  const repaired = {
    id,
    title: typeof raw.title === 'string' ? raw.title : 'Recovered chat',
    updatedAt: typeof raw.updatedAt === 'number' ? raw.updatedAt : 0,
    model: typeof raw.model === 'string' ? raw.model : '',
    messages,
    files: keepValid(raw.files, isFile),
    artifactVersions: keepValid(raw.artifactVersions, isVersionList),
  };
  const isIntact = Object.entries(repaired).every(([key, value]) => raw[key] === value);
  return (isIntact ? raw : { ...raw, ...repaired }) as unknown as StudioSession;
}

export function repairSessions(raw: readonly unknown[]): StudioSession[] {
  return raw
    .map((session, index) => repairSession(session, index))
    .filter((session): session is StudioSession => session !== null);
}
