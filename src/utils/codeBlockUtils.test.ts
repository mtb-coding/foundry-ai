import test from 'node:test';
import assert from 'node:assert/strict';
import { getCodeBlockFilename, splitCodeLines } from './codeBlockUtils';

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
