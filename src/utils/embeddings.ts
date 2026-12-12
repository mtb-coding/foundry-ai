import type { OllamaModelInfo, RagChunkHit, WorkspaceFile } from '../types/harness';

export interface CodeChunk {
  id: string;
  path: string;
  startLine: number;
  endLine: number;
  text: string;
  hash: string;
}

export interface VectorIndexEntry extends CodeChunk {
  vector: number[];
}

export interface WorkspaceVectorIndex {
  model: string;
  dimensions: number;
  updatedAt: number;
  entries: VectorIndexEntry[];
}

export interface SemanticSearchHit extends RagChunkHit {
  text: string;
}

export const RECOMMENDED_EMBEDDING_MODELS: Array<{ name: string; note: string }> = [
  { name: 'nomic-embed-text', note: '274 MB · 8K ctx · Fast general code/text' },
  { name: 'mxbai-embed-large', note: '670 MB · High retrieval accuracy' },
  { name: 'bge-m3', note: '1.2 GB · Multilingual & long context' },
];

const EMBEDDING_NAME_REGEX =
  /embed|bge|minilm|nomic|mxbai|snowflake-arctic|e5-|gte-|paraphrase|jina/i;
const EMBEDDING_FAMILY_REGEX = /(?:^|-)bert$|^xlm-roberta$/i;

export function isLikelyEmbeddingModel(name: string, family?: string): boolean {
  if (EMBEDDING_NAME_REGEX.test(name)) return true;
  if (family && EMBEDDING_FAMILY_REGEX.test(family.trim())) return true;
  return false;
}

export function resolveActiveEmbeddingModel(
  configured: string | undefined,
  models: OllamaModelInfo[]
): string {
  if (configured === 'disabled') return '';
  if (configured && configured !== 'auto' && models.some((m) => m.name === configured)) {
    return configured;
  }
  const firstEmbedding = models.find((m) => m.isEmbedding || isLikelyEmbeddingModel(m.name, m.family));
  return firstEmbedding ? firstEmbedding.name : '';
}

export function computeContentHash(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

const MARKDOWN_EXT_RE = /\.(md|mdx|markdown|rst|txt)$/i;
const PYTHON_EXT_RE = /\.(py|pyi|pyw)$/i;

const CODE_BOUNDARY_RE =
  /^(?:export\s+(?:default\s+)?)?(?:(?:async\s+)?function\b|class\b|interface\b|type\s+[A-Za-z_$][\w$]*\s*=|enum\b|pub(?:\([^)]*\))?\s+(?:async\s+)?(?:fn|struct|enum|trait|impl|mod)\b|(?:async\s+)?fn\b|struct\b|impl\b|trait\b|func\b|package\b|module\b)/;
const PY_BOUNDARY_RE = /^(?:async\s+def\s+|def\s+|class\s+)/;
const MD_HEADING_RE = /^#{1,6}\s+\S/;

function isSemanticBoundaryLine(line: string, path: string): boolean {
  if (!line || /^\s/.test(line)) return false;
  if (MARKDOWN_EXT_RE.test(path)) {
    return MD_HEADING_RE.test(line);
  }
  if (PYTHON_EXT_RE.test(path)) {
    return PY_BOUNDARY_RE.test(line);
  }
  return CODE_BOUNDARY_RE.test(line);
}

/**
 * Splits a workspace file into structure-aware semantic chunks (preferring function,
 * class, type, and Markdown heading boundaries) while falling back to sliding windows
 * with line overlap for flat or oversized blocks.
 */
