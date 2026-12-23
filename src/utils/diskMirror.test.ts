import test from 'node:test';
import assert from 'node:assert/strict';
import { createDiskMirror, type DiskMirrorFailure } from './diskMirror';

test('disk mirror keeps operations on one file in order', async () => {
  const log: string[] = [];
  const mirror = createDiskMirror({
    write: async (_root, path, content) => {
      await new Promise((resolve) => setTimeout(resolve, content === 'slow' ? 20 : 0));
      log.push(`${path}=${content}`);
      return { ok: true };
    },
    remove: async (_root, path) => {
      log.push(`delete ${path}`);
      return { ok: true };
    },
    onFailuresChange: () => {},
  });
  void mirror.write('/p', 'a.ts', 'slow');
  void mirror.write('/p', 'a.ts', 'fast');
  void mirror.remove('/p', 'a.ts');
  await mirror.settled();
  assert.deepEqual(log, ['a.ts=slow', 'a.ts=fast', 'delete a.ts']);
});

test('disk mirror reports failures and clears them once the file is written', async () => {
  let failures: DiskMirrorFailure[] = [];
  let locked = true;
  const mirror = createDiskMirror({
    write: async () => (locked ? { ok: false, error: 'EBUSY' } : { ok: true }),
    remove: async () => {
      throw new Error('offline');
    },
    onFailuresChange: (next) => {
      failures = next;
    },
  });
  const result = await mirror.write('/p', 'a.ts', 'x');
  assert.equal(result.ok, false);
  await mirror.remove('/p', 'b.ts');
  assert.deepEqual(failures.map((f) => [f.path, f.action, f.error]), [
    ['a.ts', 'save', 'EBUSY'],
    ['b.ts', 'delete', 'offline'],
  ]);

  locked = false;
  await mirror.write('/p', 'a.ts', 'x');
  assert.deepEqual(failures.map((f) => f.path), ['b.ts']);
  mirror.clearFailures();
  assert.deepEqual(failures, []);
});

test('settled waits for operations added while waiting, and unsaved files stay known', async () => {
  const done: string[] = [];
  let failNext = false;
  const mirror = createDiskMirror({
    write: async (_root, path) => {
      await new Promise((r) => setTimeout(r, 5));
      done.push(path);
      return failNext ? { ok: false, error: 'disk full' } : { ok: true };
    },
    remove: async () => ({ ok: true }),
    onFailuresChange: () => {},
  });
  void mirror.write('/r', 'a.ts', '1');
  const settled = mirror.settled();
  void mirror.write('/r', 'b.ts', '1');
  await settled;
  assert.deepEqual(done, ['a.ts', 'b.ts']);

  failNext = true;
  assert.deepEqual(await mirror.write('/r', 'a.ts', '2'), { ok: false, error: 'disk full' });
  mirror.clearFailures();
  assert.equal(mirror.hasFailure('/r', 'a.ts'), true);
  failNext = false;
  await mirror.write('/r', 'a.ts', '2');
  assert.equal(mirror.hasFailure('/r', 'a.ts'), false);
});
