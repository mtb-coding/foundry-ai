import test from 'node:test';
import assert from 'node:assert/strict';
import {
  clearSessionQueue,
  consumeSteeringPrompts,
  dequeuePrompt,
  enqueuePrompt,
  formatSteeringPromptText,
  getSessionQueue,
  loadPromptQueues,
  moveQueuedPromptDown,
  moveQueuedPromptUp,
  removeQueuedPrompt,
  savePromptQueues,
  toggleQueuedPromptMode,
  type SessionPromptQueues,
} from './promptQueue';

test('enqueuePrompt, dequeuePrompt, and getSessionQueue maintain FIFO order per session', () => {
  let queues: SessionPromptQueues = {};
  const empty = enqueuePrompt(queues, 's1', { text: '   ' });
  assert.equal(empty.item, null);
  assert.equal(getSessionQueue(empty.queues, 's1').length, 0);

  const r1 = enqueuePrompt(queues, 's1', { text: 'First follow-up', id: 'q1', createdAt: 10 });
  queues = r1.queues;
  const r2 = enqueuePrompt(queues, 's1', { text: 'Second follow-up', id: 'q2', createdAt: 20 });
  queues = r2.queues;
  const rOther = enqueuePrompt(queues, 's2', { text: 'Other session task', id: 'q3', createdAt: 30 });
  queues = rOther.queues;

  assert.deepEqual(
    getSessionQueue(queues, 's1').map((i) => i.text),
    ['First follow-up', 'Second follow-up']
  );
  assert.deepEqual(
    getSessionQueue(queues, 's2').map((i) => i.text),
    ['Other session task']
  );

  const d1 = dequeuePrompt(queues, 's1');
  assert.equal(d1.item?.id, 'q1');
  assert.deepEqual(
    getSessionQueue(d1.queues, 's1').map((i) => i.id),
    ['q2']
  );

  const d2 = dequeuePrompt(d1.queues, 's1');
  assert.equal(d2.item?.id, 'q2');
  assert.equal(d2.queues.s1, undefined);
  assert.equal(getSessionQueue(d2.queues, 's2').length, 1);
});

test('moveQueuedPromptUp, removeQueuedPrompt, and clearSessionQueue manage queued items cleanly', () => {
  let queues: SessionPromptQueues = {};
  queues = enqueuePrompt(queues, 's1', { text: 'One', id: 'q1' }).queues;
  queues = enqueuePrompt(queues, 's1', { text: 'Two', id: 'q2' }).queues;
  queues = enqueuePrompt(queues, 's1', { text: 'Three', id: 'q3' }).queues;

  queues = moveQueuedPromptUp(queues, 's1', 'q3');
  assert.deepEqual(
    getSessionQueue(queues, 's1').map((i) => i.id),
    ['q1', 'q3', 'q2']
  );

  // Moving item at index 0 is a no-op
  queues = moveQueuedPromptUp(queues, 's1', 'q1');
  assert.deepEqual(
    getSessionQueue(queues, 's1').map((i) => i.id),
    ['q1', 'q3', 'q2']
  );

  const rem = removeQueuedPrompt(queues, 's1', 'q3');
  assert.equal(rem.removed?.text, 'Three');
  assert.deepEqual(
    getSessionQueue(rem.queues, 's1').map((i) => i.id),
    ['q1', 'q2']
  );

  const cleared = clearSessionQueue(rem.queues, 's1');
  assert.equal(getSessionQueue(cleared, 's1').length, 0);
});

test('enqueuePrompt preserves attachments and quotes even when text is empty', () => {
  const { queues, item } = enqueuePrompt({}, 's1', {
    text: '',
    quotes: [{ id: 'qt-1', messageId: 'm1', text: 'important snippet' }],
  });
  assert.ok(item);
  assert.equal(item?.quotes.length, 1);
  assert.equal(getSessionQueue(queues, 's1')[0]?.quotes[0]?.text, 'important snippet');
});

