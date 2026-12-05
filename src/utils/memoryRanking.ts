import { computeContentHash, cosineSimilarity } from './embeddings';
import {
  filterActiveMemories,
  memoriesExceedPromptBudget,
  MEMORY_PROMPT_MAX_CHARS,
  searchMemories,
} from './memoryStore';
import type { MemoryEntry } from '../types/harness';

/** Keep at most this many memories as "relevant," plus any ties at the cutoff score. */
export const MEMORY_RELEVANCE_TOP_K = 5;
/** A relevant memory must be at least this far above the mean, in standard deviations. */
export const MEMORY_RELEVANCE_Z_SCORE = 1;
/** If the score spread is smaller than this, the distribution is flat and nothing is relevant. */
export const MEMORY_RELEVANCE_FLAT_STD = 0.02;
/** Reject near-zero scores so pure noise cannot become a "winner." */
export const MEMORY_RELEVANCE_NOISE_FLOOR = 0.05;
/** Also treat a score as distinctive if it is within this fraction of the gap from mean to top. */
export const MEMORY_RELEVANCE_NEAR_TOP_FRAC = 0.15;
/** Previous-turn context (prior user + assistant tail) kept when building the memory query. */
export const MEMORY_PREVIOUS_TURN_CHARS = 400;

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

export interface MemoryQueryMessage {
  role: string;
  content: string;
}

function capStart(text: string, maxChars: number): string {
  const trimmed = text.trim();
  return trimmed.length <= maxChars ? trimmed : trimmed.slice(0, maxChars);
}

function capEnd(text: string, maxChars: number): string {
  const trimmed = text.trim();
  return trimmed.length <= maxChars ? trimmed : trimmed.slice(-maxChars);
}

/** Latest user message plus a capped previous turn, so short follow-ups still match. */
export function buildMemoryQueryText(messages: MemoryQueryMessage[]): string {
  let lastUser = -1;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i].role === 'user' && (messages[i].content || '').trim()) {
      lastUser = i;
      break;
    }
  }
  if (lastUser < 0) return '';

  const parts = [(messages[lastUser].content || '').trim()];
  let priorUser = '';
  let assistant = '';
  for (let i = lastUser - 1; i >= 0; i -= 1) {
    const role = messages[i].role;
    const text = (messages[i].content || '').trim();
    if (!text) continue;
    if (role === 'assistant' && !assistant) {
      assistant = text;
    } else if (role === 'user') {
      priorUser = text;
      break;
    }
  }
  const priorUserPart = capStart(priorUser, Math.floor(MEMORY_PREVIOUS_TURN_CHARS / 2));
  const remaining = Math.max(0, MEMORY_PREVIOUS_TURN_CHARS - priorUserPart.length);
  const assistantPart = remaining > 0 ? capEnd(assistant, remaining) : '';
  if (priorUserPart) parts.push(priorUserPart);
  if (assistantPart) parts.push(assistantPart);
  return parts.join('\n');
}

export function scoreMeanAndStd(values: number[]): { mean: number; std: number } {
  if (values.length === 0) return { mean: 0, std: 0 };
  const mean = values.reduce((sum, n) => sum + n, 0) / values.length;
  const variance = values.reduce((sum, n) => sum + (n - mean) * (n - mean), 0) / values.length;
  return { mean, std: Math.sqrt(variance) };
}

/**
 * A memory is relevant when it is among the top-k scores (including ties),
 * above a low noise floor, and clearly above the rest of this query's
 * distribution (mean + 1 SD, or close to the top score). Flat distributions
 * yield no relevant memories.
 */
export function selectRelevantIds(
  scores: Map<string, number>,
  topK = MEMORY_RELEVANCE_TOP_K
): string[] {
  const entries = [...scores.entries()].sort((a, b) => b[1] - a[1]);
  if (entries.length === 0) return [];
  const { mean, std } = scoreMeanAndStd(entries.map(([, score]) => score));
  if (entries.length >= 2 && std < MEMORY_RELEVANCE_FLAT_STD) return [];

  const top = entries[0][1];
  const distributionCutoff = mean + MEMORY_RELEVANCE_Z_SCORE * std;
  const nearTopCutoff =
    top - Math.max(MEMORY_RELEVANCE_FLAT_STD, MEMORY_RELEVANCE_NEAR_TOP_FRAC * Math.max(0, top - mean));
  const eligible = entries.filter(([, score]) => {
    if (score < MEMORY_RELEVANCE_NOISE_FLOOR) return false;
    return score >= distributionCutoff || score >= nearTopCutoff;
  });
  if (eligible.length === 0) return [];
  const kth = eligible[Math.min(topK, eligible.length) - 1][1];
  return eligible.filter(([, score]) => score >= kth).map(([id]) => id);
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
  queryVector?: number[];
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
  scores: Map<string, number>
): { ranked: MemoryEntry[]; relevantIds: string[] } | undefined {
  const relevantIds = selectRelevantIds(scores);
  if (relevantIds.length === 0) return undefined;
  const relevantSet = new Set(relevantIds);
  const relevant = relevantIds
    .map((id) => active.find((mem) => mem.id === id))
    .filter((mem): mem is MemoryEntry => Boolean(mem));
  const rest = active.filter((mem) => !relevantSet.has(mem.id));
  return { ranked: [...relevant, ...rest], relevantIds };
}

