import test from 'node:test';
import assert from 'node:assert/strict';
import type { MemoryEntry } from '../types/harness';
import { cosineSimilarity } from './embeddings';
import {
  MEMORY_EMBED_CACHE_KEY,
  buildMemoryQueryText,
  keywordRelevanceScore,
  memoryEmbedCacheKey,
  tokenizeMemoryText,
  prepareTurnEmbeddings,
  resolveMemoryRanking,
  searchMemoriesRanked,
  selectRelevantIds,
  type MemoryEmbedCache,
} from './memoryRanking';
import {
  filterActiveMemories,
  formatMemoriesForSystemPrompt,
  packMemoriesForPrompt,
} from './memoryStore';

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
  const list: MemoryEntry[] = [
    makeMemory(
      'mem-python',
      'Python Env',
      'Use Python 3.13 and the standard library only, with pytest for tests.',
      9000
    ),
    makeMemory(
      'mem-ui',
      'UI Palette',
      'Use a clean slate dark mode and Plus Jakarta Sans.',
      8000
    ),
  ];
  for (let i = 0; i < 40; i += 1) {
    list.push(
      makeMemory(
        `mem-pad-${i}`,
        `Filler ${i}`,
        `Unrelated padding memory ${i} used only to exceed the prompt character budget. `.repeat(3),
        1000 - i
      )
    );
  }
  return list;
}

function unit(vec: number[]): number[] {
  const mag = Math.sqrt(vec.reduce((sum, n) => sum + n * n, 0));
  return mag === 0 ? vec : vec.map((n) => n / mag);
}

test('keywordRelevanceScore measures query term coverage', () => {
  assert.equal(keywordRelevanceScore('Python tests', 'Python Env', 'pytest for tests'), 1);
  assert.equal(keywordRelevanceScore('python type system', 'Python Env', 'standard library'), 1 / 3);
  assert.equal(keywordRelevanceScore('typescript', 'Python Env', 'standard library'), 0);
  assert.ok(
    keywordRelevanceScore(
      'src/utils/memoryRanking.ts',
      'Ranking module',
      'The scorer lives in src/utils/memoryRanking.ts.'
    ) > 0.9
  );
  assert.ok(
    keywordRelevanceScore(
      'memoryRanking.ts',
      'Ranking module',
      'The scorer lives in src/utils/memoryRanking.ts.'
    ) > 0
  );
  assert.ok(tokenizeMemoryText('src/utils/memoryRanking.ts').includes('memoryranking.ts'));
  assert.equal(keywordRelevanceScore('Please keep going', 'Python Env', 'standard library'), 0);
});

test('resolveMemoryRanking returns undefined when memories fit the budget', async () => {
  const memories = [makeMemory('mem-1', 'UI Palette', 'Use clean slate dark mode.', 2)];
  const ranked = await resolveMemoryRanking({
    memories,
    sessionId: 'sess-1',
    query: 'What font should I use?',
    embed: async () => {
      throw new Error('should not embed when everything fits');
    },
    embeddingModel: 'nomic-embed-text',
    cache: {},
  });
  assert.equal(ranked, undefined);
});

