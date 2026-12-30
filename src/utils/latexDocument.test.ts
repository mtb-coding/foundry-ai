import test from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import {
  buildPrintableLatexHtml,
  isLatexDocumentContent,
  latexMathToPlainText,
  parseLatexDocument,
  parseLatexInline,
  renderLatexMathToHtml,
  stripLatexComments,
  validateLatexSyntax,
} from './latexDocument';
import {
  buildPrintableHtmlDocument,
  generateDocxBytes,
  generatePdfBytes,
} from './documentExport';
import { compileLatexLocal, MAX_LATEX_SOURCE_BYTES } from '../../server/lib/latexCompiler';

const SAMPLE_LATEX = `\\documentclass[11pt]{article}
\\usepackage{amsmath,booktabs,hyperref}
\\title{Local Inference Benchmarks}
\\author{Jane Doe \\and Systems Lab}
\\date{\\today}

\\begin{document}
\\maketitle
\\tableofcontents

\\begin{abstract}
We benchmark quantized LLMs with 95\\% memory utilization % inline comment
on local workstations.
\\end{abstract}

\\section{Throughput Model}
Throughput depends on bandwidth $B$ and model size $S$, with \\textbf{bold} and \\href{https://example.com/bench}{report} plus blocked \\href{javascript:alert(1)}{click}.
\\begin{equation}
r_{\\text{tok}} = \\frac{B}{S}
\\end{equation}

\\subsection{Key Bound}
\\begin{theorem}[Decode Limit]
Memory bandwidth bounds decode rate for batch size $1$.
\\end{theorem}

\\section*{Appendix}
\\begin{table}[ht]
\\caption{Hardware tiers}
\\begin{tabular}{lcr}
\\toprule
Tier & RAM & Cost \\\\
\\midrule
Standard & 16 GB & \\$0 \\\\
Power & 32 GB & \\$1,200 \\\\
\\bottomrule
\\end{tabular}
\\end{table}

\\begin{enumerate}
  \\item First step with \\texttt{ollama serve}.
  \\item Second step.
\\end{enumerate}

\\newpage
Final page notes.
\\end{document}`;

test('isLatexDocumentContent distinguishes LaTeX from Markdown and HTML', () => {
  assert.equal(isLatexDocumentContent(SAMPLE_LATEX), true);
  assert.equal(isLatexDocumentContent('\\begin{document}\nHello\n\\end{document}'), true);
  assert.equal(isLatexDocumentContent('# Markdown Title\n\nSome text'), false);
  assert.equal(isLatexDocumentContent('<!doctype html><html><body>Hi</body></html>'), false);
});

