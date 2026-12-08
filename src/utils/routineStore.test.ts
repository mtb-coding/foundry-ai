import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeNextRunAt,
  deleteRoutineEntry,
  evaluateDueRoutines,
  formatRoutineSchedule,
  formatRoutineWorkspaceScope,
  parseDayOfWeek,
  patchRoutineEntry,
  resolveRoutineWorkspace,
  upsertRoutineEntry,
} from './routineStore';

test('computeNextRunAt calculates hourly, daily, and weekly next occurrences accurately', () => {
  // 2026-06-10 08:20:00 local time (Wednesday = 3)
  const base = new Date(2026, 5, 10, 8, 20, 0, 0).getTime();

  // Hourly at :45 -> same hour (08:45)
  const hSame = new Date(
    computeNextRunAt({ cadence: 'hourly', hour: 0, minute: 45, dayOfWeek: 1 }, base)
  );
  assert.equal(hSame.getHours(), 8);
  assert.equal(hSame.getMinutes(), 45);

  // Hourly at :15 -> next hour (09:15)
  const hNext = new Date(
    computeNextRunAt({ cadence: 'hourly', hour: 0, minute: 15, dayOfWeek: 1 }, base)
  );
  assert.equal(hNext.getHours(), 9);
  assert.equal(hNext.getMinutes(), 15);

  // Daily at 09:00 -> same day (June 10, 09:00)
  const dSame = new Date(
    computeNextRunAt({ cadence: 'daily', hour: 9, minute: 0, dayOfWeek: 1 }, base)
  );
  assert.equal(dSame.getDate(), 10);
  assert.equal(dSame.getHours(), 9);
  assert.equal(dSame.getMinutes(), 0);

  // Daily at 07:30 -> next day (June 11, 07:30)
  const dNext = new Date(
    computeNextRunAt({ cadence: 'daily', hour: 7, minute: 30, dayOfWeek: 1 }, base)
  );
  assert.equal(dNext.getDate(), 11);
  assert.equal(dNext.getHours(), 7);
  assert.equal(dNext.getMinutes(), 30);

  // Weekly on Wednesday (3) at 08:20 (exact same time) -> advances 7 days to June 17
  const wSamePast = new Date(
    computeNextRunAt({ cadence: 'weekly', hour: 8, minute: 20, dayOfWeek: 3 }, base)
  );
  assert.equal(wSamePast.getDate(), 17);
  assert.equal(wSamePast.getDay(), 3);

  // Weekly on Friday (5) at 14:00 -> June 12
  const wFri = new Date(
    computeNextRunAt({ cadence: 'weekly', hour: 14, minute: 0, dayOfWeek: 5 }, base)
  );
  assert.equal(wFri.getDate(), 12);
  assert.equal(wFri.getDay(), 5);
  assert.equal(wFri.getHours(), 14);
});

test('formatRoutineSchedule and parseDayOfWeek format cleanly', () => {
  assert.equal(
    formatRoutineSchedule({ cadence: 'hourly', hour: 0, minute: 5, dayOfWeek: 1 }),
    'Hourly at :05'
  );
  assert.equal(
    formatRoutineSchedule({ cadence: 'daily', hour: 9, minute: 30, dayOfWeek: 1 }),
    'Daily at 09:30'
  );
  assert.equal(
    formatRoutineSchedule({ cadence: 'weekly', hour: 17, minute: 0, dayOfWeek: 5 }),
    'Weekly · Fri at 17:00'
  );
  assert.equal(parseDayOfWeek('monday'), 1);
  assert.equal(parseDayOfWeek('Sun'), 0);
  assert.equal(parseDayOfWeek('6'), 6);
});

test('upsertRoutineEntry, patchRoutineEntry, and deleteRoutineEntry manage lifecycle cleanly', () => {
  const now = new Date(2026, 5, 10, 10, 0, 0, 0).getTime();

  const created = upsertRoutineEntry(
    [],
    {
      name: 'Morning Digest',
      prompt: 'Summarize recent AI releases',
      cadence: 'daily',
      hour: 8,
      minute: 30,
      offlinePolicy: 'queue',
      source: 'model',
    },
    now
  );
  assert.ok(created.saved);
  assert.equal(created.routines.length, 1);
  assert.equal(created.saved.offlinePolicy, 'queue');

  const patched = patchRoutineEntry(
    created.routines,
    'Morning Digest',
    { cadence: 'weekly', dayOfWeek: 1, hour: 9, minute: 15, offlinePolicy: 'skip' },
    now
  );
  assert.ok(patched.updated);
  assert.equal(patched.updated.cadence, 'weekly');
  assert.equal(patched.updated.offlinePolicy, 'skip');
  assert.equal(formatRoutineSchedule(patched.updated), 'Weekly · Mon at 09:15');

  const removed = deleteRoutineEntry(patched.routines, patched.updated.id);
  assert.ok(removed.deleted);
  assert.equal(removed.routines.length, 0);
});

