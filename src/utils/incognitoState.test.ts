import test from 'node:test';
import assert from 'node:assert/strict';
import type { StudioSession } from '../types/harness';
import { toggleIncognitoSession } from './incognitoState';

function makeSession(id: string, title: string, incognito?: boolean): StudioSession {
  return {
    id,
    title,
    updatedAt: 1,
    model: 'gemma4:12b',
    messages: [],
    files: {},
    artifactVersions: {},
    incognito,
  };
}

test('toggleIncognitoSession enters a single incognito chat and toggles back to the prior session', () => {
  const s1 = makeSession('s1', 'Main Chat');
  const s2 = makeSession('s2', 'Second Chat');
  let counter = 0;

  // Enter incognito from s2
  const entered = toggleIncognitoSession({
    sessions: [s1, s2],
    activeSessionId: 's2',
    returnSessionId: null,
    createIncognitoSession: () => makeSession(`inc-${++counter}`, 'Incognito', true),
    createFallbackSession: () => makeSession('fallback', 'New Chat'),
  });

  assert.equal(entered.enteringIncognito, true);
  assert.equal(entered.returnSessionId, 's2');
  assert.equal(entered.sessions.filter((s) => s.incognito).length, 1);
  assert.equal(entered.activeSessionId, 'inc-1');

  // Toggle again while in incognito -> exits cleanly back to s2 and removes temporary chat
  const exited = toggleIncognitoSession({
    sessions: entered.sessions,
    activeSessionId: entered.activeSessionId,
    returnSessionId: entered.returnSessionId,
    createIncognitoSession: () => makeSession(`inc-${++counter}`, 'Incognito', true),
    createFallbackSession: () => makeSession('fallback', 'New Chat'),
  });

  assert.equal(exited.enteringIncognito, false);
  assert.equal(exited.activeSessionId, 's2');
  assert.equal(exited.sessions.filter((s) => s.incognito).length, 0);
  assert.deepEqual(exited.removedSessionIds, ['inc-1']);
});

test('toggleIncognitoSession never creates multiple incognito sessions if one already exists', () => {
  const s1 = makeSession('s1', 'Main Chat');
  const existingInc = makeSession('inc-existing', 'Incognito', true);
  let createCalls = 0;

  const res = toggleIncognitoSession({
    sessions: [existingInc, s1],
    activeSessionId: 's1',
    returnSessionId: null,
    createIncognitoSession: () => {
      createCalls += 1;
      return makeSession('inc-new', 'Incognito', true);
    },
    createFallbackSession: () => makeSession('fallback', 'New Chat'),
  });

  assert.equal(createCalls, 0);
  assert.equal(res.enteringIncognito, true);
  assert.equal(res.activeSessionId, 'inc-existing');
  assert.equal(res.sessions.filter((s) => s.incognito).length, 1);
  assert.equal(res.returnSessionId, 's1');
});

test('toggleIncognitoSession creates a fallback normal session if no normal sessions remain on exit', () => {
  const onlyInc = makeSession('inc-only', 'Incognito', true);

  const exited = toggleIncognitoSession({
    sessions: [onlyInc],
    activeSessionId: 'inc-only',
    returnSessionId: null,
    createIncognitoSession: () => makeSession('inc-2', 'Incognito', true),
    createFallbackSession: () => makeSession('fresh-normal', 'New Chat'),
  });

  assert.equal(exited.enteringIncognito, false);
  assert.equal(exited.activeSessionId, 'fresh-normal');
  assert.equal(exited.sessions.length, 1);
  assert.equal(Boolean(exited.sessions[0].incognito), false);
});
