import test from 'node:test';
import assert from 'node:assert/strict';
import { applySurgicalPatch, parseSearchReplaceHunks } from './surgicalPatch';

test('parseSearchReplaceHunks extracts multiple standard and short search/replace hunks', () => {
  const raw = `<<<<<<< SEARCH
const count = 0;
=======
const count = 1;
>>>>>>> REPLACE

<<<<<<< SEARCH
return false;
=======
return true;
>>>>>>> REPLACE`;

  const hunks = parseSearchReplaceHunks(raw);
  assert.equal(hunks.length, 2);
  assert.equal(hunks[0].search, 'const count = 0;');
  assert.equal(hunks[0].replace, 'const count = 1;');
  assert.equal(hunks[1].replace, 'return true;');
});

test('applySurgicalPatch applies exact and indentation-tolerant hunks', () => {
  const source = [
    'export function calc(x: number) {',
    '  const base = 10;',
    '  return base + x;',
    '}',
  ].join('\n');

  const result = applySurgicalPatch(source, [
    {
      // Slightly different indentation
      search: '    const base = 10;',
      replace: '  const base = 25;',
    },
  ]);

  assert.equal(result.success, true);
  assert.equal(result.appliedCount, 1);
  assert.equal(result.hunkResults[0].matchType, 'whitespace_tolerant');
  assert.equal(result.hunkResults[0].lineStart, 2);
  assert.match(result.patchedContent, /const base = 25;/);
});

test('applySurgicalPatch reports error when search block is missing', () => {
  const result = applySurgicalPatch('const a = 1;', [
    { search: 'const missing = 99;', replace: 'const missing = 0;' },
  ]);
  assert.equal(result.success, false);
  assert.equal(result.appliedCount, 0);
  assert.equal(result.hunkResults[0].applied, false);
  assert.ok(result.hunkResults[0].error);
});