test('resolveMemoryRanking orders overflow memories by a fake embedder', async () => {
  const memories = overflowingMemories();
  const queryVec = unit([1, 0]);
  const vectors: Record<string, number[]> = {
    query: queryVec,
    'mem-python': unit([0.15, 0.99]),
    'mem-ui': unit([0.99, 0.1]),
  };
  let embedCalls = 0;
  const embed = async (texts: string[]) => {
    embedCalls += 1;
    return texts.map((text) => {
      if (text === 'Please keep the dark mode palette consistent.') return vectors.query;
      if (text.startsWith('UI Palette')) return vectors['mem-ui'];
      if (text.startsWith('Python Env')) return vectors['mem-python'];
      return unit([0, 1]);
    });
  };

  const ranked = await resolveMemoryRanking({
    memories,
    sessionId: 'sess-1',
    query: 'Please keep the dark mode palette consistent.',
    embeddingModel: 'nomic-embed-text',
    embed,
    cache: {},
  });

  assert.ok(ranked?.ranked);
  assert.equal(ranked.ranked[0].id, 'mem-ui');
  assert.deepEqual(ranked.relevantIds, ['mem-ui']);
  assert.equal(embedCalls, 1);
  assert.ok(cosineSimilarity(vectors.query, vectors['mem-ui']) > 0.5);

  const packedDefault = packMemoriesForPrompt(filterActiveMemories(memories, 'sess-1'), 3500);
  const packedRanked = packMemoriesForPrompt(ranked.ranked, 3500);
  assert.ok(packedDefault.included.some((m) => m.id === 'mem-python'));
  assert.ok(packedRanked.included.some((m) => m.id === 'mem-ui'));
  assert.equal(
    packedRanked.included[0].id,
    'mem-ui'
  );
});

test('resolveMemoryRanking keeps the current order when nothing is relevant', async () => {
  const memories = overflowingMemories();
  const current = filterActiveMemories(memories, 'sess-1').map((m) => m.id);
  const ranked = await resolveMemoryRanking({
    memories,
    sessionId: 'sess-1',
    query: 'quantum chromodynamics lattice gauge theory',
    cache: {},
  });
  assert.equal(ranked, undefined);

  const block = formatMemoriesForSystemPrompt(memories, 'sess-1', 3500, { ranked: undefined });
  const defaultBlock = formatMemoriesForSystemPrompt(memories, 'sess-1');
  assert.equal(block, defaultBlock);
  assert.deepEqual(current, filterActiveMemories(memories, 'sess-1').map((m) => m.id));
});

test('memory embedding cache skips unchanged memories and re-embeds edits', async () => {
  const memories = overflowingMemories();
  const cache: MemoryEmbedCache = {};
  let textsEmbedded: string[][] = [];
  const embed = async (texts: string[]) => {
    textsEmbedded.push(texts);
    return texts.map((text) => {
      if (text.includes('dark mode') || text.includes('palette')) return unit([1, 0]);
      return unit([0, 1]);
    });
  };

  await resolveMemoryRanking({
    memories,
    sessionId: 'sess-1',
    query: 'Keep the dark mode palette.',
    embeddingModel: 'nomic-embed-text',
    embed,
    cache,
  });

  const firstBatch = textsEmbedded[0];
  assert.ok(firstBatch.length > 1);
  const uiKey = memoryEmbedCacheKey('nomic-embed-text', 'UI Palette', memories[1].content);
  assert.ok(cache[uiKey]);

  textsEmbedded = [];
  await resolveMemoryRanking({
    memories,
    sessionId: 'sess-1',
    query: 'Keep the dark mode palette.',
    embeddingModel: 'nomic-embed-text',
    embed,
    cache,
  });
  assert.equal(textsEmbedded.length, 1);
  assert.deepEqual(textsEmbedded[0], ['Keep the dark mode palette.']);

  const edited = memories.map((m) =>
    m.id === 'mem-ui'
      ? { ...m, content: 'Use a clean slate dark mode and a warmer accent.' }
      : m
  );
  textsEmbedded = [];
  await resolveMemoryRanking({
    memories: edited,
    sessionId: 'sess-1',
    query: 'Keep the dark mode palette.',
    embeddingModel: 'nomic-embed-text',
    embed,
    cache,
  });
  assert.equal(textsEmbedded.length, 1);
  assert.equal(textsEmbedded[0].length, 2);
  assert.ok(textsEmbedded[0].some((text) => text.includes('warmer accent')));
  assert.equal(cache[uiKey], undefined);
});

