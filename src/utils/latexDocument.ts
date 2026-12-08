import katex from 'katex';
import type { TableAlignment } from './markdownTables';

export type LatexInlineNode =
  | { kind: 'text'; text: string }
  | { kind: 'bold'; children: LatexInlineNode[] }
  | { kind: 'italic'; children: LatexInlineNode[] }
  | { kind: 'code'; text: string }
  | { kind: 'underline'; children: LatexInlineNode[] }
  | { kind: 'smallcaps'; children: LatexInlineNode[] }
  | { kind: 'math'; tex: string }
  | { kind: 'link'; url: string; children: LatexInlineNode[] }
  | { kind: 'linebreak' };

export type LatexBlock =
  | { kind: 'section'; level: 1 | 2 | 3; number?: string; title: string }
  | { kind: 'paragraph'; text: string; centered?: boolean }
  | { kind: 'abstract'; text: string }
  | { kind: 'math'; tex: string; number?: number }
  | { kind: 'list'; ordered: boolean; items: Array<{ label?: string; text: string }> }
  | { kind: 'quote'; text: string }
  | { kind: 'code'; language: string; code: string }
  | {
      kind: 'table';
      caption?: string;
      headers: string[];
      alignments: TableAlignment[];
      rows: string[][];
    }
  | { kind: 'callout'; label: string; title?: string; body: string; isProof?: boolean }
  | { kind: 'toc'; entries: Array<{ level: 1 | 2 | 3; number?: string; title: string }> }
  | { kind: 'hr' }
  | { kind: 'pagebreak' };

export interface ParsedLatexDocument {
  documentClass: string;
  title: string;
  author: string;
  date: string;
  hasMaketitle: boolean;
  blocks: LatexBlock[];
}

