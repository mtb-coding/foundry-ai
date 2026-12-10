import test from 'node:test';
import assert from 'node:assert/strict';
import { isMarkdownHorizontalRule, parseMarkdownHeading } from './markdownBlocks';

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
