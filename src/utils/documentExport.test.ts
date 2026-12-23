import test from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import {
  buildPrintableHtmlDocument,
  extractBlocksFromHtml,
  generateDocxBytes,
  generatePdfBytes,
  isHtmlDocumentContent,
  parseMarkdownToBlocks,
  sanitizePdfText,
  slugifyDocumentFilename,
} from './documentExport';

test('slugifyDocumentFilename and isHtmlDocumentContent handle filenames and formats safely', () => {
  assert.equal(slugifyDocumentFilename('Q4 Rollout Proposal!', 'pdf'), 'q4-rollout-proposal.pdf');
  assert.equal(slugifyDocumentFilename('   ', '.docx'), 'document.docx');
  assert.equal(isHtmlDocumentContent('<!doctype html><html><body>Hi</body></html>'), true);
  assert.equal(isHtmlDocumentContent('<div class="invoice">Total</div>'), true);
  assert.equal(isHtmlDocumentContent('# Quarterly Report\n\nSome paragraph.'), false);
});

test('parseMarkdownToBlocks extracts headings, tables, blockquotes, lists, code, and rules', () => {
  const md = `# Project Brief

> Important note for reviewers.

## Milestones

| Phase | Cost |
| --- | --- |
| Pilot | $0 |
| Launch | $1,200 |

- First bullet
- Second bullet

1. Step one
2. Step two

\`\`\`ts
const ok = true;
\`\`\`

---`;

  const blocks = parseMarkdownToBlocks(md);
  assert.deepEqual(
    blocks.map((b) => b.kind),
    ['heading', 'blockquote', 'heading', 'table', 'list', 'list', 'code', 'hr']
  );
  const table = blocks.find((b) => b.kind === 'table');
  assert.ok(table && table.kind === 'table');
  assert.deepEqual(table.headers, ['Phase', 'Cost']);
  assert.equal(table.rows.length, 2);
});

test('extractBlocksFromHtml extracts structured blocks from standalone HTML', () => {
  const html = `<!doctype html><html><head><style>body{color:red}</style></head><body>
    <h1>Invoice #42</h1>
    <p>Bill to <strong>Acme Corp</strong></p>
    <table><tr><th>Item</th><th>Total</th></tr><tr><td>Consulting</td><td>$2,500</td></tr></table>
    <ul><li>Net 30</li></ul>
    <script>alert(1)</script>
  </body></html>`;

  const blocks = extractBlocksFromHtml(html);
  assert.equal(blocks[0]?.kind, 'heading');
  assert.equal(blocks.some((b) => b.kind === 'table'), true);
  assert.equal(blocks.some((b) => b.kind === 'list'), true);
  assert.equal(
    blocks.some((b) => 'text' in b && b.text.includes('alert(1)')),
    false
  );
});

