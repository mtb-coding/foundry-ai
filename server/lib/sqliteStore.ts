import fs from 'fs';
import path from 'path';
import { DatabaseSync } from 'node:sqlite';

export interface HistorySearchHit {
  sessionId: string;
  sessionTitle: string;
  messageId: string;
  role: string;
  snippet: string;
  timestamp: number;
}

export interface StoredSessionLike {
  id: string;
  title?: string;
  updatedAt?: number;
  projectId?: string;
  messages?: Array<{
    id?: string;
    role?: string;
    content?: string;
    timestamp?: number;
  }>;
  workspaceFiles?: Record<
    string,
    {
      path?: string;
      language?: string;
      content?: string;
      updatedAt?: number;
    }
  >;
  checkpoints?: Array<{
    id?: string;
    label?: string;
    createdAt?: number;
  }>;
  [key: string]: unknown;
}

export interface StoredRoutineLike {
  id: string;
  name?: string;
  prompt?: string;
  cadence?: 'hourly' | 'daily' | 'weekly';
  hour?: number;
  minute?: number;
  dayOfWeek?: number;
  enabled?: boolean;
  model?: string;
  offlinePolicy?: 'queue' | 'skip';
  nextRunAt?: number;
  lastRunAt?: number;
  queuedAt?: number;
  runs?: Array<Record<string, unknown>>;
  [key: string]: unknown;
}

export function computeNextRoutineRunAt(routine: StoredRoutineLike, fromMs = Date.now()): number {
  const cadence = routine.cadence || 'daily';
  const minute = Math.max(0, Math.min(59, Number(routine.minute ?? 0)));
  const hour = Math.max(0, Math.min(23, Number(routine.hour ?? 9)));
  const dayOfWeek = Math.max(0, Math.min(6, Number(routine.dayOfWeek ?? 1)));
  const candidate = new Date(fromMs);
  candidate.setSeconds(0, 0);

  if (cadence === 'hourly') {
    candidate.setMinutes(minute);
    if (candidate.getTime() <= fromMs) {
      candidate.setHours(candidate.getHours() + 1);
    }
    return candidate.getTime();
  }

  candidate.setHours(hour, minute, 0, 0);
  if (cadence === 'daily') {
    if (candidate.getTime() <= fromMs) {
      candidate.setDate(candidate.getDate() + 1);
    }
    return candidate.getTime();
  }

  const currentDow = candidate.getDay();
  let deltaDays = (dayOfWeek - currentDow + 7) % 7;
  if (deltaDays === 0 && candidate.getTime() <= fromMs) {
    deltaDays = 7;
  }
  candidate.setDate(candidate.getDate() + deltaDays);
  return candidate.getTime();
}

function buildSnippet(content: string, query: string, maxLen = 180): string {
  const clean = content.replace(/\s+/g, ' ').trim();
  if (clean.length <= maxLen) return clean;
  const lower = clean.toLowerCase();
  const terms = query
    .toLowerCase()
    .split(/\s+/)
    .filter((t) => t.length >= 2);
  let idx = -1;
  for (const t of terms) {
    const pos = lower.indexOf(t);
    if (pos !== -1 && (idx === -1 || pos < idx)) idx = pos;
  }
  if (idx === -1) return `${clean.slice(0, maxLen - 1)}…`;
  const start = Math.max(0, idx - 50);
  const end = Math.min(clean.length, start + maxLen);
  return `${start > 0 ? '…' : ''}${clean.slice(start, end)}${end < clean.length ? '…' : ''}`;
}

export class FoundrySqliteStore {
  private db: DatabaseSync;
  public readonly dbPath: string;
  private ftsAvailable = false;

  constructor(dbPath?: string) {
    const target = dbPath || path.resolve(process.cwd(), '.foundry', 'foundry.db');
    this.dbPath = target;
    if (target !== ':memory:') {
      fs.mkdirSync(path.dirname(target), { recursive: true });
    }
    this.db = new DatabaseSync(target);
    this.initSchema();
  }

