import { computeContentHash, cosineSimilarity } from './embeddings';
import {
  filterActiveMemories,
  memoriesExceedPromptBudget,
  MEMORY_PROMPT_MAX_CHARS,
  searchMemories,
} from './memoryStore';
import type { MemoryEntry } from '../types/harness';

/** Cosine similarity or keyword-term coverage needed to pull a memory forward. */
export const MEMORY_RELEVANCE_THRESHOLD = 0.25;

/** Cap how long memory embedding may delay a reply before falling back. */
export const MEMORY_EMBED_TIMEOUT_MS = 1500;

export const MEMORY_EMBED_CACHE_KEY = 'foundry_memory_embeddings_v1';

export type MemoryEmbedCache = Record<string, number[]>;

export function memoryEmbedCacheKey(model: string, title: string, content: string): string {
  return `${model}:${computeContentHash(`${title}\n${content}`)}`;
}

export function loadMemoryEmbedCache(storage?: Pick<Storage, 'getItem'>): MemoryEmbedCache {
  try {
    const raw = (storage ?? globalThis.localStorage)?.getItem(MEMORY_EMBED_CACHE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const cache: MemoryEmbedCache = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (Array.isArray(value) && value.every((n) => typeof n === 'number')) {
        cache[key] = value as number[];
      }
    }
    return cache;
  } catch {
    return {};
  }
}

export function saveMemoryEmbedCache(
  cache: MemoryEmbedCache,
  storage?: Pick<Storage, 'setItem'>
): void {
  try {
    (storage ?? globalThis.localStorage)?.setItem(MEMORY_EMBED_CACHE_KEY, JSON.stringify(cache));
  } catch {
    // ignore quota or missing storage
  }
}

export function pruneMemoryEmbedCache(
  cache: MemoryEmbedCache,
  model: string,
  keepKeys: Iterable<string>
): MemoryEmbedCache {
  const keep = new Set(keepKeys);
  const prefix = `${model}:`;
  const next: MemoryEmbedCache = {};
  for (const [key, vector] of Object.entries(cache)) {
    if (key.startsWith(prefix) && !keep.has(key)) continue;
    next[key] = vector;
  }
  return next;
}

export function keywordRelevanceScore(query: string, title: string, content: string): number {
  const terms = query
    .toLowerCase()
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2);
  if (terms.length === 0) return 0;
  const haystack = `${title}\n${content}`.toLowerCase();
  let hits = 0;
  for (const term of terms) {
    if (haystack.includes(term)) hits += 1;
  }
  return hits / terms.length;
}

export type MemoryEmbedFn = (texts: string[], signal?: AbortSignal) => Promise<number[][]>;

export interface ResolveMemoryRankingParams {
  memories: MemoryEntry[];
  sessionId: string;
  query?: string;
  maxChars?: number;
  embeddingModel?: string;
  embed?: MemoryEmbedFn;
  cache?: MemoryEmbedCache;
  persistCache?: boolean;
  storage?: Pick<Storage, 'getItem' | 'setItem'>;
  timeoutMs?: number;
  threshold?: number;
  signal?: AbortSignal;
}

function withTimeout<T>(
  work: (signal: AbortSignal) => Promise<T>,
  timeoutMs: number,
  parent?: AbortSignal
): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onParentAbort = () => controller.abort();
  if (parent) {
    if (parent.aborted) {
      clearTimeout(timer);
      return Promise.reject(new Error('aborted'));
    }
    parent.addEventListener('abort', onParentAbort, { once: true });
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new Error('memory-embed-timeout'));
    controller.signal.addEventListener('abort', onAbort, { once: true });
    work(controller.signal).then(resolve, reject);
  }).finally(() => {
    clearTimeout(timer);
    parent?.removeEventListener('abort', onParentAbort);
  });
}

function scoreWithKeywords(active: MemoryEntry[], query: string): Map<string, number> {
  const scores = new Map<string, number>();
  for (const mem of active) {
    scores.set(mem.id, keywordRelevanceScore(query, mem.title, mem.content));
  }
  return scores;
}

function orderByScores(
  active: MemoryEntry[],
  scores: Map<string, number>,
  threshold: number
): MemoryEntry[] | undefined {
  const relevant = active
    .filter((mem) => (scores.get(mem.id) ?? 0) >= threshold)
    .sort((a, b) => (scores.get(b.id) ?? 0) - (scores.get(a.id) ?? 0));
  if (relevant.length === 0) return undefined;
  const relevantIds = new Set(relevant.map((m) => m.id));
  const rest = active.filter((mem) => !relevantIds.has(mem.id));
  return [...relevant, ...rest];
}

async function scoreWithEmbeddings(params: {
  active: MemoryEntry[];
  query: string;
  model: string;
  embed: MemoryEmbedFn;
  cache: MemoryEmbedCache;
  signal?: AbortSignal;
}): Promise<{ scores: Map<string, number>; cache: MemoryEmbedCache }> {
  const { active, query, model, embed, cache, signal } = params;
  const texts: string[] = [query];
  const pending: Array<{ id: string; key: string }> = [];
  const vectors = new Map<string, number[]>();
  const keepKeys: string[] = [];

  for (const mem of active) {
    const key = memoryEmbedCacheKey(model, mem.title, mem.content);
    keepKeys.push(key);
    const cached = cache[key];
    if (cached && cached.length > 0) {
      vectors.set(mem.id, cached);
    } else {
      texts.push(`${mem.title}\n${mem.content}`);
      pending.push({ id: mem.id, key });
    }
  }

  const raw = await embed(texts, signal);
  const queryVec = raw[0];
  if (!queryVec || queryVec.length === 0) {
    throw new Error('empty query embedding');
  }

  let nextCache = cache;
  pending.forEach((item, index) => {
    const vector = raw[index + 1];
    if (!vector || vector.length === 0) return;
    vectors.set(item.id, vector);
    if (nextCache === cache) nextCache = { ...cache };
    nextCache[item.key] = vector;
  });
  nextCache = pruneMemoryEmbedCache(nextCache, model, keepKeys);

  const scores = new Map<string, number>();
  for (const mem of active) {
    const vector = vectors.get(mem.id);
    scores.set(mem.id, vector ? cosineSimilarity(queryVec, vector) : 0);
  }
  return { scores, cache: nextCache };
}