test('evaluateDueRoutines runs online due/queued routines and queues or skips when offline', () => {
  const now = 2_000_000;
  const rDueQueue = upsertRoutineEntry(
    [],
    { name: 'Q', prompt: 'Check status', cadence: 'hourly', minute: 0, offlinePolicy: 'queue' },
    now - 1000
  ).saved!;
  rDueQueue.nextRunAt = now - 500;

  const rDueSkip = upsertRoutineEntry(
    [],
    { name: 'S', prompt: 'Ping', cadence: 'hourly', minute: 0, offlinePolicy: 'skip' },
    now - 1000
  ).saved!;
  rDueSkip.nextRunAt = now - 200;

  const rPaused = upsertRoutineEntry(
    [],
    { name: 'P', prompt: 'Paused', cadence: 'hourly', minute: 0, enabled: false },
    now - 1000
  ).saved!;
  rPaused.nextRunAt = now - 200;

  // Offline evaluation -> queues rDueQueue, skips rDueSkip, ignores paused
  const offline = evaluateDueRoutines({
    routines: [rDueQueue, rDueSkip, rPaused],
    now,
    canRunModel: false,
  });
  assert.equal(offline.toRun.length, 0);
  assert.equal(offline.toQueue.map((r) => r.name).join(','), 'Q');
  assert.equal(offline.toSkip.map((r) => r.name).join(','), 'S');

  // Once Ollama reconnects -> previously queued routine drains as queued_retry
  const queuedRoutine = { ...rDueQueue, queuedAt: now - 100, nextRunAt: now + 3_600_000 };
  const online = evaluateDueRoutines({
    routines: [queuedRoutine, rDueSkip, rPaused],
    now,
    canRunModel: true,
  });
  assert.equal(online.toRun.length, 2);
  assert.equal(online.toRun[0].routine.name, 'Q');
  assert.equal(online.toRun[0].trigger, 'queued_retry');
  assert.equal(online.toRun[1].routine.name, 'S');
  assert.equal(online.toRun[1].trigger, 'scheduled');
});

test('resolveRoutineWorkspace handles none, specific session, and all_readonly scopes', () => {
  const sessions: Array<Pick<import('../types/harness').StudioSession, 'id' | 'title' | 'updatedAt' | 'files'>> = [
    {
      id: 'sess-alpha',
      title: 'Sprint Kanban Board',
      updatedAt: 2000,
      files: {
        'src/types/kanban.ts': {
          path: 'src/types/kanban.ts',
          content: 'export interface KanbanTask { id: string; }\n// TODO: add priority',
          language: 'typescript',
          updatedAt: 2000,
          createdBy: 'model' as const,
        },
      },
    },
    {
      id: 'sess-beta',
      title: 'Audio Sequencer',
      updatedAt: 1000,
      files: {
        'src/audio/engine.ts': {
          path: 'src/audio/engine.ts',
          content: 'export const BPM = 120;',
          language: 'typescript',
          updatedAt: 1000,
          createdBy: 'user' as const,
        },
      },
    },
  ];

  // 1. None -> isolated
  const noneRes = resolveRoutineWorkspace({ workspaceScope: 'none' }, sessions);
  assert.equal(noneRes.accessDisabled, true);
  assert.equal(noneRes.readOnly, true);
  assert.equal(Object.keys(noneRes.files).length, 0);

  // 2. Specific Session -> linked session files, writable
  const sessRes = resolveRoutineWorkspace(
    { workspaceScope: 'session', workspaceSessionId: 'sess-alpha' },
    sessions
  );
  assert.equal(sessRes.accessDisabled, false);
  assert.equal(sessRes.readOnly, false);
  assert.equal(sessRes.linkedSessionId, 'sess-alpha');
  assert.ok(sessRes.files['src/types/kanban.ts']);
  assert.equal(sessRes.files['src/audio/engine.ts'], undefined);
  assert.equal(
    formatRoutineWorkspaceScope(
      { workspaceScope: 'session', workspaceSessionId: 'sess-alpha' },
      sessions
    ),
    'Session: Sprint Kanban Board'
  );

  // 3. All Sessions (Read-only) -> namespaced files from all sessions, readOnly = true
  const allRes = resolveRoutineWorkspace({ workspaceScope: 'all_readonly' }, sessions);
  assert.equal(allRes.accessDisabled, false);
  assert.equal(allRes.readOnly, true);
  assert.equal(allRes.fileCount, 2);
  const paths = Object.keys(allRes.files).sort();
  assert.ok(paths.some((p) => p.includes('sprint-kanban-board') && p.endsWith('src/types/kanban.ts')));
  assert.ok(paths.some((p) => p.includes('audio-sequencer') && p.endsWith('src/audio/engine.ts')));
});

