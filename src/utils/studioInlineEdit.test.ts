import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyInlineEditReplacement,
  buildDemoInlineEditReplacement,
  buildInlineEditSystemPrompt,
  buildInlineEditUserPrompt,
  extractInlineEditReplacement,
  getLineNumbersForRange,
  resolvePreviewSelectionToSource,
} from './studioInlineEdit';

test('getLineNumbersForRange computes accurate 1-indexed line spans', () => {
  const doc = 'line 1\nline 2\nline 3\nline 4';
  const from = doc.indexOf('line 2');
  const to = doc.indexOf('line 3') + 'line 3'.length;
  assert.deepEqual(getLineNumbersForRange(doc, from, to), { startLine: 2, endLine: 3 });
});

test('resolvePreviewSelectionToSource finds exact and markdown-formatted passages in source', () => {
  const md = '# Overview\n\nFoundry supports **local models** and `fast tools` in Studio.\n\n## Next\nMore text.';
  const exact = resolvePreviewSelectionToSource(md, 'More text.');
  assert.ok(exact);
  assert.equal(exact.selectedText, 'More text.');
  assert.equal(exact.startLine, 6);

  // Rendered selection strips ** and ` characters
  const formatted = resolvePreviewSelectionToSource(md, 'Foundry supports local models and fast tools in Studio.');
  assert.ok(formatted);
  assert.equal(formatted.selectedText, 'Foundry supports **local models** and `fast tools` in Studio.');
  assert.equal(formatted.startLine, 3);
  assert.equal(formatted.endLine, 3);
});

test('buildInlineEditUserPrompt wraps selection with surrounding context and line span', () => {
  const full = 'const a = 1;\nconst b = 2;\nconst c = a + b;\nconsole.log(c);';
  const from = full.indexOf('const c = a + b;');
  const to = from + 'const c = a + b;'.length;
  const prompt = buildInlineEditUserPrompt({
    fullContent: full,
    selection: {
      from,
      to,
      startLine: 3,
      endLine: 3,
      selectedText: 'const c = a + b;',
      source: 'code',
    },
    instruction: 'multiply instead of add',
    artifactTitle: 'Math Demo',
  });
  assert.ok(prompt.includes('Lines 3–3'));
  assert.ok(prompt.includes('<selected_region>\nconst c = a + b;\n</selected_region>'));
  assert.ok(prompt.includes('<context_before>'));
  assert.ok(prompt.includes('const b = 2;'));
  assert.ok(prompt.includes('console.log(c);'));
  assert.ok(buildInlineEditSystemPrompt('react', 'tsx').includes('inline code editor'));
  assert.ok(buildInlineEditSystemPrompt('markdown', 'markdown').includes('inline document editor'));
});

test('extractInlineEditReplacement strips think tags and accidental code fences while preserving indentation', () => {
  const original = '  const total = a + b;';
  const raw = '<think>need to multiply</think>\n```ts\nconst total = a * b;\n```';
  assert.equal(extractInlineEditReplacement(raw, original), '  const total = a * b;');
});

test('applyInlineEditReplacement splices replacement cleanly at exact character range', () => {
  const full = 'alpha\nbeta\ngamma';
  const from = full.indexOf('beta');
  const to = from + 'beta'.length;
  assert.equal(applyInlineEditReplacement(full, { from, to }, 'BETA_2'), 'alpha\nBETA_2\ngamma');
});

test('buildDemoInlineEditReplacement produces useful offline rewrites for both code and prose', () => {
  const codeOut = buildDemoInlineEditReplacement({
    selectedText: '  const x = compute(a);',
    instruction: 'Add comments',
    artifactType: 'react',
    language: 'tsx',
  });
  assert.ok(codeOut.includes('// '));
  assert.ok(codeOut.includes('const x = compute(a);'));

  const proseOut = buildDemoInlineEditReplacement({
    selectedText: 'First sentence here. Second sentence here. Third sentence here.',
    instruction: 'Make concise',
    artifactType: 'markdown',
    language: 'markdown',
  });
  assert.ok(proseOut.length < 'First sentence here. Second sentence here. Third sentence here.'.length);
});
