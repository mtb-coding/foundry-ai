import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isNearScrollBottom,
  computeScrollFollowState,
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

test('computeScrollFollowState detaches immediately on small upward scroll and only re-attaches at true bottom', () => {
  // Small 30px upward scroll while streaming must immediately detach autoFollow
  const detached = computeScrollFollowState({
    scrollTop: 920,
    prevScrollTop: 950,
    clientHeight: 600,
    scrollHeight: 1550,
    wasAutoFollowing: true,
    isProgrammaticScroll: false,
  });
  assert.equal(detached.autoFollow, false);
  assert.equal(detached.showJumpButton, false);

  // Continuing to scroll further up shows Jump button and stays detached
  const furtherUp = computeScrollFollowState({
    scrollTop: 700,
    prevScrollTop: 920,
    clientHeight: 600,
    scrollHeight: 1550,
    wasAutoFollowing: false,
    isProgrammaticScroll: false,
  });
  assert.equal(furtherUp.autoFollow, false);
  assert.equal(furtherUp.showJumpButton, true);

  // Programmatic scroll events preserve autoFollow without overriding detachment
  const prog = computeScrollFollowState({
    scrollTop: 700,
    prevScrollTop: 700,
    clientHeight: 600,
    scrollHeight: 1800,
    wasAutoFollowing: false,
    isProgrammaticScroll: true,
  });
  assert.equal(prog.autoFollow, false);
  assert.equal(prog.showJumpButton, true);

  // Scrolling back down to within 24px of bottom re-attaches cleanly
  const reattached = computeScrollFollowState({
    scrollTop: 1185,
    prevScrollTop: 900,
    clientHeight: 600,
    scrollHeight: 1800,
    wasAutoFollowing: false,
    isProgrammaticScroll: false,
  });
  assert.equal(reattached.autoFollow, true);
  assert.equal(reattached.showJumpButton, false);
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
