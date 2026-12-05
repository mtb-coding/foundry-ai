import test from 'node:test';
import assert from 'node:assert/strict';
import {
  filterActiveMemories,
  formatMemoriesForSystemPrompt,
  searchMemories,
  upsertMemoryEntry,
} from './memoryStore';

test('upsertMemoryEntry creates, updates by title, and scopes memories cleanly', () => {
  const r1 = upsertMemoryEntry([], {
    title: 'Preferred Stack',
    content: 'Use TypeScript strict mode and Tailwind CSS.',
    scope: 'global',
    source: 'model',
  });
  assert.equal(r1.memories.length, 1);

  const r2 = upsertMemoryEntry(r1.memories, {
    title: 'preferred stack',
    content: 'Use TypeScript strict mode, Tailwind CSS, and Node test.',
    scope: 'global',
    source: 'user',
  });
  assert.equal(r2.memories.length, 1);
  assert.match(r2.memories[0].content, /Node test/);

  const r3 = upsertMemoryEntry(r2.memories, {
    title: 'Session DB Note',
    content: 'Uses SQLite.',
    scope: 'session',
    sessionId: 'sess-a',
    source: 'model',
  });

  assert.equal(filterActiveMemories(r3.memories, 'sess-a').length, 2);
  assert.equal(filterActiveMemories(r3.memories, 'sess-b').length, 1);
});

test('searchMemories and formatMemoriesForSystemPrompt filter and format entries', () => {
  const { memories: m1 } = upsertMemoryEntry([], {
    title: 'Python Env',
    content: 'Python 3.13 standard library only.',
    scope: 'global',
    source: 'user',
  });
  const { memories: m2 } = upsertMemoryEntry(m1, {
    title: 'UI Palette',
    content: 'Use clean slate dark mode.',
    scope: 'global',
    source: 'model',
  });

  const hits = searchMemories(m2, 'sess-1', 'python');
  assert.equal(hits.length, 1);
  assert.equal(hits[0].title, 'Python Env');

  const promptBlock = formatMemoriesForSystemPrompt(m2, 'sess-1');
  assert.match(promptBlock, /<persistent_memory>/);
  assert.match(promptBlock, /Python 3\.13 standard library only\./);
});
