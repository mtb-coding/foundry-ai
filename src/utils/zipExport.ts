import type { ArtifactType } from '../types/harness';

export interface ZipEntryInput {
  /** Desired filename (will be sanitized and deduplicated). */
  name: string;
  /** UTF-8 string or raw binary bytes. */
  data: string | Uint8Array;
  /** Optional modification timestamp in ms. */
  modifiedAt?: number;
}

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

export function computeCrc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function toDosTimeDate(ms?: number): { dosTime: number; dosDate: number } {
  const d = new Date(typeof ms === 'number' && Number.isFinite(ms) && ms > 0 ? ms : Date.now());
  const year = Math.min(2107, Math.max(1980, d.getFullYear()));
  const month = d.getMonth() + 1;
  const day = d.getDate();
  const hours = d.getHours();
  const minutes = d.getMinutes();
  const seconds = Math.floor(d.getSeconds() / 2);
  const dosTime = ((hours & 0x1f) << 11) | ((minutes & 0x3f) << 5) | (seconds & 0x1f);
  const dosDate = (((year - 1980) & 0x7f) << 9) | ((month & 0x0f) << 5) | (day & 0x1f);
  return { dosTime, dosDate };
}

export function extensionForArtifact(type: ArtifactType, language?: string): string {
  switch (type) {
    case 'react':
      return 'tsx';
    case 'html':
      return 'html';
    case 'svg':
      return 'svg';
    case 'mermaid':
      return 'mmd';
    case 'latex':
      return 'tex';
    case 'markdown':
      return 'md';
    case 'document':
      return language === 'html' ? 'html' : 'md';
    case 'code': {
      const lang = (language || '').toLowerCase().trim();
      if (lang === 'typescript' || lang === 'ts') return 'ts';
      if (lang === 'tsx') return 'tsx';
      if (lang === 'javascript' || lang === 'js') return 'js';
      if (lang === 'jsx') return 'jsx';
      if (lang === 'python' || lang === 'py') return 'py';
      if (lang === 'json') return 'json';
      if (lang === 'css') return 'css';
      if (lang === 'sql') return 'sql';
      if (lang === 'yaml' || lang === 'yml') return 'yml';
      if (lang === 'bash' || lang === 'sh' || lang === 'shell') return 'sh';
      if (lang === 'rust' || lang === 'rs') return 'rs';
      if (lang === 'go') return 'go';
      if (lang === 'java') return 'java';
      if (lang === 'cpp' || lang === 'c++') return 'cpp';
      if (lang === 'c') return 'c';
      if (/^[a-z0-9]{1,8}$/.test(lang)) return lang;
      return 'txt';
    }
    default:
      return 'txt';
  }
}

/**
 * Sanitizes an archive entry filename to prevent path traversal, control characters,
 * Windows-illegal characters, and duplicate collisions inside a ZIP archive.
 */
