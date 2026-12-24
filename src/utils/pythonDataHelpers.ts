import type { ChatMessage, UploadedAttachment, WorkspaceFile } from '../types/harness';
import { sanitizeAttachmentFilename } from './chatAttachments';

export const RECOMMENDED_PYTHON_PACKAGES = [
  'numpy',
  'matplotlib',
  'pandas',
  'scipy',
  'sympy',
] as const;

const MAX_STAGED_FILES = 12;
const MAX_STAGED_FILE_BYTES = 512 * 1024;
const MAX_PREVIEW_ROWS = 50;
const MAX_PREVIEW_COLS = 20;

const STAGEABLE_DATA_EXT_RE = /\.(?:csv|tsv|json|jsonl|ndjson|txt|md|markdown|yaml|yml|toml|xml|sql|log|ini|cfg|py|js|ts|html|css)$/i;

function utf8ByteLength(text: string): number {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(text).length;
  }
  return text.length;
}

function isStageableAttachment(att: UploadedAttachment): boolean {
  if (att.kind !== 'text' || typeof att.textContent !== 'string' || att.textContent.length === 0) {
    return false;
  }
  const mime = (att.mimeType || '').toLowerCase();
  if (mime === 'image/svg+xml') return false;
  if (
    mime.startsWith('text/') ||
    mime === 'application/json' ||
    mime === 'application/x-ndjson' ||
    mime === 'application/xml' ||
    mime === 'application/yaml' ||
    mime === 'application/toml' ||
    mime === 'application/sql'
  ) {
    return true;
  }
  return STAGEABLE_DATA_EXT_RE.test(att.name);
}

export interface StagedPythonFilesResult {
  files: Record<string, string>;
  stagedNames: string[];
  skipped: string[];
}

/**
 * Collects eligible text/CSV/TSV/JSON attachments from the conversation (newest wins on
 * filename collision) plus any explicitly requested workspace paths into a safe, bounded map
 * ready for the isolated Python scratchpad directory.
 */
export function collectPythonStagedFiles(options: {
  messages?: readonly ChatMessage[];
  attachments?: readonly UploadedAttachment[];
  workspaceFiles?: Record<string, WorkspaceFile>;
  requestedWorkspacePaths?: readonly string[];
  maxFiles?: number;
  maxFileBytes?: number;
}): StagedPythonFilesResult {
  const maxFiles = options.maxFiles ?? MAX_STAGED_FILES;
  const maxFileBytes = options.maxFileBytes ?? MAX_STAGED_FILE_BYTES;
  const files: Record<string, string> = {};
  const stagedNames: string[] = [];
  const skipped: string[] = [];
  const seen = new Set<string>();

  const tryStage = (rawName: string, content: string, allowSubpath = false) => {
    const normalized = allowSubpath
      ? rawName
          .replace(/\\/g, '/')
          .replace(/^\/+/, '')
          .split('/')
          .filter((seg) => seg && seg !== '.' && seg !== '..')
          .join('/')
      : sanitizeAttachmentFilename(rawName);
    if (!normalized || normalized.startsWith('_foundry_') || normalized.includes('\0')) {
      return;
    }
    const key = normalized;
    if (seen.has(key.toLowerCase())) return;
    if (stagedNames.length >= maxFiles) {
      skipped.push(`${key} (limit ${maxFiles} files)`);
      return;
    }
    if (utf8ByteLength(content) > maxFileBytes) {
      skipped.push(`${key} (> ${Math.round(maxFileBytes / 1024)} KB)`);
      return;
    }
    seen.add(key.toLowerCase());
    files[key] = content;
    stagedNames.push(key);
  };

  // 1. Direct attachments passed explicitly (newest first)
  if (options.attachments && options.attachments.length > 0) {
    for (let i = options.attachments.length - 1; i >= 0; i -= 1) {
      const att = options.attachments[i];
      if (!isStageableAttachment(att)) continue;
      tryStage(att.name, att.textContent!, false);
    }
  }

  // 2. Attachments from conversation messages (newest message & attachment first)
  if (options.messages && options.messages.length > 0) {
    for (let m = options.messages.length - 1; m >= 0; m -= 1) {
      const msg = options.messages[m];
      if (!msg.attachments || msg.attachments.length === 0) continue;
      for (let i = msg.attachments.length - 1; i >= 0; i -= 1) {
        const att = msg.attachments[i];
        if (!isStageableAttachment(att)) continue;
        tryStage(att.name, att.textContent!, false);
      }
    }
  }

  // 3. Explicitly requested workspace paths (e.g. args.input_files)
  if (options.requestedWorkspacePaths && options.workspaceFiles) {
    for (const rawPath of options.requestedWorkspacePaths) {
      if (typeof rawPath !== 'string' || !rawPath.trim()) continue;
      const cleanReq = rawPath.trim().replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '');
      if (!cleanReq || cleanReq.includes('..')) continue;
      const wsFile =
        options.workspaceFiles[cleanReq] ||
        Object.values(options.workspaceFiles).find(
          (f) => f.path.replace(/\\/g, '/').replace(/^\/+/, '') === cleanReq
        );
      if (wsFile && typeof wsFile.content === 'string') {
        tryStage(cleanReq, wsFile.content, true);
      }
    }
  }

  return { files, stagedNames, skipped };
}