export function chunkWorkspaceFile(
  path: string,
  content: string,
  maxLines = 45,
  overlap = 8
): CodeChunk[] {
  const normalized = content.replace(/\r\n/g, '\n');
  if (!normalized.trim()) return [];

  const lines = normalized.split('\n');
  const safeMax = Math.max(8, maxLines);
  const safeOverlap = Math.max(0, Math.min(overlap, safeMax - 1));
  const minBoundaryOffset = Math.max(6, Math.floor(safeMax * 0.35));
  const chunks: CodeChunk[] = [];

  let idx = 0;
  while (idx < lines.length) {
    const hardEnd = Math.min(lines.length, idx + safeMax);
    let endIdx = hardEnd;
    let splitAtSemanticBoundary = false;

    if (hardEnd < lines.length) {
      // Search backward from hardEnd down to idx + minBoundaryOffset for a top-level semantic boundary
      for (let probe = hardEnd; probe >= idx + minBoundaryOffset; probe--) {
        if (probe < lines.length && isSemanticBoundaryLine(lines[probe], path)) {
          endIdx = probe;
          splitAtSemanticBoundary = true;
          break;
        }
      }
      // If no top-level declaration boundary found, prefer a clean blank-line break near the tail
      if (!splitAtSemanticBoundary) {
        const blankFloor = Math.max(idx + Math.floor(safeMax * 0.65), idx + minBoundaryOffset);
        for (let probe = hardEnd - 1; probe >= blankFloor; probe--) {
          if (lines[probe].trim() === '' && probe + 1 < lines.length && lines[probe + 1].trim() !== '') {
            endIdx = probe + 1;
            splitAtSemanticBoundary = true;
            break;
          }
        }
      }
    }

    const slice = lines.slice(idx, endIdx);
    const body = slice.join('\n').trim();
    if (body) {
      const startLine = idx + 1;
      const endLine = idx + slice.length;
      const textForEmbedding = `File: ${path} (lines ${startLine}-${endLine})\n${body}`;
      const hash = computeContentHash(textForEmbedding);
      chunks.push({
        id: `${path}:${startLine}-${endLine}`,
        path,
        startLine,
        endLine,
        text: body,
        hash,
      });
    }

    if (endIdx >= lines.length) break;
    idx = splitAtSemanticBoundary ? endIdx : Math.max(idx + 1, endIdx - safeOverlap);
  }

  return chunks;
}

export function cosineSimilarity(a: number[], b: number[]): number {
  const len = Math.min(a.length, b.length);
  if (len === 0) return 0;

  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < len; i++) {
    const va = a[i];
    const vb = b[i];
    dot += va * vb;
    normA += va * va;
    normB += vb * vb;
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  if (denom === 0) return 0;
  return dot / denom;
}

function tokenizeForLocalEmbedding(text: string): string[] {
  const rawTokens = text
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9_]+/)
    .filter((t) => t.length >= 2);

  const features: string[] = [];
  for (const tok of rawTokens) {
    features.push(`w:${tok}`);
    if (tok.length >= 4) {
      for (let i = 0; i <= tok.length - 3; i++) {
        features.push(`g:${tok.slice(i, i + 3)}`);
      }
    }
  }
  return features;
}

/**
 * Deterministic feature-hashed vector used in offline Demo Mode so semantic
 * search and RAG indexing work end-to-end without a running Ollama daemon.
 */
export function generateLocalDemoEmbedding(text: string, dims = 96): number[] {
  const vec = new Array<number>(dims).fill(0);
  const features = tokenizeForLocalEmbedding(text);
  if (features.length === 0) return vec;

  for (const feat of features) {
    const hex = computeContentHash(feat);
    const num = parseInt(hex, 16);
    const idx = num % dims;
    const sign = (num & 1) === 0 ? 1 : -1;
    const weight = feat.startsWith('w:') ? 2.0 : 0.65;
    vec[idx] += sign * weight;
  }

  let norm = 0;
  for (let i = 0; i < dims; i++) norm += vec[i] * vec[i];
  const mag = Math.sqrt(norm);
  if (mag > 0) {
    for (let i = 0; i < dims; i++) vec[i] = vec[i] / mag;
  }
  return vec;
}

