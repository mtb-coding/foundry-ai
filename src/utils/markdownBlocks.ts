export interface ParsedMarkdownHeading {
  level: 1 | 2 | 3 | 4 | 5 | 6;
  text: string;
}

export interface MarkdownListItem {
  text: string;
  checked?: boolean;
  children: MarkdownListNode[];
}

export interface MarkdownListNode {
  kind: 'ul' | 'ol';
  start?: number;
  items: MarkdownListItem[];
}

export type InlineMarkdownToken =
  | { kind: 'text'; text: string }
  | { kind: 'code'; text: string }
  | { kind: 'bold_italic'; text: string }
  | { kind: 'bold'; text: string }
  | { kind: 'italic'; text: string }
  | { kind: 'strike'; text: string };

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
  return (
    /^(?:-\s*){3,}$/.test(trimmed) ||
    /^(?:\*\s*){3,}$/.test(trimmed) ||
    /^(?:_\s*){3,}$/.test(trimmed)
  );
}

/**
 * Returns true if a line starts a Markdown blockquote (`>`).
 */
export function isMarkdownBlockquoteLine(line: string): boolean {
  return /^\s*>/.test(line);
}

/**
 * Consumes contiguous blockquote lines starting at `startIndex`, stripping one
 * leading `>` (and one optional following space) from each line.
 */
export function parseMarkdownBlockquote(
  lines: readonly string[],
  startIndex: number
): { lines: string[]; endIndex: number } | null {
  if (startIndex >= lines.length || !isMarkdownBlockquoteLine(lines[startIndex])) {
    return null;
  }
  const collected: string[] = [];
  let idx = startIndex;
  while (idx < lines.length && isMarkdownBlockquoteLine(lines[idx])) {
    collected.push(lines[idx].replace(/^\s*>\s?/, ''));
    idx += 1;
  }
  return { lines: collected, endIndex: idx };
}

interface RawListLine {
  indent: number;
  kind: 'ul' | 'ol';
  start?: number;
  text: string;
  checked?: boolean;
}

function measureIndent(rawLine: string): number {
  let width = 0;
  for (let i = 0; i < rawLine.length; i++) {
    const ch = rawLine[i];
    if (ch === ' ') width += 1;
    else if (ch === '\t') width += 2;
    else break;
  }
  return width;
}

function parseRawListLine(rawLine: string): RawListLine | null {
  if (isMarkdownHorizontalRule(rawLine)) return null;
  const indent = measureIndent(rawLine);
  const content = rawLine.slice(rawLine.search(/\S|$/));
  const ulMatch = content.match(/^[-*+]\s+(.*)$/);
  if (ulMatch) {
    const body = ulMatch[1];
    const taskMatch = body.match(/^\[( |x|X)\]\s+(.*)$/);
    if (taskMatch) {
      return {
        indent,
        kind: 'ul',
        text: taskMatch[2],
        checked: taskMatch[1].toLowerCase() === 'x',
      };
    }
    return { indent, kind: 'ul', text: body };
  }

  const olMatch = content.match(/^(\d+)[.)]\s+(.*)$/);
  if (olMatch) {
    const start = parseInt(olMatch[1], 10);
    return {
      indent,
      kind: 'ol',
      start: Number.isFinite(start) ? start : 1,
      text: olMatch[2],
    };
  }

  return null;
}

/**
 * Parses a contiguous Markdown list block starting at `startIndex`, supporting
 * ordered (`1.`), unordered (`-`, `*`, `+`), GitHub task checkboxes (`- [ ]`/`- [x]`),
 * and arbitrarily indented nested sub-lists.
 */
