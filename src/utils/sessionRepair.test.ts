import test from 'node:test';
import assert from 'node:assert/strict';
import { repairSession, repairSessions } from './sessionRepair';
import { sanitizeInterruptedAgentSteps } from './workspaceSplit';

const intact = {
  id: 's1',
  title: 'Chat',
  updatedAt: 5,
  model: 'm',
  pinned: true,
  messages: [{ id: 'm1', role: 'user', content: 'hi', createdAt: 1 }],
  files: { 'a.ts': { path: 'a.ts', content: 'a' } },
  artifactVersions: { app: [{ version: 1, artifact: { id: 'app', content: 'x' } }] },
};

test('an intact session is returned unchanged', () => {
  assert.equal(repairSession(intact), intact);
});

test('missing fields are filled in and other fields are kept', () => {
  const repaired = repairSession({ id: 's2', messages: intact.messages, pinned: true });
  assert.ok(repaired);
  assert.deepEqual(repaired.artifactVersions, {});
  assert.deepEqual(repaired.files, {});
  assert.equal(repaired.messages, intact.messages as unknown);
  assert.equal(repaired.pinned, true);
});

test('only the malformed parts are dropped', () => {
  const repaired = repairSession({
    ...intact,
    messages: [intact.messages[0], null, { role: 'assistant', content: { text: 'x' }, agentSteps: 3, attachments: [null, { id: 'a' }] }],
    files: { ...intact.files, 'broken.ts': null },
    artifactVersions: { ...intact.artifactVersions, broken: 'x', empty: [] },
  });
  assert.ok(repaired);
  assert.equal(repaired.messages.length, 2);
  assert.equal(repaired.messages[0].content, 'hi');
  assert.equal(repaired.messages[1].content, '');
  assert.ok(repaired.messages[1].id);
  assert.equal(repaired.messages[1].agentSteps, undefined);
  assert.deepEqual(repaired.messages[1].attachments, [{ id: 'a' }]);
  assert.deepEqual(Object.keys(repaired.files), ['a.ts']);
  assert.deepEqual(Object.keys(repaired.artifactVersions), ['app']);
});

test('entries that are not sessions are removed', () => {
  assert.deepEqual(
    repairSessions([null, 'x', intact]).map((s) => s.id),
    ['s1']
  );
});

test('sessions are repaired when they are loaded', () => {
  const [loaded] = sanitizeInterruptedAgentSteps([{ id: 's3' } as never]);
  assert.deepEqual(loaded.messages, []);
  assert.deepEqual(loaded.artifactVersions, {});
});
