export type TableSortDirection = 'asc' | 'desc';

export interface TableSortState {
  columnIndex: number;
  direction: TableSortDirection;
}

/**
 * Strips common inline Markdown syntax so sorting compares the visible label text
 * rather than raw markdown delimiters or link URLs.
 */
export function stripInlineMarkdownForSort(cell: string): string {
  return cell
    .replace(/\\\|/g, '|')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/~~([^~]+)~~/g, '$1')
    .trim();
}

const EMPTY_PLACEHOLDER_RE = /^(?:-|—|–|n\/a|na|null|none)$/i;

function isEmptyCell(text: string): boolean {
  return text.length === 0 || EMPTY_PLACEHOLDER_RE.test(text);
}

/**
 * Parses numeric values commonly found in Markdown tables:
 * plain numbers, comma-separated numbers, currency ($1,250.50), percentages (12.4%),
 * parenthesized negatives ((42.5)), and compact K/M/B/T suffixes (1.5M).
 */
export function parseSortableNumber(rawCell: string): number | null {
  const cleaned = stripInlineMarkdownForSort(rawCell);
  if (!cleaned || isEmptyCell(cleaned)) return null;

  let working = cleaned;
  let negativeFromParens = false;
  if (working.startsWith('(') && working.endsWith(')')) {
    negativeFromParens = true;
    working = working.slice(1, -1).trim();
  }

  // Strip leading/trailing currency symbols and whitespace
  working = working.replace(/^[+$€£¥₹₩\s]+/, '').replace(/[€£¥₹₩%\s]+$/, '');
  if (!working) return null;

  // Handle compact magnitude suffix (K, M, B, T)
  let multiplier = 1;
  const suffixMatch = working.match(/^(-?[\d,]+(?:\.\d+)?)\s*([kmbt])$/i);
  if (suffixMatch) {
    working = suffixMatch[1];
    const suffix = suffixMatch[2].toLowerCase();
    if (suffix === 'k') multiplier = 1e3;
    else if (suffix === 'm') multiplier = 1e6;
    else if (suffix === 'b') multiplier = 1e9;
    else if (suffix === 't') multiplier = 1e12;
  }

  // Require valid numeric format (digits with optional thousands commas and decimal)
  if (!/^-?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?$/.test(working)) {
    return null;
  }

  const parsed = Number(working.replace(/,/g, '')) * multiplier;
  if (!Number.isFinite(parsed)) return null;
  return negativeFromParens ? -Math.abs(parsed) : parsed;
}

/**
 * Detects which columns are predominantly numeric (>= 75% of non-empty cells)
 * so tables can apply right-aligned `tabular-nums` automatically when alignment
 * was left unspecified.
 */
export function detectNumericTableColumns(
  rows: readonly (readonly string[])[],
  columnCount: number
): boolean[] {
  const result = new Array<boolean>(columnCount).fill(false);
  if (rows.length === 0 || columnCount === 0) return result;

  for (let col = 0; col < columnCount; col += 1) {
    let nonEmpty = 0;
    let numeric = 0;
    for (const row of rows) {
      const cell = stripInlineMarkdownForSort(row[col] ?? '');
      if (isEmptyCell(cell)) continue;
      nonEmpty += 1;
      if (parseSortableNumber(cell) !== null) {
        numeric += 1;
      }
    }
    result[col] = nonEmpty > 0 && numeric / nonEmpty >= 0.75;
  }
  return result;
}

/**
 * Cycles column sort state: unsorted -> asc -> desc -> unsorted (null).
 * Clicking a different column always starts with ascending order.
 */
export function nextTableSortState(
  current: TableSortState | null,
  columnIndex: number
): TableSortState | null {
  if (!current || current.columnIndex !== columnIndex) {
    return { columnIndex, direction: 'asc' };
  }
  if (current.direction === 'asc') {
    return { columnIndex, direction: 'desc' };
  }
  return null;
}

/**
 * Returns a stably sorted copy of table rows for the given sort state.
 * Empty / placeholder cells always sort to the bottom regardless of direction.
 */
export function sortMarkdownTableRows(
  rows: readonly string[][],
  sortState: TableSortState | null
): string[][] {
  if (!sortState) return rows.slice();
  const { columnIndex, direction } = sortState;
  const dir = direction === 'asc' ? 1 : -1;

  return rows
    .map((row, index) => ({
      row,
      index,
      text: stripInlineMarkdownForSort(row[columnIndex] ?? ''),
    }))
    .sort((a, b) => {
      const aEmpty = isEmptyCell(a.text);
      const bEmpty = isEmptyCell(b.text);
      if (aEmpty && bEmpty) return a.index - b.index;
      if (aEmpty) return 1;
      if (bEmpty) return -1;

      const aNum = parseSortableNumber(a.text);
      const bNum = parseSortableNumber(b.text);
      if (aNum !== null && bNum !== null) {
        if (aNum !== bNum) return (aNum - bNum) * dir;
        return a.index - b.index;
      }

      const cmp = a.text.localeCompare(b.text, undefined, {
        numeric: true,
        sensitivity: 'base',
      });
      if (cmp !== 0) return cmp * dir;
      return a.index - b.index;
    })
    .map((entry) => entry.row);
}
