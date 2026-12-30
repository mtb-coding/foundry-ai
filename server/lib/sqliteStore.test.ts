import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FoundrySqliteStore } from './sqliteStore';

test('FoundrySqliteStore handles undefined KV values safely and indexes same-timestamp messages without collisions', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'foundry-sqlite-test-'));
  const dbPath = path.join(tmpDir, 'test.sqlite');
  const store = new FoundrySqliteStore(dbPath);
  try {
    // Previously threw a NOT NULL constraint error when value was undefined
    store.saveKv('optional_key', undefined);
    assert.equal(store.getKv('optional_key'), null);

    store.saveKv('theme', 'dark');
    assert.equal(store.getKv('theme'), 'dark');

    const now = Date.now();
    store.saveSessions([
      {
        id: 'sess-1',
        title: 'Collision Check',
        updatedAt: now,
        messages: [
          { role: 'user', content: 'first_unique_token_alpha', timestamp: now },
          { role: 'assistant', content: 'second_unique_token_beta', timestamp: now },
        ],
      },
    ]);

    const hitA = store.searchHistory('first_unique_token_alpha', 10);
    const hitB = store.searchHistory('second_unique_token_beta', 10);
    assert.equal(hitA.length, 1);
    assert.equal(hitB.length, 1);
    assert.notEqual(hitA[0].messageId, hitB[0].messageId);
  } finally {
    store.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('saveSessions keeps sessions missing from the list and deletes only the ones named', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'foundry-sqlite-test-'));
  const store = new FoundrySqliteStore(path.join(tmpDir, 'test.sqlite'));
  const ids = () => store.getSessions().map((s) => s.id).sort();
  try {
    store.saveSessions([
      { id: 'old', title: 'Old', updatedAt: 1, messages: [{ role: 'user', content: 'needle' }] },
      { id: 'from-tab-a', title: 'New in tab A', updatedAt: 2, messages: [] },
    ]);

    // A stale tab that only knows about "old" must not remove tab A's chat.
    store.saveSessions([{ id: 'old', title: 'Edited in tab B', updatedAt: 3, messages: [] }]);
    assert.deepEqual(ids(), ['from-tab-a', 'old']);

    const result = store.saveSessions([], { deletedIds: ['old', 'never-existed'] });
    assert.equal(result.deleted, 1);
    assert.deepEqual(ids(), ['from-tab-a']);
    assert.equal(store.searchHistory('needle', 10).length, 0);
  } finally {
    store.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('saveSessions keeps a newer stored copy only for sessions listed in ifNewer', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'foundry-sqlite-test-'));
  const store = new FoundrySqliteStore(path.join(tmpDir, 'test.sqlite'));
  try {
    store.saveSessions([{ id: 's', title: 'stored', updatedAt: 10, messages: [] }]);
    const older = { id: 's', title: 'older', updatedAt: 5, messages: [] };
    assert.equal(store.saveSessions([older], { ifNewer: ['s'] }).skipped, 1);
    assert.equal(store.getSessions()[0].title, 'stored');
    assert.equal(store.saveSessions([older]).updated, 1);
    assert.equal(store.getSessions()[0].title, 'older');
  } finally {
    store.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});