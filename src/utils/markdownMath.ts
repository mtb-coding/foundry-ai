import katex from 'katex';

export type MarkdownMathSegment =
  | { kind: 'text'; text: string }
  | { kind: 'inline'; tex: string; raw: string }
  | { kind: 'display'; tex: string; raw: string };

export type MarkdownDisplayRegion =
  | { kind: 'text'; text: string }
  | { kind: 'display'; tex: string; raw: string };

function isWhitespace(ch: string | undefined): boolean {
  return ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r';
}

function isDigit(ch: string | undefined): boolean {
  return ch !== undefined && ch >= '0' && ch <= '9';
}

function isEscaped(text: string, index: number): boolean {
  let slashes = 0;
  for (let i = index - 1; i >= 0 && text[i] === '\\'; i -= 1) slashes += 1;
  return slashes % 2 === 1;
}

/** Single-backtick code span, matching MarkdownRenderer's `` `[^`]+` `` rule. */
function readCodeSpanEnd(text: string, start: number): number | null {
  if (text[start] !== '`') return null;
  const end = text.indexOf('`', start + 1);
  if (end <= start + 1) return null;
  return end + 1;
}

function findUnescaped(text: string, from: number, delimiter: string): number | null {
  let i = from;
  while (i < text.length) {
    if (text.startsWith(delimiter, i) && !isEscaped(text, i)) return i;
    i += 1;
  }
  return null;
}

/**
 * Closing `$` for currency-safe inline math: no whitespace before it, and it
 * is not followed by a digit.
 */
function findInlineDollarClose(text: string, from: number): number | null {
  let i = from;
  while (i < text.length) {
    if (text[i] === '\\') {
      i += 2;
      continue;
    }
    if (text[i] === '$' && text[i + 1] !== '$') {
      if (!isWhitespace(text[i - 1]) && !isDigit(text[i + 1])) return i;
    }
    i += 1;
  }
  return null;
}

function pushText(segments: MarkdownMathSegment[], text: string): void {
  const last = segments[segments.length - 1];
  if (last && last.kind === 'text') {
    last.text += text;
    return;
  }
  segments.push({ kind: 'text', text });
}

/**
 * Split markdown prose into text and math segments. Inline `$...$` follows the
 * usual currency rules (no space after the opening `$`, no space before the
 * closing `$`, and the closing `$` is not followed by a digit). Code spans are
 * left untouched. Unclosed delimiters stay as text.
 */
export function parseMarkdownMath(text: string): MarkdownMathSegment[] {
  const segments: MarkdownMathSegment[] = [];
  let i = 0;

  while (i < text.length) {
    if (text[i] === '`') {
      const end = readCodeSpanEnd(text, i);
      if (end !== null) {
        pushText(segments, text.slice(i, end));
        i = end;
        continue;
      }
    }

    if (!isEscaped(text, i)) {
      if (text.startsWith('$$', i)) {
        const close = findUnescaped(text, i + 2, '$$');
        if (close !== null) {
          segments.push({
            kind: 'display',
            tex: text.slice(i + 2, close),
            raw: text.slice(i, close + 2),
          });
          i = close + 2;
          continue;
        }
      }

      if (text[i] === '$' && text[i + 1] !== '$' && !isWhitespace(text[i + 1])) {
        const close = findInlineDollarClose(text, i + 1);
        if (close !== null) {
          segments.push({
            kind: 'inline',
            tex: text.slice(i + 1, close),
            raw: text.slice(i, close + 1),
          });
          i = close + 1;
          continue;
        }
      }

      if (text.startsWith('\\[', i)) {
        const close = findUnescaped(text, i + 2, '\\]');
        if (close !== null) {
          segments.push({
            kind: 'display',
            tex: text.slice(i + 2, close),
            raw: text.slice(i, close + 2),
          });
          i = close + 2;
          continue;
        }
      }

      if (text.startsWith('\\(', i)) {
        const close = findUnescaped(text, i + 2, '\\)');
        if (close !== null) {
          segments.push({
            kind: 'inline',
            tex: text.slice(i + 2, close),
            raw: text.slice(i, close + 2),
          });
          i = close + 2;
          continue;
        }
      }
    }

    pushText(segments, text[i]);
    i += 1;
  }

  return segments;
}

/**
 * Pull display math (`$$...$$` and `\[...\]`) out of a markdown text block so
 * multi-line equations can be rendered before the line-based markdown walk.
 * Inline math and code spans stay inside the surrounding text regions.
 */
export function splitDisplayMathBlocks(text: string): MarkdownDisplayRegion[] {
  const regions: MarkdownDisplayRegion[] = [];
  for (const segment of parseMarkdownMath(text)) {
    if (segment.kind === 'display') {
      regions.push(segment);
      continue;
    }
    const piece = segment.kind === 'inline' ? segment.raw : segment.text;
    const last = regions[regions.length - 1];
    if (last && last.kind === 'text') last.text += piece;
    else regions.push({ kind: 'text', text: piece });
  }
  return regions;
}

/**
 * Render TeX with KaTeX. Returns null when the LaTeX is invalid so callers can
 * fall back to the raw source instead of crashing or showing an error span.
 */
export function renderMarkdownMathToHtml(tex: string, displayMode: boolean): string | null {
  const cleaned = tex.trim();
  if (!cleaned) return null;
  try {
    return katex.renderToString(cleaned, {
      displayMode,
      throwOnError: true,
      strict: false,
      trust: false,
      maxExpand: 1000,
      maxSize: 10,
      output: 'html',
    });
  } catch {
    return null;
  }
}
