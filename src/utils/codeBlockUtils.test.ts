import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CODE_BLOCK_COLLAPSE_THRESHOLD,
  buildStudioFilePathForCodeBlock,
  getCodeBlockFilename,
  shouldAutoCollapseCodeBlock,
  splitCodeLines,
} from './codeBlockUtils';

test('getCodeBlockFilename maps common languages and falls back cleanly', () => {
  assert.equal(getCodeBlockFilename('python'), 'snippet.py');
  assert.equal(getCodeBlockFilename('tsx'), 'snippet.tsx');
  assert.equal(getCodeBlockFilename('TypeScript'), 'snippet.ts');
  assert.equal(getCodeBlockFilename('dockerfile'), 'Dockerfile');
  assert.equal(getCodeBlockFilename('makefile'), 'Makefile');
  assert.equal(getCodeBlockFilename(''), 'snippet.txt');
  assert.equal(getCodeBlockFilename('code'), 'snippet.txt');
  assert.equal(getCodeBlockFilename('rust'), 'snippet.rs');
  assert.equal(getCodeBlockFilename('bash'), 'snippet.sh');
});

test('splitCodeLines preserves empty lines and single-line blocks accurately', () => {
  assert.deepEqual(splitCodeLines(''), ['']);
  assert.deepEqual(splitCodeLines('const x = 1;'), ['const x = 1;']);
  assert.deepEqual(splitCodeLines('a\n\nb'), ['a', '', 'b']);
});

test('shouldAutoCollapseCodeBlock respects line threshold and never defaults collapsed while streaming', () => {
  const shortBlock = Array.from({ length: CODE_BLOCK_COLLAPSE_THRESHOLD }, (_, i) => `line ${i + 1}`).join('\n');
  assert.deepEqual(shouldAutoCollapseCodeBlock(shortBlock), {
    lineCount: CODE_BLOCK_COLLAPSE_THRESHOLD,
    collapsible: false,
    defaultCollapsed: false,
  });

  const tallBlock = Array.from({ length: CODE_BLOCK_COLLAPSE_THRESHOLD + 5 }, (_, i) => `line ${i + 1}`).join('\n');
  assert.deepEqual(shouldAutoCollapseCodeBlock(tallBlock), {
    lineCount: CODE_BLOCK_COLLAPSE_THRESHOLD + 5,
    collapsible: true,
    defaultCollapsed: true,
  });
  assert.deepEqual(shouldAutoCollapseCodeBlock(tallBlock, { isStreaming: true }), {
    lineCount: CODE_BLOCK_COLLAPSE_THRESHOLD + 5,
    collapsible: true,
    defaultCollapsed: false,
  });
});

test('buildStudioFilePathForCodeBlock deduplicates snippet paths case-insensitively', () => {
  assert.equal(buildStudioFilePathForCodeBlock('ts', []), 'snippets/snippet.ts');
  assert.equal(
    buildStudioFilePathForCodeBlock('ts', ['snippets/snippet.ts', 'SNIPPETS/SNIPPET-2.TS']),
    'snippets/snippet-3.ts'
  );
  assert.equal(
    buildStudioFilePathForCodeBlock('dockerfile', ['snippets/Dockerfile']),
    'snippets/Dockerfile-2'
  );
});
