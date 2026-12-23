import DOMPurify from 'dompurify';

export type RenderableKind = 'svg' | 'mermaid' | 'html' | 'markdown' | 'csv';

export function getRenderableKindFromPath(filePath: string): RenderableKind | null {
  const ext = filePath.split('.').pop()?.toLowerCase() || '';
  if (ext === 'svg') return 'svg';
  if (ext === 'mmd' || ext === 'mermaid') return 'mermaid';
  if (ext === 'html' || ext === 'htm') return 'html';
  if (ext === 'md' || ext === 'mdx') return 'markdown';
  if (ext === 'csv') return 'csv';
  return null;
}

export function getRenderableKindFromLanguage(lang: string): RenderableKind | null {
  const l = lang.trim().toLowerCase();
  if (l === 'svg') return 'svg';
  if (l === 'mermaid' || l === 'mmd') return 'mermaid';
  if (l === 'html' || l === 'htm') return 'html';
  if (l === 'markdown' || l === 'md') return 'markdown';
  if (l === 'csv') return 'csv';
  return null;
}

export function looksLikeCompleteSvg(raw: string): boolean {
  const trimmed = raw.trim();
  return /<svg[\s>]/i.test(trimmed) && /<\/svg>/i.test(trimmed);
}

function stripDangerousSvgRegex(svg: string, stripForeignObject: boolean): string {
  const tagGroup = stripForeignObject
    ? 'script|foreignobject|iframe|object|embed|animate|set'
    : 'script|iframe|object|embed';
  const paired = new RegExp(`<(${tagGroup})\\b[\\s\\S]*?<\\/\\1>`, 'gi');
  const single = new RegExp(`<(${tagGroup})\\b[^>]*\\/?>`, 'gi');
  return svg
    .replace(paired, '')
    .replace(single, '')
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(
      /\s((?:xlink:)?href)\s*=\s*(?:"\s*(?:javascript|vbscript|data\s*:\s*text\/html)[^"]*"|'\s*(?:javascript|vbscript|data\s*:\s*text\/html)[^']*')/gi,
      ''
    );
}

/**
 * Strips script/embed tags, inline event handlers, and unsafe URLs from standalone SVGs
 * using DOMPurify in browser environments (with a defensive regex pass for Node/SSR)
 * and ensures xmlns is present for safe preview and download.
 */
export function normalizeSvgMarkup(raw: string): string {
  let svg = raw.trim();
  const startIdx = svg.search(/<svg[\s>]/i);
  if (startIdx > 0) {
    svg = svg.slice(startIdx);
  }
  const endIdx = svg.search(/<\/svg>/i);
  if (endIdx !== -1) {
    svg = svg.slice(0, endIdx + 6);
  }

  svg = stripDangerousSvgRegex(svg, true);
  if (typeof window !== 'undefined' && typeof DOMPurify?.sanitize === 'function') {
    svg = String(
      DOMPurify.sanitize(svg, {
        USE_PROFILES: { svg: true, svgFilters: true },
        FORBID_TAGS: ['script', 'foreignObject', 'foreignobject', 'iframe', 'object', 'embed'],
      })
    );
  }

  if (/<svg\b/i.test(svg) && !/\bxmlns\s*=/.test(svg)) {
    svg = svg.replace(/<svg\b/i, '<svg xmlns="http://www.w3.org/2000/svg"');
  }
  return svg;
}

/**
 * Defensive post-sanitizer for Mermaid-generated SVG output (paired with securityLevel: 'strict').
 * Uses DOMPurify in browser environments while preserving Mermaid's foreignObject labels.
 */
export function sanitizeMermaidSvg(raw: string): string {
  let cleaned = stripDangerousSvgRegex(raw, false);
  if (typeof window !== 'undefined' && typeof DOMPurify?.sanitize === 'function') {
    cleaned = String(
      DOMPurify.sanitize(cleaned, {
        USE_PROFILES: { svg: true, svgFilters: true, html: true },
        ADD_TAGS: ['foreignObject'],
        HTML_INTEGRATION_POINTS: { foreignobject: true },
        FORBID_TAGS: ['script', 'iframe', 'object', 'embed', 'base', 'meta', 'form'],
      })
    );
  }
  return cleaned;
}

export function svgToDataUrl(raw: string): string {
  const normalized = normalizeSvgMarkup(raw);
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(normalized)}`;
}

/**
 * Simple RFC-4180-compatible CSV parser supporting quoted fields & escaped quotes.
 */
export function parseCsvRows(raw: string, maxRows = 100): string[][] {
  const text = raw.replace(/\r\n/g, '\n').trim();
  if (!text) return [];

  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
      if (rows.length >= maxRows) break;
    } else {
      field += ch;
    }
  }

  if (rows.length < maxRows && (field.length > 0 || row.length > 0)) {
    row.push(field);
    rows.push(row);
  }

  return rows;
}