test('resolveMemoryRanking falls back to keywords when embedding fails or times out', async () => {
  const memories = overflowingMemories();
  const failed = await resolveMemoryRanking({
    memories,
    sessionId: 'sess-1',
    query: 'Keep the dark mode palette.',
    embeddingModel: 'nomic-embed-text',
    cache: {},
    embed: async () => {
      throw new Error('ollama down');
    },
  });
  assert.ok(failed?.ranked);
  assert.equal(failed.ranked[0].id, 'mem-ui');
  assert.deepEqual(failed.relevantIds, ['mem-ui']);

  const timedOut = await resolveMemoryRanking({
    memories,
    sessionId: 'sess-1',
    query: 'Keep the dark mode palette.',
    embeddingModel: 'nomic-embed-text',
    cache: {},
    timeoutMs: 20,
    embed: async (_texts, signal) =>
      new Promise((_, reject) => {
        const fail = () => reject(new Error('aborted'));
        if (signal?.aborted) {
          fail();
          return;
        }
        signal?.addEventListener('abort', fail, { once: true });
      }),
  });
  assert.ok(timedOut?.ranked);
  assert.equal(timedOut.ranked[0].id, 'mem-ui');
  assert.deepEqual(timedOut.relevantIds, ['mem-ui']);
});

test('load and save of the memory embedding cache is isolated in tests', async () => {
  const store: Record<string, string> = {};
  const storage = {
    getItem: (key: string) => store[key] ?? null,
    setItem: (key: string, value: string) => {
      store[key] = value;
    },
  };
  const memories = overflowingMemories();
  await resolveMemoryRanking({
    memories,
    sessionId: 'sess-1',
    query: 'Keep the dark mode palette.',
    embeddingModel: 'nomic-embed-text',
    persistCache: true,
    storage,
    embed: async (texts) => texts.map(() => unit([1, 0])),
  });
  assert.ok(store[MEMORY_EMBED_CACHE_KEY]);
  const parsed = JSON.parse(store[MEMORY_EMBED_CACHE_KEY]) as MemoryEmbedCache;
  assert.ok(Object.keys(parsed).length > 0);
});


function unitVec(vec: number[]): number[] {
  const mag = Math.sqrt(vec.reduce((sum, n) => sum + n * n, 0));
  return mag === 0 ? vec : vec.map((n) => n / mag);
}

function manyRelevantMemories(count: number, padding: number): MemoryEntry[] {
  const list: MemoryEntry[] = [];
  for (let i = 0; i < count; i += 1) {
    list.push(
      makeMemory(
        `mem-rel-${i}`,
        `Dark Mode ${i}`,
        `Palette guidance ${i} for dark mode, typography, and contrast in the UI. `.repeat(4),
        8000 - i
      )
    );
  }
  for (let i = 0; i < padding; i += 1) {
    list.push(
      makeMemory(
        `mem-pad-${i}`,
        `Filler ${i}`,
        `Unrelated padding memory ${i} used only to exceed the prompt character budget. `.repeat(3),
        1000 - i
      )
    );
  }
  return list;
}

const darkModeEmbed = async (texts: string[]) =>
  texts.map((text) =>
    /dark mode|palette|contrast|typography/i.test(text) ? unitVec([1, 0]) : unitVec([0, 1])
  );

test('overflow notes count relevant memories that did not fit', async () => {
  const memories = manyRelevantMemories(30, 10);
  const result = await resolveMemoryRanking({
    memories,
    sessionId: 'sess-1',
    query: 'Keep the dark mode palette consistent.',
    embeddingModel: 'nomic-embed-text',
    embed: darkModeEmbed,
    cache: {},
  });
  assert.ok(result?.ranked);
  assert.equal(result.relevantIds.length, 30);

  const agent = formatMemoriesForSystemPrompt(memories, 'sess-1', 3500, {
    agentMode: true,
    ranked: result.ranked,
    relevantIds: result.relevantIds,
  });
  const packedAgent = packMemoriesForPrompt(result.ranked, 3500, { relevantIds: result.relevantIds });
  assert.ok(packedAgent.omittedRelevant > 0);
  assert.match(
    agent,
    new RegExp(
      `${packedAgent.omitted} more saved memories not shown \\(${packedAgent.omittedRelevant} relevant to this message\\)\\. Use memory_read to search them\\.\\n</persistent_memory>`
    )
  );

  const irrelevantOverflow = formatMemoriesForSystemPrompt(memories, 'sess-1', 3500, {
    agentMode: true,
  });
  assert.match(irrelevantOverflow, /\d+ more saved memories not shown\. Use memory_read to search them\./);
  assert.equal(irrelevantOverflow.includes('relevant to this message'), false);
});

