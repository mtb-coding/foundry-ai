export interface ParsedMarkdownHeading {
  level: 1 | 2 | 3 | 4 | 5 | 6;
  text: string;
}

/**
 * Parses a CommonMark ATX heading (`# ` through `###### `), stripping any optional
 * closing hash sequence (e.g. `#### Title ####`). Returns null for non-headings
 * such as `#hashtag` or `####### seven`.
 */
export function parseMarkdownHeading(line: string): ParsedMarkdownHeading | null {
  const trimmed = line.trim();
  const match = trimmed.match(/^(#{1,6})\s+(.+)$/);
  if (!match) return null;
  const level = match[1].length as 1 | 2 | 3 | 4 | 5 | 6;
  const text = match[2].replace(/\s+#+\s*$/, '').trim();
  if (!text) return null;
  return { level, text };
}

/**
 * Returns true if a trimmed line is a Markdown thematic break / horizontal rule
 * (`---`, `***`, `___`, or spaced variants like `- - -`).
 */
export function isMarkdownHorizontalRule(line: string): boolean {
  const trimmed = line.trim();
  return /^(?:-\s*){3,}$/.test(trimmed) || /^(?:\*\s*){3,}$/.test(trimmed) || /^(?:_\s*){3,}$/.test(trimmed);
}