export interface TabularPreviewData {
  format: 'csv' | 'tsv' | 'json';
  headers: string[];
  rows: string[][];
  totalRows: number;
  totalColumns: number;
  truncatedRows: boolean;
  truncatedColumns: boolean;
  numericColumns: boolean[];
}

function parseDelimitedRecords(text: string, delimiter: ',' | '\t'): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;
  const clean = text.replace(/^\uFEFF/, '');

  for (let i = 0; i < clean.length; i += 1) {
    const ch = clean[i];
    if (inQuotes) {
      if (ch === '"') {
        if (clean[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
      continue;
    }

    if (ch === '"' && cell.length === 0) {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(cell);
      cell = '';
    } else if (ch === '\r') {
      if (clean[i + 1] === '\n') i += 1;
      row.push(cell);
      cell = '';
      if (row.some((v) => v.trim().length > 0)) {
        rows.push(row);
      }
      row = [];
    } else if (ch === '\n') {
      row.push(cell);
      cell = '';
      if (row.some((v) => v.trim().length > 0)) {
        rows.push(row);
      }
      row = [];
    } else {
      cell += ch;
    }
  }

  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    if (row.some((v) => v.trim().length > 0)) {
      rows.push(row);
    }
  }

  return rows;
}

const NUMERIC_CELL_RE = /^[+-]?(?:\$?\d{1,3}(?:,\d{3})+|\$?\d+)(?:\.\d+)?%?$/;

function detectNumericColumns(rows: string[][], colCount: number): boolean[] {
  const result: boolean[] = [];
  for (let col = 0; col < colCount; col += 1) {
    let nonEmpty = 0;
    let numeric = 0;
    for (const row of rows) {
      const raw = (row[col] ?? '').trim();
      if (!raw || raw === '-' || raw === '—' || raw.toLowerCase() === 'nan' || raw.toLowerCase() === 'null') {
        continue;
      }
      nonEmpty += 1;
      if (NUMERIC_CELL_RE.test(raw)) {
        numeric += 1;
      }
    }
    result.push(nonEmpty > 0 && numeric / nonEmpty >= 0.8);
  }
  return result;
}

function formatJsonCell(val: unknown): string {
  if (val === null || val === undefined) return '';
  if (typeof val === 'string') return val;
  if (typeof val === 'number' || typeof val === 'boolean') return String(val);
  try {
    return JSON.stringify(val);
  } catch {
    return String(val);
  }
}

/**
 * Parses CSV, TSV, or record-array JSON attachment text into a bounded, previewable table.
 * Returns `null` when the file is not tabular or has fewer than 1 header + 1 data row.
 */
export function parseTabularPreview(
  name: string,
  mimeType: string | undefined,
  textContent: string | undefined,
  options?: { maxRows?: number; maxCols?: number }
): TabularPreviewData | null {
  if (!textContent || !textContent.trim()) return null;
  const maxRows = options?.maxRows ?? MAX_PREVIEW_ROWS;
  const maxCols = options?.maxCols ?? MAX_PREVIEW_COLS;
  const lowerName = (name || '').toLowerCase();
  const lowerMime = (mimeType || '').toLowerCase();

  const isCsv = lowerName.endsWith('.csv') || lowerMime === 'text/csv';
  const isTsv = lowerName.endsWith('.tsv') || lowerMime === 'text/tab-separated-values';
  const isJson = lowerName.endsWith('.json') || lowerMime === 'application/json';

  if (isCsv || isTsv) {
    const records = parseDelimitedRecords(textContent, isTsv ? '\t' : ',');
    if (records.length < 2) return null;
    const rawHeaders = records[0].map((h, idx) => h.trim() || `Column ${idx + 1}`);
    const totalColumns = rawHeaders.length;
    if (totalColumns < 1) return null;

    const visibleCols = Math.min(totalColumns, maxCols);
    const headers = rawHeaders.slice(0, visibleCols);
    const dataRecords = records.slice(1);
    const totalRows = dataRecords.length;
    const slicedRows = dataRecords.slice(0, maxRows).map((r) => {
      const out: string[] = [];
      for (let c = 0; c < visibleCols; c += 1) {
        out.push((r[c] ?? '').trim());
      }
      return out;
    });

    return {
      format: isTsv ? 'tsv' : 'csv',
      headers,
      rows: slicedRows,
      totalRows,
      totalColumns,
      truncatedRows: totalRows > maxRows,
      truncatedColumns: totalColumns > maxCols,
      numericColumns: detectNumericColumns(slicedRows, visibleCols),
    };
  }

  if (isJson) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(textContent);
    } catch {
      return null;
    }

    let list: unknown[] | null = null;
    if (Array.isArray(parsed)) {
      list = parsed;
    } else if (parsed && typeof parsed === 'object') {
      const entries = Object.values(parsed as Record<string, unknown>);
      const firstArr = entries.find(
        (v) => Array.isArray(v) && v.length > 0 && v.every((item) => item && typeof item === 'object' && !Array.isArray(item))
      );
      if (Array.isArray(firstArr)) {
        list = firstArr;
      }
    }

    if (!list || list.length === 0) return null;
    const objects = list.filter(
      (item): item is Record<string, unknown> =>
        Boolean(item) && typeof item === 'object' && !Array.isArray(item)
    );
    if (objects.length === 0 || objects.length !== list.length) return null;

    const keyOrder: string[] = [];
    const keySet = new Set<string>();
    for (const obj of objects.slice(0, maxRows)) {
      for (const k of Object.keys(obj)) {
        if (!keySet.has(k)) {
          keySet.add(k);
          keyOrder.push(k);
        }
      }
    }
    if (keyOrder.length === 0) return null;

    const totalColumns = keyOrder.length;
    const visibleCols = Math.min(totalColumns, maxCols);
    const headers = keyOrder.slice(0, visibleCols);
    const totalRows = objects.length;
    const slicedRows = objects.slice(0, maxRows).map((obj) =>
      headers.map((h) => formatJsonCell(obj[h]))
    );

    return {
      format: 'json',
      headers,
      rows: slicedRows,
      totalRows,
      totalColumns,
      truncatedRows: totalRows > maxRows,
      truncatedColumns: totalColumns > maxCols,
      numericColumns: detectNumericColumns(slicedRows, visibleCols),
    };
  }

  return null;
}

