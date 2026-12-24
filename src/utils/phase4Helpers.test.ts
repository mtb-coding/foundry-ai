import test from 'node:test';
import assert from 'node:assert/strict';
import type { StudioSession } from '../types/harness';
import { sortAndFilterSessions } from './sessionBackup';
import {
  classifyLastUsedBucket,
  getSessionLastUsedAt,
  groupSessionsByLastUsed,
} from './chatDateGroups';
import {
  detectNumericTableColumns,
  nextTableSortState,
  parseSortableNumber,
  sortMarkdownTableRows,
} from './markdownTableHelpers';
import {
  classifyModelError,
  classifyStreamInterruptionRecovery,
} from './modelErrorRecovery';

function makeSession(
  id: string,
  title: string,
  updatedAt: number,
  extra: Partial<StudioSession> = {}
): StudioSession {
  return {
    id,
    title,
    model: 'qwen3:8b',
    updatedAt,
    messages: [],
    files: {},
    artifactVersions: {},
    ...extra,
  };
}

// Reference local date: Wednesday, September 16, 2026 at 14:30 local time
const REF_NOW = new Date(2026, 8, 16, 14, 30, 0).getTime();

test('classifyLastUsedBucket maps timestamps to Today, Yesterday, Earlier this week, Earlier this month, Month, Last year, and Year', () => {
  const todayMorning = new Date(2026, 8, 16, 8, 15).getTime();
  const yesterdayLate = new Date(2026, 8, 15, 23, 50).getTime();
  const threeDaysAgo = new Date(2026, 8, 13, 12, 0).getTime();
  const sixDaysAgo = new Date(2026, 8, 10, 9, 0).getTime();
  const earlierThisMonth = new Date(2026, 8, 2, 10, 0).getTime();
  const julyThisYear = new Date(2026, 6, 20, 15, 0).getTime();
  const juneThisYear = new Date(2026, 5, 4, 11, 0).getTime();
  const lastYear = new Date(2025, 10, 12, 18, 0).getTime();
  const olderYear2024 = new Date(2024, 3, 1, 9, 0).getTime();

  assert.equal(classifyLastUsedBucket(todayMorning, REF_NOW).label, 'Today');
  assert.equal(classifyLastUsedBucket(yesterdayLate, REF_NOW).label, 'Yesterday');
  assert.equal(classifyLastUsedBucket(threeDaysAgo, REF_NOW).label, 'Earlier this week');
  assert.equal(classifyLastUsedBucket(sixDaysAgo, REF_NOW).label, 'Earlier this week');
  assert.equal(classifyLastUsedBucket(earlierThisMonth, REF_NOW).label, 'Earlier this month');
  assert.equal(classifyLastUsedBucket(julyThisYear, REF_NOW).label, 'July');
  assert.equal(classifyLastUsedBucket(juneThisYear, REF_NOW).label, 'June');
  assert.equal(classifyLastUsedBucket(lastYear, REF_NOW).label, 'Last year');
  assert.equal(classifyLastUsedBucket(olderYear2024, REF_NOW).label, '2024');
});

test('groupSessionsByLastUsed puts Pinned first and preserves chronological newest-first order across buckets', () => {
  const sessions: StudioSession[] = [
    makeSession('s-2024', '2024 Archive', new Date(2024, 2, 10).getTime()),
    makeSession('s-june', 'June Notes', new Date(2026, 5, 18).getTime()),
    makeSession('s-pinned-old', 'Pinned Reference', new Date(2025, 1, 5).getTime(), { pinned: true }),
    makeSession('s-today-1', 'Today Early', new Date(2026, 8, 16, 9, 0).getTime()),
    makeSession('s-today-2', 'Today Latest', new Date(2026, 8, 16, 13, 45).getTime()),
    makeSession('s-yesterday', 'Yesterday Chat', new Date(2026, 8, 15, 17, 0).getTime()),
    makeSession('s-week', 'Earlier Week Chat', new Date(2026, 8, 12, 11, 0).getTime()),
    makeSession('s-month', 'Early Sept Chat', new Date(2026, 8, 1, 10, 0).getTime()),
    makeSession('s-july', 'July Analysis', new Date(2026, 6, 14).getTime()),
    makeSession('s-last-year', '2025 Review', new Date(2025, 9, 3).getTime()),
  ];

  const sorted = sortAndFilterSessions(sessions, '');
  const groups = groupSessionsByLastUsed(sorted, REF_NOW);

  assert.deepEqual(
    groups.map((g) => g.label),
    [
      'Pinned',
      'Today',
      'Yesterday',
      'Earlier this week',
      'Earlier this month',
      'July',
      'June',
      'Last year',
      '2024',
    ]
  );

  // Within Today, newest comes first
  const todayGroup = groups.find((g) => g.label === 'Today');
  assert.deepEqual(
    todayGroup?.items.map((i) => i.session.id),
    ['s-today-2', 's-today-1']
  );

  // Fallback timestamp when updatedAt is missing uses latest message createdAt
  const fallbackSess = makeSession('s-fallback', 'Fallback', 0, {
    messages: [
      { id: 'm1', role: 'user', content: 'hi', createdAt: 5000 },
      { id: 'm2', role: 'assistant', content: 'hello', createdAt: 9000 },
    ],
  });
  assert.equal(getSessionLastUsedAt(fallbackSess), 9000);
});

