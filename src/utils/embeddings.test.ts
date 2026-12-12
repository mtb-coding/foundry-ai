import test from 'node:test';
import assert from 'node:assert/strict';
import {
  chunkWorkspaceFile,
  cosineSimilarity,
  formatRagContextBlock,
  generateLocalDemoEmbedding,
  indexWorkspaceFilesIncremental,
  isLikelyEmbeddingModel,
  isWorkspaceIndexFresh,
  removeFileFromWorkspaceIndex,
  resolveActiveEmbeddingModel,
  searchVectorIndex,
  updateWorkspaceIndexForFile,
} from './embeddings';
import type { OllamaModelInfo, WorkspaceFile } from '../types/harness';

test('isLikelyEmbeddingModel detects standard Ollama embedding models', () => {
  assert.equal(isLikelyEmbeddingModel('nomic-embed-text:latest'), true);
  assert.equal(isLikelyEmbeddingModel('mxbai-embed-large:latest'), true);
  assert.equal(isLikelyEmbeddingModel('bge-m3:latest'), true);
  assert.equal(isLikelyEmbeddingModel('custom-model:latest', 'nomic-bert'), true);
  assert.equal(isLikelyEmbeddingModel('qwen2.5-coder:32b', 'qwen2'), false);
});

test('resolveActiveEmbeddingModel respects disabled, explicit selection, and auto-fallback', () => {
  const models: OllamaModelInfo[] = [
    { name: 'qwen2.5-coder:7b', sizeBytes: 1, parameterSize: '7B', quantization: 'Q4', family: 'qwen2' },
    { name: 'nomic-embed-text:latest', sizeBytes: 1, parameterSize: '137M', quantization: 'F16', family: 'nomic-bert', isEmbedding: true },
    { name: 'bge-m3:latest', sizeBytes: 1, parameterSize: '567M', quantization: 'F16', family: 'bert', isEmbedding: true },
  ];

  assert.equal(resolveActiveEmbeddingModel('auto', models), 'nomic-embed-text:latest');
  assert.equal(resolveActiveEmbeddingModel('bge-m3:latest', models), 'bge-m3:latest');
  assert.equal(resolveActiveEmbeddingModel('disabled', models), '');
  assert.equal(resolveActiveEmbeddingModel('missing:latest', models), 'nomic-embed-text:latest');
});

test('chunkWorkspaceFile splits long files with line numbers and overlap', () => {
  const lines = Array.from({ length: 90 }, (_, i) => `export const line_${i + 1} = ${i + 1};`).join('\n');
  const chunks = chunkWorkspaceFile('src/numbers.ts', lines, 45, 8);
  assert.ok(chunks.length >= 2);
  assert.equal(chunks[0].startLine, 1);
  assert.equal(chunks[0].endLine, 45);
  assert.equal(chunks[1].startLine, 38);
  assert.ok(chunks[0].hash.length === 8);
});

test('cosineSimilarity and local demo embeddings rank semantically related code higher', () => {
  assert.equal(cosineSimilarity([1, 0], [1, 0]), 1);
  assert.equal(cosineSimilarity([1, 0], [0, 1]), 0);
  assert.equal(cosineSimilarity([], []), 0);

  const authVec = generateLocalDemoEmbedding('export function verifyJwtToken(secret: string) { return true; }');
  const cssVec = generateLocalDemoEmbedding('body { background-color: #0f172a; padding: 16px; }');
  const queryVec = generateLocalDemoEmbedding('How does JWT token verification work?');

  const hits = searchVectorIndex(
    queryVec,
    [
      { id: 'a:1-1', path: 'src/auth.ts', startLine: 1, endLine: 1, text: 'verifyJwtToken', hash: '1', vector: authVec },
      { id: 'b:1-1', path: 'src/style.css', startLine: 1, endLine: 1, text: 'background-color', hash: '2', vector: cssVec },
    ],
    2,
    0.01
  );

  assert.equal(hits[0].path, 'src/auth.ts');
  assert.ok(hits[0].score > (hits[1]?.score ?? 0));
});

