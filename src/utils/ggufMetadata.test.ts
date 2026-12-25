import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  findMatchingMmprojFile,
  isMmprojFilename,
  parseGgufMetadataFromBuffer,
  readGgufHeaderFromFile,
} from './ggufMetadata';

function buildGgufV3(entries: Array<{ key: string; type: 'string' | 'u32' | 'string_array'; value: string | number | string[] }>): Buffer {
  const parts: Buffer[] = [];
  const pushU32 = (n: number) => {
    const b = Buffer.allocUnsafe(4);
    b.writeUInt32LE(n, 0);
    parts.push(b);
  };
  const pushU64 = (n: number) => {
    const b = Buffer.allocUnsafe(8);
    b.writeBigUInt64LE(BigInt(n), 0);
    parts.push(b);
  };
  const pushStr = (s: string) => {
    const raw = Buffer.from(s, 'utf8');
    pushU64(raw.length);
    parts.push(raw);
  };

  parts.push(Buffer.from('GGUF', 'ascii'));
  pushU32(3); // version
  pushU64(0); // tensor count
  pushU64(entries.length); // kv count

  for (const e of entries) {
    pushStr(e.key);
    if (e.type === 'string') {
      pushU32(8);
      pushStr(String(e.value));
    } else if (e.type === 'u32') {
      pushU32(4);
      pushU32(Number(e.value));
    } else {
      pushU32(9);
      pushU32(8);
      const arr = e.value as string[];
      pushU64(arr.length);
      for (const s of arr) pushStr(s);
    }
  }
  return Buffer.concat(parts);
}

test('parseGgufMetadataFromBuffer extracts chat_template, context length, size label, and vision metadata while skipping large vocab arrays', () => {
  const vocab = Array.from({ length: 500 }, (_, i) => `tok_${i}`);
  const buf = buildGgufV3([
    { key: 'general.architecture', type: 'string', value: 'ornith' },
    { key: 'general.size_label', type: 'string', value: '9B' },
    { key: 'ornith.context_length', type: 'u32', value: 65536 },
    { key: 'tokenizer.ggml.tokens', type: 'string_array', value: vocab },
    {
      key: 'tokenizer.chat_template',
      type: 'string',
      value: '{% if enable_thinking %}<think>{% endif %}{{ message.content }}',
    },
    { key: 'ornith.vision.block_count', type: 'u32', value: 27 },
  ]);

  const meta = parseGgufMetadataFromBuffer(buf);
  assert.equal(meta.architecture, 'ornith');
  assert.equal(meta.parameterSize, '9B');
  assert.equal(meta.nCtxTrain, 65536);
  assert.equal(meta.hasVisionKeys, true);
  assert.match(meta.chatTemplate || '', /enable_thinking/);
});

test('readGgufHeaderFromFile reads GGUF tags directly from disk', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'foundry-gguf-test-'));
  const filePath = path.join(tmpDir, 'ornith-1.5-9b-Q4_K_M.gguf');
  try {
    const buf = buildGgufV3([
      { key: 'general.architecture', type: 'string', value: 'custom' },
      { key: 'general.tags', type: 'string_array', value: ['chat', 'vision'] },
      { key: 'custom.context_length', type: 'u32', value: 32768 },
    ]);
    fs.writeFileSync(filePath, buf);
    const meta = readGgufHeaderFromFile(filePath);
    assert.equal(meta.architecture, 'custom');
    assert.equal(meta.nCtxTrain, 32768);
    assert.equal(meta.hasVisionKeys, true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('isMmprojFilename and findMatchingMmprojFile pair vision projectors accurately without cross-model false matches', () => {
  assert.equal(isMmprojFilename('mmproj-ornith-1.5-9b-f16.gguf'), true);
  assert.equal(isMmprojFilename('ornith-1.5-9b-mmproj-BF16.gguf'), true);
  assert.equal(isMmprojFilename('ornith-1.5-9b-Q4_K_M.gguf'), false);

  // Dedicated single-model folder pairs generic mmproj-F16.gguf
  assert.equal(
    findMatchingMmprojFile(
      '/models/ornith/ornith-1.5-9b-Q4_K_M.gguf',
      ['/models/ornith/mmproj-F16.gguf'],
      1
    ),
    '/models/ornith/mmproj-F16.gguf'
  );

  // Shared multi-model folder pairs matching stem only and avoids unrelated model
  const sharedMmproj = [
    '/models/mmproj-ornith-1.5-9b-f16.gguf',
    '/models/mmproj-gemma-4-12b-f16.gguf',
  ];
  assert.equal(
    findMatchingMmprojFile('/models/ornith-1.5-9b-Q4_K_M.gguf', sharedMmproj, 3),
    '/models/mmproj-ornith-1.5-9b-f16.gguf'
  );
  assert.equal(
    findMatchingMmprojFile('/models/qwen2.5-coder-32b-Q4_K_M.gguf', sharedMmproj, 3),
    null
  );
});
