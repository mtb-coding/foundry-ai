import test from 'node:test';
import assert from 'node:assert/strict';
import { highlightCodeLines, normalizeHighlightLanguage } from './syntaxHighlight';

test('normalizeHighlightLanguage maps common aliases cleanly', () => {
  assert.equal(normalizeHighlightLanguage('tsx'), 'js');
  assert.equal(normalizeHighlightLanguage('TypeScript'), 'js');
  assert.equal(normalizeHighlightLanguage('py'), 'python');
  assert.equal(normalizeHighlightLanguage('shell'), 'bash');
  assert.equal(normalizeHighlightLanguage('postgresql'), 'sql');
  assert.equal(normalizeHighlightLanguage('unknown-lang'), 'plain');
});

test('highlightCodeLines preserves exact source characters across multiline TypeScript comments and strings', () => {
  const src = [
    '/* multi-line',
    '   comment */',
    'export async function greet(name: string): Promise<UserRecord> {',
    '  const count = 42;',
    '  return formatUser(`hello ${name}`, count); // inline note',
    '}',
  ].join('\n');

  const lines = highlightCodeLines(src, 'ts');
  assert.equal(lines.length, 6);
  // Character-for-character lossless round-trip invariant
  const rebuilt = lines.map((line) => line.map((t) => t.text).join('')).join('\n');
  assert.equal(rebuilt, src);

  // Multiline comment spans both line 0 and line 1
  assert.equal(lines[0][0].kind, 'comment');
  assert.equal(lines[1][0].kind, 'comment');

  // Keywords, function names, types, numbers, strings, comments detected
  assert.ok(lines[2].some((t) => t.kind === 'keyword' && t.text === 'export'));
  assert.ok(lines[2].some((t) => t.kind === 'function' && t.text === 'greet'));
  assert.ok(lines[2].some((t) => t.kind === 'type' && t.text === 'UserRecord'));
  assert.ok(lines[3].some((t) => t.kind === 'number' && t.text === '42'));
  assert.ok(lines[4].some((t) => t.kind === 'string' && t.text.includes('hello')));
  assert.ok(lines[4].some((t) => t.kind === 'comment' && t.text.includes('inline note')));
});

test('highlightCodeLines highlights JSON keys vs values, Python triple quotes, and diffs', () => {
  const jsonLines = highlightCodeLines('{\n  "enabled": true,\n  "count": 7,\n  "label": "ok"\n}', 'json');
  assert.ok(jsonLines[1].some((t) => t.kind === 'property' && t.text === '"enabled"'));
  assert.ok(jsonLines[1].some((t) => t.kind === 'keyword' && t.text === 'true'));
  assert.ok(jsonLines[2].some((t) => t.kind === 'number' && t.text === '7'));
  assert.ok(jsonLines[3].some((t) => t.kind === 'string' && t.text === '"ok"'));

  const pySrc = '"""doc\nline2"""\ndef run(x):\n  return x # ok';
  const pyLines = highlightCodeLines(pySrc, 'python');
  assert.equal(pyLines[0][0].kind, 'string');
  assert.equal(pyLines[1][0].kind, 'string');
  assert.ok(pyLines[2].some((t) => t.kind === 'keyword' && t.text === 'def'));
  assert.ok(pyLines[2].some((t) => t.kind === 'function' && t.text === 'run'));
  assert.ok(pyLines[3].some((t) => t.kind === 'comment'));

  const diffLines = highlightCodeLines('@@ -1,2 +1,2 @@\n-old\n+new', 'diff');
  assert.equal(diffLines[0][0].kind, 'diff_hunk');
  assert.equal(diffLines[1][0].kind, 'diff_del');
  assert.equal(diffLines[2][0].kind, 'diff_add');
});

test('highlightCodeLines highlights JSX/TSX tags and JS regex literals without breaking generics or division', () => {
  const tsxSrc = [
    'const re = /^hello\\/[a-z]+$/gi;',
    'const ratio = total / count / 2;',
    'export function Badge(props: Array<ItemRecord>) {',
    '  return (',
    '    <Button',
    '      variant="primary"',
    '      onClick={() => run(1)}',
    '    >',
    '      <span>Save</span>',
    '    </Button>',
    '  );',
    '}',
  ].join('\n');

  const lines = highlightCodeLines(tsxSrc, 'tsx');
  assert.equal(lines.map((l) => l.map((t) => t.text).join('')).join('\n'), tsxSrc);

  // Regex highlighted on line 0, division NOT highlighted as regex on line 1
  assert.ok(lines[0].some((t) => t.kind === 'regex' && t.text === '/^hello\\/[a-z]+$/gi'));
  assert.equal(lines[1].some((t) => t.kind === 'regex'), false);

  // Generic Array<ItemRecord> stays type, NOT tag
  assert.ok(lines[2].some((t) => t.kind === 'type' && t.text === 'ItemRecord'));
  assert.equal(lines[2].some((t) => t.kind === 'tag'), false);

  // Multiline JSX tag, props, arrow callback inside {}, and closing tags highlighted cleanly
  assert.ok(lines[4].some((t) => t.kind === 'tag' && t.text === '<Button'));
  assert.ok(lines[5].some((t) => t.kind === 'attr' && t.text === 'variant'));
  assert.ok(lines[5].some((t) => t.kind === 'string' && t.text === '"primary"'));
  assert.ok(lines[6].some((t) => t.kind === 'attr' && t.text === 'onClick'));
  assert.ok(lines[6].some((t) => t.kind === 'function' && t.text === 'run'));
  assert.ok(lines[7].some((t) => t.kind === 'tag' && t.text === '>'));
  assert.ok(lines[8].some((t) => t.kind === 'tag' && t.text === '<span>'));
  assert.ok(lines[8].some((t) => t.kind === 'tag' && t.text === '</span>'));
  assert.ok(lines[9].some((t) => t.kind === 'tag' && t.text === '</Button>'));
});
