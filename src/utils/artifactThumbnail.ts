import type { ArtifactType } from '../types/harness';

export interface DocumentPreviewExtract {
  heading: string;
  subheading?: string;
  lines: string[];
  isAcademic: boolean;
}

export interface CodePreviewLine {
  lineNumber: number;
  text: string;
  kind: 'comment' | 'keyword' | 'plain';
}

export interface ReactPreviewExtract {
  headline: string;
  badges: string[];
  hasChart: boolean;
  hasTable: boolean;
  hasForm: boolean;
  paletteIndex: number;
}

/**
 * Extracts a clean, readable miniature page preview from Markdown, Document, or LaTeX artifacts.
 */
export function extractDocumentPreview(
  content: string,
  type: ArtifactType,
  fallbackTitle: string
): DocumentPreviewExtract {
  const raw = (content || '').replace(/\r\n/g, '\n');
  const isLatex =
    type === 'latex' ||
    /\\documentclass\b|\\begin\{document\}/i.test(raw);

  if (isLatex) {
    const unescapeLatex = (s: string) =>
      s
        .replace(/\\([&%_#$])/g, '$1')
        .replace(/~/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();

    const titleMatch = raw.match(/\\title\{([^{}]+)\}/);
    const authorMatch = raw.match(/\\author\{([^{}]+)\}/);
    const bodyStart = raw.indexOf('\\begin{document}');
    const bodyEnd = raw.indexOf('\\end{document}');
    const body =
      bodyStart >= 0
        ? raw.slice(bodyStart + '\\begin{document}'.length, bodyEnd > bodyStart ? bodyEnd : undefined)
        : raw;

    const sectionMatches = Array.from(body.matchAll(/\\(?:sub)?section\*?\{([^{}]+)\}/g)).map(
      (m) => unescapeLatex(m[1])
    );

    const cleanedBodyLines = body
      .replace(/\\maketitle\b/g, '')
      .replace(/\\(?:begin|end)\{[^}]+\}/g, '')
      .replace(/\\(?:sub)?section\*?\{([^{}]+)\}/g, '$1')
      .replace(/\\(?:textbf|textit|emph|texttt)\{([^{}]+)\}/g, '$1')
      .replace(/\\([&%_#$])/g, '$1')
      .replace(/\\[a-zA-Z]+\*?(?:\[[^\]]*\])?(?:\{[^{}]*\})?/g, ' ')
      .replace(/[{}]/g, '')
      .split('\n')
      .map((l) => unescapeLatex(l))
      .filter((l) => l.length > 2);

    const heading = unescapeLatex(titleMatch?.[1] || sectionMatches[0] || fallbackTitle || 'Document');
    const subheading = authorMatch?.[1]
      ? unescapeLatex(authorMatch[1])
      : sectionMatches[1]
      ? sectionMatches[1]
      : undefined;
    const lines = cleanedBodyLines
      .filter((l) => l.toLowerCase() !== heading.toLowerCase())
      .slice(0, 6);

    return {
      heading,
      subheading,
      lines: lines.length > 0 ? lines : ['LaTeX typeset document ready for preview & PDF export.'],
      isAcademic: true,
    };
  }

  // Markdown / plain document
  const rawLines = raw.split('\n');
  let heading = '';
  let subheading: string | undefined;
  const bodyLines: string[] = [];

  for (const rawLine of rawLines) {
    const trimmed = rawLine.trim();
    if (!trimmed || /^```/.test(trimmed) || /^---+$/.test(trimmed)) continue;

    const h1 = trimmed.match(/^#\s+(.+)$/);
    if (h1 && !heading) {
      heading = h1[1].replace(/[*_`~]/g, '').trim();
      continue;
    }

    const h2 = trimmed.match(/^#{2,3}\s+(.+)$/);
    if (h2) {
      const cleanSub = h2[1].replace(/[*_`~]/g, '').trim();
      if (!heading) {
        heading = cleanSub;
      } else if (!subheading) {
        subheading = cleanSub;
      } else {
        bodyLines.push(cleanSub);
      }
      continue;
    }

    const clean = trimmed
      .replace(/^[-*+]\s+/, '• ')
      .replace(/^\d+\.\s+/, '')
      .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
      .replace(/[*_`~>]/g, '')
      .replace(/\s+/g, ' ')
      .trim();

    if (clean.length > 1) {
      bodyLines.push(clean);
    }
    if (bodyLines.length >= 6) break;
  }

  return {
    heading: heading || fallbackTitle || 'Document',
    subheading,
    lines: bodyLines.slice(0, 6),
    isAcademic: false,
  };
}

const CODE_KEYWORD_RE =
  /^\s*(?:import|export|from|const|let|var|function|async|return|class|interface|type|def|async def|SELECT|CREATE|ALTER|INSERT|UPDATE|package|func|pub|fn|struct|enum|if|for|while)\b/;

const CODE_COMMENT_RE = /^\s*(?:\/\/|#|\/\*|\*|--|<!--)/;

/**
 * Extracts up to `maxLines` concise code lines with line numbers and lightweight token hints.
 */
export function extractCodePreviewLines(content: string, maxLines = 8): CodePreviewLine[] {
  const lines = (content || '').replace(/\r\n/g, '\n').split('\n');
  let start = 0;
  while (start < lines.length && !lines[start].trim()) {
    start += 1;
  }
  let end = lines.length;
  while (end > start && !lines[end - 1].trim()) {
    end -= 1;
  }
  const slice = lines.slice(start, Math.min(end, start + maxLines));
  return slice.map((text, idx) => {
    const trimmed = text.trimEnd();
    const kind: CodePreviewLine['kind'] = CODE_COMMENT_RE.test(trimmed)
      ? 'comment'
      : CODE_KEYWORD_RE.test(trimmed)
      ? 'keyword'
      : 'plain';
    return {
      lineNumber: start + idx + 1,
      text: trimmed.slice(0, 68),
      kind,
    };
  });
}

function stableHash(input: string): number {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return Math.abs(hash);
}

/**
 * Extracts lightweight visual hints from a React artifact source so its Library card
 * renders an authentic miniature UI stage instead of a generic empty icon box.
 */
export function extractReactPreview(
  content: string,
  artifactId: string,
  fallbackTitle: string
): ReactPreviewExtract {
  const raw = content || '';
  const h1Match = raw.match(/<h1[^>]*>([^<{}]{2,64})<\/h1>/i);
  const h2Match = raw.match(/<h2[^>]*>([^<{}]{2,64})<\/h2>/i);
  const headline = (h1Match?.[1] || h2Match?.[1] || fallbackTitle || 'Interactive App').trim();

  const hasChart = /\b(?:recharts|ResponsiveContainer|LineChart|BarChart|AreaChart|PieChart|<canvas|<svg)\b/i.test(
    raw
  );
  const hasTable = /<table\b|<thead\b|\bgrid-cols-\d/i.test(raw);
  const hasForm = /<input\b|<select\b|<textarea\b|<button\b/i.test(raw);

  const badges: string[] = [];
  if (hasChart) badges.push('Charts');
  if (hasTable) badges.push('Data Grid');
  if (hasForm) badges.push('Interactive');
  if (badges.length === 0) badges.push('React UI');

  return {
    headline,
    badges: badges.slice(0, 2),
    hasChart,
    hasTable,
    hasForm,
    paletteIndex: stableHash(artifactId || fallbackTitle || 'react') % 5,
  };
}