export function sanitizeZipEntryName(
  rawName: string,
  fallbackExt: string,
  usedNames: Set<string>
): string {
  const safeExt = fallbackExt.replace(/[^a-z0-9]/gi, '').toLowerCase() || 'txt';
  const stripped = (rawName || '')
    .replace(/[\x00-\x1f\x7f]/g, '')
    .replace(/[\\/]+/g, ' ')
    .replace(/\.\.+/g, '.')
    .replace(/[<>:"|?*]/g, '')
    .replace(/\s+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);

  let base = stripped || 'item';
  let ext = safeExt;
  const dotIdx = base.lastIndexOf('.');
  if (dotIdx > 0 && dotIdx < base.length - 1) {
    const candidateExt = base.slice(dotIdx + 1).toLowerCase();
    if (/^[a-z0-9]{1,8}$/.test(candidateExt)) {
      ext = candidateExt;
      base = base.slice(0, dotIdx);
    }
  }
  base = base.replace(/\.+$/g, '') || 'item';

  let candidate = `${base}.${ext}`;
  let counter = 2;
  while (usedNames.has(candidate.toLowerCase())) {
    candidate = `${base}-${counter}.${ext}`;
    counter += 1;
  }
  usedNames.add(candidate.toLowerCase());
  return candidate;
}

export function decodeBase64ToBytes(rawBase64: string): Uint8Array {
  const clean = (rawBase64 || '').replace(/^data:[^;]+;base64,/i, '').trim();
  if (!clean) return new Uint8Array(0);
  if (typeof atob === 'function') {
    const bin = atob(clean);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
      out[i] = bin.charCodeAt(i);
    }
    return out;
  }
  const buf = Buffer.from(clean, 'base64');
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
}

/**
 * Builds a valid, standard PKZIP (STORE / method 0) archive in memory with zero external dependencies.
 */
export function buildZipBytes(entries: ZipEntryInput[]): Uint8Array {
  const encoder = new TextEncoder();
  const usedNames = new Set<string>();
  const localChunks: Uint8Array[] = [];
  const centralChunks: Uint8Array[] = [];
  let offset = 0;

  for (const entry of entries) {
    const safeName = sanitizeZipEntryName(entry.name, 'txt', usedNames);
    const nameBytes = encoder.encode(safeName);
    const contentBytes =
      typeof entry.data === 'string' ? encoder.encode(entry.data) : entry.data;
    const crc = computeCrc32(contentBytes);
    const size = contentBytes.byteLength;
    const { dosTime, dosDate } = toDosTimeDate(entry.modifiedAt);

    // Local file header (30 bytes + filename)
    const localHeader = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(localHeader.buffer);
    lv.setUint32(0, 0x04034b50, true); // local file header signature
    lv.setUint16(4, 20, true); // version needed (2.0)
    lv.setUint16(6, 0x0800, true); // UTF-8 filename flag
    lv.setUint16(8, 0, true); // compression method: STORE
    lv.setUint16(10, dosTime, true);
    lv.setUint16(12, dosDate, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, size, true);
    lv.setUint32(22, size, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true); // extra field length
    localHeader.set(nameBytes, 30);

    localChunks.push(localHeader, contentBytes);

    // Central directory header (46 bytes + filename)
    const centralHeader = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(centralHeader.buffer);
    cv.setUint32(0, 0x02014b50, true); // central directory signature
    cv.setUint16(4, 20, true); // version made by
    cv.setUint16(6, 20, true); // version needed
    cv.setUint16(8, 0x0800, true); // UTF-8 filename flag
    cv.setUint16(10, 0, true); // compression method: STORE
    cv.setUint16(12, dosTime, true);
    cv.setUint16(14, dosDate, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, size, true);
    cv.setUint32(24, size, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true); // extra field length
    cv.setUint16(32, 0, true); // comment length
    cv.setUint16(34, 0, true); // disk number start
    cv.setUint16(36, 0, true); // internal attrs
    cv.setUint32(38, 0, true); // external attrs
    cv.setUint32(42, offset, true); // relative offset of local header
    centralHeader.set(nameBytes, 46);
    centralChunks.push(centralHeader);

    offset += localHeader.byteLength + size;
  }

  const centralDirOffset = offset;
  let centralDirSize = 0;
  for (const chunk of centralChunks) {
    centralDirSize += chunk.byteLength;
  }

  // End of central directory record (22 bytes)
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true); // disk number
  ev.setUint16(6, 0, true); // central dir disk
  ev.setUint16(8, entries.length, true); // entries on this disk
  ev.setUint16(10, entries.length, true); // total entries
  ev.setUint32(12, centralDirSize, true);
  ev.setUint32(16, centralDirOffset, true);
  ev.setUint16(20, 0, true); // comment length

  const totalBytes = offset + centralDirSize + eocd.byteLength;
  const archive = new Uint8Array(totalBytes);
  let cursor = 0;
  for (const chunk of localChunks) {
    archive.set(chunk, cursor);
    cursor += chunk.byteLength;
  }
  for (const chunk of centralChunks) {
    archive.set(chunk, cursor);
    cursor += chunk.byteLength;
  }
  archive.set(eocd, cursor);
  return archive;
}

export function buildZipBlob(entries: ZipEntryInput[]): Blob {
  const bytes = buildZipBytes(entries);
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return new Blob([copy.buffer], { type: 'application/zip' });
}

export function triggerZipDownload(entries: ZipEntryInput[], archiveFilename: string): boolean {
  if (entries.length === 0 || typeof document === 'undefined' || typeof URL === 'undefined') {
    return false;
  }
  const blob = buildZipBlob(entries);
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = archiveFilename.endsWith('.zip') ? archiveFilename : `${archiveFilename}.zip`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  return true;
}
