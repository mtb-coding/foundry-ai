export type TableAlignment = 'left' | 'center' | 'right';

export interface ParsedMarkdownTable {
  headers: string[];
  alignments: TableAlignment[];
  rows: string[][];
  /** First line index after the table (exclusive). */
  endIndex: number;
}

const SEPARATOR_CELL = /^:?-+:?$/;
/** True when a line is a GFM alignment row such as `| :--- | ---: |`. */
export function isMarkdownTableSeparator(line: string): boolean {
  const cells = splitTableRow(line);
  return cells.length > 0 && cells.every((cell) => SEPARATOR_CELL.test(cell.replace(/\s+/g, '')));
}

function hasUnescapedTrailingPipe(line: string): boolean {
  if (!line.endsWith('|')) return false;
  let slashes = 0;
  for (let i = line.length - 2; i >= 0 && line[i] === '\\'; i -= 1) {
    slashes += 1;
  }
  return slashes % 2 === 0;
}

/** Split a GFM table row on unescaped pipes and trim cells. */
export function splitTableRow(line: string): string[] {
  let body = line.trim();
  if (body.startsWith('|')) body = body.slice(1);
  if (hasUnescapedTrailingPipe(body)) body = body.slice(0, -1);

  const cells: string[] = [];
  let current = '';
  for (let i = 0; i < body.length; i += 1) {
    if (body[i] === '\\' && body[i + 1] === '|') {
      current += '|';
      i += 1;
      continue;
    }
    if (body[i] === '|') {
      cells.push(current.trim());
      current = '';
      continue;
    }
    current += body[i];
  }
  cells.push(current.trim());
  return cells;
}

export function looksLikeTableRow(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed || isMarkdownTableSeparator(trimmed)) return false;
  return trimmed.includes('|');
}

function alignmentFromSeparatorCell(cell: string): TableAlignment {
  const token = cell.replace(/\s+/g, '');
  const left = token.startsWith(':');
  const right = token.endsWith(':');
  if (left && right) return 'center';
  if (right) return 'right';
  return 'left';
}

function fitRow(cells: string[], columnCount: number): string[] {
  const next = cells.slice(0, columnCount);
  while (next.length < columnCount) next.push('');
  return next;
}

/**
 * If `lines[start]` is a header followed by a separator, parse the table and
 * include any following rows. A trailing incomplete row (still containing a
 * pipe) is kept so tables can render while the reply is streaming.
 */
export function tryParseMarkdownTable(lines: string[], start: number): ParsedMarkdownTable | null {
  if (start + 1 >= lines.length) return null;
  const headerLine = lines[start];
  const separatorLine = lines[start + 1];
  if (!looksLikeTableRow(headerLine) || !isMarkdownTableSeparator(separatorLine)) {
    return null;
  }

  const separatorCells = splitTableRow(separatorLine);
  const columnCount = separatorCells.length;
  if (columnCount === 0) return null;

  const headers = fitRow(splitTableRow(headerLine), columnCount);
  const alignments = separatorCells.map(alignmentFromSeparatorCell);
  const rows: string[][] = [];

  let index = start + 2;
  while (index < lines.length) {
    const line = lines[index];
    if (!line.trim()) break;
    if (isMarkdownTableSeparator(line) || !line.includes('|')) break;
    rows.push(fitRow(splitTableRow(line), columnCount));
    index += 1;
  }

  return { headers, alignments, rows, endIndex: index };
}

/** Strip the inline Markdown that the chat renderer supports, for CSV text. */
export function stripMarkdownForCsv(text: string): string {
  const unescaped = text.replace(/\\\|/g, '|');
  const regex = /(`[^`]+`|\*\*[^*]+\*\*|\*[^*]+\*)/g;
  let last = 0;
  let out = '';
  let match: RegExpExecArray | null;
  while ((match = regex.exec(unescaped)) !== null) {
    out += unescaped.slice(last, match.index);
    const token = match[0];
    if (token.startsWith('`') && token.endsWith('`')) {
      out += token.slice(1, -1);
    } else if (token.startsWith('**') && token.endsWith('**')) {
      out += token.slice(2, -2);
    } else {
      out += token.slice(1, -1);
    }
    last = match.index + token.length;
  }
  return out + unescaped.slice(last);
}

/** Quote a field per RFC 4180 when it contains a comma, quote, or newline. */
export function escapeCsvField(field: string): string {
  if (/[",\r\n]/.test(field)) {
    return `"${field.replace(/"/g, '""')}"`;
  }
  return field;
}

export function tableToCsv(headers: string[], rows: string[][]): string {
  const records = [headers, ...rows].map((row) =>
    row.map((cell) => escapeCsvField(stripMarkdownForCsv(cell))).join(',')
  );
  return records.join('\r\n');
}
