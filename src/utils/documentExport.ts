import DOMPurify from 'dompurify';
import { tryParseMarkdownTable, type TableAlignment } from './markdownTables';
import {
  buildPrintableLatexHtml,
  isLatexDocumentContent,
  latexInlineToPlainText,
  latexMathToPlainText,
  parseLatexDocument,
} from './latexDocument';
import { foundryAuthHeaders } from './foundryAuth';

export type DocumentPageSize = 'letter' | 'a4';

export interface DocumentExportInput {
  title: string;
  content: string;
  format?: 'markdown' | 'html' | 'latex' | 'text';
  pageSize?: DocumentPageSize;
  subtitle?: string;
}

export interface InlineRun {
  text: string;
  bold?: boolean;
  italic?: boolean;
  code?: boolean;
}

export type DocumentBlock =
  | { kind: 'heading'; level: 1 | 2 | 3; text: string }
  | { kind: 'paragraph'; text: string }
  | { kind: 'list'; ordered: boolean; items: string[] }
  | { kind: 'blockquote'; text: string }
  | { kind: 'code'; language: string; code: string }
  | { kind: 'table'; headers: string[]; alignments: TableAlignment[]; rows: string[][] }
  | { kind: 'hr' };

export function slugifyDocumentFilename(title: string, ext: string): string {
  const base = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  const cleanExt = ext.replace(/^\.+/, '').toLowerCase() || 'txt';
  return `${base || 'document'}.${cleanExt}`;
}

export function isHtmlDocumentContent(content: string): boolean {
  const trimmed = content.trim();
  return /^(?:<!doctype\s+html|<html\b|<head\b|<body\b|<style\b|<div\b|<section\b|<article\b|<header\b|<main\b|<table\b)/i.test(
    trimmed
  );
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&mdash;/gi, '—')
    .replace(/&ndash;/gi, '–')
    .replace(/&#(\d+);/g, (_m, n) => {
      const code = Number(n);
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : '';
    });
}

/**
 * Normalizes Unicode punctuation to WinAnsi-safe glyphs so built-in PDF Helvetica/Courier
 * fonts always render cleanly without missing-glyph tofu boxes.
 */
export function sanitizePdfText(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(/[\u2018\u2019\u201A]/g, "'")
    .replace(/[\u201C\u201D\u201E]/g, '"')
    .replace(/\u2014/g, ' -- ')
    .replace(/\u2013/g, '-')
    .replace(/\u2026/g, '...')
    .replace(/\u2022/g, '*')
    .replace(/\u00B7/g, ' - ')
    .replace(/\u2192/g, '->')
    .replace(/\u2190/g, '<-')
    .replace(/\u2194/g, '<->')
    .replace(/\u00D7/g, 'x')
    .replace(/\u2264/g, '<=')
    .replace(/\u2265/g, '>=')
    .replace(/\u2260/g, '!=')
    .replace(/\u00A0/g, ' ')
    .replace(/[^\x09\x0A\x20-\xFF]/g, '');
}

export function parseInlineRuns(text: string): InlineRun[] {
  const runs: InlineRun[] = [];
  const regex = /(`[^`]+`|\*\*[^*]+\*\*|\*[^*]+\*|\[([^\]]+)\]\((https?:\/\/[^\s)]+)\))/g;
  let last = 0;
  let match: RegExpExecArray | null;

  while ((match = regex.exec(text)) !== null) {
    if (match.index > last) {
      runs.push({ text: text.slice(last, match.index) });
    }
    const token = match[0];
    if (token.startsWith('`') && token.endsWith('`')) {
      runs.push({ text: token.slice(1, -1), code: true });
    } else if (token.startsWith('**') && token.endsWith('**')) {
      runs.push({ text: token.slice(2, -2), bold: true });
    } else if (token.startsWith('*') && token.endsWith('*')) {
      runs.push({ text: token.slice(1, -1), italic: true });
    } else if (match[2] && match[3]) {
      runs.push({ text: `${match[2]} (${match[3]})` });
    } else {
      runs.push({ text: token });
    }
    last = match.index + token.length;
  }

  if (last < text.length) {
    runs.push({ text: text.slice(last) });
  }
  return runs.length > 0 ? runs : [{ text }];
}

export function stripInlineMarkdown(text: string): string {
  return parseInlineRuns(text)
    .map((r) => r.text)
    .join('');
}

export function parseMarkdownToBlocks(markdown: string): DocumentBlock[] {
  const blocks: DocumentBlock[] = [];
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
  let i = 0;

  while (i < lines.length) {
    const rawLine = lines[i];
    const trimmed = rawLine.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    // Fenced code block
    const fenceMatch = trimmed.match(/^```([a-zA-Z0-9_+-]*)/);
    if (fenceMatch) {
      const language = fenceMatch[1] || '';
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length && lines[i].trim().startsWith('```')) {
        i += 1;
      }
      blocks.push({ kind: 'code', language, code: codeLines.join('\n') });
      continue;
    }

    // Horizontal rule
    if (/^(?:-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      blocks.push({ kind: 'hr' });
      i += 1;
      continue;
    }

    // Headings
    const headingMatch = trimmed.match(/^(#{1,6})\s+(.+)$/);
    if (headingMatch) {
      const level = Math.min(3, headingMatch[1].length) as 1 | 2 | 3;
      blocks.push({ kind: 'heading', level, text: headingMatch[2].trim() });
      i += 1;
      continue;
    }

    // Table
    const table = tryParseMarkdownTable(lines, i);
    if (table) {
      blocks.push({
        kind: 'table',
        headers: table.headers,
        alignments: table.alignments,
        rows: table.rows,
      });
      i = table.endIndex;
      continue;
    }

    // Blockquote
    if (trimmed.startsWith('>')) {
      const quoteLines: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ''));
        i += 1;
      }
      blocks.push({ kind: 'blockquote', text: quoteLines.join('\n').trim() });
      continue;
    }

    // Unordered list
    if (/^[-*+]\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^[-*+]\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^[-*+]\s+/, ''));
        i += 1;
      }
      blocks.push({ kind: 'list', ordered: false, items });
      continue;
    }

    // Ordered list
    if (/^\d+[.)]\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^\d+[.)]\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^\d+[.)]\s+/, ''));
        i += 1;
      }
      blocks.push({ kind: 'list', ordered: true, items });
      continue;
    }

    // Paragraph (join consecutive plain text lines)
    const paraLines: string[] = [trimmed];
    i += 1;
    while (i < lines.length) {
      const next = lines[i].trim();
      if (
        !next ||
        next.startsWith('```') ||
        /^#{1,6}\s+/.test(next) ||
        next.startsWith('>') ||
        /^[-*+]\s+/.test(next) ||
        /^\d+[.)]\s+/.test(next) ||
        /^(?:-{3,}|\*{3,}|_{3,})$/.test(next) ||
        Boolean(tryParseMarkdownTable(lines, i))
      ) {
        break;
      }
      paraLines.push(next);
      i += 1;
    }
    blocks.push({ kind: 'paragraph', text: paraLines.join(' ') });
  }

  return blocks;
}

function stripTagsToText(htmlFragment: string): string {
  return decodeHtmlEntities(
    htmlFragment
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<[^>]+>/g, ' ')
      .replace(/[ \t]+/g, ' ')
      .replace(/\n\s+/g, '\n')
      .trim()
  );
}