export function isLatexDocumentContent(content: string): boolean {
  const sample = content.slice(0, 4000);
  if (/\\documentclass(?:\[[^\]]*\])?\{[^}]+\}/.test(sample)) return true;
  if (/\\begin\{document\}/.test(sample)) return true;
  const signalCount = [
    /\\usepackage(?:\[[^\]]*\])?\{/.test(sample),
    /\\(?:sub)*section\*?\{/.test(sample),
    /\\maketitle\b/.test(sample),
    /\\begin\{(?:equation|align|tabular|itemize|enumerate|abstract|theorem)\*?\}/.test(sample),
    /\\title\{/.test(sample),
  ].filter(Boolean).length;
  return signalCount >= 2;
}

function formatTodayDate(): string {
  try {
    return new Date().toLocaleDateString('en-US', {
      year: 'numeric',
      month: 'long',
      day: 'numeric',
    });
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function sanitizeSafeHref(raw: string): string | null {
  const trimmed = raw.trim();
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.toString();
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Strips LaTeX `%` comments outside verbatim environments while preserving escaped `\%`.
 */
export function stripLatexComments(source: string): string {
  const lines = source.replace(/\r\n?/g, '\n').split('\n');
  let inVerbatim = false;
  const out: string[] = [];

  for (const line of lines) {
    if (/\\begin\{(?:verbatim|lstlisting|minted)\b/.test(line)) {
      inVerbatim = true;
      out.push(line);
      continue;
    }
    if (inVerbatim) {
      out.push(line);
      if (/\\end\{(?:verbatim|lstlisting|minted)\}/.test(line)) {
        inVerbatim = false;
      }
      continue;
    }
    let idx = 0;
    let cutAt = -1;
    while (idx < line.length) {
      if (line[idx] === '\\') {
        idx += 2;
        continue;
      }
      if (line[idx] === '%') {
        cutAt = idx;
        break;
      }
      idx += 1;
    }
    out.push(cutAt === -1 ? line : line.slice(0, cutAt).trimEnd());
  }

  return out.join('\n');
}

/**
 * Reads a balanced `{...}` argument starting at `openBraceIdx` (where `src[openBraceIdx] === '{'`).
 */
function readBalancedBraces(src: string, openBraceIdx: number): { value: string; endIndex: number } | null {
  if (src[openBraceIdx] !== '{') return null;
  let depth = 0;
  let i = openBraceIdx;
  while (i < src.length) {
    const ch = src[i];
    if (ch === '\\') {
      i += 2;
      continue;
    }
    if (ch === '{') {
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        return {
          value: src.slice(openBraceIdx + 1, i),
          endIndex: i + 1,
        };
      }
    }
    i += 1;
  }
  // Unclosed during streaming — return partial content gracefully
  return {
    value: src.slice(openBraceIdx + 1),
    endIndex: src.length,
  };
}

function readOptionalBracket(src: string, openIdx: number): { value: string; endIndex: number } | null {
  if (src[openIdx] !== '[') return null;
  let depth = 0;
  let i = openIdx;
  while (i < src.length) {
    const ch = src[i];
    if (ch === '\\') {
      i += 2;
      continue;
    }
    if (ch === '[') {
      depth += 1;
    } else if (ch === ']') {
      depth -= 1;
      if (depth === 0) {
        return { value: src.slice(openIdx + 1, i), endIndex: i + 1 };
      }
    }
    i += 1;
  }
  return null;
}

function extractCommandArg(source: string, commandName: string): string {
  const regex = new RegExp(`\\\\${commandName}(?:\\s*\\[[^\\]]*\\])?\\s*\\{`);
  const match = regex.exec(source);
  if (!match) return '';
  const openIdx = match.index + match[0].length - 1;
  const parsed = readBalancedBraces(source, openIdx);
  return parsed ? parsed.value.trim() : '';
}

function cleanMetadataText(raw: string): string {
  return raw
    .replace(/\\today\b/g, formatTodayDate())
    .replace(/\\thanks\{[^{}]*\}/g, '')
    .replace(/\\and\b/g, ' · ')
    .replace(/\\\\(?:\[[^\]]*\])?/g, ' — ')
    .replace(/\\(?:textbf|textit|emph|textsc|textrm|textsf|texttt|large|Large|LARGE|small)\{([^{}]*)\}/g, '$1')
    .replace(/\\(?:large|Large|LARGE|small|normalsize|bfseries|itshape|centering|noindent)\b/g, '')
    .replace(/\\([%$&_#{}])/g, '$1')
    .replace(/~/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function cleanMathForKatex(tex: string): string {
  return tex
    .replace(/\\label\{[^{}]*\}/g, '')
    .replace(/\\nonumber\b/g, '')
    .replace(/\\notag\b/g, '')
    .trim();
}

/**
 * Renders LaTeX math safely via KaTeX with `trust: false` (blocks unsafe HTML/URL commands).
 */
export function renderLatexMathToHtml(tex: string, displayMode: boolean): string {
  const cleaned = cleanMathForKatex(tex);
  if (!cleaned) return '';
  try {
    return katex.renderToString(cleaned, {
      displayMode,
      throwOnError: false,
      strict: false,
      trust: false,
      maxExpand: 1000,
      maxSize: 10,
      output: 'html',
    });
  } catch {
    return `<code class="katex-fallback">${escapeHtml(cleaned)}</code>`;
  }
}

/**
 * Converts a LaTeX math expression into readable plain ASCII/Unicode text for PDF/DOCX fallback.
 */
export function latexMathToPlainText(tex: string): string {
  let out = cleanMathForKatex(tex);
  // Iteratively unwrap \frac{a}{b} -> (a)/(b)
  for (let pass = 0; pass < 4; pass += 1) {
    const idx = out.indexOf('\\frac{');
    if (idx === -1) break;
    const num = readBalancedBraces(out, idx + 5);
    if (!num) break;
    let nextPos = num.endIndex;
    while (nextPos < out.length && /\s/.test(out[nextPos])) nextPos += 1;
    const den = readBalancedBraces(out, nextPos);
    if (!den) break;
    out = `${out.slice(0, idx)}(${num.value})/(${den.value})${out.slice(den.endIndex)}`;
  }
  out = out
    .replace(/\\begin\{(?:aligned|align\*?|gather\*?|cases|pmatrix|bmatrix)\}/g, '')
    .replace(/\\end\{(?:aligned|align\*?|gather\*?|cases|pmatrix|bmatrix)\}/g, '')
    .replace(/\\text\{([^{}]*)\}/g, '$1')
    .replace(/\\mathrm\{([^{}]*)\}/g, '$1')
    .replace(/\\mathbf\{([^{}]*)\}/g, '$1')
    .replace(/\\mathcal\{([^{}]*)\}/g, '$1')
    .replace(/\\mathbb\{([^{}]*)\}/g, '$1')
    .replace(/\\sqrt\{([^{}]*)\}/g, 'sqrt($1)')
    .replace(/\\left|\\right/g, '')
    .replace(/\\times\b/g, ' x ')
    .replace(/\\cdot\b/g, ' * ')
    .replace(/\\pm\b/g, '+/-')
    .replace(/\\leq?\b/g, '<=')
    .replace(/\\geq?\b/g, '>=')
    .replace(/\\neq\b/g, '!=')
    .replace(/\\approx\b/g, '~=')
    .replace(/\\infty\b/g, 'infinity')
    .replace(/\\sum\b/g, 'sum')
    .replace(/\\prod\b/g, 'prod')
    .replace(/\\int\b/g, 'int')
    .replace(/\\rightarrow|\\to\b/g, '->')
    .replace(/\\leftarrow\b/g, '<-')
    .replace(/\\Rightarrow\b/g, '=>')
    .replace(/\\alpha\b/g, 'alpha')
    .replace(/\\beta\b/g, 'beta')
    .replace(/\\gamma\b/g, 'gamma')
    .replace(/\\delta\b/g, 'delta')
    .replace(/\\epsilon\b/g, 'epsilon')
    .replace(/\\lambda\b/g, 'lambda')
    .replace(/\\mu\b/g, 'mu')
    .replace(/\\sigma\b/g, 'sigma')
    .replace(/\\theta\b/g, 'theta')
    .replace(/\\pi\b/g, 'pi')
    .replace(/\\omega\b/g, 'omega')
    .replace(/\\Delta\b/g, 'Delta')
    .replace(/\\Sigma\b/g, 'Sigma')
    .replace(/\\Omega\b/g, 'Omega')
    .replace(/\\quad|\\qquad|\\,|\\;|\\!/g, ' ')
    .replace(/\\\\/g, '; ')
    .replace(/&/g, ' ')
    .replace(/\\([%$&_#{}])/g, '$1')
    .replace(/[{}]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return out;
}

function normalizeLatexProsePunctuation(text: string): string {
  return text
    .replace(/``/g, '\u201C')
    .replace(/''/g, '\u201D')
    .replace(/---/g, '\u2014')
    .replace(/--/g, '\u2013')
    .replace(/~/g, '\u00A0');
}

/**
 * Parses LaTeX inline markup into structured AST nodes for React and printable HTML rendering.
 */
export function parseLatexInline(input: string): LatexInlineNode[] {
  const nodes: LatexInlineNode[] = [];
  let textBuf = '';
  let i = 0;

  const flushText = () => {
    if (textBuf) {
      nodes.push({ kind: 'text', text: normalizeLatexProsePunctuation(textBuf) });
      textBuf = '';
    }
  };

  while (i < input.length) {
    const ch = input[i];

    // Inline math: $...$ (but not $$)
    if (ch === '$' && input[i + 1] !== '$') {
      let end = i + 1;
      while (end < input.length) {
        if (input[end] === '\\') {
          end += 2;
          continue;
        }
        if (input[end] === '$') break;
        end += 1;
      }
      if (end < input.length && input[end] === '$') {
        flushText();
        nodes.push({ kind: 'math', tex: input.slice(i + 1, end) });
        i = end + 1;
        continue;
      }
    }

    // Backslash commands & escapes
    if (ch === '\\') {
      const next = input[i + 1];
      if (!next) {
        i += 1;
        continue;
      }

      // Inline math \( ... \)
      if (next === '(') {
        const closeIdx = input.indexOf('\\)', i + 2);
        if (closeIdx !== -1) {
          flushText();
          nodes.push({ kind: 'math', tex: input.slice(i + 2, closeIdx) });
          i = closeIdx + 2;
          continue;
        }
      }

      // Line break \\
      if (next === '\\') {
        flushText();
        nodes.push({ kind: 'linebreak' });
        i += 2;
        const opt = readOptionalBracket(input, i);
        if (opt) i = opt.endIndex;
        continue;
      }

      // Escaped literal characters
      if ('%$&_#{}'.includes(next)) {
        textBuf += next;
        i += 2;
        continue;
      }
      if (next === ',' || next === ';' || next === ' ') {
        textBuf += ' ';
        i += 2;
        continue;
      }

      // Command word
      const cmdMatch = input.slice(i + 1).match(/^([a-zA-Z]+)\*?/);
      if (cmdMatch) {
        const cmd = cmdMatch[1];
        let pos = i + 1 + cmdMatch[0].length;
        while (pos < input.length && (input[pos] === ' ' || input[pos] === '\t')) pos += 1;

        if (cmd === 'today') {
          textBuf += formatTodayDate();
          i = pos;
          continue;
        }
        if (cmd === 'LaTeX') {
          textBuf += 'LaTeX';
          i = pos;
          continue;
        }
        if (cmd === 'TeX') {
          textBuf += 'TeX';
          i = pos;
          continue;
        }
        if (cmd === 'newline') {
          flushText();
          nodes.push({ kind: 'linebreak' });
          i = pos;
          continue;
        }

        // Formatting commands with 1 brace argument
        if (
          cmd === 'textbf' ||
          cmd === 'textit' ||
          cmd === 'emph' ||
          cmd === 'texttt' ||
          cmd === 'underline' ||
          cmd === 'textsc' ||
          cmd === 'text' ||
          cmd === 'textrm' ||
          cmd === 'textsf'
        ) {
          const arg = readBalancedBraces(input, pos);
          if (arg) {
            flushText();
            if (cmd === 'textbf') {
              nodes.push({ kind: 'bold', children: parseLatexInline(arg.value) });
            } else if (cmd === 'textit' || cmd === 'emph') {
              nodes.push({ kind: 'italic', children: parseLatexInline(arg.value) });
            } else if (cmd === 'texttt') {
              nodes.push({ kind: 'code', text: arg.value.replace(/\\([%$&_#{}])/g, '$1') });
            } else if (cmd === 'underline') {
              nodes.push({ kind: 'underline', children: parseLatexInline(arg.value) });
            } else if (cmd === 'textsc') {
              nodes.push({ kind: 'smallcaps', children: parseLatexInline(arg.value) });
            } else {
              nodes.push(...parseLatexInline(arg.value));
            }
            i = arg.endIndex;
            continue;
          }
        }

        if (cmd === 'textcolor' || cmd === 'colorbox') {
          const opt = readOptionalBracket(input, pos);
          if (opt) pos = opt.endIndex;
          const colorArg = readBalancedBraces(input, pos);
          if (colorArg) {
            let p2 = colorArg.endIndex;
            while (p2 < input.length && /\s/.test(input[p2])) p2 += 1;
            const textArg = readBalancedBraces(input, p2);
            if (textArg) {
              flushText();
              nodes.push(...parseLatexInline(textArg.value));
              i = textArg.endIndex;
              continue;
            }
          }
        }

        if (cmd === 'href') {
          const urlArg = readBalancedBraces(input, pos);
          if (urlArg) {
            let p2 = urlArg.endIndex;
            while (p2 < input.length && /\s/.test(input[p2])) p2 += 1;
            const labelArg = readBalancedBraces(input, p2);
            if (labelArg) {
              const safeUrl = sanitizeSafeHref(urlArg.value);
              flushText();
              if (safeUrl) {
                nodes.push({ kind: 'link', url: safeUrl, children: parseLatexInline(labelArg.value) });
              } else {
                nodes.push(...parseLatexInline(labelArg.value));
              }
              i = labelArg.endIndex;
              continue;
            }
          }
        }

        if (cmd === 'url') {
          const urlArg = readBalancedBraces(input, pos);
          if (urlArg) {
            const safeUrl = sanitizeSafeHref(urlArg.value);
            flushText();
            if (safeUrl) {
              nodes.push({ kind: 'link', url: safeUrl, children: [{ kind: 'code', text: safeUrl }] });
            } else {
              nodes.push({ kind: 'code', text: urlArg.value });
            }
            i = urlArg.endIndex;
            continue;
          }
        }

        if (cmd === 'cite' || cmd === 'citep' || cmd === 'citet' || cmd === 'ref' || cmd === 'eqref') {
          const opt = readOptionalBracket(input, pos);
          if (opt) pos = opt.endIndex;
          const arg = readBalancedBraces(input, pos);
          if (arg) {
            textBuf += cmd === 'eqref' ? `(${arg.value.trim()})` : `[${arg.value.trim()}]`;
            i = arg.endIndex;
            continue;
          }
        }

        if (cmd === 'footnote') {
          const arg = readBalancedBraces(input, pos);
          if (arg) {
            textBuf += ` (${latexInlineToPlainText(arg.value)})`;
            i = arg.endIndex;
            continue;
          }
        }

        // Discard harmless formatting / spacing / label directives
        if (
          cmd === 'label' ||
          cmd === 'vspace' ||
          cmd === 'hspace' ||
          cmd === 'phantom' ||
          cmd === 'color'
        ) {
          const arg = readBalancedBraces(input, pos);
          i = arg ? arg.endIndex : pos;
          continue;
        }
        if (
          cmd === 'noindent' ||
          cmd === 'centering' ||
          cmd === 'hfill' ||
          cmd === 'vfill' ||
          cmd === 'smallskip' ||
          cmd === 'medskip' ||
          cmd === 'bigskip' ||
          cmd === 'quad' ||
          cmd === 'qquad' ||
          cmd === 'small' ||
          cmd === 'footnotesize' ||
          cmd === 'normalsize' ||
          cmd === 'large' ||
          cmd === 'Large' ||
          cmd === 'LARGE' ||
          cmd === 'huge' ||
          cmd === 'Huge' ||
          cmd === 'bfseries' ||
          cmd === 'itshape' ||
          cmd === 'ttfamily' ||
          cmd === 'rmfamily' ||
          cmd === 'sffamily'
        ) {
          if (cmd === 'quad' || cmd === 'qquad' || cmd === 'hfill') {
            textBuf += ' ';
          }
          i = pos;
          continue;
        }

        // Unknown command: unwrap single brace arg if present so text isn't lost
        const fallbackArg = readBalancedBraces(input, pos);
        if (fallbackArg) {
          flushText();
          nodes.push(...parseLatexInline(fallbackArg.value));
          i = fallbackArg.endIndex;
          continue;
        }
        i = pos;
        continue;
      }

      i += 1;
      continue;
    }

    // Stray grouping braces `{...}` -> unwrap cleanly
    if (ch === '{' || ch === '}') {
      i += 1;
      continue;
    }

    textBuf += ch;
    i += 1;
  }

  flushText();
  return nodes;
}

export function latexInlineToPlainText(input: string): string {
  const flatten = (nodes: LatexInlineNode[]): string =>
    nodes
      .map((node) => {
        switch (node.kind) {
          case 'text':
            return node.text;
          case 'code':
            return node.text;
          case 'math':
            return latexMathToPlainText(node.tex);
          case 'linebreak':
            return '\n';
          case 'link':
            return `${flatten(node.children)} (${node.url})`;
          case 'bold':
          case 'italic':
          case 'underline':
          case 'smallcaps':
            return flatten(node.children);
        }
      })
      .join('');
  return flatten(parseLatexInline(input)).replace(/[ \t]+/g, ' ').trim();
}

export function renderLatexInlineToHtml(input: string): string {
  const renderNodes = (nodes: LatexInlineNode[]): string =>
    nodes
      .map((node) => {
        switch (node.kind) {
          case 'text':
            return escapeHtml(node.text);
          case 'bold':
            return `<strong>${renderNodes(node.children)}</strong>`;
          case 'italic':
            return `<em>${renderNodes(node.children)}</em>`;
          case 'code':
            return `<code>${escapeHtml(node.text)}</code>`;
          case 'underline':
            return `<u>${renderNodes(node.children)}</u>`;
          case 'smallcaps':
            return `<span class="tex-sc">${renderNodes(node.children)}</span>`;
          case 'math':
            return renderLatexMathToHtml(node.tex, false);
          case 'link':
            return `<a href="${escapeHtml(node.url)}" rel="noopener noreferrer">${renderNodes(node.children)}</a>`;
          case 'linebreak':
            return '<br />';
        }
      })
      .join('');
  return renderNodes(parseLatexInline(input));
}

function parseTabularAlignments(colSpec: string): TableAlignment[] {
  const cleaned = colSpec
    .replace(/@\{[^{}]*\}/g, '')
    .replace(/!\{[^{}]*\}/g, '')
    .replace(/[pmMb]\{[^{}]*\}/g, 'l')
    .replace(/\|/g, '');
  const alignments: TableAlignment[] = [];
  for (const ch of cleaned) {
    if (ch === 'c') alignments.push('center');
    else if (ch === 'r') alignments.push('right');
    else if (ch === 'l' || ch === 'X' || ch === 'S') alignments.push('left');
  }
  return alignments;
}

function splitUnescaped(input: string, delimiter: string): string[] {
  const parts: string[] = [];
  let cur = '';
  let i = 0;
  let braceDepth = 0;
  while (i < input.length) {
    if (input[i] === '\\') {
      cur += input.slice(i, i + 2);
      i += 2;
      continue;
    }
    if (input[i] === '{') braceDepth += 1;
    else if (input[i] === '}' && braceDepth > 0) braceDepth -= 1;

    if (braceDepth === 0 && input.startsWith(delimiter, i)) {
      parts.push(cur);
      cur = '';
      i += delimiter.length;
      continue;
    }
    cur += input[i];
    i += 1;
  }
  parts.push(cur);
  return parts;
}

function parseTabularBlock(
  colSpec: string,
  body: string,
  caption?: string
): Extract<LatexBlock, { kind: 'table' }> | null {
  const alignments = parseTabularAlignments(colSpec);
  const cleaned = body
    .replace(/\\(?:hline|toprule|midrule|bottomrule)\b/g, '')
    .replace(/\\cline\{[^{}]*\}/g, '')
    .replace(/\\cmidrule(?:\([^)]*\))?\{[^{}]*\}/g, '')
    .replace(/\\rowcolor(?:\[[^\]]*\])?\{[^{}]*\}/g, '');

  // Split rows by \\ (not inside braces)
  const rawRows: string[] = [];
  let cur = '';
  let i = 0;
  let depth = 0;
  while (i < cleaned.length) {
    if (cleaned[i] === '\\' && cleaned[i + 1] === '\\' && depth === 0) {
      rawRows.push(cur);
      cur = '';
      i += 2;
      const opt = readOptionalBracket(cleaned, i);
      if (opt) i = opt.endIndex;
      continue;
    }
    if (cleaned[i] === '\\') {
      cur += cleaned.slice(i, i + 2);
      i += 2;
      continue;
    }
    if (cleaned[i] === '{') depth += 1;
    else if (cleaned[i] === '}' && depth > 0) depth -= 1;
    cur += cleaned[i];
    i += 1;
  }
  if (cur.trim()) rawRows.push(cur);

  const parsedRows = rawRows
    .map((row) =>
      splitUnescaped(row, '&').map((cell) =>
        cell
          .replace(/\\multicolumn\{\d+\}\{[^{}]*\}\{([\s\S]*?)\}/g, '$1')
          .trim()
      )
    )
    .filter((cells) => cells.some((c) => c.length > 0));

  if (parsedRows.length === 0) return null;

  const headers = parsedRows[0];
  const rows = parsedRows.slice(1);
  const normalizedAligns: TableAlignment[] = headers.map((_, idx) => alignments[idx] || 'left');
  return {
    kind: 'table',
    caption: caption ? caption.trim() : undefined,
    headers,
    alignments: normalizedAligns,
    rows,
  };
}

function parseListItems(body: string): Array<{ label?: string; text: string }> {
  const items: Array<{ label?: string; text: string }> = [];
  const itemRegex = /\\item\b/g;
  const indices: number[] = [];
  let m: RegExpExecArray | null;
  while ((m = itemRegex.exec(body)) !== null) {
    indices.push(m.index);
  }
  for (let idx = 0; idx < indices.length; idx += 1) {
    const start = indices[idx] + 5; // after '\item'
    const end = idx + 1 < indices.length ? indices[idx + 1] : body.length;
    let chunk = body.slice(start, end).trim();
    let label: string | undefined;
    if (chunk.startsWith('[')) {
      const opt = readOptionalBracket(chunk, 0);
      if (opt) {
        label = opt.value.trim();
        chunk = chunk.slice(opt.endIndex).trim();
      }
    }
    const text = chunk.replace(/\s+/g, ' ').trim();
    if (text || label) {
      items.push({ label, text });
    }
  }
  return items;
}

const CALLOUT_LABELS: Record<string, string> = {
  theorem: 'Theorem',
  lemma: 'Lemma',
  definition: 'Definition',
  proposition: 'Proposition',
  corollary: 'Corollary',
  remark: 'Remark',
  example: 'Example',
  proof: 'Proof',
};

/**
 * Parses a complete or streaming LaTeX source document into structured publication blocks.
 */
export function parseLatexDocument(rawSource: string): ParsedLatexDocument {
  const stripped = stripLatexComments(rawSource);
  const docClassMatch = stripped.match(/\\documentclass(?:\[[^\]]*\])?\{([^}]+)\}/);
  const documentClass = docClassMatch ? docClassMatch[1].trim() : 'article';

  const beginDocMatch = stripped.match(/\\begin\{document\}/);
  const endDocMatch = stripped.match(/\\end\{document\}/);

  const preamble = beginDocMatch ? stripped.slice(0, beginDocMatch.index) : stripped;
  let body = beginDocMatch
    ? stripped.slice(
        (beginDocMatch.index || 0) + beginDocMatch[0].length,
        endDocMatch ? endDocMatch.index : stripped.length
      )
    : stripped
        .replace(/\\documentclass(?:\[[^\]]*\])?\{[^}]+\}/g, '')
        .replace(/\\usepackage(?:\[[^\]]*\])?\{[^}]+\}/g, '');

  const rawTitle = extractCommandArg(preamble, 'title') || extractCommandArg(body, 'title');
  const rawAuthor = extractCommandArg(preamble, 'author') || extractCommandArg(body, 'author');
  const rawDate = extractCommandArg(preamble, 'date') || extractCommandArg(body, 'date');

  const title = cleanMetadataText(rawTitle);
  const author = cleanMetadataText(rawAuthor);
  const date = cleanMetadataText(rawDate);
  const hasMaketitle = /\\maketitle\b/.test(body) || Boolean(title);

  // Strip metadata commands if placed inside body
  body = body
    .replace(/\\(?:title|author|date)\{[^{}]*\}/g, '')
    .replace(/\\maketitle\b/g, '')
    .replace(/\\thispagestyle\{[^{}]*\}/g, '')
    .replace(/\\pagestyle\{[^{}]*\}/g, '');

  const blocks: LatexBlock[] = [];
  const tocEntries: Array<{ level: 1 | 2 | 3; number?: string; title: string }> = [];
  let hasToc = false;
  let secNum = 0;
  let subSecNum = 0;
  let subSubSecNum = 0;
  let eqNum = 0;
  const calloutCounters: Record<string, number> = {};

  let i = 0;
  let paraBuf = '';

  const flushParagraph = () => {
    const cleaned = paraBuf
      .split(/\n{2,}/)
      .map((p) => p.replace(/\s+/g, ' ').trim())
      .filter(Boolean);
    for (const p of cleaned) {
      // Skip bare layout macros that have no visible text
      if (/^\\(?:noindent|centering|smallskip|medskip|bigskip|vspace\{[^{}]*\}|label\{[^{}]*\})$/.test(p)) {
        continue;
      }
      blocks.push({ kind: 'paragraph', text: p });
    }
    paraBuf = '';
  };

  while (i < body.length) {
    // Blank line flushes current paragraph
    if (body[i] === '\n' && body[i + 1] === '\n') {
      flushParagraph();
      while (i < body.length && body[i] === '\n') i += 1;
      continue;
    }

    // Display math: $$...$$
    if (body[i] === '$' && body[i + 1] === '$') {
      const closeIdx = body.indexOf('$$', i + 2);
      flushParagraph();
      const tex = closeIdx === -1 ? body.slice(i + 2) : body.slice(i + 2, closeIdx);
      if (tex.trim()) {
        blocks.push({ kind: 'math', tex: tex.trim() });
      }
      i = closeIdx === -1 ? body.length : closeIdx + 2;
      continue;
    }

    // Display math: \[ ... \]
    if (body[i] === '\\' && body[i + 1] === '[') {
      const closeIdx = body.indexOf('\\]', i + 2);
      flushParagraph();
      const tex = closeIdx === -1 ? body.slice(i + 2) : body.slice(i + 2, closeIdx);
      if (tex.trim()) {
        blocks.push({ kind: 'math', tex: tex.trim() });
      }
      i = closeIdx === -1 ? body.length : closeIdx + 2;
      continue;
    }

    // Block-level commands
    if (body[i] === '\\') {
      const rest = body.slice(i);

      // \tableofcontents
      const tocMatch = rest.match(/^\\tableofcontents\b/);
      if (tocMatch) {
        flushParagraph();
        hasToc = true;
        blocks.push({ kind: 'toc', entries: tocEntries });
        i += tocMatch[0].length;
        continue;
      }

      // \newpage / \pagebreak / \clearpage
      const pbMatch = rest.match(/^\\(?:newpage|pagebreak|clearpage)\b/);
      if (pbMatch) {
        flushParagraph();
        blocks.push({ kind: 'pagebreak' });
        i += pbMatch[0].length;
        continue;
      }

      // \hrule / \hrulefill / \rule{...}{...}
      const ruleMatch = rest.match(/^\\(?:hrulefill|hrule)\b|^\\rule(?:\[[^\]]*\])?\{[^{}]*\}\{[^{}]*\}/);
      if (ruleMatch) {
        flushParagraph();
        blocks.push({ kind: 'hr' });
        i += ruleMatch[0].length;
        continue;
      }

      // Sections: \section[*][short]{Title}, \subsection, \subsubsection, \paragraph
      const secMatch = rest.match(/^\\(section|subsection|subsubsection|chapter|paragraph)(\*?)/);
      if (secMatch) {
        const cmd = secMatch[1];
        const starred = secMatch[2] === '*';
        let pos = i + secMatch[0].length;
        while (pos < body.length && (body[pos] === ' ' || body[pos] === '\t')) pos += 1;
        const opt = readOptionalBracket(body, pos);
        if (opt) {
          pos = opt.endIndex;
          while (pos < body.length && (body[pos] === ' ' || body[pos] === '\t')) pos += 1;
        }
        const arg = readBalancedBraces(body, pos);
        if (arg) {
          flushParagraph();
          const secTitle = arg.value.trim();
          if (cmd === 'paragraph') {
            blocks.push({ kind: 'section', level: 3, title: secTitle });
          } else {
            let level: 1 | 2 | 3 = 1;
            let numStr: string | undefined;
            if (cmd === 'section' || cmd === 'chapter') {
              level = 1;
              if (!starred) {
                secNum += 1;
                subSecNum = 0;
                subSubSecNum = 0;
                numStr = `${secNum}`;
              }
            } else if (cmd === 'subsection') {
              level = 2;
              if (!starred) {
                if (secNum === 0) secNum = 1;
                subSecNum += 1;
                subSubSecNum = 0;
                numStr = `${secNum}.${subSecNum}`;
              }
            } else {
              level = 3;
              if (!starred) {
                if (secNum === 0) secNum = 1;
                if (subSecNum === 0) subSecNum = 1;
                subSubSecNum += 1;
                numStr = `${secNum}.${subSecNum}.${subSubSecNum}`;
              }
            }
            blocks.push({ kind: 'section', level, number: numStr, title: secTitle });
            if (!starred) {
              tocEntries.push({ level, number: numStr, title: secTitle });
            }
          }
          i = arg.endIndex;
          continue;
        }
      }

      // Environments: \begin{env}...\end{env}
      const envStartMatch = rest.match(/^\\begin\{([a-zA-Z0-9_*]+)\}/);
      if (envStartMatch) {
        const envName = envStartMatch[1];
        const envEndToken = `\\end{${envName}}`;
        const contentStart = i + envStartMatch[0].length;

        // Find matching nested \end{envName}
        let searchPos = contentStart;
        let depth = 1;
        let contentEnd = body.length;
        const beginToken = `\\begin{${envName}}`;
        while (searchPos < body.length) {
          const nextBegin = body.indexOf(beginToken, searchPos);
          const nextEnd = body.indexOf(envEndToken, searchPos);
          if (nextEnd === -1) {
            contentEnd = body.length;
            break;
          }
          if (nextBegin !== -1 && nextBegin < nextEnd) {
            depth += 1;
            searchPos = nextBegin + beginToken.length;
          } else {
            depth -= 1;
            if (depth === 0) {
              contentEnd = nextEnd;
              break;
            }
            searchPos = nextEnd + envEndToken.length;
          }
        }

        const envInner = body.slice(contentStart, contentEnd);
        const afterEnv = contentEnd < body.length ? contentEnd + envEndToken.length : body.length;

        flushParagraph();

        if (envName === 'abstract') {
          const abstractText = envInner.replace(/\s+/g, ' ').trim();
          if (abstractText) {
            blocks.push({ kind: 'abstract', text: abstractText });
          }
          i = afterEnv;
          continue;
        }

        if (
          envName === 'equation' ||
          envName === 'equation*' ||
          envName === 'align' ||
          envName === 'align*' ||
          envName === 'gather' ||
          envName === 'gather*' ||
          envName === 'multline' ||
          envName === 'multline*' ||
          envName === 'displaymath'
        ) {
          const isNumbered = envName === 'equation' || envName === 'align' || envName === 'gather';
          if (isNumbered) eqNum += 1;
          const isMultiLine = envName.startsWith('align') || envName.startsWith('gather');
          const innerClean = envInner.trim();
          const tex = isMultiLine
            ? `\\begin{${envName.startsWith('align') ? 'aligned' : 'gathered'}}\n${innerClean}\n\\end{${
                envName.startsWith('align') ? 'aligned' : 'gathered'
              }}`
            : innerClean;
          if (innerClean) {
            blocks.push({ kind: 'math', tex, number: isNumbered ? eqNum : undefined });
          }
          i = afterEnv;
          continue;
        }

        if (envName === 'itemize' || envName === 'enumerate' || envName === 'description') {
          const opt = readOptionalBracket(envInner.trimStart(), 0);
          const listBody = opt
            ? envInner.trimStart().slice(opt.endIndex)
            : envInner;
          const items = parseListItems(listBody);
          if (items.length > 0) {
            blocks.push({
              kind: 'list',
              ordered: envName === 'enumerate',
              items,
            });
          }
          i = afterEnv;
          continue;
        }

        if (envName === 'quote' || envName === 'quotation') {
          const text = envInner.replace(/\s+/g, ' ').trim();
          if (text) blocks.push({ kind: 'quote', text });
          i = afterEnv;
          continue;
        }

        if (envName === 'verbatim' || envName === 'lstlisting' || envName === 'minted') {
          let codeBody = envInner;
          let language = '';
          if (envName === 'lstlisting') {
            const trimmed = envInner.trimStart();
            const opt = readOptionalBracket(trimmed, 0);
            if (opt) {
              const langMatch = opt.value.match(/language\s*=\s*([a-zA-Z0-9_+#-]+)/i);
              if (langMatch) language = langMatch[1].toLowerCase();
              codeBody = trimmed.slice(opt.endIndex);
            }
          } else if (envName === 'minted') {
            const trimmed = envInner.trimStart();
            const langArg = readBalancedBraces(trimmed, 0);
            if (langArg) {
              language = langArg.value.trim().toLowerCase();
              codeBody = trimmed.slice(langArg.endIndex);
            }
          }
          blocks.push({
            kind: 'code',
            language,
            code: codeBody.replace(/^\n/, '').replace(/\n$/, ''),
          });
          i = afterEnv;
          continue;
        }

        if (envName === 'tabular' || envName === 'tabularx') {
          const trimmed = envInner.trimStart();
          let specPos = 0;
          if (envName === 'tabularx') {
            const widthArg = readBalancedBraces(trimmed, 0);
            if (widthArg) specPos = widthArg.endIndex;
          }
          while (specPos < trimmed.length && /\s/.test(trimmed[specPos])) specPos += 1;
          const specArg = readBalancedBraces(trimmed, specPos);
          if (specArg) {
            const tableBlock = parseTabularBlock(specArg.value, trimmed.slice(specArg.endIndex));
            if (tableBlock) blocks.push(tableBlock);
          }
          i = afterEnv;
          continue;
        }

        if (envName === 'table' || envName === 'table*') {
          const caption = extractCommandArg(envInner, 'caption');
          const tabMatch = envInner.match(/\\begin\{(tabularx?)\}/);
          if (tabMatch && tabMatch.index !== undefined) {
            const tName = tabMatch[1];
            const tStart = tabMatch.index + tabMatch[0].length;
            const tEnd = envInner.indexOf(`\\end{${tName}}`, tStart);
            const tInner = envInner.slice(tStart, tEnd === -1 ? envInner.length : tEnd).trimStart();
            let specPos = 0;
            if (tName === 'tabularx') {
              const wArg = readBalancedBraces(tInner, 0);
              if (wArg) specPos = wArg.endIndex;
            }
            while (specPos < tInner.length && /\s/.test(tInner[specPos])) specPos += 1;
            const specArg = readBalancedBraces(tInner, specPos);
            if (specArg) {
              const tableBlock = parseTabularBlock(
                specArg.value,
                tInner.slice(specArg.endIndex),
                caption
              );
              if (tableBlock) blocks.push(tableBlock);
            }
          }
          i = afterEnv;
          continue;
        }

        if (envName === 'center') {
          const inner = envInner.replace(/\s+/g, ' ').trim();
          if (inner) blocks.push({ kind: 'paragraph', text: inner, centered: true });
          i = afterEnv;
          continue;
        }

        const baseCallout = envName.replace(/\*$/, '').toLowerCase();
        if (CALLOUT_LABELS[baseCallout]) {
          const isProof = baseCallout === 'proof';
          let innerText = envInner.trim();
          let optTitle: string | undefined;
          if (innerText.startsWith('[')) {
            const opt = readOptionalBracket(innerText, 0);
            if (opt) {
              optTitle = opt.value.trim();
              innerText = innerText.slice(opt.endIndex).trim();
            }
          }
          let label = CALLOUT_LABELS[baseCallout];
          if (!isProof && !envName.endsWith('*')) {
            calloutCounters[baseCallout] = (calloutCounters[baseCallout] || 0) + 1;
            label = `${label} ${calloutCounters[baseCallout]}`;
          }
          blocks.push({
            kind: 'callout',
            label,
            title: optTitle,
            body: innerText.replace(/\s+/g, ' ').trim(),
            isProof,
          });
          i = afterEnv;
          continue;
        }

        // Unknown environment: flatten its inner text cleanly
        const fallbackText = envInner.replace(/\s+/g, ' ').trim();
        if (fallbackText) {
          blocks.push({ kind: 'paragraph', text: fallbackText });
        }
        i = afterEnv;
        continue;
      }
    }

    paraBuf += body[i];
    i += 1;
  }

  flushParagraph();

  // Populate TOC block if \tableofcontents appeared before sections
  if (hasToc) {
    for (const block of blocks) {
      if (block.kind === 'toc') {
        block.entries = [...tocEntries];
      }
    }
  }

  return {
    documentClass,
    title,
    author,
    date,
    hasMaketitle,
    blocks,
  };
}

/**
 * Builds a self-contained, print-ready academic HTML document for LaTeX sources
 * complete with KaTeX rendered math, serif typography, and @page sizing rules.
 */
export function buildPrintableLatexHtml(
  source: string,
  fallbackTitle: string,
  pageSize: 'letter' | 'a4',
  katexCss = ''
): string {
  const parsed = parseLatexDocument(source);
  const docTitle = parsed.title || fallbackTitle || 'LaTeX Document';
  const pageRule = pageSize === 'a4' ? 'A4' : 'letter';

  const headerHtml = parsed.hasMaketitle
    ? `<header class="tex-titleblock">
        <h1>${escapeHtml(docTitle)}</h1>
        ${parsed.author ? `<div class="tex-author">${escapeHtml(parsed.author)}</div>` : ''}
        ${parsed.date ? `<div class="tex-date">${escapeHtml(parsed.date)}</div>` : ''}
      </header>`
    : '';

  const bodyHtml = parsed.blocks
    .map((block) => {
      switch (block.kind) {
        case 'section': {
          const tag = block.level === 1 ? 'h2' : block.level === 2 ? 'h3' : 'h4';
          const numSpan = block.number ? `<span class="tex-secnum">${escapeHtml(block.number)}</span>` : '';
          return `<${tag} class="tex-sec tex-sec-${block.level}">${numSpan}${renderLatexInlineToHtml(
            block.title
          )}</${tag}>`;
        }
        case 'abstract':
          return `<section class="tex-abstract"><div class="tex-abstract-title">Abstract</div><p>${renderLatexInlineToHtml(
            block.text
          )}</p></section>`;
        case 'paragraph':
          return `<p class="${block.centered ? 'tex-center' : ''}">${renderLatexInlineToHtml(block.text)}</p>`;
        case 'math': {
          const mathHtml = renderLatexMathToHtml(block.tex, true);
          return `<div class="tex-equation"><div class="tex-equation-body">${mathHtml}</div>${
            block.number !== undefined ? `<span class="tex-eqnum">(${block.number})</span>` : ''
          }</div>`;
        }
        case 'list': {
          const tag = block.ordered ? 'ol' : 'ul';
          const items = block.items
            .map((it) => {
              const labelHtml = it.label ? `<strong>${renderLatexInlineToHtml(it.label)}</strong> ` : '';
              return `<li>${labelHtml}${renderLatexInlineToHtml(it.text)}</li>`;
            })
            .join('');
          return `<${tag}>${items}</${tag}>`;
        }
        case 'quote':
          return `<blockquote><p>${renderLatexInlineToHtml(block.text)}</p></blockquote>`;
        case 'code':
          return `<pre><code>${escapeHtml(block.code)}</code></pre>`;
        case 'table': {
          const cap = block.caption
            ? `<caption>${renderLatexInlineToHtml(block.caption)}</caption>`
            : '';
          const th = block.headers
            .map(
              (h, idx) =>
                `<th style="text-align:${block.alignments[idx] || 'left'}">${renderLatexInlineToHtml(h)}</th>`
            )
            .join('');
          const trs = block.rows
            .map(
              (row) =>
                `<tr>${row
                  .map(
                    (c, idx) =>
                      `<td style="text-align:${block.alignments[idx] || 'left'}">${renderLatexInlineToHtml(
                        c
                      )}</td>`
                  )
                  .join('')}</tr>`
            )
            .join('');
          return `<figure class="tex-table">${cap}<table><thead><tr>${th}</tr></thead><tbody>${trs}</tbody></table></figure>`;
        }
        case 'callout': {
          const titlePart = block.title ? ` (${renderLatexInlineToHtml(block.title)})` : '';
          const qed = block.isProof ? ' <span class="tex-qed">&#9633;</span>' : '';
          return `<div class="tex-callout ${block.isProof ? 'tex-proof' : ''}"><span class="tex-callout-label">${escapeHtml(
            block.label
          )}${titlePart}.</span> <span class="tex-callout-body">${renderLatexInlineToHtml(
            block.body
          )}</span>${qed}</div>`;
        }
        case 'toc': {
          if (block.entries.length === 0) return '';
          const items = block.entries
            .map(
              (e) =>
                `<li class="toc-l${e.level}">${e.number ? `<span>${escapeHtml(e.number)}</span> ` : ''}${renderLatexInlineToHtml(
                  e.title
                )}</li>`
            )
            .join('');
          return `<nav class="tex-toc"><div class="tex-toc-title">Contents</div><ul>${items}</ul></nav>`;
        }
        case 'hr':
          return '<hr />';
        case 'pagebreak':
          return '<div class="tex-pagebreak"></div>';
      }
    })
    .join('\n');

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>${escapeHtml(docTitle)}</title>
${katexCss ? `<style data-katex="1">${katexCss}</style>` : ''}
<style>
  @page { size: ${pageRule}; margin: 0.9in 0.85in; }
  * { box-sizing: border-box; }
  body {
    font-family: "Computer Modern Serif", "Latin Modern Roman", Georgia, "Times New Roman", Times, serif;
    color: #111827;
    background: #ffffff;
    font-size: 11pt;
    line-height: 1.58;
    margin: 0;
    padding: 0;
    -webkit-print-color-adjust: exact;
    print-color-adjust: exact;
  }
  .page { max-width: 700px; margin: 0 auto; padding: 36px 40px; }
  @media print { .page { max-width: none; padding: 0; } }
  .tex-titleblock { text-align: center; margin-bottom: 24px; padding-bottom: 14px; border-bottom: 1px solid #e5e7eb; }
  .tex-titleblock h1 { font-size: 20pt; font-weight: 700; line-height: 1.25; margin: 0 0 8px; color: #0f172a; }
  .tex-author { font-size: 11.5pt; color: #1f2937; margin-bottom: 3px; }
  .tex-date { font-size: 10pt; color: #4b5563; }
  .tex-abstract { margin: 0 28px 20px; padding: 12px 16px; background: #f8fafc; border-left: 2px solid #94a3b8; font-size: 10pt; }
  .tex-abstract-title { text-align: center; font-weight: 700; font-size: 9.5pt; letter-spacing: 0.04em; text-transform: uppercase; margin-bottom: 6px; color: #334155; }
  .tex-abstract p { margin: 0; text-align: justify; }
  .tex-sec { color: #0f172a; page-break-after: avoid; }
  .tex-sec-1 { font-size: 14pt; font-weight: 700; margin: 22px 0 8px; }
  .tex-sec-2 { font-size: 12pt; font-weight: 700; margin: 16px 0 6px; }
  .tex-sec-3 { font-size: 11pt; font-weight: 700; margin: 12px 0 4px; }
  .tex-secnum { margin-right: 0.55em; color: #334155; }
  p { margin: 0 0 10px; text-align: justify; }
  p.tex-center { text-align: center; }
  .tex-equation { display: flex; align-items: center; justify-content: center; position: relative; margin: 14px 0; page-break-inside: avoid; }
  .tex-equation-body { flex: 1; text-align: center; overflow-x: auto; }
  .tex-eqnum { font-size: 10pt; color: #334155; margin-left: 12px; white-space: nowrap; }
  ul, ol { margin: 0 0 12px; padding-left: 24px; }
  li { margin: 3px 0; }
  blockquote { margin: 12px 20px; padding: 6px 14px; border-left: 2px solid #64748b; color: #334155; font-style: italic; }
  code { font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; font-size: 9.5pt; background: #f1f5f9; padding: 1px 4px; border-radius: 3px; }
  pre { background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 4px; padding: 10px 12px; overflow-x: auto; margin: 12px 0; page-break-inside: avoid; }
  pre code { background: transparent; padding: 0; font-size: 8.8pt; line-height: 1.48; }
  .tex-table { margin: 16px 0; page-break-inside: avoid; }
  .tex-table caption { font-size: 10pt; color: #334155; margin-bottom: 6px; text-align: center; font-style: italic; }
  table { width: 100%; border-collapse: collapse; font-size: 10pt; border-top: 1.5px solid #0f172a; border-bottom: 1.5px solid #0f172a; }
  thead tr { border-bottom: 1px solid #334155; }
  th, td { padding: 6px 10px; vertical-align: top; }
  th { font-weight: 700; color: #0f172a; }
  .tex-callout { margin: 12px 0; padding: 9px 14px; border-left: 2.5px solid #1e293b; background: #f8fafc; page-break-inside: avoid; }
  .tex-callout-label { font-weight: 700; color: #0f172a; }
  .tex-callout:not(.tex-proof) .tex-callout-body { font-style: italic; }
  .tex-proof { background: transparent; border-left-color: #cbd5e1; }
  .tex-qed { float: right; font-style: normal; }
  .tex-sc { font-variant: small-caps; }
  .tex-toc { margin: 14px 0 20px; padding: 10px 14px; border: 1px solid #e2e8f0; background: #f8fafc; }
  .tex-toc-title { font-weight: 700; font-size: 11pt; margin-bottom: 6px; }
  .tex-toc ul { list-style: none; padding-left: 0; margin: 0; }
  .tex-toc .toc-l2 { padding-left: 16px; }
  .tex-toc .toc-l3 { padding-left: 32px; }
  .tex-pagebreak { page-break-before: always; border-top: 1px dashed #cbd5e1; margin: 18px 0; }
  @media print { .tex-pagebreak { border-top: 0; margin: 0; } }
  hr { border: 0; border-top: 1px solid #cbd5e1; margin: 16px 0; }
  a { color: #1d4ed8; text-decoration: none; }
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

export interface LatexSyntaxIssue {
  line: number;
  message: string;
}

/**
 * Lightweight static LaTeX syntax validator detecting common compilation breakers:
 * - mismatched or unclosed \begin{env} / \end{env} pairs
 * - unbalanced curly braces outside comments & verbatim environments
 * - unclosed display math \[ ... \]
 */
export function validateLatexSyntax(source: string): LatexSyntaxIssue[] {
  if (!source || !source.trim()) return [];
  const issues: LatexSyntaxIssue[] = [];
  const lines = source.replace(/\r\n?/g, '\n').split('\n');
  const envStack: Array<{ name: string; line: number }> = [];
  let inVerbatim = false;
  let braceDepth = 0;
  let lastOpenBraceLine = 1;
  let displayBracketOpenLine: number | null = null;

  for (let idx = 0; idx < lines.length; idx += 1) {
    const lineNum = idx + 1;
    const rawLine = lines[idx];

    if (inVerbatim) {
      if (/\\end\{(?:verbatim|lstlisting|minted)\}/.test(rawLine)) {
        inVerbatim = false;
        const top = envStack[envStack.length - 1];
        if (top && /^(?:verbatim|lstlisting|minted)$/.test(top.name)) {
          envStack.pop();
        }
      }
      continue;
    }

    // Strip unescaped % comments
    let line = '';
    for (let i = 0; i < rawLine.length; i += 1) {
      if (rawLine[i] === '%' && (i === 0 || rawLine[i - 1] !== '\\')) {
        break;
      }
      line += rawLine[i];
    }

    // Check \begin{...} and \end{...}
    const envRegex = /\\(begin|end)\{([a-zA-Z0-9_*]+)\}/g;
    let m: RegExpExecArray | null;
    while ((m = envRegex.exec(line)) !== null) {
      const kind = m[1];
      const name = m[2];
      if (kind === 'begin') {
        envStack.push({ name, line: lineNum });
        if (/^(?:verbatim|lstlisting|minted)$/.test(name)) {
          inVerbatim = true;
        }
      } else {
        if (envStack.length === 0) {
          issues.push({
            line: lineNum,
            message: `Unexpected \\end{${name}} with no matching \\begin{${name}}.`,
          });
        } else {
          const top = envStack[envStack.length - 1];
          if (top.name !== name) {
            issues.push({
              line: lineNum,
              message: `Mismatched environment: expected \\end{${top.name}} (opened on line ${top.line}), found \\end{${name}}.`,
            });
          } else {
            envStack.pop();
          }
        }
      }
    }

    if (inVerbatim) continue;

    // Check escaped braces & display math \[ \]
    for (let i = 0; i < line.length; i += 1) {
      const ch = line[i];
      if (ch === '\\' && i + 1 < line.length) {
        const next = line[i + 1];
        if (next === '[') {
          if (displayBracketOpenLine !== null) {
            issues.push({
              line: lineNum,
              message: `Nested display math \\[ opened while previous \\[ (line ${displayBracketOpenLine}) is still open.`,
            });
          } else {
            displayBracketOpenLine = lineNum;
          }
        } else if (next === ']') {
          if (displayBracketOpenLine === null) {
            issues.push({
              line: lineNum,
              message: 'Unexpected closing display math \\] without matching \\[.',
            });
          } else {
            displayBracketOpenLine = null;
          }
        }
        i += 1;
        continue;
      }
      if (ch === '{') {
        if (braceDepth === 0) lastOpenBraceLine = lineNum;
        braceDepth += 1;
      } else if (ch === '}') {
        braceDepth -= 1;
        if (braceDepth < 0) {
          issues.push({
            line: lineNum,
            message: 'Unexpected closing brace "}" without a matching opening "{".',
          });
          braceDepth = 0;
        }
      }
    }
  }

  for (const open of envStack) {
    issues.push({
      line: open.line,
      message: `Unclosed environment \\begin{${open.name}} (missing \\end{${open.name}}).`,
    });
  }

  if (displayBracketOpenLine !== null) {
    issues.push({
      line: displayBracketOpenLine,
      message: 'Unclosed display math \\[ (missing closing \\]).',
    });
  }

  if (braceDepth > 0) {
    issues.push({
      line: lastOpenBraceLine,
      message: `Unclosed curly brace "{" (${braceDepth} unclosed).`,
    });
  }

  return issues.slice(0, 6);
}

