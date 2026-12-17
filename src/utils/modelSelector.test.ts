import test from 'node:test';
import assert from 'node:assert/strict';
import type { OllamaModelInfo } from '../types/harness';
import {
  buildModelMetadataParts,
  filterModelsByQuery,
  formatContextWindow,
  formatModelSize,
  splitModelName,
} from './modelSelector';

const SAMPLE_MODELS: OllamaModelInfo[] = [
  {
    name: 'qwen2.5-coder:32b',
    sizeBytes: 19_864_223_744,
    parameterSize: '32.8B',
    quantization: 'Q4_K_M',
    family: 'qwen2',
    isVision: false,
    isReasoning: false,
    contextLength: 32768,
  },
  {
    name: 'deepseek-r1:14b',
    sizeBytes: 8_988_124_160,
    parameterSize: '14.8B',
    quantization: 'Q4_K_M',
    family: 'qwen2',
    isVision: false,
    isReasoning: true,
    supportsThinking: true,
    contextLength: 65536,
  },
  {
    name: 'gpt-oss:20b',
    sizeBytes: 13_780_173_824,
    parameterSize: '20.9B',
    quantization: 'MXFP4',
    family: 'gptoss',
    isVision: false,
    isReasoning: true,
    supportsThinking: true,
    thinkingCapability: {
      mode: 'levels',
      levels: ['low', 'medium', 'high'],
      defaultLevel: 'medium',
      canDisable: false,
    },
    contextLength: 131072,
  },
  {
    name: 'gemma3:12b',
    sizeBytes: 8_149_254_144,
    parameterSize: '12.2B',
    quantization: 'Q4_K_M',
    family: 'gemma3',
    isVision: true,
    isReasoning: false,
    contextLength: 131072,
  },
];

test('splitModelName separates namespace prefix, base name, and tag cleanly', () => {
  assert.deepEqual(splitModelName('deepseek-r1:14b'), {
    base: 'deepseek-r1',
    tag: '14b',
  });
  assert.deepEqual(splitModelName('anthropic/claude-sonnet-4'), {
    prefix: 'anthropic',
    base: 'claude-sonnet-4',
  });
  assert.deepEqual(splitModelName('meta-llama/llama-3.3:70b'), {
    prefix: 'meta-llama',
    base: 'llama-3.3',
    tag: '70b',
  });
  assert.deepEqual(splitModelName('gpt-4o'), { base: 'gpt-4o' });
});

test('formatContextWindow and formatModelSize format standard token and byte counts', () => {
  assert.equal(formatContextWindow(32768), '32K ctx');
  assert.equal(formatContextWindow(65536), '64K ctx');
  assert.equal(formatContextWindow(131072), '128K ctx');
  assert.equal(formatContextWindow(200000), '200K ctx');
  assert.equal(formatContextWindow(1_048_576), '1M ctx');
  assert.equal(formatContextWindow(0), null);

  assert.equal(formatModelSize(19_864_223_744), '19.9 GB');
  assert.equal(formatModelSize(8_149_254_144), '8.1 GB');
  assert.equal(formatModelSize(274_302_450), '274 MB');
  assert.equal(formatModelSize(0), null);
});

test('buildModelMetadataParts emits accurate unboxed specs per capability tier', () => {
  assert.deepEqual(buildModelMetadataParts(SAMPLE_MODELS[0]), ['32.8B', '32K ctx', 'Q4_K_M']);
  assert.deepEqual(buildModelMetadataParts(SAMPLE_MODELS[1]), [
    '14.8B',
    '64K ctx',
    'Q4_K_M',
    'Reasoning',
  ]);
  assert.deepEqual(buildModelMetadataParts(SAMPLE_MODELS[2]), [
    '20.9B',
    '128K ctx',
    'MXFP4',
    'Reasoning (3 levels)',
  ]);
  assert.deepEqual(buildModelMetadataParts(SAMPLE_MODELS[3]), [
    '12.2B',
    '128K ctx',
    'Q4_K_M',
    'Vision',
  ]);
});

test('filterModelsByQuery filters by model name, tags, and capability keywords', () => {
  assert.equal(filterModelsByQuery(SAMPLE_MODELS, '').length, 4);
  assert.deepEqual(
    filterModelsByQuery(SAMPLE_MODELS, 'oss').map((m) => m.name),
    ['gpt-oss:20b']
  );
  assert.deepEqual(
    filterModelsByQuery(SAMPLE_MODELS, 'vision').map((m) => m.name),
    ['gemma3:12b']
  );
  assert.deepEqual(
    filterModelsByQuery(SAMPLE_MODELS, 'reasoning').map((m) => m.name),
    ['deepseek-r1:14b', 'gpt-oss:20b']
  );
  assert.deepEqual(
    filterModelsByQuery(SAMPLE_MODELS, 'levels').map((m) => m.name),
    ['gpt-oss:20b']
  );
  assert.deepEqual(
    filterModelsByQuery(SAMPLE_MODELS, '128k vision').map((m) => m.name),
    ['gemma3:12b']
  );
});