test('markdownTableHelpers parses numbers, detects numeric columns, and sorts stably with empties last', () => {
  assert.equal(parseSortableNumber('$1,250.50'), 1250.5);
  assert.equal(parseSortableNumber('42.5%'), 42.5);
  assert.equal(parseSortableNumber('(18.2)'), -18.2);
  assert.equal(parseSortableNumber('2.5M'), 2_500_000);
  assert.equal(parseSortableNumber('**$900**'), 900);
  assert.equal(parseSortableNumber('North America'), null);
  assert.equal(parseSortableNumber('—'), null);

  const rows = [
    ['Beta', '$1,200', '12%'],
    ['Alpha', '$450', '45%'],
    ['Gamma', '—', '8%'],
    ['Delta', '$2,500', '100%'],
  ];

  assert.deepEqual(detectNumericTableColumns(rows, 3), [false, true, true]);

  const ascRevenue = sortMarkdownTableRows(rows, { columnIndex: 1, direction: 'asc' });
  assert.deepEqual(
    ascRevenue.map((r) => r[0]),
    ['Alpha', 'Beta', 'Delta', 'Gamma']
  );

  const descRevenue = sortMarkdownTableRows(rows, { columnIndex: 1, direction: 'desc' });
  assert.deepEqual(
    descRevenue.map((r) => r[0]),
    ['Delta', 'Beta', 'Alpha', 'Gamma']
  );

  // Cycle: null -> asc -> desc -> null
  let state = nextTableSortState(null, 1);
  assert.deepEqual(state, { columnIndex: 1, direction: 'asc' });
  state = nextTableSortState(state, 1);
  assert.deepEqual(state, { columnIndex: 1, direction: 'desc' });
  state = nextTableSortState(state, 1);
  assert.equal(state, null);
});

test('classifyModelError maps local provider failures to clear recovery profiles', () => {
  const offline = classifyModelError('fetch failed: connect ECONNREFUSED 127.0.0.1:11434');
  assert.equal(offline.kind, 'offline');
  assert.equal(offline.recommendSettings, true);
  assert.equal(offline.recommendCompact, false);

  const oom = classifyModelError('Ollama error: CUDA error: out of memory when allocating context length');
  assert.equal(oom.kind, 'context_limit');
  assert.equal(oom.recommendCompact, true);

  const missing = classifyModelError('model "llama3.2:70b" not found, try pulling it first');
  assert.equal(missing.kind, 'model_not_found');
  assert.equal(missing.recommendSettings, true);

  const stall = classifyModelError('Request timed out after 120000ms (ETIMEDOUT)');
  assert.equal(stall.kind, 'stall');
  assert.equal(stall.recommendRetry, true);
  assert.equal(stall.recommendCompact, true);

  const auth = classifyModelError('HTTP 401 Unauthorized: Invalid API key');
  assert.equal(auth.kind, 'auth');
  assert.equal(auth.recommendSettings, true);

  const generic = classifyModelError('Unexpected EOF in JSON stream');
  assert.equal(generic.kind, 'generic');
  assert.equal(generic.recommendRetry, true);
});

test('classifyStreamInterruptionRecovery maps live stream interruptions to recovery actions', () => {
  const stopped = classifyStreamInterruptionRecovery({
    kind: 'stopped',
    title: 'Output stopped',
    reason: 'You stopped generation before the model finished.',
  });
  assert.equal(stopped.kind, 'stopped');
  assert.equal(stopped.recommendRetry, true);
  assert.equal(stopped.recommendCompact, false);
  assert.equal(stopped.recommendSettings, false);

  const lengthHit = classifyStreamInterruptionRecovery({
    kind: 'length',
    title: 'Context or output length limit reached',
    reason: 'The model stopped because it ran out of context window.',
  });
  assert.equal(lengthHit.kind, 'context_limit');
  assert.equal(lengthHit.recommendCompact, true);
  assert.equal(lengthHit.recommendRetry, true);

  const unloaded = classifyStreamInterruptionRecovery({
    kind: 'unloaded',
    title: 'Model unloaded mid-stream',
    reason: 'Ollama unloaded the model before finishing.',
  });
  assert.equal(unloaded.kind, 'context_limit');
  assert.equal(unloaded.recommendCompact, true);
  assert.equal(unloaded.recommendSettings, true);

  const offline = classifyStreamInterruptionRecovery({
    kind: 'network_error',
    title: 'Could not reach Ollama',
    reason: 'The browser or local proxy could not connect to the Ollama server.',
    detail: 'fetch failed: connect ECONNREFUSED 127.0.0.1:11434',
  });
  assert.equal(offline.kind, 'offline');
  assert.equal(offline.recommendSettings, true);
  assert.equal(offline.recommendRetry, true);
  assert.match(offline.rawError, /ECONNREFUSED/);

  const oomServer = classifyStreamInterruptionRecovery({
    kind: 'server_error',
    title: 'Ollama returned an error',
    reason: 'CUDA error: out of memory allocating KV cache',
    detail: 'CUDA error: out of memory allocating KV cache',
  });
  assert.equal(oomServer.kind, 'context_limit');
  assert.equal(oomServer.recommendCompact, true);

  const dropped = classifyStreamInterruptionRecovery({
    kind: 'connection_closed',
    title: 'Connection closed before completion',
    reason: 'The stream ended unexpectedly.',
  });
  assert.equal(dropped.kind, 'stall');
  assert.equal(dropped.recommendCompact, true);
  assert.equal(dropped.recommendRetry, true);
});