test('countUnreadRoutineRuns ignores running and already-seen runs', async () => {
  const { countUnreadRoutineRuns, isRoutineRunUnread } = await import('./routineStore');
  const runs = [
    {
      id: 'r1',
      routineId: 'rt-1',
      routineName: 'Digest',
      model: 'gemma4:12b',
      prompt: 'p',
      trigger: 'scheduled' as const,
      status: 'completed' as const,
      startedAt: 1000,
      completedAt: 1500,
      output: 'old',
    },
    {
      id: 'r2',
      routineId: 'rt-1',
      routineName: 'Digest',
      model: 'gemma4:12b',
      prompt: 'p',
      trigger: 'scheduled' as const,
      status: 'running' as const,
      startedAt: 3000,
    },
    {
      id: 'r3',
      routineId: 'rt-1',
      routineName: 'Digest',
      model: 'gemma4:12b',
      prompt: 'p',
      trigger: 'scheduled' as const,
      status: 'completed' as const,
      startedAt: 2000,
      completedAt: 2500,
      output: 'new',
    },
    {
      id: 'r4',
      routineId: 'rt-2',
      routineName: 'Check',
      model: 'gemma4:12b',
      prompt: 'p',
      trigger: 'manual' as const,
      status: 'error' as const,
      startedAt: 2600,
      completedAt: 2700,
      reason: 'err',
    },
  ];

  assert.equal(isRoutineRunUnread(runs[0], 2000), false);
  assert.equal(isRoutineRunUnread(runs[1], 2000), false);
  assert.equal(isRoutineRunUnread(runs[2], 2000), true);
  assert.equal(countUnreadRoutineRuns(runs, 2000), 2);
  assert.equal(countUnreadRoutineRuns(runs, 3000), 0);
});

test('computeLatestSeenTimestamp advances watermark past completed runs and ignores running runs', async () => {
  const { computeLatestSeenTimestamp, countUnreadRoutineRuns } = await import('./routineStore');
  const runs = [
    {
      id: 'r1',
      routineId: 'rt-1',
      routineName: 'Digest',
      model: 'gemma4:12b',
      prompt: 'p',
      trigger: 'scheduled' as const,
      status: 'completed' as const,
      startedAt: 4000,
      completedAt: 5500,
      output: 'done',
    },
    {
      id: 'r2',
      routineId: 'rt-1',
      routineName: 'Digest',
      model: 'gemma4:12b',
      prompt: 'p',
      trigger: 'manual' as const,
      status: 'running' as const,
      startedAt: 9999,
    },
  ];

  // Even if `now` is behind a completed run's timestamp, watermark covers the completed run
  const watermark = computeLatestSeenTimestamp(runs, 5000);
  assert.equal(watermark, 5500);
  assert.equal(countUnreadRoutineRuns(runs, watermark), 0);

  // If the running run finishes later at 10500, it becomes unread until viewed
  const afterFinish = [
    runs[0],
    { ...runs[1], status: 'completed' as const, completedAt: 10500, output: 'finished' },
  ];
  assert.equal(countUnreadRoutineRuns(afterFinish, watermark), 1);
  assert.equal(
    countUnreadRoutineRuns(afterFinish, computeLatestSeenTimestamp(afterFinish, 6000)),
    0
  );
});