test('moveQueuedPromptDown reorders queued prompts toward the end and ignores the last item', () => {
  let queues: SessionPromptQueues = {};
  queues = enqueuePrompt(queues, 's1', { text: 'One', id: 'q1' }).queues;
  queues = enqueuePrompt(queues, 's1', { text: 'Two', id: 'q2' }).queues;
  queues = enqueuePrompt(queues, 's1', { text: 'Three', id: 'q3' }).queues;

  queues = moveQueuedPromptDown(queues, 's1', 'q1');
  assert.deepEqual(
    getSessionQueue(queues, 's1').map((i) => i.id),
    ['q2', 'q1', 'q3']
  );

  // Moving last item is a no-op
  queues = moveQueuedPromptDown(queues, 's1', 'q3');
  assert.deepEqual(
    getSessionQueue(queues, 's1').map((i) => i.id),
    ['q2', 'q1', 'q3']
  );
});

test('savePromptQueues and loadPromptQueues round-trip queues and remove storage when empty', () => {
  const backing = new Map<string, string>();
  const mockStorage = {
    getItem: (k: string) => backing.get(k) ?? null,
    setItem: (k: string, v: string) => {
      backing.set(k, v);
    },
    removeItem: (k: string) => {
      backing.delete(k);
    },
  };

  let queues: SessionPromptQueues = {};
  queues = enqueuePrompt(queues, 's1', { text: 'Persist me', id: 'qp-1', createdAt: 100 }).queues;
  queues = enqueuePrompt(queues, 's1', { text: 'Steer me', id: 'qp-2', createdAt: 101, mode: 'steer' }).queues;
  savePromptQueues(queues, mockStorage);

  const loaded = loadPromptQueues(mockStorage);
  assert.equal(getSessionQueue(loaded, 's1').length, 2);
  assert.equal(getSessionQueue(loaded, 's1')[0]?.mode, 'queue');
  assert.equal(getSessionQueue(loaded, 's1')[1]?.mode, 'steer');

  savePromptQueues({}, mockStorage);
  assert.equal(backing.size, 0);
  assert.deepEqual(loadPromptQueues(mockStorage), {});
});

test('toggleQueuedPromptMode, consumeSteeringPrompts, and formatSteeringPromptText isolate steer notes', () => {
  let queues: SessionPromptQueues = {};
  queues = enqueuePrompt(queues, 's1', { text: 'After run task', id: 'q1', mode: 'queue' }).queues;
  queues = enqueuePrompt(queues, 's1', {
    text: 'Use Tailwind v4',
    id: 'q2',
    mode: 'steer',
    quotes: [{ id: 'qt-1', messageId: 'm1', text: 'className="text-sm"' }],
    attachments: [
      { id: 'a1', name: 'tokens.json', mimeType: 'application/json', size: 42, kind: 'text', textContent: '{}' },
    ],
  }).queues;
  queues = enqueuePrompt(queues, 's1', { text: 'Promote me to steer', id: 'q3', mode: 'queue' }).queues;

  queues = toggleQueuedPromptMode(queues, 's1', 'q3');
  assert.equal(getSessionQueue(queues, 's1').find((i) => i.id === 'q3')?.mode, 'steer');

  const consumed = consumeSteeringPrompts(queues, 's1');
  assert.deepEqual(
    consumed.items.map((i) => i.id),
    ['q2', 'q3']
  );
  assert.deepEqual(
    getSessionQueue(consumed.queues, 's1').map((i) => i.id),
    ['q1']
  );

  const formatted = formatSteeringPromptText(consumed.items[0]);
  assert.match(formatted, /Use Tailwind v4/);
  assert.match(formatted, /> className="text-sm"/);
  assert.match(formatted, /\[Attached files: tokens\.json\]/);

  // Consuming again when none left is a no-op
  const emptyConsume = consumeSteeringPrompts(consumed.queues, 's1');
  assert.equal(emptyConsume.items.length, 0);
  assert.equal(getSessionQueue(emptyConsume.queues, 's1').length, 1);
});

