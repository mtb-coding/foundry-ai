import { foundryAuthHeaders } from './foundryAuth';

export interface ExtractedDocumentResult {
  ok: boolean;
  documentType: 'pdf' | 'docx';
  text: string;
  pageCount?: number;
  wordCount: number;
  error?: string;
}

export function isPdfFile(name: string, mimeType = ''): boolean {
  return mimeType === 'application/pdf' || /\.pdf$/i.test(name.trim());
}

export function isDocxFile(name: string, mimeType = ''): boolean {
  return (
    mimeType === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' ||
    /\.docx$/i.test(name.trim())
  );
}

export function isImageFile(name: string, mimeType = ''): boolean {
  return (
    mimeType.startsWith('image/') ||
    /\.(?:png|jpe?g|gif|webp|bmp|svg)$/i.test(name.trim())
  );
}

export function countWords(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return trimmed.split(/\s+/).filter(Boolean).length;
}

function decodeXmlEntities(raw: string): string {
  return raw
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_m, n) => {
      const code = Number(n);
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : '';
    })
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : '';
    });
}

/**
 * Extracts clean readable text (paragraphs, headings, line breaks, and table rows)
 * from WordprocessingML (`word/document.xml`). Works identically in browser and Node.
 */
export function extractTextFromDocxXml(xml: string): string {
  if (!xml || !xml.trim()) return '';

  const paragraphs: string[] = [];
  // Split by paragraph elements while preserving table cell separation when inside rows
  const paraRegex = /<w:p\b[^>]*>([\s\S]*?)<\/w:p>/g;
  let match: RegExpExecArray | null;

  while ((match = paraRegex.exec(xml)) !== null) {
    const inner = match[1];
    // Preserve tabs & explicit line breaks within a paragraph
    const normalized = inner
      .replace(/<w:tab\b[^>]*\/>/g, '\t')
      .replace(/<w:(?:br|cr)\b[^>]*\/>/g, '\n');

    const textParts: string[] = [];
    const runTextRegex = /<w:t\b[^>]*>([\s\S]*?)<\/w:t>|\n|\t/g;
    let tMatch: RegExpExecArray | null;
    while ((tMatch = runTextRegex.exec(normalized)) !== null) {
      if (tMatch[0] === '\n' || tMatch[0] === '\t') {
        textParts.push(tMatch[0]);
      } else if (tMatch[1] !== undefined) {
        textParts.push(decodeXmlEntities(tMatch[1]));
      }
    }

    const joined = textParts.join('').replace(/[ \t]+\n/g, '\n').trim();
    if (joined) {
      paragraphs.push(joined);
    }
  }

  return paragraphs.join('\n\n').trim();
}

export const MAX_DOCX_XML_BYTES = 20 * 1024 * 1024;

export async function extractTextFromDocxBytes(
  bytes: Uint8Array | ArrayBuffer,
  maxXmlBytes = MAX_DOCX_XML_BYTES
): Promise<ExtractedDocumentResult> {
  try {
    const { default: JSZip } = await import('jszip');
    const zip = await JSZip.loadAsync(bytes);
    const docFile = zip.file('word/document.xml');
    if (!docFile) {
      return {
        ok: false,
        documentType: 'docx',
        text: '',
        wordCount: 0,
        error: 'Invalid DOCX archive: missing word/document.xml',
      };
    }

    const xmlBytes = await docFile.async('uint8array');
    if (xmlBytes.byteLength > maxXmlBytes) {
      return {
        ok: false,
        documentType: 'docx',
        text: '',
        wordCount: 0,
        error: `DOCX document XML exceeds the ${Math.round(maxXmlBytes / (1024 * 1024))} MB safety limit.`,
      };
    }

    const xml = new TextDecoder('utf-8').decode(xmlBytes);
    const text = extractTextFromDocxXml(xml);
    return {
      ok: true,
      documentType: 'docx',
      text,
      wordCount: countWords(text),
    };
  } catch (err) {
    return {
      ok: false,
      documentType: 'docx',
      text: '',
      wordCount: 0,
      error: err instanceof Error ? err.message : 'Failed to parse DOCX file',
    };
  }
}

export function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

/**
 * Extracts text from a PDF file via Foundry's local `/api/documents/extract` endpoint.
 */
export async function extractTextFromPdfViaBackend(
  fileName: string,
  buffer: ArrayBuffer
): Promise<ExtractedDocumentResult> {
  try {
    const base64 = arrayBufferToBase64(buffer);
    const res = await fetch('/api/documents/extract', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...foundryAuthHeaders(),
      },
      body: JSON.stringify({
        fileName,
        mimeType: 'application/pdf',
        base64,
      }),
    });

    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      text?: string;
      pageCount?: number;
      wordCount?: number;
      error?: string;
    };

    if (!res.ok || !data.ok) {
      return {
        ok: false,
        documentType: 'pdf',
        text: '',
        wordCount: 0,
        error: data.error || `PDF extraction failed (HTTP ${res.status})`,
      };
    }

    const text = String(data.text || '').trim();
    return {
      ok: true,
      documentType: 'pdf',
      text,
      pageCount: typeof data.pageCount === 'number' ? data.pageCount : undefined,
      wordCount: typeof data.wordCount === 'number' ? data.wordCount : countWords(text),
    };
  } catch (err) {
    return {
      ok: false,
      documentType: 'pdf',
      text: '',
      wordCount: 0,
      error: err instanceof Error ? err.message : 'Unable to reach PDF extractor',
    };
  }
}