test('indexWorkspaceFilesIncremental caches unchanged chunks and only embeds modified files', async () => {
  const files: Record<string, WorkspaceFile> = {
    'src/a.ts': { path: 'src/a.ts', content: 'export const alpha = 1;', language: 'typescript', updatedAt: 1, createdBy: 'user' },
    'src/b.ts': { path: 'src/b.ts', content: 'export const beta = 2;', language: 'typescript', updatedAt: 1, createdBy: 'user' },
  };

  let embedCalls = 0;
  const idx1 = await indexWorkspaceFilesIncremental({
    files,
    embeddingModel: 'nomic-embed-text:latest',
    existingIndex: null,
    embedBatch: async (inputs) => {
      embedCalls += inputs.length;
      return inputs.map((t) => generateLocalDemoEmbedding(t));
    },
  });

  assert.equal(embedCalls, 2);
  assert.equal(idx1.entries.length, 2);
  assert.equal(idx1.dimensions, 96);
  assert.equal(isWorkspaceIndexFresh(idx1, files, 'nomic-embed-text:latest'), true);

  // Modify only src/b.ts -> only 1 chunk should be re-embedded
  const updatedFiles: Record<string, WorkspaceFile> = {
    ...files,
    'src/b.ts': { ...files['src/b.ts'], content: 'export const beta = 999;' },
  };
  assert.equal(isWorkspaceIndexFresh(idx1, updatedFiles, 'nomic-embed-text:latest'), false);

  let secondEmbedCalls = 0;
  const idx2 = await indexWorkspaceFilesIncremental({
    files: updatedFiles,
    embeddingModel: 'nomic-embed-text:latest',
    existingIndex: idx1,
    embedBatch: async (inputs) => {
      secondEmbedCalls += inputs.length;
      return inputs.map((t) => generateLocalDemoEmbedding(t));
    },
  });

  assert.equal(secondEmbedCalls, 1);
  assert.equal(idx2.entries.length, 2);
});

test('updateWorkspaceIndexForFile re-embeds only the edited file and removeFileFromWorkspaceIndex strips deleted paths', async () => {
  const files: Record<string, WorkspaceFile> = {
    'src/auth.ts': { path: 'src/auth.ts', content: 'export function login() { return true; }', language: 'typescript', updatedAt: 1, createdBy: 'user' },
    'src/billing.ts': { path: 'src/billing.ts', content: 'export function createInvoice() { return 42; }', language: 'typescript', updatedAt: 1, createdBy: 'user' },
  };

  const baseIdx = await indexWorkspaceFilesIncremental({
    files,
    embeddingModel: 'nomic-embed-text:latest',
    existingIndex: null,
    embedBatch: async (inputs) => inputs.map((t) => generateLocalDemoEmbedding(t)),
  });
  const originalAuthEntry = baseIdx.entries.find((e) => e.path === 'src/auth.ts');
  assert.ok(originalAuthEntry);

  // Unchanged file fast-path makes zero embed calls and keeps identical reference
  let noopCalls = 0;
  const noopRes = await updateWorkspaceIndexForFile({
    existingIndex: baseIdx,
    path: 'src/auth.ts',
    content: files['src/auth.ts'].content,
    embeddingModel: 'nomic-embed-text:latest',
    embedBatch: async (inputs) => {
      noopCalls += inputs.length;
      return inputs.map((t) => generateLocalDemoEmbedding(t));
    },
  });
  assert.equal(noopCalls, 0);
  assert.equal(noopRes.embeddedCount, 0);
  assert.equal(noopRes.reusedCount, 1);
  assert.equal(noopRes.index, baseIdx);

  // Editing only src/billing.ts embeds only src/billing.ts and preserves src/auth.ts untouched
  const embeddedInputs: string[] = [];
  const nextBillingContent = 'export function refundStripePayment(chargeId: string) { return chargeId; }';
  const updRes = await updateWorkspaceIndexForFile({
    existingIndex: baseIdx,
    path: 'src/billing.ts',
    content: nextBillingContent,
    embeddingModel: 'nomic-embed-text:latest',
    embedBatch: async (inputs) => {
      embeddedInputs.push(...inputs);
      return inputs.map((t) => generateLocalDemoEmbedding(t));
    },
  });
  assert.equal(updRes.embeddedCount, 1);
  assert.equal(embeddedInputs.length, 1);
  assert.match(embeddedInputs[0], /refundStripePayment/);
  assert.equal(
    updRes.index.entries.find((e) => e.path === 'src/auth.ts'),
    originalAuthEntry
  );

  // Freshness check confirms the single-file update matches the full workspace state
  const mutatedFiles: Record<string, WorkspaceFile> = {
    ...files,
    'src/billing.ts': { ...files['src/billing.ts'], content: nextBillingContent },
  };
  assert.equal(isWorkspaceIndexFresh(updRes.index, mutatedFiles, 'nomic-embed-text:latest'), true);

  // Deleting src/auth.ts strips its chunks without touching src/billing.ts
  const pruned = removeFileFromWorkspaceIndex(updRes.index, 'src/auth.ts');
  assert.ok(pruned);
  assert.deepEqual(
    pruned?.entries.map((e) => e.path),
    ['src/billing.ts']
  );
  // Deleting an unknown path is a referential no-op
  assert.equal(removeFileFromWorkspaceIndex(pruned, 'src/missing.ts'), pruned);
});

test('formatRagContextBlock outputs structured workspace_rag_context XML', () => {
  const block = formatRagContextBlock([
    {
      path: 'src/types/kanban.ts',
      startLine: 1,
      endLine: 10,
      score: 0.87,
      snippet: 'export type TaskPriority',
      text: 'export type TaskPriority = "High" | "Medium";',
    },
  ]);
  assert.match(block, /<workspace_rag_context>/);
  assert.match(block, /Automatic semantic search results/);
  assert.match(block, /src\/types\/kanban\.ts:1-10 \(similarity 87%\)/);
});