  private initSchema(): void {
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;

      CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL DEFAULT '',
        updated_at INTEGER NOT NULL DEFAULT 0,
        project_id TEXT,
        data_json TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS workspace_files (
        session_id TEXT NOT NULL,
        path TEXT NOT NULL,
        language TEXT NOT NULL DEFAULT 'plaintext',
        updated_at INTEGER NOT NULL DEFAULT 0,
        content TEXT NOT NULL DEFAULT '',
        PRIMARY KEY (session_id, path)
      );

      CREATE TABLE IF NOT EXISTS checkpoints (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        label TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL DEFAULT 0,
        data_json TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS routines (
        id TEXT PRIMARY KEY,
        enabled INTEGER NOT NULL DEFAULT 1,
        next_run_at INTEGER NOT NULL DEFAULT 0,
        data_json TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS routine_runs (
        id TEXT PRIMARY KEY,
        routine_id TEXT NOT NULL,
        status TEXT NOT NULL,
        started_at INTEGER NOT NULL,
        finished_at INTEGER,
        data_json TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS kv_store (
        key TEXT PRIMARY KEY,
        value_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL DEFAULT 0
      );

      CREATE TABLE IF NOT EXISTS messages_index (
        session_id TEXT NOT NULL,
        message_id TEXT NOT NULL,
        role TEXT NOT NULL,
        session_title TEXT NOT NULL,
        content TEXT NOT NULL,
        timestamp INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (session_id, message_id)
      );
    `);

    try {
      this.db.exec(`
        CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(
          session_id UNINDEXED,
          message_id UNINDEXED,
          role UNINDEXED,
          timestamp UNINDEXED,
          session_title,
          content
        );
      `);
      this.ftsAvailable = true;
    } catch {
      this.ftsAvailable = false;
    }
  }

  close(): void {
    this.db.close();
  }

  getKv<T = unknown>(key: string): T | null {
    const row = this.db
      .prepare('SELECT value_json FROM kv_store WHERE key = ?')
      .get(key) as { value_json?: string } | undefined;
    if (!row?.value_json) return null;
    try {
      return JSON.parse(row.value_json) as T;
    } catch {
      return null;
    }
  }

  saveKv(key: string, value: unknown): void {
    this.db
      .prepare(
        `INSERT INTO kv_store (key, value_json, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`
      )
      .run(key, JSON.stringify(value === undefined ? null : value), Date.now());
  }

  getAllKv(): Record<string, unknown> {
    const rows = this.db.prepare('SELECT key, value_json FROM kv_store').all() as Array<{
      key: string;
      value_json: string;
    }>;
    const out: Record<string, unknown> = {};
    for (const row of rows) {
      try {
        out[row.key] = JSON.parse(row.value_json);
      } catch {
        // skip malformed entry
      }
    }
    return out;
  }

  getSessions(): StoredSessionLike[] {
    const rows = this.db
      .prepare('SELECT data_json FROM sessions ORDER BY updated_at DESC')
      .all() as Array<{ data_json: string }>;
    const out: StoredSessionLike[] = [];
    for (const row of rows) {
      try {
        out.push(JSON.parse(row.data_json) as StoredSessionLike);
      } catch {
        // skip malformed session
      }
    }
    return out;
  }

  /**
   * Inserts or updates the given sessions. Sessions missing from the list are kept: another
   * tab may have created them, so only `deletedIds` are removed.
   */
  saveSessions(
    sessions: StoredSessionLike[],
    options: {
      deletedIds?: readonly string[];
      /** IDs to skip when the stored copy has a later `updatedAt`. */
      ifNewer?: readonly string[];
    } = {}
  ): { updated: number; skipped: number; deleted: number } {
    const upsertSession = this.db.prepare(
      `INSERT INTO sessions (id, title, updated_at, project_id, data_json)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         title = excluded.title,
         updated_at = excluded.updated_at,
         project_id = excluded.project_id,
         data_json = excluded.data_json`
    );
    const deleteFilesForSession = this.db.prepare('DELETE FROM workspace_files WHERE session_id = ?');
    const insertFile = this.db.prepare(
      `INSERT OR REPLACE INTO workspace_files (session_id, path, language, updated_at, content)
       VALUES (?, ?, ?, ?, ?)`
    );
    const deleteCheckpointsForSession = this.db.prepare('DELETE FROM checkpoints WHERE session_id = ?');
    const insertCheckpoint = this.db.prepare(
      `INSERT OR REPLACE INTO checkpoints (id, session_id, label, created_at, data_json)
       VALUES (?, ?, ?, ?, ?)`
    );
    const deleteMsgIdxForSession = this.db.prepare('DELETE FROM messages_index WHERE session_id = ?');
    const insertMsgIdx = this.db.prepare(
      `INSERT OR REPLACE INTO messages_index (session_id, message_id, role, session_title, content, timestamp)
       VALUES (?, ?, ?, ?, ?, ?)`
    );
    const deleteFtsForSession = this.ftsAvailable
      ? this.db.prepare('DELETE FROM messages_fts WHERE session_id = ?')
      : null;
    const insertFts = this.ftsAvailable
      ? this.db.prepare(
          `INSERT INTO messages_fts (session_id, message_id, role, timestamp, session_title, content)
           VALUES (?, ?, ?, ?, ?, ?)`
        )
      : null;
    const deleteSessionStmt = this.db.prepare('DELETE FROM sessions WHERE id = ?');

    let updated = 0;
    let skipped = 0;
    let deleted = 0;

    this.db.exec('BEGIN');
    try {
      const selectExisting = this.db.prepare(
        'SELECT updated_at, data_json FROM sessions WHERE id = ?'
      );
      const ifNewer = new Set(options.ifNewer || []);

      for (const s of sessions) {
        if (!s || typeof s.id !== 'string' || !s.id) continue;
        const serialized = JSON.stringify(s);
        const existing = selectExisting.get(s.id) as
          | { updated_at: number; data_json: string }
          | undefined;
        // Incremental skip: avoid rewriting unchanged sessions, files, checkpoints, and FTS5 rows
        if (existing?.data_json === serialized) {
          skipped += 1;
          continue;
        }
        if (existing && ifNewer.has(s.id) && existing.updated_at > Number(s.updatedAt || 0)) {
          skipped += 1;
          continue;
        }
        updated += 1;
        const title = String(s.title || 'Untitled');
        const updatedAt = Number(s.updatedAt || Date.now());
        const projectId = typeof s.projectId === 'string' ? s.projectId : null;
        upsertSession.run(s.id, title, updatedAt, projectId, serialized);

        deleteFilesForSession.run(s.id);
        const sessionFiles = (s.files || s.workspaceFiles) as
          | Record<string, { language?: string; updatedAt?: number; content?: string }>
          | undefined;
        if (sessionFiles && typeof sessionFiles === 'object') {
          for (const [filePath, fileObj] of Object.entries(sessionFiles)) {
            if (!fileObj || typeof fileObj !== 'object') continue;
            insertFile.run(
              s.id,
              filePath,
              String(fileObj.language || 'plaintext'),
              Number(fileObj.updatedAt || updatedAt),
              String(fileObj.content || '')
            );
          }
        }

        deleteCheckpointsForSession.run(s.id);
        if (Array.isArray(s.checkpoints)) {
          for (const cp of s.checkpoints) {
            if (!cp || typeof cp.id !== 'string') continue;
            insertCheckpoint.run(
              cp.id,
              s.id,
              String(cp.label || ''),
              Number(cp.createdAt || updatedAt),
              JSON.stringify(cp)
            );
          }
        }

        deleteMsgIdxForSession.run(s.id);
        deleteFtsForSession?.run(s.id);
        if (Array.isArray(s.messages)) {
          for (let idx = 0; idx < s.messages.length; idx++) {
            const msg = s.messages[idx];
            if (!msg || typeof msg.content !== 'string' || !msg.content.trim()) continue;
            const msgRec = msg as Record<string, unknown>;
            const ts = Number(msgRec.createdAt || msgRec.timestamp || updatedAt);
            const msgId = String(msg.id || `${s.id}-${ts}-${idx}`);
            const role = String(msg.role || 'user');
            insertMsgIdx.run(s.id, msgId, role, title, msg.content, ts);
            insertFts?.run(s.id, msgId, role, String(ts), title, msg.content);
          }
        }
      }

      for (const id of options.deletedIds || []) {
        if (typeof id !== 'string' || !id) continue;
        if (Number(deleteSessionStmt.run(id).changes) > 0) deleted += 1;
        deleteFilesForSession.run(id);
        deleteCheckpointsForSession.run(id);
        deleteMsgIdxForSession.run(id);
        deleteFtsForSession?.run(id);
      }

      this.db.exec('COMMIT');
      return { updated, skipped, deleted };
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  getRoutines(): StoredRoutineLike[] {
    const rows = this.db
      .prepare('SELECT data_json FROM routines ORDER BY next_run_at ASC')
      .all() as Array<{ data_json: string }>;
    const out: StoredRoutineLike[] = [];
    for (const row of rows) {
      try {
        out.push(JSON.parse(row.data_json) as StoredRoutineLike);
      } catch {
        // skip malformed
      }
    }
    return out;
  }

  saveRoutines(routines: StoredRoutineLike[]): void {
    const upsert = this.db.prepare(
      `INSERT INTO routines (id, enabled, next_run_at, data_json)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         enabled = excluded.enabled,
         next_run_at = excluded.next_run_at,
         data_json = excluded.data_json`
    );
    this.db.exec('BEGIN');
    try {
      const incomingIds = new Set<string>();
      for (const r of routines) {
        if (!r || typeof r.id !== 'string' || !r.id) continue;
        incomingIds.add(r.id);
        upsert.run(r.id, r.enabled ? 1 : 0, Number(r.nextRunAt || 0), JSON.stringify(r));
      }
      const existingRows = this.db.prepare('SELECT id FROM routines').all() as Array<{ id: string }>;
      for (const row of existingRows) {
        if (!incomingIds.has(row.id)) {
          this.db.prepare('DELETE FROM routines WHERE id = ?').run(row.id);
        }
      }
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  private normalizeRoutineRunEntry(
    run: Record<string, unknown>,
    fallbackRoutine?: StoredRoutineLike
  ): Record<string, unknown> {
    const startedAt = Number(run.startedAt || Date.now());
    const completedAtRaw = run.completedAt ?? run.finishedAt;
    const completedAt = completedAtRaw !== undefined && completedAtRaw !== null ? Number(completedAtRaw) : undefined;
    const rawTrigger = String(run.trigger || 'scheduled');
    const trigger =
      rawTrigger === 'manual' || rawTrigger === 'queued_retry' || rawTrigger === 'scheduled'
        ? rawTrigger
        : 'scheduled';
    const reason =
      typeof run.reason === 'string'
        ? run.reason
        : typeof run.error === 'string'
        ? run.error
        : undefined;
    return {
      id: String(run.id || `run-${startedAt}`),
      routineId: String(run.routineId || fallbackRoutine?.id || ''),
      routineName: String(run.routineName || fallbackRoutine?.name || 'Scheduled Routine'),
      model: String(run.model || fallbackRoutine?.model || ''),
      prompt: String(run.prompt || fallbackRoutine?.prompt || ''),
      trigger,
      status: String(run.status || 'completed'),
      startedAt,
      ...(completedAt !== undefined ? { completedAt } : {}),
      ...(typeof run.output === 'string' ? { output: run.output } : {}),
      ...(reason ? { reason } : {}),
    };
  }

  getRoutineRuns(limit = 100): Array<Record<string, unknown>> {
    const byId = new Map<string, Record<string, unknown>>();
    const kvRuns = this.getKv<Array<Record<string, unknown>>>('foundry_routine_runs_v1');
    if (Array.isArray(kvRuns)) {
      for (const r of kvRuns) {
        if (r && typeof r === 'object' && typeof r.id === 'string') {
          byId.set(r.id, this.normalizeRoutineRunEntry(r));
        }
      }
    }
    const tableRows = this.db
      .prepare('SELECT routine_id, data_json FROM routine_runs ORDER BY started_at DESC LIMIT ?')
      .all(Math.max(1, Math.min(200, limit))) as Array<{ routine_id: string; data_json: string }>;
    const routinesById = new Map(this.getRoutines().map((r) => [r.id, r]));
    for (const row of tableRows) {
      try {
        const parsed = JSON.parse(row.data_json) as Record<string, unknown>;
        const normalized = this.normalizeRoutineRunEntry(
          { ...parsed, routineId: parsed.routineId || row.routine_id },
          routinesById.get(row.routine_id)
        );
        const id = String(normalized.id);
        if (!byId.has(id)) {
          byId.set(id, normalized);
        }
      } catch {
        // skip malformed
      }
    }
    return Array.from(byId.values())
      .sort((a, b) => Number(b.startedAt || 0) - Number(a.startedAt || 0))
      .slice(0, limit);
  }

  recordRoutineRun(
    routineId: string,
    run: Record<string, unknown>,
    updatedRoutine: StoredRoutineLike
  ): void {
    const normalizedRun = this.normalizeRoutineRunEntry(
      { ...run, routineId },
      updatedRoutine
    );
    const finishedAtVal =
      normalizedRun.completedAt !== undefined ? Number(normalizedRun.completedAt) : null;

    this.db.exec('BEGIN');
    try {
      this.db
        .prepare(
          `INSERT OR REPLACE INTO routine_runs (id, routine_id, status, started_at, finished_at, data_json)
           VALUES (?, ?, ?, ?, ?, ?)`
        )
        .run(
          String(normalizedRun.id),
          routineId,
          String(normalizedRun.status || 'completed'),
          Number(normalizedRun.startedAt || Date.now()),
          finishedAtVal,
          JSON.stringify(normalizedRun)
        );
      this.db
        .prepare(
          `INSERT INTO routines (id, enabled, next_run_at, data_json)
           VALUES (?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             enabled = excluded.enabled,
             next_run_at = excluded.next_run_at,
             data_json = excluded.data_json`
        )
        .run(
          updatedRoutine.id,
          updatedRoutine.enabled ? 1 : 0,
          Number(updatedRoutine.nextRunAt || 0),
          JSON.stringify(updatedRoutine)
        );

      // Keep kv_store['foundry_routine_runs_v1'] in sync so the UI immediately sees background runs
      const existingKvRuns = this.getKv<Array<Record<string, unknown>>>('foundry_routine_runs_v1');
      const mergedRuns = [
        normalizedRun,
        ...(Array.isArray(existingKvRuns)
          ? existingKvRuns.filter((r) => r && r.id !== normalizedRun.id)
          : []),
      ].slice(0, 100);
      this.db
        .prepare(
          `INSERT INTO kv_store (key, value_json, updated_at)
           VALUES (?, ?, ?)
           ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`
        )
        .run('foundry_routine_runs_v1', JSON.stringify(mergedRuns), Date.now());

      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  searchHistory(rawQuery: string, limit = 25): HistorySearchHit[] {
    const query = rawQuery.trim();
    if (!query) return [];
    const safeLimit = Math.max(1, Math.min(100, Number(limit) || 25));

    if (this.ftsAvailable) {
      const ftsTokens = query
        .split(/\s+/)
        .map((t) => t.replace(/["'*^()]/g, '').trim())
        .filter(Boolean);
      if (ftsTokens.length > 0) {
        const matchExpr = ftsTokens.map((t) => `"${t}"*`).join(' AND ');
        try {
          const rows = this.db
            .prepare(
              `SELECT session_id, message_id, role, timestamp, session_title, content
               FROM messages_fts
               WHERE messages_fts MATCH ?
               ORDER BY bm25(messages_fts), CAST(timestamp AS INTEGER) DESC
               LIMIT ?`
            )
            .all(matchExpr, safeLimit) as Array<{
            session_id: string;
            message_id: string;
            role: string;
            timestamp: string;
            session_title: string;
            content: string;
          }>;
          return rows.map((r) => ({
            sessionId: r.session_id,
            sessionTitle: r.session_title,
            messageId: r.message_id,
            role: r.role,
            snippet: buildSnippet(r.content, query),
            timestamp: Number(r.timestamp || 0),
          }));
        } catch {
          // Fall through to LIKE query if FTS query syntax fails
        }
      }
    }

    const likePattern = `%${query.toLowerCase()}%`;
    const rows = this.db
      .prepare(
        `SELECT session_id, message_id, role, timestamp, session_title, content
         FROM messages_index
         WHERE LOWER(content) LIKE ? OR LOWER(session_title) LIKE ?
         ORDER BY timestamp DESC
         LIMIT ?`
      )
      .all(likePattern, likePattern, safeLimit) as Array<{
      session_id: string;
      message_id: string;
      role: string;
      timestamp: number;
      session_title: string;
      content: string;
    }>;

    return rows.map((r) => ({
      sessionId: r.session_id,
      sessionTitle: r.session_title,
      messageId: r.message_id,
      role: r.role,
      snippet: buildSnippet(r.content, query),
      timestamp: Number(r.timestamp || 0),
    }));
  }

  getFullState(): {
    engine: 'sqlite';
    ftsEnabled: boolean;
    sessions: StoredSessionLike[];
    routines: StoredRoutineLike[];
    kv: Record<string, unknown>;
  } {
    return {
      engine: 'sqlite',
      ftsEnabled: this.ftsAvailable,
      sessions: this.getSessions(),
      routines: this.getRoutines(),
      kv: this.getAllKv(),
    };
  }
}