/**
 * Extracts structured document blocks from standalone HTML so HTML documents
 * can be exported cleanly to real selectable-text PDFs and Word .docx files.
 */
export function extractBlocksFromHtml(html: string): DocumentBlock[] {
  const cleaned = html
    .replace(/<script\b[\s\S]*?<\/script>/gi, '')
    .replace(/<style\b[\s\S]*?<\/style>/gi, '')
    .replace(/<head\b[\s\S]*?<\/head>/gi, '');

  const blocks: DocumentBlock[] = [];
  const tokenRegex =
    /<(h[1-4]|p|blockquote|pre|ul|ol|table|hr)\b[^>]*>([\s\S]*?)<\/\1>|<hr\b[^>]*\/?>/gi;
  let match: RegExpExecArray | null;

  while ((match = tokenRegex.exec(cleaned)) !== null) {
    const tag = (match[1] || 'hr').toLowerCase();
    const inner = match[2] || '';

    if (tag === 'hr') {
      blocks.push({ kind: 'hr' });
      continue;
    }
    if (tag === 'h1' || tag === 'h2' || tag === 'h3' || tag === 'h4') {
      const text = stripTagsToText(inner);
      if (text) {
        const level = Math.min(3, Number(tag.slice(1))) as 1 | 2 | 3;
        blocks.push({ kind: 'heading', level, text });
      }
      continue;
    }
    if (tag === 'p') {
      const text = stripTagsToText(inner);
      if (text) blocks.push({ kind: 'paragraph', text });
      continue;
    }
    if (tag === 'blockquote') {
      const text = stripTagsToText(inner);
      if (text) blocks.push({ kind: 'blockquote', text });
      continue;
    }
    if (tag === 'pre') {
      const code = decodeHtmlEntities(inner.replace(/<[^>]+>/g, '')).trim();
      if (code) blocks.push({ kind: 'code', language: '', code });
      continue;
    }
    if (tag === 'ul' || tag === 'ol') {
      const items: string[] = [];
      const liRegex = /<li\b[^>]*>([\s\S]*?)<\/li>/gi;
      let li: RegExpExecArray | null;
      while ((li = liRegex.exec(inner)) !== null) {
        const txt = stripTagsToText(li[1]);
        if (txt) items.push(txt);
      }
      if (items.length > 0) {
        blocks.push({ kind: 'list', ordered: tag === 'ol', items });
      }
      continue;
    }
    if (tag === 'table') {
      const rows: string[][] = [];
      const trRegex = /<tr\b[^>]*>([\s\S]*?)<\/tr>/gi;
      let tr: RegExpExecArray | null;
      while ((tr = trRegex.exec(inner)) !== null) {
        const cells: string[] = [];
        const cellRegex = /<(?:th|td)\b[^>]*>([\s\S]*?)<\/(?:th|td)>/gi;
        let cell: RegExpExecArray | null;
        while ((cell = cellRegex.exec(tr[1])) !== null) {
          cells.push(stripTagsToText(cell[1]));
        }
        if (cells.length > 0) rows.push(cells);
      }
      if (rows.length > 0) {
        const headers = rows[0];
        const bodyRows = rows.slice(1);
        blocks.push({
          kind: 'table',
          headers,
          alignments: headers.map(() => 'left'),
          rows: bodyRows,
        });
      }
    }
  }

  if (blocks.length === 0) {
    const fallback = stripTagsToText(cleaned);
    if (fallback) {
      for (const para of fallback.split(/\n{2,}/)) {
        const p = para.trim();
        if (p) blocks.push({ kind: 'paragraph', text: p });
      }
    }
  }

  return blocks;
}

export function detectDocumentFormat(
  content: string,
  explicit?: DocumentExportInput['format']
): 'markdown' | 'html' | 'latex' | 'text' {
  if (explicit) return explicit;
  if (isLatexDocumentContent(content)) return 'latex';
  if (isHtmlDocumentContent(content)) return 'html';
  return 'markdown';
}

export function extractBlocksFromLatex(source: string): DocumentBlock[] {
  const parsed = parseLatexDocument(source);
  const blocks: DocumentBlock[] = [];

  if (parsed.title) {
    blocks.push({ kind: 'heading', level: 1, text: parsed.title });
  }
  const metaParts = [parsed.author, parsed.date].filter(Boolean);
  if (metaParts.length > 0) {
    blocks.push({ kind: 'paragraph', text: metaParts.join(' — ') });
  }

  for (const b of parsed.blocks) {
    switch (b.kind) {
      case 'section': {
        const headingText = [b.number, latexInlineToPlainText(b.title)].filter(Boolean).join(' ');
        blocks.push({
          kind: 'heading',
          level: b.level === 1 ? 2 : 3,
          text: headingText,
        });
        break;
      }
      case 'abstract':
        blocks.push({
          kind: 'blockquote',
          text: `Abstract: ${latexInlineToPlainText(b.text)}`,
        });
        break;
      case 'paragraph':
        blocks.push({ kind: 'paragraph', text: latexInlineToPlainText(b.text) });
        break;
      case 'math': {
        const eq = latexMathToPlainText(b.tex);
        const suffix = b.number !== undefined ? `   (${b.number})` : '';
        blocks.push({ kind: 'code', language: 'tex', code: `${eq}${suffix}` });
        break;
      }
      case 'list':
        blocks.push({
          kind: 'list',
          ordered: b.ordered,
          items: b.items.map((it) =>
            it.label
              ? `**${latexInlineToPlainText(it.label)}** ${latexInlineToPlainText(it.text)}`
              : latexInlineToPlainText(it.text)
          ),
        });
        break;
      case 'quote':
        blocks.push({ kind: 'blockquote', text: latexInlineToPlainText(b.text) });
        break;
      case 'code':
        blocks.push({ kind: 'code', language: b.language, code: b.code });
        break;
      case 'table':
        blocks.push({
          kind: 'table',
          headers: b.headers.map((h) => latexInlineToPlainText(h)),
          alignments: b.alignments,
          rows: b.rows.map((r) => r.map((c) => latexInlineToPlainText(c))),
        });
        break;
      case 'callout': {
        const head = b.title ? `${b.label} (${latexInlineToPlainText(b.title)}).` : `${b.label}.`;
        blocks.push({
          kind: 'blockquote',
          text: `${head} ${latexInlineToPlainText(b.body)}`,
        });
        break;
      }
      case 'hr':
      case 'pagebreak':
        blocks.push({ kind: 'hr' });
        break;
      case 'toc':
        break;
    }
  }
  return blocks;
}

export function extractDocumentBlocks(input: DocumentExportInput): DocumentBlock[] {
  const format = detectDocumentFormat(input.content, input.format);
  if (format === 'latex') {
    return extractBlocksFromLatex(input.content);
  }
  if (format === 'html') {
    return extractBlocksFromHtml(input.content);
  }
  return parseMarkdownToBlocks(input.content);
}

