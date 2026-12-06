import test from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import {
  countWords,
  extractTextFromDocxBytes,
  extractTextFromDocxXml,
  isDocxFile,
  isImageFile,
  isPdfFile,
} from './documentExtract';
import { generateDocxBytes } from './documentExport';

test('file type classifiers recognize pdf, docx, and images', () => {
  assert.equal(isPdfFile('report.pdf'), true);
  assert.equal(isPdfFile('report.txt', 'application/pdf'), true);
  assert.equal(isPdfFile('notes.md'), false);

  assert.equal(isDocxFile('proposal.DOCX'), true);
  assert.equal(
    isDocxFile(
      'doc',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    ),
    true
  );
  assert.equal(isDocxFile('notes.txt'), false);

  assert.equal(isImageFile('chart.png'), true);
  assert.equal(isImageFile('photo', 'image/jpeg'), true);
  assert.equal(isImageFile('spec.pdf'), false);
});

test('extractTextFromDocxXml decodes paragraphs, breaks, and XML entities', () => {
  const xml = `
    <w:document>
      <w:body>
        <w:p><w:r><w:t>Architecture &amp; Design</w:t></w:r></w:p>
        <w:p><w:r><w:t>Line 1</w:t><w:br/><w:t>Line 2 &lt;ok&gt;</w:t></w:r></w:p>
      </w:body>
    </w:document>
  `;
  const text = extractTextFromDocxXml(xml);
  assert.match(text, /Architecture & Design/);
  assert.match(text, /Line 1\nLine 2 <ok>/);
  assert.equal(countWords(text), 8);
});

test('extractTextFromDocxBytes round-trips generated DOCX documents cleanly', async () => {
  const docxBytes = await generateDocxBytes({
    title: 'Quarterly Engineering Memo',
    content: '# Quarterly Engineering Memo\n\nLocal inference reduced latency by 42 percent.\n\n- Zero cloud egress\n- Full offline replay',
    format: 'markdown',
  });
  const res = await extractTextFromDocxBytes(docxBytes);
  assert.equal(res.ok, true);
  assert.equal(res.documentType, 'docx');
  assert.match(res.text, /Quarterly Engineering Memo/);
  assert.match(res.text, /Local inference reduced latency by 42 percent/);
  assert.ok(res.wordCount >= 10);
});

test('extractTextFromDocxBytes rejects invalid zip missing word/document.xml', async () => {
  const zip = new JSZip();
  zip.file('hello.txt', 'not a docx');
  const bytes = await zip.generateAsync({ type: 'uint8array' });
  const res = await extractTextFromDocxBytes(bytes);
  assert.equal(res.ok, false);
  assert.match(res.error || '', /missing word\/document\.xml/i);
});
