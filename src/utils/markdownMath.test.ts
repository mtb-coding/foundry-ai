import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseMarkdownMath,
  renderMarkdownMathToHtml,
  splitDisplayMathBlocks,
} from './markdownMath';

test('parseMarkdownMath reads inline $...$ and \\(...\\)', () => {
  const dollar = parseMarkdownMath(
    '**Numeric computing platform** $\\rightarrow$ It\'s a tool for analysis.'
  );
  assert.deepEqual(
    dollar.map((seg) => (seg.kind === 'text' ? { kind: 'text', text: seg.text } : { kind: seg.kind, tex: seg.tex })),
    [
      { kind: 'text', text: '**Numeric computing platform** ' },
      { kind: 'inline', tex: '\\rightarrow' },
      { kind: 'text', text: " It's a tool for analysis." },
    ]
  );

  const paren = parseMarkdownMath('See \\(E = mc^2\\) in the notes.');
  assert.deepEqual(
    paren.filter((seg) => seg.kind !== 'text'),
    [{ kind: 'inline', tex: 'E = mc^2', raw: '\\(E = mc^2\\)' }]
  );
});

test('parseMarkdownMath reads display $$...$$ and \\[...\\], including multi-line', () => {
  const dollars = parseMarkdownMath('Before\n$$\nA\\mathbf{x} = \\mathbf{b}\n$$\nAfter');
  assert.equal(dollars.length, 3);
  assert.equal(dollars[0]?.kind, 'text');
  assert.equal(dollars[0] && dollars[0].kind === 'text' && dollars[0].text, 'Before\n');
  assert.equal(dollars[1]?.kind, 'display');
  assert.equal(dollars[1] && dollars[1].kind === 'display' && dollars[1].tex, '\nA\\mathbf{x} = \\mathbf{b}\n');
  assert.equal(dollars[2] && dollars[2].kind === 'text' && dollars[2].text, '\nAfter');

  const brackets = parseMarkdownMath('\\[\\sum_{i=1}^n i\\]');
  assert.equal(brackets.length, 1);
  assert.equal(brackets[0]?.kind, 'display');
  assert.equal(brackets[0] && brackets[0].kind === 'display' && brackets[0].tex, '\\sum_{i=1}^n i');
});

test('parseMarkdownMath does not treat currency like "$5 and $10" as math', () => {
  const segments = parseMarkdownMath('It costs $5 and $10 today, or $20,000 and $30,000.');
  assert.equal(segments.length, 1);
  assert.equal(segments[0]?.kind, 'text');
  assert.equal(
    segments[0] && segments[0].kind === 'text' && segments[0].text,
    'It costs $5 and $10 today, or $20,000 and $30,000.'
  );

  const spaced = parseMarkdownMath('Not math $ x $ here');
  assert.equal(spaced.length, 1);
  assert.equal(spaced[0]?.kind, 'text');
});

test('parseMarkdownMath leaves math inside code spans and does not close across them', () => {
  const spans = parseMarkdownMath('use `$x$` and $y$ plus `\\(z\\)`');
  assert.deepEqual(
    spans.map((seg) =>
      seg.kind === 'text' ? { kind: 'text', text: seg.text } : { kind: seg.kind, tex: seg.tex }
    ),
    [
      { kind: 'text', text: 'use `$x$` and ' },
      { kind: 'inline', tex: 'y' },
      { kind: 'text', text: ' plus `\\(z\\)`' },
    ]
  );

  const displayInCode = parseMarkdownMath('keep `$$E=mc^2$$` literal');
  assert.equal(displayInCode.length, 1);
  assert.equal(displayInCode[0]?.kind, 'text');
});

test('splitDisplayMathBlocks pulls display math out and keeps inline math in text regions', () => {
  const regions = splitDisplayMathBlocks(
    '- **"Matrix operations"** $\\rightarrow$ Instead of doing it by hand:\n\n$$\nA\\mathbf{x} = \\mathbf{b}\n$$\n'
  );
  assert.equal(regions.length, 3);
  assert.equal(regions[0]?.kind, 'text');
  assert.ok(regions[0] && regions[0].kind === 'text' && regions[0].text.includes('$\\rightarrow$'));
  assert.equal(regions[1]?.kind, 'display');
  assert.equal(regions[1] && regions[1].kind === 'display' && regions[1].tex.trim(), 'A\\mathbf{x} = \\mathbf{b}');
  assert.equal(regions[2]?.kind, 'text');
});

test('renderMarkdownMathToHtml renders valid TeX and falls back on invalid LaTeX', () => {
  const arrow = renderMarkdownMathToHtml('\\rightarrow', false);
  assert.ok(arrow);
  assert.match(arrow, /class="katex"/);
  assert.match(arrow, /→|&rarr;|rightarrow/);

  const display = renderMarkdownMathToHtml('E = mc^2', true);
  assert.ok(display);
  assert.match(display, /class="katex-display"/);

  assert.equal(renderMarkdownMathToHtml('\\frac{1}{', false), null);
  assert.equal(renderMarkdownMathToHtml('   ', true), null);
  assert.doesNotThrow(() => renderMarkdownMathToHtml('\\right', false));
});
