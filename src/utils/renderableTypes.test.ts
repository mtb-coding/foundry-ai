import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getRenderableKindFromLanguage,
  getRenderableKindFromPath,
  looksLikeCompleteSvg,
  normalizeSvgMarkup,
  parseCsvRows,
  sanitizeMermaidSvg,
  svgToDataUrl,
} from './renderableTypes';

test('getRenderableKindFromPath and getRenderableKindFromLanguage identify supported types', () => {
  assert.equal(getRenderableKindFromPath('assets/logo.svg'), 'svg');
  assert.equal(getRenderableKindFromPath('docs/arch.mmd'), 'mermaid');
  assert.equal(getRenderableKindFromPath('public/page.html'), 'html');
  assert.equal(getRenderableKindFromPath('README.md'), 'markdown');
  assert.equal(getRenderableKindFromPath('data/costs.csv'), 'csv');
  assert.equal(getRenderableKindFromPath('src/index.ts'), null);

  assert.equal(getRenderableKindFromLanguage('SVG'), 'svg');
  assert.equal(getRenderableKindFromLanguage('mermaid'), 'mermaid');
  assert.equal(getRenderableKindFromLanguage('csv'), 'csv');
  assert.equal(getRenderableKindFromLanguage('python'), null);
});

test('normalizeSvgMarkup and svgToDataUrl sanitize scripts, foreignObject, and active links', () => {
  const raw = `<svg viewBox="0 0 24 24" onload="alert(1)"><script>evil()</script><foreignObject><img src=x onerror="alert(2)"/></foreignObject><a xlink:href="javascript:alert(3)"><circle cx="12" cy="12" r="10" /></a></svg>`;
  assert.equal(looksLikeCompleteSvg(raw), true);

  const normalized = normalizeSvgMarkup(raw);
  assert.ok(normalized.includes('xmlns="http://www.w3.org/2000/svg"'));
  assert.equal(normalized.includes('<script'), false);
  assert.equal(normalized.includes('foreignObject'), false);
  assert.equal(normalized.includes('onload'), false);
  assert.equal(normalized.includes('onerror'), false);
  assert.equal(normalized.includes('javascript:'), false);

  const url = svgToDataUrl(raw);
  assert.ok(url.startsWith('data:image/svg+xml;charset=utf-8,'));

  const mermaidSvg = `<svg><foreignObject><div>Node Label</div><img src=x onerror="alert(1)"/></foreignObject><a href="javascript:alert(2)">Link</a><script>evil()</script></svg>`;
  const cleanMermaid = sanitizeMermaidSvg(mermaidSvg);
  assert.ok(cleanMermaid.includes('Node Label'));
  assert.equal(cleanMermaid.includes('<script'), false);
  assert.equal(cleanMermaid.includes('onerror'), false);
  assert.equal(cleanMermaid.includes('javascript:'), false);
});

test('parseCsvRows parses quoted and unquoted CSV fields cleanly', () => {
  const csv = `Name,Role,Notes\n"Alice, Smith",Engineer,"Uses ""Ollama"""\nBob,Designer,Remote`;
  const rows = parseCsvRows(csv);
  assert.equal(rows.length, 3);
  assert.deepEqual(rows[0], ['Name', 'Role', 'Notes']);
  assert.deepEqual(rows[1], ['Alice, Smith', 'Engineer', 'Uses "Ollama"']);
  assert.deepEqual(rows[2], ['Bob', 'Designer', 'Remote']);
});
