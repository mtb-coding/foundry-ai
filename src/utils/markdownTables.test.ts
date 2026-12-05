import test from 'node:test';
import assert from 'node:assert/strict';
import {
  escapeCsvField,
  isMarkdownTableSeparator,
  splitTableRow,
  stripMarkdownForCsv,
  tableToCsv,
  tryParseMarkdownTable,
} from './markdownTables';

const SCREENSHOT_TABLE = [
  '| Feature | JavaScript | TypeScript |',
  '|:---|:---|:---|',
  '| Error Detection | Runtime errors | Compile-time errors |',
  '| Refactoring | Manual, error-prone | Safer with types |',
  '| Documentation | JSDoc comments | Types as "docs" |',
  '| Complexity | Flexible but loose | Structured and safer |',
];

test('splitTableRow respects escaped pipes and optional outer pipes', () => {
  assert.deepEqual(splitTableRow('| Feature | JavaScript | TypeScript |'), [
    'Feature',
    'JavaScript',
    'TypeScript',
  ]);
  assert.deepEqual(splitTableRow('A | B | C'), ['A', 'B', 'C']);
  assert.deepEqual(splitTableRow('| left \\| mid | right |'), ['left | mid', 'right']);
  assert.deepEqual(splitTableRow('| trailing \\\\ |'), ['trailing \\\\']);
});

test('isMarkdownTableSeparator accepts left, center, and right markers', () => {
  assert.equal(isMarkdownTableSeparator('|:---|:---:|---:|'), true);
  assert.equal(isMarkdownTableSeparator('| --- | --- |'), true);
  assert.equal(isMarkdownTableSeparator('| Feature | JavaScript |'), false);
  assert.equal(isMarkdownTableSeparator('| Error Detection | Runtime |'), false);
});

test('tryParseMarkdownTable reads alignment, pads short rows, and stops at a blank line', () => {
  const lines = [
    '| Left | Mid | Right | Extra |',
    '| :--- | :---: | ---: | --- |',
    '| a | b | c | d | e |',
    '| only one |',
    '',
    'A paragraph after the table.',
  ];
  const table = tryParseMarkdownTable(lines, 0);
  assert.ok(table);
  assert.deepEqual(table.headers, ['Left', 'Mid', 'Right', 'Extra']);
  assert.deepEqual(table.alignments, ['left', 'center', 'right', 'left']);
  assert.deepEqual(table.rows, [
    ['a', 'b', 'c', 'd'],
    ['only one', '', '', ''],
  ]);
  assert.equal(table.endIndex, 4);
  assert.equal(tryParseMarkdownTable(lines, 5), null);
});

test('tryParseMarkdownTable keeps a trailing incomplete row so streaming tables still render', () => {
  const lines = [
    '| Feature | JavaScript | TypeScript |',
    '| --- | --- | --- |',
    '| Error Detection | Runtime errors | Compile-time errors |',
    '| Refactoring | Manual, error-prone',
  ];
  const table = tryParseMarkdownTable(lines, 0);
  assert.ok(table);
  assert.deepEqual(table.rows, [
    ['Error Detection', 'Runtime errors', 'Compile-time errors'],
    ['Refactoring', 'Manual, error-prone', ''],
  ]);
  assert.equal(table.endIndex, 4);
});

test('tryParseMarkdownTable returns null without a separator, so loose pipes stay as text', () => {
  assert.equal(tryParseMarkdownTable(['| Feature | JavaScript | TypeScript |'], 0), null);
  assert.equal(tryParseMarkdownTable(['# Heading | not a table'], 0), null);
});

test('stripMarkdownForCsv removes inline formatting and unescapes pipes', () => {
  assert.equal(stripMarkdownForCsv('**bold** and `code` and *em*'), 'bold and code and em');
  assert.equal(stripMarkdownForCsv('Types as `"docs"`'), 'Types as "docs"');
  assert.equal(stripMarkdownForCsv('left \\| mid'), 'left | mid');
  assert.equal(stripMarkdownForCsv('`**kept**`'), '**kept**');
});

test('escapeCsvField and tableToCsv follow RFC 4180 and strip Markdown', () => {
  assert.equal(escapeCsvField('plain'), 'plain');
  assert.equal(escapeCsvField('Manual, error-prone'), '"Manual, error-prone"');
  assert.equal(escapeCsvField('Types as "docs"'), '"Types as ""docs"""');
  assert.equal(escapeCsvField('line 1\nline 2'), '"line 1\nline 2"');

  const table = tryParseMarkdownTable(SCREENSHOT_TABLE, 0);
  assert.ok(table);
  const csv = tableToCsv(table.headers, table.rows);
  assert.equal(
    csv,
    [
      'Feature,JavaScript,TypeScript',
      'Error Detection,Runtime errors,Compile-time errors',
      'Refactoring,"Manual, error-prone",Safer with types',
      'Documentation,JSDoc comments,"Types as ""docs"""',
      'Complexity,Flexible but loose,Structured and safer',
    ].join('\r\n')
  );

  const formatted = tableToCsv(['**Feature**', '`Col`'], [['*bold, cell*', 'ok']]);
  assert.equal(formatted, 'Feature,Col\r\n"bold, cell",ok');
});