test('chat mode uses a 2x budget so extra relevant memories stay in the prompt', async () => {
  const memories = manyRelevantMemories(30, 10);
  const result = await resolveMemoryRanking({
    memories,
    sessionId: 'sess-1',
    query: 'Keep the dark mode palette consistent.',
    embeddingModel: 'nomic-embed-text',
    embed: darkModeEmbed,
    cache: {},
  });
  assert.ok(result?.ranked);
  const packedBase = packMemoriesForPrompt(result.ranked, 3500, { relevantIds: result.relevantIds });
  const packedChat = packMemoriesForPrompt(result.ranked, 3500, {
    relevantIds: result.relevantIds,
    extraMaxChars: 7000,
  });
  assert.ok(packedChat.included.length > packedBase.included.length);
  assert.ok(packedChat.omittedRelevant < packedBase.omittedRelevant);
  assert.equal(
    packedChat.included.every((mem, index) => {
      if (index < packedBase.included.length) return packedBase.included[index].id === mem.id;
      return result.relevantIds.includes(mem.id);
    }),
    true
  );

  const chat = formatMemoriesForSystemPrompt(memories, 'sess-1', 3500, {
    ranked: result.ranked,
    relevantIds: result.relevantIds,
  });
  assert.equal(chat.includes('memory_read'), false);
  packedChat.included.forEach((mem) => {
    assert.match(chat, new RegExp(`id: ${mem.id}`));
  });
  if (packedChat.omittedRelevant > 0) {
    assert.match(
      chat,
      new RegExp(
        `${packedChat.omitted} more saved memories not shown \\(${packedChat.omittedRelevant} relevant to this message\\)\\.\\n</persistent_memory>`
      )
    );
  } else if (packedChat.omitted > 0) {
    assert.match(chat, new RegExp(`${packedChat.omitted} more saved memories not shown\\.\\n</persistent_memory>`));
    assert.equal(chat.includes('relevant to this message'), false);
  }

  const agent = formatMemoriesForSystemPrompt(memories, 'sess-1', 3500, {
    agentMode: true,
    ranked: result.ranked,
    relevantIds: result.relevantIds,
  });
  const agentIncluded = packMemoriesForPrompt(result.ranked, 3500, { relevantIds: result.relevantIds });
  assert.equal(agentIncluded.included.length, packedBase.included.length);
  assert.ok(agent.includes('Use memory_read to search them.'));
  // Chat kept more relevant memories than Agent, which stays on the 3500 cap.
  const chatIds = packedChat.included.filter((m) => result.relevantIds.includes(m.id)).length;
  const agentIds = agentIncluded.included.filter((m) => result.relevantIds.includes(m.id)).length;
  assert.ok(chatIds > agentIds);
});

