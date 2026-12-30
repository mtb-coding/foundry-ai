import test from 'node:test';
import assert from 'node:assert/strict';
import { extractPdfFromBase64, extractPdfFromBytes, isPdfMagicHeader } from './documentExtractor';
import { generatePdfBytes } from '../../src/utils/documentExport';

test('isPdfMagicHeader validates %PDF- header and rejects non-PDF bytes', () => {
  assert.equal(isPdfMagicHeader(new TextEncoder().encode('%PDF-1.7\n...')), true);
  assert.equal(isPdfMagicHeader(new TextEncoder().encode('PK\x03\x04zip')), false);
});

test('extractPdfFromBytes extracts multi-page text from generated PDF bytes', async () => {
  const pdfBytes = await generatePdfBytes({
    title: 'Foundry Local PDF Test',
    content:
      '# Foundry Local PDF Test\n\nAlpha benchmark achieved 82 tokens per second on Apple Silicon.\n\n## Architecture Notes\n\nZero external cloud requests were made during evaluation.',
    format: 'markdown',
  });
  const res = await extractPdfFromBytes(pdfBytes);
  assert.equal(res.ok, true);
  assert.ok(res.pageCount >= 1);
  assert.match(res.text, /Foundry Local PDF Test/);
  assert.match(res.text, /Alpha benchmark achieved 82 tokens per second/);
  assert.ok(res.wordCount >= 12);
});

test('extractPdfFromBase64 rejects non-PDF payloads cleanly', async () => {
  const b64 = Buffer.from('not a real pdf document').toString('base64');
  const res = await extractPdfFromBase64(b64);
  assert.equal(res.ok, false);
  assert.match(res.error || '', /Invalid PDF/i);
});
