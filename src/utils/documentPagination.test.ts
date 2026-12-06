import test from 'node:test';
import assert from 'node:assert/strict';
import { getPageDimensions, paginateBlocks } from './documentPagination';

test('getPageDimensions computes accurate Letter and A4 paper proportions', () => {
  const letter = getPageDimensions('letter', 900);
  assert.equal(letter.widthPx, 816);
  assert.equal(letter.heightPx, 1056);
  assert.ok(letter.contentBudgetPx > 800 && letter.contentBudgetPx < 1000);

  const a4 = getPageDimensions('a4', 900);
  assert.equal(a4.widthPx, 794);
  assert.equal(a4.heightPx, 1123);
  assert.ok(a4.contentBudgetPx > letter.contentBudgetPx);

  const narrow = getPageDimensions('letter', 600);
  assert.equal(narrow.widthPx, 600);
  assert.equal(narrow.heightPx, Math.round(600 * (11 / 8.5)));
});

test('paginateBlocks splits overflowing blocks into distinct pages', () => {
  const pages = paginateBlocks(
    [
      { heightPx: 200 },
      { heightPx: 220 },
      { heightPx: 210 },
      { heightPx: 180 },
    ],
    500,
    12
  );
  // Page 1: 200 + 12 + 220 = 432 <= 500; adding 210 overflows -> Page 2: 210 + 12 + 180 = 402
  assert.deepEqual(pages, [
    [0, 1],
    [2, 3],
  ]);
});

test('paginateBlocks honors explicit page breaks and ignores empty trailing breaks', () => {
  const pages = paginateBlocks(
    [
      { heightPx: 120 },
      { heightPx: 0, isBreakMarkerOnly: true },
      { heightPx: 140 },
      { heightPx: 0, isBreakMarkerOnly: true },
    ],
    800,
    12
  );
  assert.deepEqual(pages, [[0], [2]]);
});

test('paginateBlocks keeps headings with their following paragraph to prevent orphans', () => {
  const pages = paginateBlocks(
    [
      { heightPx: 410 },
      { heightPx: 36, keepWithNext: true },
      { heightPx: 90 },
    ],
    500,
    12
  );
  // 410 + 12 + 36 = 458 would fit alone, but + 12 + 90 = 560 > 500, so heading moves to Page 2
  assert.deepEqual(pages, [[0], [1, 2]]);
});

test('paginateBlocks handles oversized single blocks without empty pages', () => {
  const pages = paginateBlocks(
    [
      { heightPx: 1200 },
      { heightPx: 100 },
    ],
    500,
    12
  );
  assert.deepEqual(pages, [[0], [1]]);
});