async function scoreWithEmbeddings(params: {
  active: MemoryEntry[];
  query: string;
  model: string;
  embed: MemoryEmbedFn;
  cache: MemoryEmbedCache;
  queryVector?: number[];
  signal?: AbortSignal;
}): Promise<{ scores: Map<string, number>; cache: MemoryEmbedCache; queryVector: number[] }> {
  const { active, query, model, embed, cache, signal } = params;
  const texts: string[] = [];
  const pending: Array<{ id: string; key: string }> = [];
  const vectors = new Map<string, number[]>();
  const keepKeys: string[] = [];
  const hasQueryVector = Boolean(params.queryVector && params.queryVector.length > 0);
  if (!hasQueryVector) texts.push(query);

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

  let queryVec = hasQueryVector ? params.queryVector : undefined;
  let raw: number[][] = [];
  if (texts.length > 0) {
    raw = await embed(texts, signal);
    if (!queryVec) queryVec = raw[0];
  }
  if (!queryVec || queryVec.length === 0) {
    throw new Error('empty query embedding');
  }

  const pendingOffset = hasQueryVector ? 0 : 1;
  let nextCache = cache;
  pending.forEach((item, index) => {
    const vector = raw[index + pendingOffset];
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
  return { scores, cache: nextCache, queryVector: queryVec };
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
  queryVector?: number[];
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
    queryVector,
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
            queryVector,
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
 * no query, nothing distinctive, or ranking fails — the formatter then keeps
 * the current order.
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
    queryVector,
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
    queryVector,
    signal,
  });
  if (!scored) return undefined;
  return orderByScores(active, scored.scores);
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
  queryVector?: number[];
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
    queryVector,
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
      queryVector,
      signal,
    });
    if (scored) {
      const relevantIds = selectRelevantIds(scored.scores);
      const hits = relevantIds
        .map((id) => active.find((mem) => mem.id === id))
        .filter((mem): mem is MemoryEntry => Boolean(mem));
      if (hits.length > 0) return hits;
    }
  }

  return searchMemories(memories, sessionId, trimmed);
}

export interface PrepareTurnEmbeddingsParams {
  query: string;
  memories?: MemoryEntry[];
  sessionId?: string;
  embeddingModel: string;
  embed: MemoryEmbedFn;
  cache?: MemoryEmbedCache;
  persistCache?: boolean;
  storage?: Pick<Storage, 'getItem' | 'setItem'>;
  timeoutMs?: number;
  signal?: AbortSignal;
  includeMemories?: boolean;
}

/**
 * Embed the turn query once, and any uncached overflow memories in the same
 * request, so workspace RAG and memory ranking can share the query vector.
 */
export async function prepareTurnEmbeddings(
  params: PrepareTurnEmbeddingsParams
): Promise<{ queryVector: number[]; cache: MemoryEmbedCache } | undefined> {
  const {
    query,
    memories = [],
    sessionId = '',
    embeddingModel,
    embed,
    persistCache = params.cache === undefined,
    storage,
    timeoutMs = MEMORY_EMBED_TIMEOUT_MS,
    signal,
    includeMemories = true,
  } = params;
  const trimmed = query.trim();
  if (!trimmed) return undefined;

  const active =
    includeMemories && sessionId ? filterActiveMemories(memories, sessionId) : [];

  try {
    let cache = params.cache ?? loadMemoryEmbedCache(storage);
    const result = await withTimeout(
      (rankSignal) =>
        scoreWithEmbeddings({
          active,
          query: trimmed,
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
    return { queryVector: result.queryVector, cache };
  } catch {
    return undefined;
  }
}
