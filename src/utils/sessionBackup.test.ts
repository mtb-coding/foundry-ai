import test from 'node:test';
import assert from 'node:assert/strict';
import type { MemoryEntry, Routine, RoutineRun, StudioSession } from '../types/harness';
import {
  createFoundryBackup,
  mergeFoundryBackup,
  parseFoundryBackup,
  sortAndFilterSessions,
} from './sessionBackup';

function makeSession(overrides: Partial<StudioSession>): StudioSession {
  return {
    id: overrides.id || 's1',
    title: overrides.title || 'Session',
    updatedAt: overrides.updatedAt ?? 1000,
    pinned: overrides.pinned,
    model: 'gemma4:12b',
    messages: overrides.messages || [],
    files: overrides.files || {},
    artifactVersions: overrides.artifactVersions || {},
  };
}

test('sortAndFilterSessions prioritizes pinned sessions and searches across title, files, artifacts, and messages', () => {
  const s1 = makeSession({
    id: 's1',
    title: 'Alpha Notes',
    updatedAt: 1000,
    pinned: true,
    messages: [{ id: 'm1', role: 'user', content: 'Discuss quantum physics', createdAt: 1000 }],
  });
  const s2 = makeSession({
    id: 's2',
    title: 'Beta App',
    updatedAt: 3000,
    files: {
      'src/charts/RevenueChart.tsx': {
        path: 'src/charts/RevenueChart.tsx',
        content: 'export default function RevenueChart() {}',
        language: 'tsx',
        updatedAt: 3000,
        createdBy: 'model',
      },
    },
  });
  const s3 = makeSession({
    id: 's3',
    title: 'Gamma Report',
    updatedAt: 2000,
    artifactVersions: {
      'q4-pdf': [
        {
          version: 1,
          timestamp: 2000,
          messageId: 'm3',
          artifact: {
            id: 'q4-pdf',
            title: 'Quarterly Financial Deck',
            type: 'latex',
            language: 'latex',
            content: '\\documentclass{article}',
            isStreaming: false,
          },
        },
      ],
    },
  });

  // Unfiltered puts pinned first even with older updatedAt
  const all = sortAndFilterSessions([s1, s2, s3], '');
  assert.deepEqual(
    all.map((r) => r.session.id),
    ['s1', 's2', 's3']
  );

  // Search by file name
  const byFile = sortAndFilterSessions([s1, s2, s3], 'RevenueChart');
  assert.equal(byFile.length, 1);
  assert.equal(byFile[0].session.id, 's2');
  assert.ok(byFile[0].matchedIn.includes('files'));

  // Search by artifact title
  const byArtifact = sortAndFilterSessions([s1, s2, s3], 'Financial Deck');
  assert.equal(byArtifact.length, 1);
  assert.equal(byArtifact[0].session.id, 's3');
  assert.ok(byArtifact[0].matchedIn.includes('artifacts'));

  // Search by message content
  const byMessage = sortAndFilterSessions([s1, s2, s3], 'quantum');
  assert.equal(byMessage.length, 1);
  assert.equal(byMessage[0].session.id, 's1');
  assert.ok(byMessage[0].matchedIn.includes('messages'));
});

test('createFoundryBackup, parseFoundryBackup, and mergeFoundryBackup round-trip and validate cleanly', () => {
  const sessA = makeSession({ id: 'a', title: 'Old A', updatedAt: 100 });
  const sessANewer = makeSession({ id: 'a', title: 'Newer A', updatedAt: 500 });
  const sessB = makeSession({ id: 'b', title: 'B', updatedAt: 400 });
  const mem: MemoryEntry = {
    id: 'mem-1',
    scope: 'global',
    title: 'Use pnpm',
    content: 'Always use pnpm.',
    createdAt: 100,
    updatedAt: 200,
    source: 'user',
  };
  const routine: Routine = {
    id: 'rt-1',
    name: 'Daily Digest',
    prompt: 'Summarize AI news',
    cadence: 'daily',
    hour: 9,
    minute: 0,
    dayOfWeek: 1,
    enabled: true,
    offlinePolicy: 'queue',
    workspaceScope: 'none',
    createdAt: 100,
    updatedAt: 200,
    nextRunAt: 300,
    source: 'user',
  };
  const run: RoutineRun = {
    id: 'run-1',
    routineId: 'rt-1',
    routineName: 'Daily Digest',
    model: 'gemma4:12b',
    prompt: 'Summarize AI news',
    trigger: 'manual',
    status: 'completed',
    startedAt: 250,
    completedAt: 260,
    output: 'Done',
  };

  const bundle = createFoundryBackup({
    sessions: [sessANewer, sessB],
    memories: [mem],
    routines: [routine],
    routineRuns: [run],
    now: 999,
  });

  const parsed = parseFoundryBackup(JSON.stringify(bundle));
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;

  const merged = mergeFoundryBackup(
    { sessions: [sessA], memories: [], routines: [], routineRuns: [] },
    parsed.bundle,
    'merge'
  );
  assert.equal(merged.sessions.length, 2);
  assert.equal(merged.sessions.find((s) => s.id === 'a')?.title, 'Newer A');
  assert.equal(merged.memories.length, 1);
  assert.equal(merged.routines.length, 1);
  assert.equal(merged.routineRuns.length, 1);

  const bad = parseFoundryBackup('{"hello":"world"}');
  assert.equal(bad.ok, false);
});