test('searchMemoriesRanked surfaces relevant memories with embeddings and falls back to keywords', async () => {
  const memories = manyRelevantMemories(8, 20);
  const cache: MemoryEmbedCache = {};
  const hits = await searchMemoriesRanked({
    memories,
    sessionId: 'sess-1',
    query: 'dark mode palette typography',
    embeddingModel: 'nomic-embed-text',
    embed: darkModeEmbed,
    cache,
  });
  assert.ok(hits.length >= 8);
  assert.equal(hits[0].id, 'mem-rel-0');
  assert.equal(
    hits.every((m) => m.id.startsWith('mem-rel-')),
    true
  );
  assert.ok(Object.keys(cache).length > 0);

  const failed = await searchMemoriesRanked({
    memories,
    sessionId: 'sess-1',
    query: 'dark mode palette typography',
    embeddingModel: 'nomic-embed-text',
    cache: {},
    embed: async () => {
      throw new Error('ollama down');
    },
  });
  assert.ok(failed.some((m) => m.id === 'mem-rel-0'));
  assert.equal(
    failed.every((m) => /dark mode|palette|typography/i.test(`${m.title}\n${m.content}`)),
    true
  );

  const keywords = await searchMemoriesRanked({
    memories,
    sessionId: 'sess-1',
    query: 'dark mode palette typography',
  });
  assert.deepEqual(
    keywords.map((m) => m.id),
    failed.map((m) => m.id)
  );

  const none = await searchMemoriesRanked({
    memories,
    sessionId: 'sess-1',
    query: 'quantum chromodynamics lattice gauge theory',
  });
  assert.deepEqual(none, []);
});


test('selectRelevantIds ignores a flat high-scoring distribution', () => {
  const scores = new Map([
    ['a', 0.81],
    ['b', 0.808],
    ['c', 0.805],
    ['d', 0.802],
    ['e', 0.8],
    ['f', 0.799],
  ]);
  assert.deepEqual(selectRelevantIds(scores), []);
});

test('selectRelevantIds keeps a clear winner above the distribution', () => {
  const scores = new Map([
    ['winner', 0.84],
    ['mid-a', 0.22],
    ['mid-b', 0.2],
    ['mid-c', 0.19],
    ['mid-d', 0.18],
    ['mid-e', 0.17],
  ]);
  assert.deepEqual(selectRelevantIds(scores), ['winner']);
});

test('a flat embedder still ranks a distinctive keyword match', async () => {
  const memories = overflowingMemories();
  const ranked = await resolveMemoryRanking({
    memories,
    sessionId: 'sess-1',
    query: 'Please keep the dark mode palette consistent.',
    embeddingModel: 'nomic-embed-text',
    cache: {},
    embed: async (texts) => texts.map(() => unit([1, 0])),
  });
  assert.ok(ranked?.ranked);
  assert.equal(ranked.ranked[0].id, 'mem-ui');
  assert.deepEqual(ranked.relevantIds, ['mem-ui']);
});

test('a flat embedder with no keyword matches marks nothing relevant', async () => {
  const memories = overflowingMemories();
  const ranked = await resolveMemoryRanking({
    memories,
    sessionId: 'sess-1',
    query: 'quantum chromodynamics lattice gauge theory',
    embeddingModel: 'nomic-embed-text',
    cache: {},
    embed: async (texts) => texts.map(() => unit([1, 0])),
  });
  assert.equal(ranked, undefined);
  const block = formatMemoriesForSystemPrompt(memories, 'sess-1');
  assert.match(block, /\d+ more saved memories not shown\.\n<\/persistent_memory>/);
  assert.equal(block.includes('relevant to this message'), false);
  const first = block.split('\n').find((line) => line.startsWith('- ['));
  assert.match(first || '', /Python Env/);
});

test('a short follow-up matches through the previous turn', async () => {
  const memories = overflowingMemories();
  const query = buildMemoryQueryText([
    { role: 'user', content: 'Please keep the dark mode palette consistent.' },
    {
      role: 'assistant',
      content: 'I will stick with the slate dark theme and Plus Jakarta Sans.',
    },
    { role: 'user', content: 'Do that again.' },
  ]);
  assert.match(query, /Do that again/);
  assert.match(query, /dark mode palette/);
  assert.match(query, /slate dark theme/);

  const ranked = await resolveMemoryRanking({
    memories,
    sessionId: 'sess-1',
    query,
    embeddingModel: 'nomic-embed-text',
    cache: {},
    embed: async (texts) =>
      texts.map((text) =>
        /dark mode|palette|jakarta|slate dark/i.test(text) ? unit([1, 0]) : unit([0, 1])
      ),
  });
  assert.ok(ranked?.ranked);
  assert.equal(ranked.ranked[0].id, 'mem-ui');
  assert.deepEqual(ranked.relevantIds, ['mem-ui']);
});

