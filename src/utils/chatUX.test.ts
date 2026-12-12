import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isNearScrollBottom,
  findInChatMatches,
  loadDraftMap,
  saveDraftForSession,
  clearDraftForSession,
  type DraftStorageAdapter,
} from './chatUX.ts';

function makeMemoryStorage(): DraftStorageAdapter {
  const store = new Map<string, string>();
  return {
    getItem: (k) => store.get(k) ?? null,
    setItem: (k, v) => {
      store.set(k, v);
    },
  };
}

test('isNearScrollBottom detects bottom vs scrolled up states', () => {
  assert.equal(isNearScrollBottom(920, 600, 1550, 96), true);
  assert.equal(isNearScrollBottom(950, 600, 1550, 96), true);
  assert.equal(isNearScrollBottom(500, 600, 1550, 96), false);
});

test('findInChatMatches finds ordered case-insensitive matches with counts and snippets', () => {
  const msgs = [
    { id: 'm1', role: 'user' as const, content: 'Can we add a Git worktree manager?' },
    { id: 'm2', role: 'assistant' as const, content: 'Yes! Git worktrees keep parallel git edits isolated.' },
    { id: 'm3', role: 'user' as const, content: 'Sounds awesome.' },
  ];
  const results = findInChatMatches(msgs, 'git');
  assert.equal(results.length, 2);
  assert.equal(results[0].messageId, 'm1');
  assert.equal(results[0].matchCount, 1);
  assert.equal(results[1].messageId, 'm2');
  assert.equal(results[1].matchCount, 2);
  assert.match(results[1].snippet, /Git worktrees/i);

  assert.deepEqual(findInChatMatches(msgs, '   '), []);
});

test('per-session draft persistence saves, loads, and clears drafts independently', () => {
  const storage = makeMemoryStorage();
  saveDraftForSession('s1', 'Draft for session 1', storage);
  saveDraftForSession('s2', 'Draft for session 2', storage);

  const loaded = loadDraftMap(storage);
  assert.equal(loaded.s1, 'Draft for session 1');
  assert.equal(loaded.s2, 'Draft for session 2');

  clearDraftForSession('s1', storage);
  const afterClear = loadDraftMap(storage);
  assert.equal(afterClear.s1, undefined);
  assert.equal(afterClear.s2, 'Draft for session 2');
});