test('buildPrintableHtmlDocument escapes HTML in markdown and injects @page sizing', () => {
  const html = buildPrintableHtmlDocument({
    title: 'Security <Report>',
    content: '# Overview\n\nUse `<script>bad()</script>` safely.\n\n| A | B |\n| --- | --- |\n| 1 | 2 |',
    pageSize: 'a4',
  });
  assert.match(html, /@page\s*\{\s*size:\s*A4;/);
  assert.match(html, /Security &lt;Report&gt;/);
  assert.doesNotMatch(html, /<script>bad\(\)<\/script>/);
  assert.match(html, /<table><thead>/);
});

test('generatePdfBytes outputs valid multi-page selectable PDF binary for markdown and HTML', async () => {
  const longContent = [
    '# Annual Architecture Review',
    '> Written with Unicode — smart “quotes” & arrows → checked.',
    '## Budget Table',
    '| Category | Q1 | Q2 |',
    '| --- | --- | --- |',
    '| Compute | $500 | $600 |',
    '| Storage | $120 | $140 |',
    ...Array.from(
      { length: 45 },
      (_, i) => `Paragraph ${i + 1}: Local Ollama workflows scale reliably across engineering teams without external cloud dependencies.`
    ),
  ].join('\n\n');

  const pdfBytes = await generatePdfBytes({
    title: 'Annual Architecture Review',
    content: longContent,
    pageSize: 'letter',
  });

  assert.ok(pdfBytes.byteLength > 1500);
  const header = new TextDecoder().decode(pdfBytes.slice(0, 8));
  assert.match(header, /^%PDF-1\./);
  const text = new TextDecoder('latin1').decode(pdfBytes);
  assert.match(text, /Page 2 of/);

  assert.equal(sanitizePdfText('“smart”—test → ok'), '"smart" -- test -> ok');

  const htmlPdf = await generatePdfBytes({
    title: 'HTML Invoice',
    content: '<html><body><h1>Invoice</h1><p>Amount due: $500</p></body></html>',
    format: 'html',
    pageSize: 'a4',
  });
  assert.match(new TextDecoder().decode(htmlPdf.slice(0, 8)), /^%PDF-1\./);
});

test('generateDocxBytes creates a valid Word OOXML zip archive with styles and tables', async () => {
  const docxBytes = await generateDocxBytes({
    title: 'Product Spec',
    content: `# Product Spec

Intro with **bold** and *italic* and \`code\`.

| Metric | Target |
| --- | --- |
| Latency | < 50ms |

- Item one
- Item two`,
    pageSize: 'a4',
  });

  assert.ok(docxBytes.byteLength > 500);
  // PK zip header
  assert.equal(docxBytes[0], 0x50);
  assert.equal(docxBytes[1], 0x4b);

  const zip = await JSZip.loadAsync(docxBytes);
  const contentTypes = await zip.file('[Content_Types].xml')?.async('string');
  const documentXml = await zip.file('word/document.xml')?.async('string');
  const stylesXml = await zip.file('word/styles.xml')?.async('string');

  assert.ok(contentTypes && contentTypes.includes('wordprocessingml.document.main+xml'));
  assert.ok(stylesXml && stylesXml.includes('Heading1'));
  assert.ok(documentXml);
  assert.match(documentXml, /Product Spec/);
  assert.match(documentXml, /<w:b\/>/);
  assert.match(documentXml, /<w:i\/>/);
  assert.match(documentXml, /<w:tbl>/);
  assert.match(documentXml, /11906/); // A4 page width in twips
});

test('buildPrintableHtmlDocument sanitizes HTML scripts and injects script-blocking CSP', () => {
  const html = buildPrintableHtmlDocument({
    title: 'Report',
    format: 'html',
    content:
      '<!doctype html><html><head><style>body{color:#111;}</style><script>alert(1)</script></head><body><h1 onclick="steal()">Safe Heading</h1><a href="javascript:alert(2)">Link</a><iframe src="https://evil.test"></iframe></body></html>',
  });
  assert.match(html, /Content-Security-Policy/i);
  assert.match(html, /script-src 'none'/i);
  assert.doesNotMatch(html, /<script/i);
  assert.doesNotMatch(html, /onclick=/i);
  assert.doesNotMatch(html, /javascript:/i);
  assert.doesNotMatch(html, /<iframe/i);
  assert.match(html, /Safe Heading/);
  assert.match(html, /color:#111/);
});

test('parseMarkdownToBlocks preserves content immediately following a Markdown table without blank lines', () => {
  const md = [
    '| Key | Value |',
    '| --- | --- |',
    '| Alpha | 1 |',
    '## Immediately Following Heading',
    'Line right after heading.',
  ].join('\n');
  const blocks = parseMarkdownToBlocks(md);
  assert.equal(blocks[0]?.kind, 'table');
  assert.equal(blocks[1]?.kind, 'heading');
  assert.equal(blocks[1]?.kind === 'heading' ? blocks[1].text : '', 'Immediately Following Heading');
  assert.equal(blocks[2]?.kind, 'paragraph');
  assert.equal(blocks[2]?.kind === 'paragraph' ? blocks[2].text : '', 'Line right after heading.');
});

