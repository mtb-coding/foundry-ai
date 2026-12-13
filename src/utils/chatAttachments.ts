import type { UploadedAttachment } from '../types/harness';
import { inferLanguageFromPath } from './harnessParser';

const MIME_BY_EXT: Record<string, string> = {
  txt: 'text/plain',
  md: 'text/markdown',
  markdown: 'text/markdown',
  csv: 'text/csv',
  tsv: 'text/tab-separated-values',
  json: 'application/json',
  jsonl: 'application/x-ndjson',
  yaml: 'application/yaml',
  yml: 'application/yaml',
  toml: 'application/toml',
  xml: 'application/xml',
  html: 'text/html',
  htm: 'text/html',
  css: 'text/css',
  scss: 'text/x-scss',
  js: 'text/javascript',
  mjs: 'text/javascript',
  cjs: 'text/javascript',
  jsx: 'text/javascript',
  ts: 'text/typescript',
  tsx: 'text/typescript',
  py: 'text/x-python',
  sh: 'text/x-shellscript',
  bash: 'text/x-shellscript',
  sql: 'application/sql',
  svg: 'image/svg+xml',
  tex: 'application/x-tex',
  latex: 'application/x-tex',
  log: 'text/plain',
  env: 'text/plain',
  ini: 'text/plain',
  cfg: 'text/plain',
  conf: 'text/plain',
  go: 'text/x-go',
  rs: 'text/x-rust',
  java: 'text/x-java-source',
  c: 'text/x-c',
  cpp: 'text/x-c++',
  h: 'text/x-c',
  rb: 'text/x-ruby',
  php: 'application/x-httpd-php',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  zip: 'application/zip',
  gz: 'application/gzip',
  tar: 'application/x-tar',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  mp4: 'video/mp4',
  webm: 'video/webm',
};

const SAFE_RASTER_IMAGE_MIMES = new Set([
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/webp',
  'image/gif',
]);