function renderInlineHtml(text: string): string {
  const regex = /(`[^`]+`|\*\*[^*]+\*\*|\*[^*]+\*|\[([^\]]+)\]\((https?:\/\/[^\s)]+)\))/g;
  let out = '';
  let last = 0;
  let match: RegExpExecArray | null;

  while ((match = regex.exec(text)) !== null) {
    if (match.index > last) {
      out += escapeHtml(text.slice(last, match.index));
    }
    const token = match[0];
    if (token.startsWith('`') && token.endsWith('`')) {
      out += `<code>${escapeHtml(token.slice(1, -1))}</code>`;
    } else if (token.startsWith('**') && token.endsWith('**')) {
      out += `<strong>${escapeHtml(token.slice(2, -2))}</strong>`;
    } else if (token.startsWith('*') && token.endsWith('*')) {
      out += `<em>${escapeHtml(token.slice(1, -1))}</em>`;
    } else if (match[2] && match[3]) {
      out += `<a href="${escapeHtml(match[3])}" rel="noopener noreferrer">${escapeHtml(match[2])}</a>`;
    } else {
      out += escapeHtml(token);
    }
    last = match.index + token.length;
  }
  if (last < text.length) {
    out += escapeHtml(text.slice(last));
  }
  return out;
}

function collectActiveKatexCss(): string {
  if (typeof document === 'undefined') return '';
  const rules: string[] = [];
  for (const sheet of Array.from(document.styleSheets)) {
    try {
      const cssRules = sheet.cssRules;
      if (!cssRules) continue;
      for (const rule of Array.from(cssRules)) {
        const text = rule.cssText;
        if (text.includes('katex') || text.includes('KaTeX')) {
          rules.push(text);
        }
      }
    } catch {
      // Ignore cross-origin stylesheets
    }
  }
  return rules.join('\n');
}

const PRINT_CSP_META =
  '<meta http-equiv="Content-Security-Policy" content="script-src \'none\'; object-src \'none\'; base-uri \'none\';">';

/**
 * Strips scripts, active embeds, inline event handlers, and javascript:/vbscript: URLs
 * from arbitrary HTML documents before printing inside a same-origin hidden iframe,
 * while preserving CSS stylesheets, typography, tables, and layout markup.
 */
export function sanitizeHtmlForPrint(rawHtml: string): string {
  let cleaned = rawHtml
    .replace(/<(script|iframe|object|embed|base|applet)\b[\s\S]*?<\/\1>/gi, '')
    .replace(/<(script|iframe|object|embed|base|applet)\b[^>]*\/?>/gi, '')
    .replace(/<meta\b[^>]*http-equiv\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)[^>]*\/?>/gi, '')
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(
      /\s(href|src|xlink:href|action|formaction)\s*=\s*(?:"\s*(?:javascript|vbscript|data\s*:\s*text\/html)[^"]*"|'\s*(?:javascript|vbscript|data\s*:\s*text\/html)[^']*')/gi,
      ''
    );

  if (typeof window !== 'undefined' && typeof DOMPurify?.sanitize === 'function') {
    const isFullDoc = /<html[\s>]|<head[\s>]|<!doctype/i.test(cleaned);
    cleaned = String(
      DOMPurify.sanitize(cleaned, {
        WHOLE_DOCUMENT: isFullDoc,
        ADD_TAGS: ['style', 'link'],
        FORBID_TAGS: ['script', 'iframe', 'object', 'embed', 'base', 'applet'],
      })
    );
  }
  return cleaned;
}

export function injectPrintCspMeta(html: string): string {
  if (/<head[^>]*>/i.test(html)) {
    return html.replace(/<head([^>]*)>/i, `<head$1>\n${PRINT_CSP_META}`);
  }
  return `<!doctype html><html><head>${PRINT_CSP_META}</head><body>${html}</body></html>`;
}

/**
 * Generates a self-contained, print-ready HTML document with @page rules and clean editorial CSS.
 */
export function buildPrintableHtmlDocument(input: DocumentExportInput): string {
  const pageSize = input.pageSize === 'a4' ? 'A4' : 'letter';
  const format = detectDocumentFormat(input.content, input.format);

  if (format === 'latex') {
    return buildPrintableLatexHtml(
      input.content,
      input.title || 'LaTeX Document',
      input.pageSize === 'a4' ? 'a4' : 'letter',
      collectActiveKatexCss()
    );
  }

  if (format === 'html') {
    const safeHtml = sanitizeHtmlForPrint(input.content);
    const printCss = `<style data-foundry-print="1">@page{size:${pageSize};margin:0.65in;}@media print{body{-webkit-print-color-adjust:exact;print-color-adjust:exact;}}</style>`;
    if (/<\/head>/i.test(safeHtml)) {
      return injectPrintCspMeta(safeHtml.replace(/<\/head>/i, `${printCss}</head>`));
    }
    return `<!doctype html>
<html lang="en">
<head>
${PRINT_CSP_META}
<meta charset="utf-8" />
<title>${escapeHtml(input.title || 'Document')}</title>
${printCss}
</head>
<body>${safeHtml}</body>
</html>`;
  }

  const blocks = parseMarkdownToBlocks(input.content);
  const firstIsH1 = blocks[0]?.kind === 'heading' && blocks[0].level === 1;

  const bodyHtml = blocks
    .map((block) => {
      switch (block.kind) {
        case 'heading':
          return `<h${block.level}>${renderInlineHtml(block.text)}</h${block.level}>`;
        case 'paragraph':
          return `<p>${renderInlineHtml(block.text)}</p>`;
        case 'blockquote':
          return `<blockquote>${block.text
            .split('\n')
            .map((line) => `<p>${renderInlineHtml(line)}</p>`)
            .join('')}</blockquote>`;
        case 'code':
          return `<pre><code>${escapeHtml(block.code)}</code></pre>`;
        case 'list': {
          const tag = block.ordered ? 'ol' : 'ul';
          const items = block.items.map((item) => `<li>${renderInlineHtml(item)}</li>`).join('');
          return `<${tag}>${items}</${tag}>`;
        }
        case 'table': {
          const th = block.headers
            .map((h, idx) => `<th style="text-align:${block.alignments[idx] || 'left'}">${renderInlineHtml(h)}</th>`)
            .join('');
          const trs = block.rows
            .map(
              (row) =>
                `<tr>${row
                  .map((cell, idx) => `<td style="text-align:${block.alignments[idx] || 'left'}">${renderInlineHtml(cell)}</td>`)
                  .join('')}</tr>`
            )
            .join('');
          return `<table><thead><tr>${th}</tr></thead><tbody>${trs}</tbody></table>`;
        }
        case 'hr':
          return '<hr />';
      }
    })
    .join('\n');

  const headerHtml =
    !firstIsH1 && input.title.trim()
      ? `<header class="doc-header"><h1>${escapeHtml(input.title.trim())}</h1>${
          input.subtitle ? `<p class="doc-subtitle">${escapeHtml(input.subtitle)}</p>` : ''
        }</header>`
      : '';

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>${escapeHtml(input.title || 'Document')}</title>
<style>
  @page { size: ${pageSize}; margin: 0.75in; }
  * { box-sizing: border-box; }
  body {
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
    color: #0f172a;
    background: #ffffff;
    font-size: 11pt;
    line-height: 1.6;
    margin: 0;
    padding: 0;
    -webkit-print-color-adjust: exact;
    print-color-adjust: exact;
  }
  .page { max-width: 720px; margin: 0 auto; padding: 28px 32px; }
  @media print { .page { max-width: none; padding: 0; } }
  .doc-header { border-bottom: 2px solid #e2e8f0; margin-bottom: 18px; padding-bottom: 10px; }
  .doc-subtitle { color: #64748b; font-size: 9.5pt; margin: 4px 0 0; }
  h1 { font-size: 20pt; line-height: 1.25; margin: 0 0 12px; color: #0f172a; page-break-after: avoid; }
  h2 { font-size: 14pt; line-height: 1.3; margin: 20px 0 8px; padding-bottom: 4px; border-bottom: 1px solid #e2e8f0; color: #0f172a; page-break-after: avoid; }
  h3 { font-size: 11.5pt; line-height: 1.35; margin: 16px 0 6px; color: #1e293b; page-break-after: avoid; }
  p { margin: 0 0 10px; }
  ul, ol { margin: 0 0 12px; padding-left: 22px; }
  li { margin: 3px 0; }
  blockquote {
    margin: 12px 0;
    padding: 8px 14px;
    border-left: 3px solid #2563eb;
    background: #f8fafc;
    color: #334155;
    border-radius: 0 4px 4px 0;
    page-break-inside: avoid;
  }
  blockquote p:last-child { margin-bottom: 0; }
  code {
    font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    font-size: 9.5pt;
    background: #f1f5f9;
    padding: 1px 4px;
    border-radius: 3px;
  }
  pre {
    background: #f8fafc;
    border: 1px solid #e2e8f0;
    border-radius: 6px;
    padding: 10px 12px;
    overflow-x: auto;
    margin: 12px 0;
    page-break-inside: avoid;
  }
  pre code { background: transparent; padding: 0; font-size: 9pt; line-height: 1.5; }
  table {
    width: 100%;
    border-collapse: collapse;
    margin: 14px 0;
    font-size: 9.8pt;
    page-break-inside: avoid;
  }
  th, td {
    border: 1px solid #cbd5e1;
    padding: 6px 9px;
    vertical-align: top;
  }
  th {
    background: #f1f5f9;
    font-weight: 600;
    color: #0f172a;
  }
  hr { border: 0; border-top: 1px solid #cbd5e1; margin: 16px 0; }
  a { color: #2563eb; text-decoration: none; }
</style>
</head>
<body>
  <main class="page">
    ${headerHtml}
    ${bodyHtml}
  </main>
</body>
</html>`;
}