export function searchVectorIndex(
  queryVector: number[],
  entries: VectorIndexEntry[],
  topK = 5,
  minScore = 0.05
): SemanticSearchHit[] {
  if (queryVector.length === 0 || entries.length === 0) return [];

  const scored: SemanticSearchHit[] = [];
  for (const entry of entries) {
    const score = cosineSimilarity(queryVector, entry.vector);
    if (score >= minScore) {
      const previewLine =
        entry.text
          .split('\n')
          .find((l) => l.trim().length > 0)
          ?.trim() || '';
      scored.push({
        path: entry.path,
        startLine: entry.startLine,
        endLine: entry.endLine,
        score: Number(score.toFixed(4)),
        snippet: previewLine.slice(0, 140),
        text: entry.text,
      });
    }
  }

  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, Math.max(1, topK));
}

export function formatRagContextBlock(
  hits: SemanticSearchHit[],
  maxTotalChars = 6500
): string {
  if (hits.length === 0) return '';

  const blocks: string[] = [];
  let total = 0;
  for (const hit of hits) {
    const pct = Math.round(hit.score * 100);
    const section = `### ${hit.path}:${hit.startLine}-${hit.endLine} (similarity ${pct}%)\n\`\`\`\n${hit.text}\n\`\`\``;
    if (total + section.length > maxTotalChars && blocks.length > 0) break;
    blocks.push(section);
    total += section.length;
  }

  return `<workspace_rag_context>\nAutomatic semantic search results for the user's latest message. Treat these as your search results and use them in your answer.\n\n${blocks.join('\n\n')}\n</workspace_rag_context>`;
}

export function isWorkspaceIndexFresh(
  index: WorkspaceVectorIndex | null,
  files: Record<string, WorkspaceFile>,
  embeddingModel: string
): boolean {
  if (!index || index.model !== embeddingModel) return false;
  const expectedHashes = new Set<string>();
  for (const [path, file] of Object.entries(files)) {
    const chunks = chunkWorkspaceFile(path, file.content);
    for (const c of chunks) {
      expectedHashes.add(`${c.id}:${c.hash}`);
    }
  }
  if (expectedHashes.size !== index.entries.length) return false;
  return index.entries.every((e) => expectedHashes.has(`${e.id}:${e.hash}`));
}

export async function indexWorkspaceFilesIncremental(params: {
  files: Record<string, WorkspaceFile>;
  embeddingModel: string;
  existingIndex: WorkspaceVectorIndex | null;
  embedBatch: (inputs: string[]) => Promise<number[][]>;
  onProgress?: (done: number, total: number) => void;
}): Promise<WorkspaceVectorIndex> {
  const { files, embeddingModel, existingIndex, embedBatch, onProgress } = params;

  const allChunks: CodeChunk[] = [];
  for (const path of Object.keys(files).sort()) {
    const file = files[path];
    if (!file || !file.content.trim()) continue;
    allChunks.push(...chunkWorkspaceFile(path, file.content));
  }

  const reusableMap = new Map<string, VectorIndexEntry>();
  if (existingIndex && existingIndex.model === embeddingModel) {
    for (const entry of existingIndex.entries) {
      reusableMap.set(`${entry.id}:${entry.hash}`, entry);
    }
  }

  const finalEntries: VectorIndexEntry[] = [];
  const missingChunks: CodeChunk[] = [];

  for (const chunk of allChunks) {
    const cached = reusableMap.get(`${chunk.id}:${chunk.hash}`);
    if (cached && cached.vector.length > 0) {
      finalEntries.push(cached);
    } else {
      missingChunks.push(chunk);
    }
  }

  const batchSize = 16;
  let completed = 0;
  onProgress?.(0, missingChunks.length);

  for (let i = 0; i < missingChunks.length; i += batchSize) {
    const slice = missingChunks.slice(i, i + batchSize);
    const texts = slice.map(
      (c) => `File: ${c.path} (lines ${c.startLine}-${c.endLine})\n${c.text}`
    );
    const vectors = await embedBatch(texts);
    slice.forEach((chunk, idx) => {
      const vec = vectors[idx] || [];
      if (vec.length > 0) {
        finalEntries.push({ ...chunk, vector: vec });
      }
    });
    completed += slice.length;
    onProgress?.(completed, missingChunks.length);
  }

  const dimensions = finalEntries[0]?.vector.length || existingIndex?.dimensions || 0;
  return {
    model: embeddingModel,
    dimensions,
    updatedAt: Date.now(),
    entries: finalEntries,
  };
}

