import { extractText, getDocumentProxy } from 'unpdf';

export const MAX_PDF_EXTRACT_BYTES = 15 * 1024 * 1024; // 15 MB

export interface PdfExtractionServerResult {
  ok: boolean;
  text: string;
  pageCount: number;
  wordCount: number;
  error?: string;
}

export function isPdfMagicHeader(bytes: Uint8Array): boolean {
  if (bytes.length < 5) return false;
  // Allow optional leading whitespace/BOM before %PDF-
  const limit = Math.min(bytes.length - 5, 1024);
  for (let i = 0; i <= limit; i += 1) {
    if (
      bytes[i] === 0x25 && // %
      bytes[i + 1] === 0x50 && // P
      bytes[i + 2] === 0x44 && // D
      bytes[i + 3] === 0x46 && // F
      bytes[i + 4] === 0x2d // -
    ) {
      return true;
    }
  }
  return false;
}

function countWords(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return trimmed.split(/\s+/).filter(Boolean).length;
}

/**
 * Extracts readable text and page count from raw PDF bytes using unpdf.
 */
export async function extractPdfFromBytes(bytes: Uint8Array): Promise<PdfExtractionServerResult> {
  if (!bytes || bytes.length === 0) {
    return { ok: false, text: '', pageCount: 0, wordCount: 0, error: 'Empty PDF file.' };
  }
  if (bytes.length > MAX_PDF_EXTRACT_BYTES) {
    return {
      ok: false,
      text: '',
      pageCount: 0,
      wordCount: 0,
      error: `PDF exceeds maximum supported size (${Math.round(MAX_PDF_EXTRACT_BYTES / (1024 * 1024))} MB).`,
    };
  }
  if (!isPdfMagicHeader(bytes)) {
    return {
      ok: false,
      text: '',
      pageCount: 0,
      wordCount: 0,
      error: 'Invalid PDF file header.',
    };
  }

  try {
    const pdf = await getDocumentProxy(new Uint8Array(bytes));
    const { totalPages, text } = await extractText(pdf, { mergePages: false });
    const pages = Array.isArray(text) ? text : [String(text || '')];
    const formatted = pages
      .map((pageText, idx) => {
        const clean = String(pageText || '').replace(/\r\n?/g, '\n').trim();
        if (!clean) return '';
        return totalPages > 1 ? `--- Page ${idx + 1} ---\n${clean}` : clean;
      })
      .filter(Boolean)
      .join('\n\n')
      .trim();

    return {
      ok: true,
      text: formatted,
      pageCount: totalPages || pages.length || 1,
      wordCount: countWords(formatted),
    };
  } catch (err) {
    return {
      ok: false,
      text: '',
      pageCount: 0,
      wordCount: 0,
      error: err instanceof Error ? err.message : 'Failed to extract PDF text.',
    };
  }
}

export async function extractPdfFromBase64(base64: string): Promise<PdfExtractionServerResult> {
  if (!base64 || typeof base64 !== 'string') {
    return { ok: false, text: '', pageCount: 0, wordCount: 0, error: 'Missing PDF base64 payload.' };
  }
  const clean = base64.includes(',') ? base64.split(',')[1] : base64;
  // Rough base64 length guard before decoding
  if (clean.length > Math.ceil((MAX_PDF_EXTRACT_BYTES * 4) / 3) + 64) {
    return {
      ok: false,
      text: '',
      pageCount: 0,
      wordCount: 0,
      error: `PDF exceeds maximum supported size (${Math.round(MAX_PDF_EXTRACT_BYTES / (1024 * 1024))} MB).`,
    };
  }
  const buf = Buffer.from(clean, 'base64');
  return extractPdfFromBytes(new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength));
}