/**
 * Generates a real, multi-page, selectable-text PDF binary (Uint8Array) using jsPDF.
 */
export async function generatePdfBytes(input: DocumentExportInput): Promise<Uint8Array> {
  const format = detectDocumentFormat(input.content, input.format);
  if (format === 'latex') {
    return generateLatexFallbackPdfBytes(input);
  }

  const { jsPDF } = await import('jspdf');
  const pageSize = input.pageSize === 'a4' ? 'a4' : 'letter';
  const doc = new jsPDF({
    unit: 'pt',
    format: pageSize,
    orientation: 'portrait',
  });

  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const marginX = 54;
  const marginTop = 56;
  const marginBottom = 56;
  const contentWidth = pageWidth - marginX * 2;
  let y = marginTop;

  const ensureSpace = (neededHeight: number) => {
    if (y + neededHeight > pageHeight - marginBottom) {
      doc.addPage();
      y = marginTop;
    }
  };

  const blocks = extractDocumentBlocks(input);
  const firstIsH1 = blocks[0]?.kind === 'heading' && blocks[0].level === 1;

  if (!firstIsH1 && input.title.trim()) {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(19);
    doc.setTextColor(15, 23, 42);
    const titleLines = doc.splitTextToSize(sanitizePdfText(input.title.trim()), contentWidth);
    doc.text(titleLines, marginX, y);
    y += titleLines.length * 23 + 4;
    if (input.subtitle) {
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(9.5);
      doc.setTextColor(100, 116, 139);
      doc.text(sanitizePdfText(input.subtitle), marginX, y);
      y += 14;
    }
    doc.setDrawColor(226, 232, 240);
    doc.setLineWidth(1.2);
    doc.line(marginX, y, pageWidth - marginX, y);
    y += 16;
  }

  for (const block of blocks) {
    if (block.kind === 'hr') {
      ensureSpace(16);
      doc.setDrawColor(203, 213, 225);
      doc.setLineWidth(0.75);
      doc.line(marginX, y + 4, pageWidth - marginX, y + 4);
      y += 16;
      continue;
    }

    if (block.kind === 'heading') {
      const size = block.level === 1 ? 18 : block.level === 2 ? 13.5 : 11.5;
      const lineH = Math.round(size * 1.32);
      const topGap = block.level === 1 ? 8 : 12;
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(size);
      const lines = doc.splitTextToSize(
        sanitizePdfText(stripInlineMarkdown(block.text)),
        contentWidth
      );
      ensureSpace(topGap + lines.length * lineH + 24);
      if (y > marginTop) y += topGap;
      doc.setTextColor(15, 23, 42);
      doc.text(lines, marginX, y);
      y += lines.length * lineH;
      if (block.level <= 2) {
        doc.setDrawColor(226, 232, 240);
        doc.setLineWidth(block.level === 1 ? 1.1 : 0.6);
        doc.line(marginX, y + 2, pageWidth - marginX, y + 2);
        y += 10;
      } else {
        y += 5;
      }
      continue;
    }

    if (block.kind === 'paragraph') {
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(10.5);
      doc.setTextColor(30, 41, 59);
      const lines = doc.splitTextToSize(
        sanitizePdfText(stripInlineMarkdown(block.text)),
        contentWidth
      );
      for (const line of lines) {
        ensureSpace(16);
        doc.text(line, marginX, y);
        y += 15.5;
      }
      y += 6;
      continue;
    }

    if (block.kind === 'list') {
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(10.5);
      doc.setTextColor(30, 41, 59);
      const indent = 16;
      block.items.forEach((item, idx) => {
        const marker = block.ordered ? `${idx + 1}.` : '-';
        const lines = doc.splitTextToSize(
          sanitizePdfText(stripInlineMarkdown(item)),
          contentWidth - indent
        );
        lines.forEach((line: string, lineIdx: number) => {
          ensureSpace(16);
          if (lineIdx === 0) {
            doc.setFont('helvetica', 'bold');
            doc.text(marker, marginX + 2, y);
            doc.setFont('helvetica', 'normal');
          }
          doc.text(line, marginX + indent, y);
          y += 15;
        });
        y += 2;
      });
      y += 5;
      continue;
    }

    if (block.kind === 'blockquote') {
      doc.setFont('helvetica', 'italic');
      doc.setFontSize(10);
      const lines = doc.splitTextToSize(
        sanitizePdfText(stripInlineMarkdown(block.text)),
        contentWidth - 22
      );
      const boxHeight = lines.length * 14.5 + 14;
      ensureSpace(boxHeight + 8);
      doc.setFillColor(248, 250, 252);
      doc.rect(marginX, y - 10, contentWidth, boxHeight, 'F');
      doc.setFillColor(37, 99, 235);
      doc.rect(marginX, y - 10, 3, boxHeight, 'F');
      doc.setTextColor(51, 65, 85);
      let qy = y + 2;
      for (const line of lines) {
        doc.text(line, marginX + 14, qy);
        qy += 14.5;
      }
      y += boxHeight + 4;
      continue;
    }

    if (block.kind === 'code') {
      doc.setFont('courier', 'normal');
      doc.setFontSize(8.8);
      const wrapped: string[] = [];
      for (const rawLine of block.code.split('\n')) {
        const safeLine = sanitizePdfText(rawLine || ' ');
        const parts = doc.splitTextToSize(safeLine, contentWidth - 18);
        wrapped.push(...(parts.length > 0 ? parts : [' ']));
      }
      const lineH = 12.5;
      let idx = 0;
      while (idx < wrapped.length) {
        const available = pageHeight - marginBottom - y - 14;
        const maxLinesHere = Math.max(1, Math.floor(available / lineH));
        if (available < lineH + 14) {
          doc.addPage();
          y = marginTop;
          continue;
        }
        const slice = wrapped.slice(idx, idx + maxLinesHere);
        const boxH = slice.length * lineH + 12;
        doc.setFillColor(248, 250, 252);
        doc.setDrawColor(226, 232, 240);
        doc.setLineWidth(0.6);
        doc.rect(marginX, y - 9, contentWidth, boxH, 'FD');
        doc.setTextColor(30, 41, 59);
        let cy = y + 2;
        for (const line of slice) {
          doc.text(line, marginX + 9, cy);
          cy += lineH;
        }
        y += boxH + 6;
        idx += slice.length;
        if (idx < wrapped.length) {
          doc.addPage();
          y = marginTop;
        }
      }
      continue;
    }

    if (block.kind === 'table' && block.headers.length > 0) {
      const colCount = block.headers.length;
      const colWidth = contentWidth / colCount;
      const cellPadX = 6;
      const cellPadY = 5;
      const lineH = 12.5;

      const renderRow = (cells: string[], isHeader: boolean) => {
        doc.setFont('helvetica', isHeader ? 'bold' : 'normal');
        doc.setFontSize(9.2);
        const wrappedCells = Array.from({ length: colCount }, (_, cIdx) => {
          const text = sanitizePdfText(stripInlineMarkdown(cells[cIdx] || ''));
          const lines = doc.splitTextToSize(text || ' ', Math.max(24, colWidth - cellPadX * 2));
          return lines.length > 0 ? lines : [' '];
        });
        const maxLines = Math.max(...wrappedCells.map((l) => l.length));
        const rowH = maxLines * lineH + cellPadY * 2;
        if (y + rowH > pageHeight - marginBottom) {
          doc.addPage();
          y = marginTop;
          if (!isHeader) {
            renderRow(block.headers, true);
          }
        }
        if (isHeader) {
          doc.setFillColor(241, 245, 249);
          doc.rect(marginX, y, contentWidth, rowH, 'F');
        }
        doc.setDrawColor(203, 213, 225);
        doc.setLineWidth(0.5);
        doc.setTextColor(isHeader ? 15 : 30, isHeader ? 23 : 41, isHeader ? 42 : 59);
        for (let c = 0; c < colCount; c += 1) {
          const x = marginX + c * colWidth;
          doc.rect(x, y, colWidth, rowH, 'S');
          wrappedCells[c].forEach((line: string, lIdx: number) => {
            doc.text(line, x + cellPadX, y + cellPadY + 9 + lIdx * lineH);
          });
        }
        y += rowH;
      };

      ensureSpace(44);
      renderRow(block.headers, true);
      for (const row of block.rows) {
        renderRow(row, false);
      }
      y += 12;
    }
  }

  // Running footer with document title & page numbering
  const totalPages = doc.getNumberOfPages();
  const safeFooterTitle = sanitizePdfText(input.title || 'Document').slice(0, 72);
  for (let p = 1; p <= totalPages; p += 1) {
    doc.setPage(p);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.5);
    doc.setTextColor(148, 163, 184);
    doc.text(safeFooterTitle, marginX, pageHeight - 28);
    doc.text(`Page ${p} of ${totalPages}`, pageWidth - marginX, pageHeight - 28, {
      align: 'right',
    });
  }

  return new Uint8Array(doc.output('arraybuffer'));
}