export interface MemoryRankingResult {
  ranked?: MemoryEntry[];
  relevantIds: string[];
}

async function scoreActiveMemories(params: {
  active: MemoryEntry[];
  query: string;
  embeddingModel?: string;
  embed?: MemoryEmbedFn;
  cache?: MemoryEmbedCache;
  persistCache: boolean;
  storage?: Pick<Storage, 'getItem' | 'setItem'>;
  timeoutMs: number;
  signal?: AbortSignal;
}): Promise<{ scores: Map<string, number>; cache?: MemoryEmbedCache } | undefined> {
  const {
    active,
    query,
    embeddingModel,
    embed,
    persistCache,
    storage,
    timeoutMs,
    signal,
  } = params;
  try {
    if (embeddingModel && embed) {
      let cache = params.cache ?? loadMemoryEmbedCache(storage);
      const result = await withTimeout(
        (rankSignal) =>
          scoreWithEmbeddings({
            active,
            query,
            model: embeddingModel,
            embed,
            cache,
            signal: rankSignal,
          }),
        timeoutMs,
        signal
      );
      cache = result.cache;
      if (params.cache) {
        for (const key of Object.keys(params.cache)) delete params.cache[key];
        Object.assign(params.cache, cache);
      }
      if (persistCache) saveMemoryEmbedCache(cache, storage);
      return { scores: result.scores, cache };
    }
    return { scores: scoreWithKeywords(active, query) };
  } catch {
    return undefined;
  }
}

/**
 * When memories overflow the prompt budget, return a relevance-ordered
 * permutation of the active list. Returns undefined when there is no overflow,
 * no query, nothing above the threshold, or ranking fails — the formatter then
 * keeps the current order.
 */
export async function resolveMemoryRanking(
  params: ResolveMemoryRankingParams
): Promise<MemoryRankingResult | undefined> {
  const {
    memories,
    sessionId,
    query,
    maxChars = MEMORY_PROMPT_MAX_CHARS,
    embeddingModel,
    embed,
    persistCache = params.cache === undefined,
    storage,
    timeoutMs = MEMORY_EMBED_TIMEOUT_MS,
    threshold = MEMORY_RELEVANCE_THRESHOLD,
    signal,
  } = params;

  const trimmed = (query || '').trim();
  if (!trimmed) return undefined;
  if (!memoriesExceedPromptBudget(memories, sessionId, maxChars)) return undefined;

  const active = filterActiveMemories(memories, sessionId);
  const scored = await scoreActiveMemories({
    active,
    query: trimmed,
    embeddingModel,
    embed,
    cache: params.cache,
    persistCache,
    storage,
    timeoutMs,
    signal,
  });
  if (!scored) return undefined;
  const ranked = orderByScores(active, scored.scores, threshold);
  if (!ranked) return undefined;
  const relevantIds = active
    .filter((mem) => (scored.scores.get(mem.id) ?? 0) >= threshold)
    .sort((a, b) => (scored.scores.get(b.id) ?? 0) - (scored.scores.get(a.id) ?? 0))
    .map((mem) => mem.id);
  return { ranked, relevantIds };
}

export interface SearchMemoriesRankedParams {
  memories: MemoryEntry[];
  sessionId: string;
  query?: string;
  embeddingModel?: string;
  embed?: MemoryEmbedFn;
  cache?: MemoryEmbedCache;
  persistCache?: boolean;
  storage?: Pick<Storage, 'getItem' | 'setItem'>;
  timeoutMs?: number;
  threshold?: number;
  signal?: AbortSignal;
}

/** Rank memory_read results with embeddings and the shared cache, or keyword-filter as a fallback. */
export async function searchMemoriesRanked(
  params: SearchMemoriesRankedParams
): Promise<MemoryEntry[]> {
  const {
    memories,
    sessionId,
    query,
    embeddingModel,
    embed,
    persistCache = params.cache === undefined,
    storage,
    timeoutMs = MEMORY_EMBED_TIMEOUT_MS,
    threshold = MEMORY_RELEVANCE_THRESHOLD,
    signal,
  } = params;

  const trimmed = (query || '').trim();
  if (!trimmed) return filterActiveMemories(memories, sessionId);

  if (embeddingModel && embed) {
    const active = filterActiveMemories(memories, sessionId);
    const scored = await scoreActiveMemories({
      active,
      query: trimmed,
      embeddingModel,
      embed,
      cache: params.cache,
      persistCache,
      storage,
      timeoutMs,
      signal,
    });
    if (scored) {
      const hits = active
        .filter((mem) => (scored.scores.get(mem.id) ?? 0) >= threshold)
        .sort((a, b) => (scored.scores.get(b.id) ?? 0) - (scored.scores.get(a.id) ?? 0));
      if (hits.length > 0) return hits;
    }
  }

  return searchMemories(memories, sessionId, trimmed);
}
