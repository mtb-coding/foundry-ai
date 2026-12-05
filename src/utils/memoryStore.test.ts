import test from 'node:test';
import assert from 'node:assert/strict';
import type { MemoryEntry } from '../types/harness';
import {
  filterActiveMemories,
  formatMemoriesForSystemPrompt,
  formatOverflowMemoryNote,
  packMemoriesForPrompt,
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

function makeMemory(
  id: string,
  title: string,
  content: string,
  updatedAt: number
): MemoryEntry {
  return {
    id,
    scope: 'global',
    title,
    content,
    createdAt: updatedAt,
    updatedAt,
    source: 'user',
  };
}

function overflowingMemories(): MemoryEntry[] {
  const list: MemoryEntry[] = [];
  for (let i = 0; i < 40; i += 1) {
    list.push(
      makeMemory(
        `mem-${i}`,
        `Note ${i}`,
        `This is a stored memory about topic ${i}. It is padded so the collection exceeds the prompt budget. `.repeat(3),
        1000 - i
      )
    );
  }
  return list;
}

test('formatMemoriesForSystemPrompt is unchanged when everything fits', () => {
  const memories = [
    makeMemory('mem-new', 'UI Palette', 'Use clean slate dark mode.', 20),
    makeMemory('mem-old', 'Python Env', 'Python 3.13 standard library only.', 10),
  ];
  const expected =
    '<persistent_memory>\nSaved user & project memory across sessions:\n' +
    '- [global] **UI Palette** (id: mem-new): Use clean slate dark mode.\n' +
    '- [global] **Python Env** (id: mem-old): Python 3.13 standard library only.\n' +
    '</persistent_memory>';
  assert.equal(formatMemoriesForSystemPrompt(memories, 'sess-1'), expected);
  assert.equal(
    formatMemoriesForSystemPrompt(memories, 'sess-1', 3500, {
      agentMode: true,
      ranked: [memories[1], memories[0]],
    }),
    expected
  );
  assert.equal(formatMemoriesForSystemPrompt(memories, 'sess-1').includes('more saved memories'), false);
});

test('formatMemoriesForSystemPrompt appends overflow notes in chat and Agent mode', () => {
  const memories = overflowingMemories();
  const chat = formatMemoriesForSystemPrompt(memories, 'sess-1');
  const agent = formatMemoriesForSystemPrompt(memories, 'sess-1', 3500, { agentMode: true });
  const packed = packMemoriesForPrompt(filterActiveMemories(memories, 'sess-1'), 3500);

  assert.match(chat, new RegExp(`${packed.omitted} more saved memories not shown.\\n</persistent_memory>`));
  assert.equal(chat.includes('memory_read'), false);
  assert.match(
    agent,
    new RegExp(
      `${packed.omitted} more saved memories not shown\\. Use memory_read to search them.\\n</persistent_memory>`
    )
  );
  const chatWithoutClose = chat.replace(/\n<\/persistent_memory>$/, '');
  assert.equal(agent, `${chatWithoutClose} Use memory_read to search them.\n</persistent_memory>`);
  assert.equal(packed.omitted > 0, true);
});


test('formatOverflowMemoryNote uses singular and plural wording', () => {
  assert.equal(formatOverflowMemoryNote(1, 0, false), '1 more saved memory not shown.');
  assert.equal(
    formatOverflowMemoryNote(1, 1, false),
    '1 more saved memory not shown (1 relevant to this message).'
  );
  assert.equal(
    formatOverflowMemoryNote(1, 1, true),
    '1 more saved memory not shown (1 relevant to this message). Use memory_read to search them.'
  );
  assert.equal(formatOverflowMemoryNote(4, 0, false), '4 more saved memories not shown.');
  assert.equal(
    formatOverflowMemoryNote(4, 2, true),
    '4 more saved memories not shown (2 relevant to this message). Use memory_read to search them.'
  );
});
