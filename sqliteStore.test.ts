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