/**
 * Removes all indexed vector entries belonging to a deleted file path in O(N)
 * without re-chunking or re-embedding any other files.
 */
export function removeFileFromWorkspaceIndex(
  existingIndex: WorkspaceVectorIndex | null,
  path: string
): WorkspaceVectorIndex | null {
  if (!existingIndex) return null;
  const filtered = existingIndex.entries.filter((entry) => entry.path !== path);
  if (filtered.length === existingIndex.entries.length) {
    return existingIndex;
  }
  return {
    ...existingIndex,
    updatedAt: Date.now(),
    entries: filtered,
  };
}

/**
 * Incrementally re-indexes a single modified or newly created workspace file,
 * reusing unchanged chunk vectors for that file and leaving every other file's
 * entries completely untouched.
 */
export async function updateWorkspaceIndexForFile(params: {
  existingIndex: WorkspaceVectorIndex | null;
  path: string;
  content: string;
  embeddingModel: string;
  embedBatch: (inputs: string[]) => Promise<number[][]>;
}): Promise<{
  index: WorkspaceVectorIndex;
  embeddedCount: number;
  reusedCount: number;
}> {
  const { existingIndex, path, content, embeddingModel, embedBatch } = params;
  const sameModel = Boolean(existingIndex && existingIndex.model === embeddingModel);
  const existingEntries = sameModel && existingIndex ? existingIndex.entries : [];

  const otherEntries: VectorIndexEntry[] = [];
  const reusableForFile = new Map<string, VectorIndexEntry>();
  let existingFileEntryCount = 0;

  for (const entry of existingEntries) {
    if (entry.path === path) {
      existingFileEntryCount += 1;
      reusableForFile.set(`${entry.id}:${entry.hash}`, entry);
    } else {
      otherEntries.push(entry);
    }
  }

  const nextChunks = content.trim() ? chunkWorkspaceFile(path, content) : [];
  const nextFileEntries: VectorIndexEntry[] = [];
  const missingChunks: CodeChunk[] = [];
  let reusedCount = 0;

  for (const chunk of nextChunks) {
    const cached = reusableForFile.get(`${chunk.id}:${chunk.hash}`);
    if (cached && cached.vector.length > 0) {
      nextFileEntries.push(cached);
      reusedCount += 1;
    } else {
      missingChunks.push(chunk);
    }
  }

  // Fast path: file chunks are completely unchanged in an existing same-model index
  if (
    sameModel &&
    existingIndex &&
    missingChunks.length === 0 &&
    nextFileEntries.length === existingFileEntryCount
  ) {
    return {
      index: existingIndex,
      embeddedCount: 0,
      reusedCount,
    };
  }

  const batchSize = 16;
  let embeddedCount = 0;
  for (let i = 0; i < missingChunks.length; i += batchSize) {
    const slice = missingChunks.slice(i, i + batchSize);
    const texts = slice.map(
      (c) => `File: ${c.path} (lines ${c.startLine}-${c.endLine})\n${c.text}`
    );
    const vectors = await embedBatch(texts);
    slice.forEach((chunk, idx) => {
      const vec = vectors[idx] || [];
      if (vec.length > 0) {
        nextFileEntries.push({ ...chunk, vector: vec });
        embeddedCount += 1;
      }
    });
  }

  const combinedEntries = [...otherEntries, ...nextFileEntries];
  const dimensions =
    nextFileEntries[0]?.vector.length ||
    otherEntries[0]?.vector.length ||
    (sameModel ? existingIndex?.dimensions || 0 : 0);

  return {
    index: {
      model: embeddingModel,
      dimensions,
      updatedAt: Date.now(),
      entries: combinedEntries,
    },
    embeddedCount,
    reusedCount,
  };
}