export function sanitizeAttachmentFilename(raw: string): string {
  const base = raw
    .replace(/\\/g, '/')
    .split('/')
    .filter(Boolean)
    .pop() || '';
  const cleaned = base
    .replace(/[\u0000-\u001f\u007f<>:"|?*]/g, '')
    .replace(/^\.+/, '')
    .trim();
  return (cleaned || 'attachment.txt').slice(0, 140);
}

export function inferMimeTypeFromFilename(filename: string): string {
  const clean = sanitizeAttachmentFilename(filename).toLowerCase();
  const dotIdx = clean.lastIndexOf('.');
  if (dotIdx <= 0 || dotIdx === clean.length - 1) {
    return 'text/plain';
  }
  const ext = clean.slice(dotIdx + 1);
  return MIME_BY_EXT[ext] || 'application/octet-stream';
}

export function isRasterImageMime(mimeType: string | undefined): boolean {
  if (!mimeType) return false;
  const normalized = mimeType.split(';')[0].trim().toLowerCase();
  return SAFE_RASTER_IMAGE_MIMES.has(normalized);
}

export function formatAttachmentSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function getAttachmentExtensionLabel(name: string, mimeType?: string): string {
  const clean = sanitizeAttachmentFilename(name);
  const dotIdx = clean.lastIndexOf('.');
  if (dotIdx > 0 && dotIdx < clean.length - 1) {
    return clean.slice(dotIdx + 1).toUpperCase().slice(0, 8);
  }
  if (mimeType) {
    const sub = mimeType.split('/')[1]?.split(';')[0]?.trim();
    if (sub) return sub.toUpperCase().slice(0, 8);
  }
  return 'FILE';
}

function byteLengthUtf8(text: string): number {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(text).length;
  }
  return text.length;
}

function estimateBase64ByteLength(base64: string): number {
  const clean = base64.replace(/\s+/g, '');
  if (!clean) return 0;
  const padding = clean.endsWith('==') ? 2 : clean.endsWith('=') ? 1 : 0;
  return Math.max(0, Math.floor((clean.length * 3) / 4) - padding);
}

export function createModelTextAttachment(params: {
  name: string;
  content: string;
  mimeType?: string;
  workspacePath?: string;
  caption?: string;
  language?: string;
  id?: string;
}): UploadedAttachment {
  const safeName = sanitizeAttachmentFilename(params.name);
  const inferred = inferMimeTypeFromFilename(safeName);
  const mimeType =
    params.mimeType?.trim() ||
    (inferred === 'application/octet-stream' ? 'text/plain' : inferred);
  const lineCount = params.content ? params.content.split('\n').length : 0;
  const caption = params.caption?.trim() ? params.caption.trim().slice(0, 220) : undefined;
  return {
    id:
      params.id ||
      `model-att-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    name: safeName,
    size: byteLengthUtf8(params.content),
    mimeType,
    kind: 'text',
    textContent: params.content,
    lineCount,
    ...(params.workspacePath ? { workspacePath: params.workspacePath } : {}),
    ...(caption ? { caption } : {}),
    language: params.language || inferLanguageFromPath(params.workspacePath || safeName),
    source: 'model',
  };
}

export function createModelBinaryAttachment(params: {
  name: string;
  base64: string;
  mimeType?: string;
  size?: number;
  workspacePath?: string;
  caption?: string;
  id?: string;
}): UploadedAttachment {
  const safeName = sanitizeAttachmentFilename(params.name);
  const cleanBase64 = params.base64.replace(/^data:[^;]+;base64,/i, '').replace(/\s+/g, '');
  const mimeType = params.mimeType?.trim() || inferMimeTypeFromFilename(safeName);
  const isImage = isRasterImageMime(mimeType);
  const normalizedMime = mimeType.toLowerCase() === 'image/jpg' ? 'image/jpeg' : mimeType;
  const size = typeof params.size === 'number' && params.size >= 0
    ? params.size
    : estimateBase64ByteLength(cleanBase64);
  const caption = params.caption?.trim() ? params.caption.trim().slice(0, 220) : undefined;
  return {
    id:
      params.id ||
      `model-att-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    name: safeName,
    size,
    mimeType: normalizedMime,
    kind: isImage ? 'image' : 'file',
    base64: cleanBase64,
    ...(isImage && cleanBase64
      ? { dataUrl: `data:${normalizedMime};base64,${cleanBase64}` }
      : {}),
    ...(params.workspacePath ? { workspacePath: params.workspacePath } : {}),
    ...(caption ? { caption } : {}),
    source: 'model',
  };
}

export function mergeMessageAttachments(
  existing: UploadedAttachment[] | undefined,
  incoming: UploadedAttachment
): UploadedAttachment[] {
  const list = existing ? [...existing] : [];
  const matchIdx = list.findIndex((item) => {
    if (item.id === incoming.id) return true;
    if (
      item.source === 'model' &&
      incoming.source === 'model' &&
      ((incoming.workspacePath && item.workspacePath === incoming.workspacePath) ||
        (!incoming.workspacePath && !item.workspacePath && item.name === incoming.name))
    ) {
      return true;
    }
    return false;
  });
  if (matchIdx >= 0) {
    list[matchIdx] = incoming;
    return list;
  }
  list.push(incoming);
  return list;
}

/**
 * Formats assistant-attached files as a compact metadata note for subsequent turns so the
 * model remembers what it attached without re-injecting megabytes or invalid assistant images.
 */
export function buildAssistantAttachmentsWireSummary(
  attachments: readonly UploadedAttachment[] | undefined
): string {
  if (!attachments || attachments.length === 0) return '';
  const lines = attachments.map((att) => {
    const details: string[] = [];
    if (att.workspacePath && att.workspacePath !== att.name) {
      details.push(`path: ${att.workspacePath}`);
    }
    if (typeof att.lineCount === 'number' && att.lineCount > 0) {
      details.push(`${att.lineCount} ${att.lineCount === 1 ? 'line' : 'lines'}`);
    }
    details.push(formatAttachmentSize(att.size));
    if (att.caption) {
      details.push(att.caption);
    }
    return `[Attached file in chat: ${att.name} (${details.join(', ')})]`;
  });
  return lines.join('\n');
}

export function buildAttachmentDownloadBlob(att: UploadedAttachment): Blob | null {
  if (att.kind === 'text' && att.textContent !== undefined) {
    return new Blob([att.textContent], { type: att.mimeType || 'text/plain;charset=utf-8' });
  }
  const rawBase64 =
    att.base64 ||
    (att.dataUrl && att.dataUrl.includes(',') ? att.dataUrl.split(',')[1] : undefined);
  if (rawBase64) {
    try {
      const binary = atob(rawBase64);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
      }
      return new Blob([bytes], { type: att.mimeType || 'application/octet-stream' });
    } catch {
      return null;
    }
  }
  return null;
}

export function triggerAttachmentDownload(att: UploadedAttachment): boolean {
  if (typeof document === 'undefined' || typeof URL === 'undefined') return false;
  const blob = buildAttachmentDownloadBlob(att);
  if (!blob) return false;
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = sanitizeAttachmentFilename(att.name);
  link.rel = 'noopener';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return true;
}