/**
 * Generates an academic serif PDF fallback for LaTeX documents when no local TeX compiler is installed.
 */
async function generateLatexFallbackPdfBytes(input: DocumentExportInput): Promise<Uint8Array> {
  const { jsPDF } = await import('jspdf');
  const parsed = parseLatexDocument(input.content);
  const pageSize = input.pageSize === 'a4' ? 'a4' : 'letter';
  const doc = new jsPDF({
    unit: 'pt',
    format: pageSize,
    orientation: 'portrait',
  });

  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const marginX = 62;
  const marginTop = 64;
  const marginBottom = 60;
  const contentWidth = pageWidth - marginX * 2;
  let y = marginTop;

  const ensureSpace = (needed: number) => {
    if (y + needed > pageHeight - marginBottom) {
      doc.addPage();
      y = marginTop;
    }
  };

  const docTitle = parsed.title || input.title || 'LaTeX Document';

  if (parsed.hasMaketitle) {
    doc.setFont('times', 'bold');
    doc.setFontSize(19);
    doc.setTextColor(15, 23, 42);
    const tLines = doc.splitTextToSize(sanitizePdfText(docTitle), contentWidth - 20);
    for (const line of tLines) {
      doc.text(line, pageWidth / 2, y, { align: 'center' });
      y += 23;
    }
    if (parsed.author) {
      y += 4;
      doc.setFont('times', 'normal');
      doc.setFontSize(11.5);
      doc.setTextColor(31, 41, 55);
      doc.text(sanitizePdfText(parsed.author), pageWidth / 2, y, { align: 'center' });
      y += 16;
    }
    if (parsed.date) {
      doc.setFont('times', 'normal');
      doc.setFontSize(10);
      doc.setTextColor(75, 85, 99);
      doc.text(sanitizePdfText(parsed.date), pageWidth / 2, y, { align: 'center' });
      y += 14;
    }
    y += 4;
    doc.setDrawColor(203, 213, 225);
    doc.setLineWidth(0.75);
    doc.line(marginX + 32, y, pageWidth - marginX - 32, y);
    y += 20;
  }

  for (const block of parsed.blocks) {
    if (block.kind === 'pagebreak') {
      doc.addPage();
      y = marginTop;
      continue;
    }
    if (block.kind === 'hr') {
      ensureSpace(16);
      doc.setDrawColor(203, 213, 225);
      doc.setLineWidth(0.75);
      doc.line(marginX, y + 4, pageWidth - marginX, y + 4);
      y += 16;
      continue;
    }
    if (block.kind === 'toc') {
      continue;
    }
    if (block.kind === 'abstract') {
      doc.setFont('times', 'bold');
      doc.setFontSize(9.5);
      const bodyText = sanitizePdfText(latexInlineToPlainText(block.text));
      doc.setFont('times', 'normal');
      doc.setFontSize(9.8);
      const lines = doc.splitTextToSize(bodyText, contentWidth - 48);
      const boxH = lines.length * 13.5 + 28;
      ensureSpace(boxH + 10);
      doc.setFillColor(248, 250, 252);
      doc.rect(marginX + 16, y - 8, contentWidth - 32, boxH, 'F');
      doc.setFont('times', 'bold');
      doc.setFontSize(9.5);
      doc.setTextColor(51, 65, 85);
      doc.text('ABSTRACT', pageWidth / 2, y + 6, { align: 'center' });
      doc.setFont('times', 'normal');
      doc.setFontSize(9.8);
      doc.setTextColor(30, 41, 59);
      let ay = y + 21;
      for (const line of lines) {
        doc.text(line, marginX + 26, ay);
        ay += 13.5;
      }
      y += boxH + 10;
      continue;
    }
    if (block.kind === 'section') {
      const size = block.level === 1 ? 14 : block.level === 2 ? 12 : 11;
      const lineH = Math.round(size * 1.35);
      const topGap = block.level === 1 ? 14 : 10;
      const headingText = [block.number, latexInlineToPlainText(block.title)]
        .filter(Boolean)
        .join('  ');
      doc.setFont('times', 'bold');
      doc.setFontSize(size);
      const lines = doc.splitTextToSize(sanitizePdfText(headingText), contentWidth);
      ensureSpace(topGap + lines.length * lineH + 22);
      if (y > marginTop) y += topGap;
      doc.setTextColor(15, 23, 42);
      doc.text(lines, marginX, y);
      y += lines.length * lineH + 4;
      continue;
    }
    if (block.kind === 'paragraph') {
      doc.setFont('times', 'normal');
      doc.setFontSize(11);
      doc.setTextColor(17, 24, 39);
      const lines = doc.splitTextToSize(
        sanitizePdfText(latexInlineToPlainText(block.text)),
        contentWidth
      );
      for (const line of lines) {
        ensureSpace(16);
        if (block.centered) {
          doc.text(line, pageWidth / 2, y, { align: 'center' });
        } else {
          doc.text(line, marginX, y);
        }
        y += 15.5;
      }
      y += 6;
      continue;
    }
    if (block.kind === 'math') {
      doc.setFont('courier', 'normal');
      doc.setFontSize(10);
      const eqText = sanitizePdfText(latexMathToPlainText(block.tex));
      const lines = doc.splitTextToSize(eqText, contentWidth - 48);
      const boxH = lines.length * 14 + 14;
      ensureSpace(boxH + 8);
      doc.setFillColor(248, 250, 252);
      doc.rect(marginX, y - 8, contentWidth, boxH, 'F');
      doc.setTextColor(15, 23, 42);
      let ey = y + 4;
      for (const line of lines) {
        doc.text(line, pageWidth / 2, ey, { align: 'center' });
        ey += 14;
      }
      if (block.number !== undefined) {
        doc.setFont('times', 'normal');
        doc.setFontSize(10);
        doc.setTextColor(71, 85, 105);
        doc.text(`(${block.number})`, pageWidth - marginX - 6, y + boxH / 2 - 4, { align: 'right' });
      }
      y += boxH + 6;
      continue;
    }
    if (block.kind === 'list') {
      doc.setFont('times', 'normal');
      doc.setFontSize(11);
      doc.setTextColor(17, 24, 39);
      const indent = 18;
      block.items.forEach((item, idx) => {
        const marker = block.ordered ? `${idx + 1}.` : '-';
        const fullText = item.label
          ? `${latexInlineToPlainText(item.label)}: ${latexInlineToPlainText(item.text)}`
          : latexInlineToPlainText(item.text);
        const lines = doc.splitTextToSize(sanitizePdfText(fullText), contentWidth - indent);
        lines.forEach((line: string, lIdx: number) => {
          ensureSpace(16);
          if (lIdx === 0) {
            doc.setFont('times', 'bold');
            doc.text(marker, marginX + 2, y);
            doc.setFont('times', 'normal');
          }
          doc.text(line, marginX + indent, y);
          y += 15;
        });
        y += 2;
      });
      y += 5;
      continue;
    }
    if (block.kind === 'quote' || block.kind === 'callout') {
      const text =
        block.kind === 'callout'
          ? `${block.label}${block.title ? ` (${latexInlineToPlainText(block.title)})` : ''}. ${latexInlineToPlainText(
              block.body
            )}`
          : latexInlineToPlainText(block.text);
      doc.setFont('times', block.kind === 'callout' && block.isProof ? 'normal' : 'italic');
      doc.setFontSize(10.5);
      const lines = doc.splitTextToSize(sanitizePdfText(text), contentWidth - 24);
      const boxH = lines.length * 14.5 + 14;
      ensureSpace(boxH + 8);
      doc.setFillColor(248, 250, 252);
      doc.rect(marginX, y - 9, contentWidth, boxH, 'F');
      doc.setFillColor(30, 41, 59);
      doc.rect(marginX, y - 9, 2.5, boxH, 'F');
      doc.setTextColor(30, 41, 59);
      let qy = y + 3;
      for (const line of lines) {
        doc.text(line, marginX + 12, qy);
        qy += 14.5;
      }
      y += boxH + 6;
      continue;
    }
    if (block.kind === 'code') {
      doc.setFont('courier', 'normal');
      doc.setFontSize(8.8);
      const wrapped: string[] = [];
      for (const rawLine of block.code.split('\n')) {
        const parts = doc.splitTextToSize(sanitizePdfText(rawLine || ' '), contentWidth - 18);
        wrapped.push(...(parts.length > 0 ? parts : [' ']));
      }
      const lineH = 12.5;
      const boxH = wrapped.length * lineH + 12;
      ensureSpace(Math.min(boxH + 8, pageHeight - marginTop - marginBottom));
      doc.setFillColor(248, 250, 252);
      doc.setDrawColor(226, 232, 240);
      doc.rect(marginX, y - 8, contentWidth, boxH, 'FD');
      doc.setTextColor(30, 41, 59);
      let cy = y + 3;
      for (const line of wrapped) {
        if (cy > pageHeight - marginBottom) {
          doc.addPage();
          cy = marginTop;
        }
        doc.text(line, marginX + 9, cy);
        cy += lineH;
      }
      y = cy + 10;
      continue;
    }
    if (block.kind === 'table' && block.headers.length > 0) {
      if (block.caption) {
        ensureSpace(22);
        doc.setFont('times', 'italic');
        doc.setFontSize(9.8);
        doc.setTextColor(51, 65, 85);
        doc.text(sanitizePdfText(latexInlineToPlainText(block.caption)), pageWidth / 2, y, {
          align: 'center',
        });
        y += 14;
      }
      const colCount = block.headers.length;
      const colWidth = contentWidth / colCount;
      const cellPadX = 6;
      const cellPadY = 5;
      const lineH = 13;

      const renderRow = (cells: string[], isHeader: boolean, isLast: boolean) => {
        doc.setFont('times', isHeader ? 'bold' : 'normal');
        doc.setFontSize(9.8);
        const wrappedCells = Array.from({ length: colCount }, (_, cIdx) => {
          const text = sanitizePdfText(latexInlineToPlainText(cells[cIdx] || ''));
          const lines = doc.splitTextToSize(text || ' ', Math.max(24, colWidth - cellPadX * 2));
          return lines.length > 0 ? lines : [' '];
        });
        const maxLines = Math.max(...wrappedCells.map((l) => l.length));
        const rowH = maxLines * lineH + cellPadY * 2;
        if (y + rowH > pageHeight - marginBottom) {
          doc.addPage();
          y = marginTop;
          if (!isHeader) renderRow(block.headers, true, false);
        }
        if (isHeader) {
          doc.setDrawColor(15, 23, 42);
          doc.setLineWidth(1.2);
          doc.line(marginX, y, pageWidth - marginX, y);
        }
        doc.setTextColor(15, 23, 42);
        for (let c = 0; c < colCount; c += 1) {
          const x = marginX + c * colWidth;
          wrappedCells[c].forEach((line: string, lIdx: number) => {
            doc.text(line, x + cellPadX, y + cellPadY + 9 + lIdx * lineH);
          });
        }
        y += rowH;
        if (isHeader) {
          doc.setDrawColor(71, 85, 105);
          doc.setLineWidth(0.7);
          doc.line(marginX, y, pageWidth - marginX, y);
        } else if (isLast) {
          doc.setDrawColor(15, 23, 42);
          doc.setLineWidth(1.2);
          doc.line(marginX, y, pageWidth - marginX, y);
        }
      };

      ensureSpace(44);
      renderRow(block.headers, true, block.rows.length === 0);
      block.rows.forEach((row, rIdx) => {
        renderRow(row, false, rIdx === block.rows.length - 1);
      });
      y += 14;
    }
  }

  const totalPages = doc.getNumberOfPages();
  for (let p = 1; p <= totalPages; p += 1) {
    doc.setPage(p);
    doc.setFont('times', 'normal');
    doc.setFontSize(9.5);
    doc.setTextColor(100, 116, 139);
    doc.text(`${p}`, pageWidth / 2, pageHeight - 30, { align: 'center' });
  }

  return new Uint8Array(doc.output('arraybuffer'));
}