test('stripLatexComments removes comments while preserving escaped percent and verbatim blocks', () => {
  const input = `Keep 95\\% accuracy % drop this comment
\\begin{verbatim}
# keep % literally inside verbatim
\\end{verbatim}`;
  const cleaned = stripLatexComments(input);
  assert.match(cleaned, /Keep 95\\% accuracy/);
  assert.doesNotMatch(cleaned, /drop this comment/);
  assert.match(cleaned, /# keep % literally inside verbatim/);
});

test('parseLatexDocument extracts preamble metadata, abstract, numbered sections, math, theorems, tables, and TOC', () => {
  const parsed = parseLatexDocument(SAMPLE_LATEX);
  assert.equal(parsed.documentClass, 'article');
  assert.equal(parsed.title, 'Local Inference Benchmarks');
  assert.equal(parsed.author, 'Jane Doe · Systems Lab');
  assert.ok(parsed.date.length > 4);
  assert.equal(parsed.hasMaketitle, true);

  const kinds = parsed.blocks.map((b) => b.kind);
  assert.ok(kinds.includes('toc'));
  assert.ok(kinds.includes('abstract'));
  assert.ok(kinds.includes('section'));
  assert.ok(kinds.includes('math'));
  assert.ok(kinds.includes('callout'));
  assert.ok(kinds.includes('table'));
  assert.ok(kinds.includes('list'));
  assert.ok(kinds.includes('pagebreak'));

  const sections = parsed.blocks.filter((b) => b.kind === 'section');
  assert.equal(sections[0]?.number, '1');
  assert.equal(sections[0]?.title, 'Throughput Model');
  assert.equal(sections[1]?.number, '1.1');
  assert.equal(sections[1]?.title, 'Key Bound');
  assert.equal(sections[2]?.number, undefined); // \section*{Appendix}
  assert.equal(sections[2]?.title, 'Appendix');

  const mathBlock = parsed.blocks.find((b) => b.kind === 'math');
  assert.ok(mathBlock && mathBlock.kind === 'math');
  assert.equal(mathBlock.number, 1);

  const tableBlock = parsed.blocks.find((b) => b.kind === 'table');
  assert.ok(tableBlock && tableBlock.kind === 'table');
  assert.equal(tableBlock.caption, 'Hardware tiers');
  assert.deepEqual(tableBlock.alignments, ['left', 'center', 'right']);
  assert.equal(tableBlock.rows.length, 2);
});

test('parseLatexInline and renderLatexMathToHtml render KaTeX safely and block javascript: links', () => {
  const inlineNodes = parseLatexInline(
    'See \\href{https://example.com}{Docs} and \\href{javascript:alert(1)}{Evil} and $E=mc^2$'
  );
  const links = inlineNodes.filter((n) => n.kind === 'link');
  assert.equal(links.length, 1);
  assert.equal(links[0]?.kind === 'link' && links[0].url, 'https://example.com/');

  const katexHtml = renderLatexMathToHtml('\\frac{B}{S} + \\sum_{i=1}^N x_i', true);
  assert.match(katexHtml, /class="katex/);

  const untrustedMath = renderLatexMathToHtml('\\href{javascript:alert(1)}{xss}', false);
  assert.doesNotMatch(untrustedMath, /javascript:/i);

  assert.equal(latexMathToPlainText('\\frac{B}{S} \\leq 100'), '(B)/(S) <= 100');
});

test('LaTeX printable HTML, serif PDF fallback, and DOCX export all succeed cleanly', async () => {
  const printHtml = buildPrintableLatexHtml(SAMPLE_LATEX, 'Fallback', 'a4');
  assert.match(printHtml, /@page\s*\{\s*size:\s*A4;/);
  assert.match(printHtml, /Local Inference Benchmarks/);
  assert.match(printHtml, /class="katex/);
  assert.doesNotMatch(printHtml, /javascript:/i);

  const autoHtml = buildPrintableHtmlDocument({
    title: 'Auto LaTeX',
    content: SAMPLE_LATEX,
    pageSize: 'letter',
  });
  assert.match(autoHtml, /tex-titleblock/);

  const pdfBytes = await generatePdfBytes({
    title: 'Local Inference Benchmarks',
    content: SAMPLE_LATEX,
    format: 'latex',
    pageSize: 'letter',
  });
  assert.ok(pdfBytes.byteLength > 1500);
  assert.match(new TextDecoder().decode(pdfBytes.slice(0, 8)), /^%PDF-1\./);

  const docxBytes = await generateDocxBytes({
    title: 'Local Inference Benchmarks',
    content: SAMPLE_LATEX,
    format: 'latex',
    pageSize: 'a4',
  });
  assert.equal(docxBytes[0], 0x50);
  assert.equal(docxBytes[1], 0x4b);
  const zip = await JSZip.loadAsync(docxBytes);
  const docXml = await zip.file('word/document.xml')?.async('string');
  assert.ok(docXml);
  assert.match(docXml, /Local Inference Benchmarks/);
  assert.match(docXml, /<w:tbl>/);
});

test('compileLatexLocal validates empty and oversized sources safely', async () => {
  const emptyRes = await compileLatexLocal('   ');
  assert.equal(emptyRes.ok, false);
  assert.match(emptyRes.error || '', /required/i);

  const hugeRes = await compileLatexLocal('a'.repeat(MAX_LATEX_SOURCE_BYTES + 16));
  assert.equal(hugeRes.ok, false);
  assert.match(hugeRes.error || '', /size limit/i);

  const normalRes = await compileLatexLocal(SAMPLE_LATEX);
  assert.equal(typeof normalRes.ok, 'boolean');
  assert.equal(typeof normalRes.available, 'boolean');
  if (normalRes.ok) {
    assert.ok(normalRes.pdfBase64 && normalRes.pdfBase64.length > 50);
  }
});

test('validateLatexSyntax reports clean valid docs and catches mismatched or unclosed constructs', () => {
  assert.deepEqual(validateLatexSyntax(SAMPLE_LATEX), []);

  const broken = `\\documentclass{article}
\\begin{document}
\\section{Broken
\\begin{itemize}
\\item One
\\end{enumerate}
\\end{document}`;
  const issues = validateLatexSyntax(broken);
  assert.ok(issues.length >= 2);
  assert.ok(issues.some((i) => /mismatched environment/i.test(i.message)));
  assert.ok(issues.some((i) => /unclosed curly brace/i.test(i.message)));
});