test('prepareTurnEmbeddings shares one query embed between ranking and RAG', async () => {
  const memories = overflowingMemories();
  const cache: MemoryEmbedCache = {};
  let calls = 0;
  const embed = async (texts: string[]) => {
    calls += 1;
    return texts.map((text) =>
      /dark mode|palette/i.test(text) ? unit([1, 0]) : unit([0, 1])
    );
  };
  const query = 'Please keep the dark mode palette consistent.';
  const prepared = await prepareTurnEmbeddings({
    query,
    memories,
    sessionId: 'sess-1',
    embeddingModel: 'nomic-embed-text',
    embed,
    cache,
    includeMemories: true,
  });
  assert.ok(prepared?.queryVector);
  assert.equal(calls, 1);

  const ranked = await resolveMemoryRanking({
    memories,
    sessionId: 'sess-1',
    query,
    embeddingModel: 'nomic-embed-text',
    embed,
    cache,
    queryVector: prepared.queryVector,
  });
  assert.ok(ranked?.ranked);
  assert.equal(ranked.ranked[0].id, 'mem-ui');
  assert.equal(calls, 1);
  // Workspace RAG reuses the same vector instead of embedding the query again.
  assert.equal(prepared.queryVector.length, 2);
  assert.equal(calls, 1);
});

test('resolveMemoryRanking ranks by keywords when embeddings are unavailable', async () => {
  const memories = overflowingMemories();
  const ranked = await resolveMemoryRanking({
    memories,
    sessionId: 'sess-1',
    query: 'Keep the dark mode palette.',
    cache: {},
  });
  assert.ok(ranked?.ranked);
  assert.equal(ranked.ranked[0].id, 'mem-ui');
  assert.deepEqual(ranked.relevantIds, ['mem-ui']);
});

test('an exact path outranks a vaguely similar memory', async () => {
  const memories: MemoryEntry[] = [
    makeMemory(
      'mem-path',
      'Ranking module',
      'The hybrid scorer lives in src/utils/memoryRanking.ts and blends lexical overlap with embeddings.',
      9000
    ),
    makeMemory(
      'mem-vague',
      'Memory notes',
      'Saved notes are ranked by how similar their meaning is to the latest message so related guidance stays in the prompt.',
      8000
    ),
  ];
  for (let i = 0; i < 40; i += 1) {
    memories.push(
      makeMemory(
        `mem-pad-${i}`,
        `Filler ${i}`,
        `Unrelated padding memory ${i} used only to exceed the prompt character budget. `.repeat(3),
        1000 - i
      )
    );
  }

  const query = 'Open src/utils/memoryRanking.ts and explain the cutoff.';
  const ranked = await resolveMemoryRanking({
    memories,
    sessionId: 'sess-1',
    query,
    embeddingModel: 'nomic-embed-text',
    cache: {},
    embed: async (texts) =>
      texts.map((text) => {
        if (text === query) return unit([1, 0]);
        if (text.startsWith('Memory notes')) return unit([0.96, 0.28]);
        if (text.startsWith('Ranking module')) return unit([0.4, 0.92]);
        return unit([0, 1]);
      }),
  });
  assert.ok(ranked?.ranked);
  assert.equal(ranked.ranked[0].id, 'mem-path');
  assert.ok(ranked.relevantIds.includes('mem-path'));
  const vagueIndex = ranked.ranked.findIndex((mem) => mem.id === 'mem-vague');
  assert.ok(vagueIndex > 0);
});