export interface ParsedPythonStepOutput {
  metaLine: string;
  stdout: string;
  stderr: string;
  stagedFilesLine: string;
  attachedLine: string;
  hintLine: string;
  isTimedOut: boolean;
  isBlocked: boolean;
}

/**
 * Parses the structured text returned by `executeWorkspaceTool('run_python', ...)` into
 * clean sections for the dedicated Python trace drawer.
 */
export function parsePythonStepOutput(output: string | undefined): ParsedPythonStepOutput {
  const raw = (output || '').trim();
  if (!raw) {
    return {
      metaLine: '',
      stdout: '',
      stderr: '',
      stagedFilesLine: '',
      attachedLine: '',
      hintLine: '',
      isTimedOut: false,
      isBlocked: false,
    };
  }

  let metaLine = '';
  let stdout = '';
  let stderr = '';
  let stagedFilesLine = '';
  let attachedLine = '';
  let hintLine = '';

  const blocks = raw.split(/\n{2,}/);
  let activeSection: 'stdout' | 'stderr' | null = null;

  for (const block of blocks) {
    const trimmed = block.trim();
    if (!trimmed) continue;

    if (!metaLine && /^Exit code:/i.test(trimmed)) {
      metaLine = trimmed;
      activeSection = null;
    } else if (/^STDOUT:\n?/i.test(trimmed)) {
      stdout = trimmed.replace(/^STDOUT:\n?/i, '');
      activeSection = 'stdout';
    } else if (/^STDERR:\n?/i.test(trimmed)) {
      stderr = trimmed.replace(/^STDERR:\n?/i, '');
      activeSection = 'stderr';
    } else if (/^Staged input files:/i.test(trimmed)) {
      stagedFilesLine = trimmed.replace(/^Staged input files:\s*/i, '');
      activeSection = null;
    } else if (/^Attached inline in chat:/i.test(trimmed)) {
      attachedLine = trimmed.replace(/^Attached inline in chat:\s*/i, '');
      activeSection = null;
    } else if (/^Hint:/i.test(trimmed)) {
      hintLine = trimmed;
      activeSection = null;
    } else if (activeSection === 'stdout') {
      stdout = stdout ? `${stdout}\n\n${trimmed}` : trimmed;
    } else if (activeSection === 'stderr') {
      stderr = stderr ? `${stderr}\n\n${trimmed}` : trimmed;
    } else if (!stdout) {
      stdout = trimmed;
    } else {
      stdout = `${stdout}\n\n${trimmed}`;
    }
  }

  const combinedLower = `${stderr}\n${raw}`.toLowerCase();
  const isTimedOut = /execution timed out/i.test(combinedLower);
  const isBlocked =
    /not permitted in automatic python scratchpad mode|blocked in automatic python scratchpad mode|escapes the isolated python scratchpad/i.test(
      combinedLower
    );

  return {
    metaLine,
    stdout: stdout.trimEnd(),
    stderr: stderr.trimEnd(),
    stagedFilesLine,
    attachedLine,
    hintLine,
    isTimedOut,
    isBlocked,
  };
}

/**
 * Returns the missing recommended scientific Python libraries and a ready-to-copy pip install command.
 */
export function buildPythonInstallCommand(installedPackages: readonly string[]): {
  missing: string[];
  command: string | null;
} {
  const installed = new Set(installedPackages.map((p) => p.trim().toLowerCase()));
  const missing = RECOMMENDED_PYTHON_PACKAGES.filter((pkg) => !installed.has(pkg.toLowerCase()));
  if (missing.length === 0) {
    return { missing: [], command: null };
  }
  return {
    missing: [...missing],
    command: `pip install ${missing.join(' ')}`,
  };
}
