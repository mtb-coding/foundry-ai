import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isMarkdownHorizontalRule,
  parseMarkdownBlockquote,
  parseMarkdownHeading,
  parseMarkdownListBlock,
  tokenizeInlineMarkdown,
} from './markdownBlocks';

test('parseMarkdownHeading parses h1 through h6 including four-hashtag headings', () => {
  assert.deepEqual(parseMarkdownHeading('# Title 1'), { level: 1, text: 'Title 1' });
  assert.deepEqual(parseMarkdownHeading('## Title 2'), { level: 2, text: 'Title 2' });
  assert.deepEqual(parseMarkdownHeading('### Title 3'), { level: 3, text: 'Title 3' });
  assert.deepEqual(parseMarkdownHeading('#### Forsaken Traders & Haunting Mementos'), {
    level: 4,
    text: 'Forsaken Traders & Haunting Mementos',
  });
  assert.deepEqual(parseMarkdownHeading('##### Sub-detail'), { level: 5, text: 'Sub-detail' });
  assert.deepEqual(parseMarkdownHeading('###### Footnote Header ####'), {
    level: 6,
    text: 'Footnote Header',
  });
});

test('parseMarkdownHeading ignores inline hashtags and 7+ hashes', () => {
  assert.equal(parseMarkdownHeading('#not-a-heading'), null);
  assert.equal(parseMarkdownHeading('####nospace'), null);
  assert.equal(parseMarkdownHeading('####### Too many hashes'), null);
  assert.equal(parseMarkdownHeading('####   '), null);
});

test('isMarkdownHorizontalRule detects standard thematic breaks without matching list items', () => {
  assert.equal(isMarkdownHorizontalRule('---'), true);
  assert.equal(isMarkdownHorizontalRule('***'), true);
  assert.equal(isMarkdownHorizontalRule('___'), true);
  assert.equal(isMarkdownHorizontalRule('- - -'), true);
  assert.equal(isMarkdownHorizontalRule('--'), false);
  assert.equal(isMarkdownHorizontalRule('- item'), false);
  assert.equal(isMarkdownHorizontalRule('--- text'), false);
});

test('parseMarkdownListBlock parses ordered, unordered, nested, and task lists accurately', () => {
  const lines = [
    '1. First step',
    '2. Second step',
    '  - Nested bullet A',
    '  - [x] Completed sub-task',
    '  - [ ] Pending sub-task',
    '3. Third step',
    'After list',
  ];
  const parsed = parseMarkdownListBlock(lines, 0);
  assert.ok(parsed);
  assert.equal(parsed.endIndex, 6);
  assert.equal(parsed.lists.length, 1);
  assert.equal(parsed.lists[0].kind, 'ol');
  assert.equal(parsed.lists[0].items.length, 3);
  assert.equal(parsed.lists[0].items[0].text, 'First step');
  assert.equal(parsed.lists[0].items[1].children.length, 1);

  const nested = parsed.lists[0].items[1].children[0];
  assert.equal(nested.kind, 'ul');
  assert.equal(nested.items.length, 3);
  assert.equal(nested.items[0].checked, undefined);
  assert.equal(nested.items[1].checked, true);
  assert.equal(nested.items[1].text, 'Completed sub-task');
  assert.equal(nested.items[2].checked, false);
  assert.equal(nested.items[2].text, 'Pending sub-task');
});

test('parseMarkdownListBlock preserves custom ordered start numbers', () => {
  const parsed = parseMarkdownListBlock(['4. Fourth', '5. Fifth'], 0);
  assert.ok(parsed);
  assert.equal(parsed.lists[0].kind, 'ol');
  assert.equal(parsed.lists[0].start, 4);
});

test('parseMarkdownBlockquote collects contiguous quote lines and strips leading marker', () => {
  const lines = ['> First quoted line', '> Second quoted line', 'Normal paragraph'];
  const q = parseMarkdownBlockquote(lines, 0);
  assert.ok(q);
  assert.deepEqual(q.lines, ['First quoted line', 'Second quoted line']);
  assert.equal(q.endIndex, 2);
});

test('tokenizeInlineMarkdown supports bold, italic, bold_italic, strikethrough, code, and preserves snake_case', () => {
  const tokens = tokenizeInlineMarkdown(
    'Keep my_var_name intact, plus ~~old~~, ***both***, __strong__, _em_, and `const x = 1`'
  );
  assert.deepEqual(tokens, [
    { kind: 'text', text: 'Keep my_var_name intact, plus ' },
    { kind: 'strike', text: 'old' },
    { kind: 'text', text: ', ' },
    { kind: 'bold_italic', text: 'both' },
    { kind: 'text', text: ', ' },
    { kind: 'bold', text: 'strong' },
    { kind: 'text', text: ', ' },
    { kind: 'italic', text: 'em' },
    { kind: 'text', text: ', and ' },
    { kind: 'code', text: 'const x = 1' },
  ]);
});

test('tokenizeInlineMarkdown supports nested inline code/emphasis and preserves multiplication stars', () => {
  const outer = tokenizeInlineMarkdown(
    'Use **bold with `code` and *italic* inside**, ~~**gone**~~, and 2 * 3 * 4'
  );
  assert.deepEqual(outer, [
    { kind: 'text', text: 'Use ' },
    { kind: 'bold', text: 'bold with `code` and *italic* inside' },
    { kind: 'text', text: ', ' },
    { kind: 'strike', text: '**gone**' },
    { kind: 'text', text: ', and 2 * 3 * 4' },
  ]);

  const innerBold = tokenizeInlineMarkdown(outer[1].text);
  assert.deepEqual(innerBold, [
    { kind: 'text', text: 'bold with ' },
    { kind: 'code', text: 'code' },
    { kind: 'text', text: ' and ' },
    { kind: 'italic', text: 'italic' },
    { kind: 'text', text: ' inside' },
  ]);

  const innerStrike = tokenizeInlineMarkdown(outer[3].text);
  assert.deepEqual(innerStrike, [{ kind: 'bold', text: 'gone' }]);
});

test('parseMarkdownBlockquote strips one level at a time so nested blockquotes and lists recurse cleanly', () => {
  const outer = parseMarkdownBlockquote(['> - quoted item', '> > nested quote'], 0);
  assert.ok(outer);
  assert.deepEqual(outer.lines, ['- quoted item', '> nested quote']);
  const innerQuote = parseMarkdownBlockquote(outer.lines, 1);
  assert.ok(innerQuote);
  assert.deepEqual(innerQuote.lines, ['nested quote']);
});
