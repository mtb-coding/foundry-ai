import test from 'node:test';
import assert from 'node:assert/strict';
import type { StudioSession } from '../types/harness';
import {
  createSessionSaver,
  mergeUnsavedSessions,
  type SessionSaveProblem,
  type SessionSaveResponse,
} from './sessionSaver';

function makeSession(id: string, updatedAt = 1, title = id): StudioSession {
  return { id, title, updatedAt, model: 'm', messages: [], files: {}, artifactVersions: {} };
}

interface PostedBody {
  sessions: StudioSession[];
  deletedIds?: string[];
  ifNewer?: string[];
}

function setup(respond: (body: PostedBody) => SessionSaveResponse, maxBatchChars?: number) {
  const posts: PostedBody[] = [];
  const problems: Array<SessionSaveProblem | null> = [];
  const retries: Array<() => void> = [];
  const stash = new Map<string, StudioSession>();
  const saver = createSessionSaver({
    maxBatchChars,
    post: async ({ body }) => {
      const parsed = JSON.parse(body) as PostedBody;
      posts.push(parsed);
      return respond(parsed);
    },
    stashUnsaved: async (sessions) => sessions.forEach((s) => stash.set(s.id, s)),
    dropUnsaved: async (ids) => ids.forEach((id) => stash.delete(id)),
    onProblem: (problem) => problems.push(problem),
    scheduleRetry: (retry) => retries.push(retry),
  });
  return { saver, posts, problems, retries, stash };
}

const ok = (): SessionSaveResponse => ({ ok: true, status: 200 });

test('session saver sends only changed sessions and never deletes ones it did not know about', async () => {
  const { saver, posts } = setup(ok);
  const a = makeSession('a');
  const b = makeSession('b');
  saver.markSaved([a, b]);

  await saver.save([a, b]);
  assert.equal(posts.length, 0);

  const edited = { ...a, title: 'edited' };
  await saver.save([edited, b]);
  assert.equal(posts.length, 1);
  assert.deepEqual(posts[0].sessions.map((s) => s.id), ['a']);
  assert.deepEqual(posts[0].ifNewer, []);
  assert.equal(posts[0].deletedIds, undefined);

  await saver.save([edited]);
  assert.deepEqual(posts[1], { sessions: [], deletedIds: ['b'] });
});

test('session saver marks sessions it never confirmed so a newer stored copy is kept', async () => {
  const { saver, posts } = setup(ok);
  await saver.save([makeSession('new')]);
  assert.deepEqual(posts[0].ifNewer, ['new']);
});

test('failed saves are reported, stashed for recovery, and retried until they succeed', async () => {
  let online = false;
  const { saver, posts, problems, retries, stash } = setup(() =>
    online ? ok() : { ok: false, status: 0 }
  );
  await saver.save([makeSession('a', 1, 'My chat')]);
  assert.deepEqual(problems.at(-1), {
    reason: 'unreachable',
    sessionTitles: ['My chat'],
    detail: undefined,
  });
  assert.equal(stash.has('a'), true);
  assert.equal(retries.length, 1);

  online = true;
  retries[0]();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(posts.length, 2);
  assert.equal(problems.at(-1), null);
  assert.equal(stash.size, 0);
});

test('one oversized session does not stop the others from saving', async () => {
  const { saver, posts, problems, stash } = setup(
    (body) =>
      body.sessions.some((s) => s.id === 'huge') ? { ok: false, status: 413 } : ok(),
    150
  );
  const huge = makeSession('huge', 1, 'Huge '.repeat(40).trim());
  const small = makeSession('small');
  await saver.save([huge, small]);
  assert.deepEqual(posts.map((p) => p.sessions.map((s) => s.id)), [['huge'], ['small']]);
  assert.equal(problems.at(-1)?.reason, 'too_large');
  assert.deepEqual([...stash.keys()], ['huge']);

  // It is not re-sent until it changes, but the warning stays.
  await saver.save([huge, small]);
  assert.equal(posts.length, 2);
  assert.equal(problems.at(-1)?.reason, 'too_large');
});

test('saves made while one is in flight collapse into a single follow-up with the latest state', async () => {
  const { saver, posts } = setup(ok);
  const first = makeSession('a', 1);
  const second = { ...first, updatedAt: 2 };
  const third = { ...first, updatedAt: 3 };
  await Promise.all([saver.save([first]), saver.save([second]), saver.save([third])]);
  assert.deepEqual(posts.map((p) => p.sessions[0].updatedAt), [1, 3]);
});

test('mergeUnsavedSessions recovers unsaved work unless the server copy is newer', () => {
  const server = [makeSession('stale', 10), makeSession('newer', 50)];
  const unsaved = [
    makeSession('stale', 20, 'recovered'),
    makeSession('newer', 40, 'outdated'),
    makeSession('missing', 30),
  ];
  const { sessions, recoveredIds } = mergeUnsavedSessions(server, unsaved);
  assert.deepEqual(sessions.map((s) => s.id), ['newer', 'missing', 'stale']);
  assert.equal(sessions.find((s) => s.id === 'stale')?.title, 'recovered');
  assert.equal(sessions.find((s) => s.id === 'newer')?.title, 'newer');
  assert.deepEqual(recoveredIds.sort(), ['missing', 'stale']);
});