export function parseMarkdownListBlock(
  lines: readonly string[],
  startIndex: number
): { lists: MarkdownListNode[]; endIndex: number } | null {
  if (startIndex >= lines.length) return null;
  const first = parseRawListLine(lines[startIndex]);
  if (!first) return null;

  const rawItems: RawListLine[] = [first];
  let idx = startIndex + 1;

  while (idx < lines.length) {
    const line = lines[idx];
    if (!line.trim()) {
      // Allow a single blank line inside a loose list only if followed by another list item
      if (idx + 1 < lines.length && parseRawListLine(lines[idx + 1])) {
        idx += 1;
        continue;
      }
      break;
    }
    const parsed = parseRawListLine(line);
    if (!parsed) break;
    rawItems.push(parsed);
    idx += 1;
  }

  const rootLists: MarkdownListNode[] = [];
  const stack: Array<{ indent: number; node: MarkdownListNode }> = [];

  for (const raw of rawItems) {
    while (stack.length > 0 && raw.indent < stack[stack.length - 1].indent) {
      stack.pop();
    }

    const top = stack[stack.length - 1];
    const item: MarkdownListItem = {
      text: raw.text,
      ...(raw.checked !== undefined ? { checked: raw.checked } : {}),
      children: [],
    };

    if (!top) {
      const lastRoot = rootLists[rootLists.length - 1];
      if (lastRoot && lastRoot.kind === raw.kind) {
        lastRoot.items.push(item);
        stack.push({ indent: raw.indent, node: lastRoot });
      } else {
        const nextNode: MarkdownListNode = {
          kind: raw.kind,
          ...(raw.kind === 'ol' && raw.start !== undefined && raw.start !== 1
            ? { start: raw.start }
            : {}),
          items: [item],
        };
        rootLists.push(nextNode);
        stack.push({ indent: raw.indent, node: nextNode });
      }
      continue;
    }

    if (raw.indent > top.indent) {
      // Nested child list under the last item of `top.node`
      const parentItem = top.node.items[top.node.items.length - 1];
      const childNode: MarkdownListNode = {
        kind: raw.kind,
        ...(raw.kind === 'ol' && raw.start !== undefined && raw.start !== 1
          ? { start: raw.start }
          : {}),
        items: [item],
      };
      if (parentItem) {
        parentItem.children.push(childNode);
      } else {
        rootLists.push(childNode);
      }
      stack.push({ indent: raw.indent, node: childNode });
      continue;
    }

    // Same indent level as `top`
    if (top.node.kind === raw.kind) {
      top.node.items.push(item);
    } else {
      // Kind changed (e.g., ul -> ol) at same indentation
      stack.pop();
      const parentAfterPop = stack[stack.length - 1];
      const siblingNode: MarkdownListNode = {
        kind: raw.kind,
        ...(raw.kind === 'ol' && raw.start !== undefined && raw.start !== 1
          ? { start: raw.start }
          : {}),
        items: [item],
      };
      if (parentAfterPop) {
        const parentItem = parentAfterPop.node.items[parentAfterPop.node.items.length - 1];
        if (parentItem) {
          parentItem.children.push(siblingNode);
        } else {
          rootLists.push(siblingNode);
        }
      } else {
        rootLists.push(siblingNode);
      }
      stack.push({ indent: raw.indent, node: siblingNode });
    }
  }

  return { lists: rootLists, endIndex: idx };
}

/**
 * Tokenizes inline Markdown spans (`code`, ***bold italic***, **bold**, __bold__,
 * ~~strikethrough~~, *italic*, _italic_) while avoiding false positives inside
 * snake_case identifiers like `my_var_name` or arithmetic `2 * 3 * 4`, and
 * supporting nested spans such as `**bold with \`code\` and *italic***`.
 */
export function tokenizeInlineMarkdown(text: string): InlineMarkdownToken[] {
  const tokens: InlineMarkdownToken[] = [];
  // Order matters: inline code first, then triple/double delimiters, then single delimiters
  const regex =
    /(`[^`\n]+`|\*\*\*(?:`[^`\n]+`|(?!\*\*\*)[^\n])+?\*\*\*|(?<!\w)___(?:`[^`\n]+`|(?!___)[^\n])+?___(?!\w)|\*\*(?:`[^`\n]+`|(?!\*\*)[^\n])+?\*\*|(?<!\w)__(?:`[^`\n]+`|(?!__)[^\n])+?__(?!\w)|~~(?:`[^`\n]+`|(?!~~)[^\n])+?~~|\*(?!\s)(?:`[^`\n]+`|[^*\n])+?(?<!\s)\*|(?<!\w)_(?!\s)(?:`[^`\n]+`|[^_\n])+?(?<!\s)_(?!\w))/g;

  let last = 0;
  let match: RegExpExecArray | null;

  while ((match = regex.exec(text)) !== null) {
    if (match.index > last) {
      tokens.push({ kind: 'text', text: text.slice(last, match.index) });
    }
    const raw = match[0];
    if (raw.startsWith('`') && raw.endsWith('`')) {
      tokens.push({ kind: 'code', text: raw.slice(1, -1) });
    } else if (
      (raw.startsWith('***') && raw.endsWith('***')) ||
      (raw.startsWith('___') && raw.endsWith('___'))
    ) {
      tokens.push({ kind: 'bold_italic', text: raw.slice(3, -3) });
    } else if (
      (raw.startsWith('**') && raw.endsWith('**')) ||
      (raw.startsWith('__') && raw.endsWith('__'))
    ) {
      tokens.push({ kind: 'bold', text: raw.slice(2, -2) });
    } else if (raw.startsWith('~~') && raw.endsWith('~~')) {
      tokens.push({ kind: 'strike', text: raw.slice(2, -2) });
    } else if (
      (raw.startsWith('*') && raw.endsWith('*')) ||
      (raw.startsWith('_') && raw.endsWith('_'))
    ) {
      tokens.push({ kind: 'italic', text: raw.slice(1, -1) });
    } else {
      tokens.push({ kind: 'text', text: raw });
    }
    last = match.index + raw.length;
  }

  if (last < text.length) {
    tokens.push({ kind: 'text', text: text.slice(last) });
  }
  return tokens;
}