function buildWordRunsXml(text: string): string {
  return parseInlineRuns(text)
    .map((run) => {
      const rPrParts: string[] = [];
      if (run.bold) rPrParts.push('<w:b/>');
      if (run.italic) rPrParts.push('<w:i/>');
      if (run.code) {
        rPrParts.push(
          '<w:rFonts w:ascii="Consolas" w:hAnsi="Consolas"/><w:shd w:val="clear" w:color="auto" w:fill="F1F5F9"/>'
        );
      }
      const rPr = rPrParts.length > 0 ? `<w:rPr>${rPrParts.join('')}</w:rPr>` : '';
      return `<w:r>${rPr}<w:t xml:space="preserve">${escapeXml(run.text)}</w:t></w:r>`;
    })
    .join('');
}

/**
 * Generates a valid Office Open XML Microsoft Word (.docx) file using JSZip.
 */
export async function generateDocxBytes(input: DocumentExportInput): Promise<Uint8Array> {
  const blocks = extractDocumentBlocks(input);
  const firstIsH1 = blocks[0]?.kind === 'heading' && blocks[0].level === 1;
  const bodyParts: string[] = [];

  if (!firstIsH1 && input.title.trim()) {
    bodyParts.push(
      `<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t xml:space="preserve">${escapeXml(
        input.title.trim()
      )}</w:t></w:r></w:p>`
    );
    if (input.subtitle) {
      bodyParts.push(
        `<w:p><w:r><w:rPr><w:color w:val="64748B"/><w:sz w:val="19"/></w:rPr><w:t xml:space="preserve">${escapeXml(
          input.subtitle
        )}</w:t></w:r></w:p>`
      );
    }
  }

  for (const block of blocks) {
    if (block.kind === 'hr') {
      bodyParts.push(
        '<w:p><w:pPr><w:pBdr><w:bottom w:val="single" w:sz="6" w:space="4" w:color="CBD5E1"/></w:pBdr></w:pPr></w:p>'
      );
      continue;
    }

    if (block.kind === 'heading') {
      bodyParts.push(
        `<w:p><w:pPr><w:pStyle w:val="Heading${block.level}"/></w:pPr>${buildWordRunsXml(
          block.text
        )}</w:p>`
      );
      continue;
    }

    if (block.kind === 'paragraph') {
      bodyParts.push(
        `<w:p><w:pPr><w:spacing w:after="140" w:line="300" w:lineRule="auto"/></w:pPr>${buildWordRunsXml(
          block.text
        )}</w:p>`
      );
      continue;
    }

    if (block.kind === 'list') {
      block.items.forEach((item, idx) => {
        const prefix = block.ordered ? `${idx + 1}. ` : '• ';
        bodyParts.push(
          `<w:p><w:pPr><w:ind w:left="360" w:hanging="180"/><w:spacing w:after="80"/></w:pPr><w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve">${escapeXml(
            prefix
          )}</w:t></w:r>${buildWordRunsXml(item)}</w:p>`
        );
      });
      continue;
    }

    if (block.kind === 'blockquote') {
      for (const line of block.text.split('\n')) {
        bodyParts.push(
          `<w:p><w:pPr><w:ind w:left="360"/><w:pBdr><w:left w:val="single" w:sz="18" w:space="10" w:color="2563EB"/></w:pBdr><w:shd w:val="clear" w:color="auto" w:fill="F8FAFC"/><w:spacing w:after="100"/></w:pPr><w:r><w:rPr><w:i/><w:color w:val="334155"/></w:rPr><w:t xml:space="preserve">${escapeXml(
            stripInlineMarkdown(line)
          )}</w:t></w:r></w:p>`
        );
      }
      continue;
    }

    if (block.kind === 'code') {
      for (const line of block.code.split('\n')) {
        bodyParts.push(
          `<w:p><w:pPr><w:shd w:val="clear" w:color="auto" w:fill="F8FAFC"/><w:spacing w:after="40"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Consolas" w:hAnsi="Consolas"/><w:sz w:val="18"/></w:rPr><w:t xml:space="preserve">${escapeXml(
            line || ' '
          )}</w:t></w:r></w:p>`
        );
      }
      continue;
    }

    if (block.kind === 'table' && block.headers.length > 0) {
      const allRows = [block.headers, ...block.rows];
      const trXml = allRows
        .map((row, rowIdx) => {
          const isHeader = rowIdx === 0;
          const cellsXml = block.headers
            .map((_, cIdx) => {
              const cellText = row[cIdx] || '';
              const shd = isHeader
                ? '<w:shd w:val="clear" w:color="auto" w:fill="F1F5F9"/>'
                : '';
              const runXml = isHeader
                ? `<w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve">${escapeXml(
                    stripInlineMarkdown(cellText)
                  )}</w:t></w:r>`
                : buildWordRunsXml(cellText);
              return `<w:tc><w:tcPr>${shd}<w:tcMar><w:top w:w="80" w:type="dxa"/><w:bottom w:w="80" w:type="dxa"/><w:left w:w="120" w:type="dxa"/><w:right w:w="120" w:type="dxa"/></w:tcMar></w:tcPr><w:p>${runXml}</w:p></w:tc>`;
            })
            .join('');
          return `<w:tr>${cellsXml}</w:tr>`;
        })
        .join('');

      bodyParts.push(
        `<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/><w:tblBorders><w:top w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/><w:left w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/><w:bottom w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/><w:right w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/><w:insideH w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/><w:insideV w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/></w:tblBorders></w:tblPr>${trXml}</w:tbl>`
      );
    }
  }

  const isA4 = input.pageSize === 'a4';
  const pgSzXml = isA4
    ? '<w:pgSz w:w="11906" w:h="16838"/>'
    : '<w:pgSz w:w="12240" w:h="15840"/>';

  const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    ${bodyParts.join('\n    ')}
    <w:sectPr>
      ${pgSzXml}
      <w:pgMar w:top="1080" w:right="1080" w:bottom="1080" w:left="1080" w:header="720" w:footer="720" w:gutter="0"/>
    </w:sectPr>
  </w:body>
</w:document>`;

  const stylesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:docDefaults>
    <w:rPrDefault>
      <w:rPr>
        <w:rFonts w:ascii="Calibri" w:hAnsi="Calibri"/>
        <w:sz w:val="22"/>
        <w:color w:val="0F172A"/>
      </w:rPr>
    </w:rPrDefault>
  </w:docDefaults>
  <w:style w:type="paragraph" w:styleId="Heading1">
    <w:name w:val="heading 1"/>
    <w:pPr><w:spacing w:before="120" w:after="160"/><w:keepNext/></w:pPr>
    <w:rPr><w:b/><w:sz w:val="38"/><w:color w:val="0F172A"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading2">
    <w:name w:val="heading 2"/>
    <w:pPr><w:spacing w:before="240" w:after="120"/><w:keepNext/></w:pPr>
    <w:rPr><w:b/><w:sz w:val="28"/><w:color w:val="0F172A"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading3">
    <w:name w:val="heading 3"/>
    <w:pPr><w:spacing w:before="180" w:after="80"/><w:keepNext/></w:pPr>
    <w:rPr><w:b/><w:sz w:val="24"/><w:color w:val="1E293B"/></w:rPr>
  </w:style>
</w:styles>`;

  const contentTypesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  <Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
</Types>`;

  const relsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`;

  const wordRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`;

  const { default: JSZip } = await import('jszip');
  const zip = new JSZip();
  zip.file('[Content_Types].xml', contentTypesXml);
  zip.file('_rels/.rels', relsXml);
  zip.file('word/_rels/document.xml.rels', wordRelsXml);
  zip.file('word/document.xml', documentXml);
  zip.file('word/styles.xml', stylesXml);

  return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
}

export function triggerBlobDownload(bytes: Uint8Array | string, mimeType: string, filename: string): void {
  let blob: Blob;
  if (typeof bytes === 'string') {
    blob = new Blob([bytes], { type: mimeType });
  } else {
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    blob = new Blob([copy], { type: mimeType });
  }
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export interface LatexCompileResult {
  ok: boolean;
  available: boolean;
  engine?: string;
  pdfBytes?: Uint8Array;
  error?: string;
}

function decodeBase64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/**
 * Attempts native LaTeX -> PDF compilation through Foundry's local backend (/api/latex/compile)
 * using an installed TeX engine (tectonic, xelatex, pdflatex, or lualatex) when available.
 */
export async function compileLatexViaBackend(source: string): Promise<LatexCompileResult> {
  try {
    const res = await fetch('/api/latex/compile', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...foundryAuthHeaders(),
      },
      body: JSON.stringify({ source }),
    });
    const data = (await res.json().catch(() => null)) as {
      ok?: boolean;
      available?: boolean;
      engine?: string;
      pdfBase64?: string;
      error?: string;
    } | null;

    if (!data) {
      return { ok: false, available: false, error: `HTTP ${res.status}` };
    }
    if (data.ok && data.pdfBase64) {
      return {
        ok: true,
        available: true,
        engine: data.engine || 'latex',
        pdfBytes: decodeBase64ToBytes(data.pdfBase64),
      };
    }
    return {
      ok: false,
      available: Boolean(data.available),
      engine: data.engine,
      error: data.error || 'LaTeX compilation failed',
    };
  } catch (err) {
    return {
      ok: false,
      available: false,
      error: err instanceof Error ? err.message : 'Unable to reach LaTeX compiler endpoint',
    };
  }
}

export async function downloadPdfDocument(input: DocumentExportInput): Promise<void> {
  const pdfBytes = await generatePdfBytes(input);
  triggerBlobDownload(
    pdfBytes,
    'application/pdf',
    slugifyDocumentFilename(input.title, 'pdf')
  );
}

/**
 * Exports a PDF using native local TeX compilation for LaTeX documents when available,
 * seamlessly falling back to Foundry's built-in PDF generator if no TeX engine is installed.
 */
export async function downloadSmartPdfDocument(
  input: DocumentExportInput
): Promise<{ engine: string; native: boolean; compileError?: string }> {
  const format = detectDocumentFormat(input.content, input.format);
  if (format === 'latex') {
    const compiled = await compileLatexViaBackend(input.content);
    if (compiled.ok && compiled.pdfBytes) {
      triggerBlobDownload(
        compiled.pdfBytes,
        'application/pdf',
        slugifyDocumentFilename(input.title, 'pdf')
      );
      return { engine: compiled.engine || 'latex', native: true };
    }
    const fallbackBytes = await generatePdfBytes({ ...input, format: 'latex' });
    triggerBlobDownload(
      fallbackBytes,
      'application/pdf',
      slugifyDocumentFilename(input.title, 'pdf')
    );
    return {
      engine: 'built-in',
      native: false,
      compileError: compiled.available ? compiled.error : undefined,
    };
  }

  await downloadPdfDocument(input);
  return { engine: 'built-in', native: false };
}

export async function downloadDocxDocument(input: DocumentExportInput): Promise<void> {
  const docxBytes = await generateDocxBytes(input);
  triggerBlobDownload(
    docxBytes,
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    slugifyDocumentFilename(input.title, 'docx')
  );
}

export function downloadHtmlDocument(input: DocumentExportInput): void {
  const html = buildPrintableHtmlDocument(input);
  triggerBlobDownload(
    html,
    'text/html;charset=utf-8',
    slugifyDocumentFilename(input.title, 'html')
  );
}

/**
 * Prints a document cleanly using a hidden iframe (avoids window.open popup blocks in iframes).
 */
export function printDocument(input: DocumentExportInput): void {
  const html = injectPrintCspMeta(buildPrintableHtmlDocument(input));
  const iframe = document.createElement('iframe');
  iframe.setAttribute('aria-hidden', 'true');
  iframe.style.position = 'fixed';
  iframe.style.right = '0';
  iframe.style.bottom = '0';
  iframe.style.width = '0';
  iframe.style.height = '0';
  iframe.style.border = '0';
  iframe.style.opacity = '0';
  iframe.style.pointerEvents = 'none';

  let cleanedUp = false;
  const cleanup = () => {
    if (cleanedUp) return;
    cleanedUp = true;
    iframe.remove();
  };

  iframe.onload = () => {
    try {
      const win = iframe.contentWindow;
      if (!win) {
        cleanup();
        return;
      }
      win.addEventListener('afterprint', cleanup, { once: true });
      win.focus();
      win.print();
    } catch {
      cleanup();
    }
    setTimeout(cleanup, 60_000);
  };

  iframe.srcdoc = html;
  document.body.appendChild(iframe);
}
