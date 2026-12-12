import { foundryAuthHeaders } from './foundryAuth';

export interface WebSearchResultItem {
  title: string;
  url: string;
  snippet: string;
}

export interface WebSearchApiResponse {
  ok: boolean;
  query: string;
  provider?: string;
  results: WebSearchResultItem[];
  error?: string;
}

export interface WebFetchApiResponse {
  ok: boolean;
  url: string;
  finalUrl?: string;
  title?: string;
  contentType?: string;
  markdown?: string;
  truncated?: boolean;
  error?: string;
}

export async function fetchUrlAsMarkdown(
  url: string,
  maxChars = 14000,
  signal?: AbortSignal
): Promise<WebFetchApiResponse> {
  try {
    const res = await fetch('/api/web/fetch', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...foundryAuthHeaders(),
      },
      body: JSON.stringify({ url, maxChars }),
      signal,
    });
    const data = (await res.json()) as WebFetchApiResponse;
    return data;
  } catch (err) {
    return {
      ok: false,
      url,
      error: err instanceof Error ? err.message : 'Failed to fetch URL',
    };
  }
}

export interface WebSearchRequestOptions {
  topic?: 'general' | 'news';
  recency?: 'day' | 'week' | 'month' | 'year';
}

export async function searchWeb(
  query: string,
  maxResults = 6,
  signal?: AbortSignal,
  options?: WebSearchRequestOptions
): Promise<WebSearchApiResponse> {
  try {
    const res = await fetch('/api/web/search', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...foundryAuthHeaders(),
      },
      body: JSON.stringify({
        query,
        maxResults,
        ...(options?.topic ? { topic: options.topic } : {}),
        ...(options?.recency ? { recency: options.recency } : {}),
      }),
      signal,
    });
    const data = (await res.json()) as WebSearchApiResponse;
    return data;
  } catch (err) {
    return {
      ok: false,
      query,
      results: [],
      error: err instanceof Error ? err.message : 'Web search failed',
    };
  }
}

export interface WebImageResultItem {
  title: string;
  imageUrl: string;
  thumbnailUrl?: string;
  sourceUrl: string;
  width?: number;
  height?: number;
  attribution?: string;
  provider: string;
}

export interface WebImageSearchApiResponse {
  ok: boolean;
  query: string;
  provider?: string;
  images: WebImageResultItem[];
  error?: string;
}

export async function searchWebImages(
  query: string,
  maxResults = 6,
  signal?: AbortSignal
): Promise<WebImageSearchApiResponse> {
  try {
    const res = await fetch('/api/web/images', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...foundryAuthHeaders(),
      },
      body: JSON.stringify({ query, maxResults }),
      signal,
    });
    const data = (await res.json()) as WebImageSearchApiResponse;
    return data;
  } catch (err) {
    return {
      ok: false,
      query,
      images: [],
      error: err instanceof Error ? err.message : 'Image search failed',
    };
  }
}

export type ProxiedWebImageResult =
  | { ok: true; blobUrl: string; contentType: string }
  | { ok: false; error: string };

const MAX_PROXIED_IMAGE_CACHE = 48;
const proxiedImageCache = new Map<string, { blobUrl: string; contentType: string }>();
const proxiedImageInFlight = new Map<string, Promise<ProxiedWebImageResult>>();

export function clearProxiedWebImageCache(): void {
  for (const entry of proxiedImageCache.values()) {
    if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
      try {
        URL.revokeObjectURL(entry.blobUrl);
      } catch {
        // ignore revoke failures
      }
    }
  }
  proxiedImageCache.clear();
  proxiedImageInFlight.clear();
}

function raceWithCallerAbort(
  promise: Promise<ProxiedWebImageResult>,
  signal?: AbortSignal
): Promise<ProxiedWebImageResult> {
  if (!signal) return promise;
  if (signal.aborted) {
    return Promise.resolve({ ok: false, error: 'Image load aborted.' });
  }
  return new Promise<ProxiedWebImageResult>((resolve) => {
    const onAbort = () => {
      resolve({ ok: false, error: 'Image load aborted.' });
    };
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (result) => {
        signal.removeEventListener('abort', onAbort);
        resolve(result);
      },
      (err) => {
        signal.removeEventListener('abort', onAbort);
        resolve({
          ok: false,
          error: err instanceof Error ? err.message : 'Failed to load image',
        });
      }
    );
  });
}

export async function fetchProxiedWebImage(
  rawUrl: string,
  signal?: AbortSignal
): Promise<ProxiedWebImageResult> {
  const url = rawUrl.trim();
  if (!/^https?:\/\//i.test(url)) {
    return { ok: false, error: 'Only public http(s) image URLs are supported.' };
  }
  if (signal?.aborted) {
    return { ok: false, error: 'Image load aborted.' };
  }

  const cached = proxiedImageCache.get(url);
  if (cached) {
    // Refresh LRU order
    proxiedImageCache.delete(url);
    proxiedImageCache.set(url, cached);
    return { ok: true, blobUrl: cached.blobUrl, contentType: cached.contentType };
  }

  const existingPromise = proxiedImageInFlight.get(url);
  if (existingPromise) {
    return raceWithCallerAbort(existingPromise, signal);
  }

  const loadPromise: Promise<ProxiedWebImageResult> = (async () => {
    const sharedController = new AbortController();
    const timeoutId = setTimeout(() => sharedController.abort(), 25_000);
    try {
      const res = await fetch('/api/web/image', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...foundryAuthHeaders(),
        },
        body: JSON.stringify({ url }),
        signal: sharedController.signal,
      });
      if (!res.ok) {
        let message = `Image fetch failed (HTTP ${res.status})`;
        try {
          const errData = (await res.json()) as { error?: string };
          if (errData?.error) message = errData.error;
        } catch {
          // ignore JSON parse failure
        }
        return { ok: false, error: message };
      }

      const contentType = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
      if (!contentType.startsWith('image/') || contentType.includes('svg')) {
        return { ok: false, error: `Unsupported image content type (${contentType || 'unknown'}).` };
      }

      const blob = await res.blob();
      if (!blob || blob.size === 0) {
        return { ok: false, error: 'Empty image response.' };
      }

      const blobUrl = URL.createObjectURL(blob);
      proxiedImageCache.set(url, { blobUrl, contentType });
      if (proxiedImageCache.size > MAX_PROXIED_IMAGE_CACHE) {
        const oldestKey = proxiedImageCache.keys().next().value;
        if (oldestKey !== undefined) {
          const evicted = proxiedImageCache.get(oldestKey);
          proxiedImageCache.delete(oldestKey);
          if (evicted) {
            try {
              URL.revokeObjectURL(evicted.blobUrl);
            } catch {
              // ignore
            }
          }
        }
      }
      return { ok: true, blobUrl, contentType };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : 'Failed to load image',
      };
    } finally {
      clearTimeout(timeoutId);
      proxiedImageInFlight.delete(url);
    }
  })();

  proxiedImageInFlight.set(url, loadPromise);
  return raceWithCallerAbort(loadPromise, signal);
}

export type ProxiedWebImageModelResult =
  | {
      ok: true;
      base64: string;
      mimeType: string;
      width?: number;
      height?: number;
      byteSize: number;
      blobUrl: string;
    }
  | { ok: false; error: string };

const MAX_MODEL_IMAGE_EDGE = 1024;
const MAX_MODEL_IMAGE_RAW_BYTES = 4 * 1024 * 1024;

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = typeof reader.result === 'string' ? reader.result : '';
      const commaIdx = dataUrl.indexOf(',');
      resolve(commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : '');
    };
    reader.onerror = () => reject(reader.error || new Error('Failed to encode image'));
    reader.readAsDataURL(blob);
  });
}

async function normalizeImageBlobForModel(
  blob: Blob,
  contentType: string
): Promise<{ base64: string; mimeType: string; width?: number; height?: number; byteSize: number }> {
  if (typeof document !== 'undefined' && typeof Image !== 'undefined') {
    const tempUrl = URL.createObjectURL(blob);
    try {
      const dims = await new Promise<{ img: HTMLImageElement; width: number; height: number }>(
        (resolve, reject) => {
          const img = new Image();
          img.onload = () =>
            resolve({
              img,
              width: img.naturalWidth || img.width,
              height: img.naturalHeight || img.height,
            });
          img.onerror = () => reject(new Error('Browser failed to decode image'));
          img.src = tempUrl;
        }
      );

      const { img, width, height } = dims;
      const longestEdge = Math.max(width, height);
      const needsResize = longestEdge > MAX_MODEL_IMAGE_EDGE;
      const needsReencode =
        needsResize ||
        blob.size > 512 * 1024 ||
        (contentType !== 'image/jpeg' && contentType !== 'image/png');

      if (needsReencode && width > 0 && height > 0) {
        const scale = needsResize ? MAX_MODEL_IMAGE_EDGE / longestEdge : 1;
        const targetW = Math.max(1, Math.round(width * scale));
        const targetH = Math.max(1, Math.round(height * scale));
        const canvas = document.createElement('canvas');
        canvas.width = targetW;
        canvas.height = targetH;
        const ctx = canvas.getContext('2d');
        if (ctx) {
          // Fill white behind transparent PNGs/WebPs when encoding to JPEG so dark lines stay legible
          const outMime = contentType === 'image/png' && blob.size <= 300 * 1024 ? 'image/png' : 'image/jpeg';
          if (outMime === 'image/jpeg') {
            ctx.fillStyle = '#FFFFFF';
            ctx.fillRect(0, 0, targetW, targetH);
          }
          ctx.drawImage(img, 0, 0, targetW, targetH);
          const dataUrl = canvas.toDataURL(outMime, 0.85);
          const commaIdx = dataUrl.indexOf(',');
          const b64 = commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : '';
          if (b64) {
            return {
              base64: b64,
              mimeType: outMime,
              width: targetW,
              height: targetH,
              byteSize: Math.round((b64.length * 3) / 4),
            };
          }
        }
      }

      const rawB64 = await blobToBase64(blob);
      return {
        base64: rawB64,
        mimeType: contentType || blob.type || 'image/jpeg',
        width: width || undefined,
        height: height || undefined,
        byteSize: blob.size,
      };
    } catch {
      // Fall back to direct base64 below if canvas/Image decode fails
    } finally {
      URL.revokeObjectURL(tempUrl);
    }
  }

  const base64 = await blobToBase64(blob);
  return {
    base64,
    mimeType: contentType || blob.type || 'image/jpeg',
    byteSize: blob.size,
  };
}

/**
 * Fetches a public http(s) image through Foundry's authenticated, SSRF-protected
 * `/api/web/image` proxy and normalizes/downscales it to base64 for local Ollama vision models.
 */
export async function fetchProxiedWebImageForModel(
  rawUrl: string,
  signal?: AbortSignal
): Promise<ProxiedWebImageModelResult> {
  const proxied = await fetchProxiedWebImage(rawUrl, signal);
  if (!proxied.ok) {
    return proxied;
  }

  try {
    const blobRes = await fetch(proxied.blobUrl, { signal });
    const blob = await blobRes.blob();
    if (!blob || blob.size === 0) {
      return { ok: false, error: 'Image proxy returned an empty payload.' };
    }
    if (blob.size > MAX_MODEL_IMAGE_RAW_BYTES * 4) {
      return { ok: false, error: 'Image is too large to inspect.' };
    }
    const normalized = await normalizeImageBlobForModel(blob, proxied.contentType);
    if (!normalized.base64) {
      return { ok: false, error: 'Failed to encode image bytes.' };
    }
    return {
      ok: true,
      base64: normalized.base64,
      mimeType: normalized.mimeType,
      width: normalized.width,
      height: normalized.height,
      byteSize: normalized.byteSize,
      blobUrl: proxied.blobUrl,
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Failed to decode proxied image',
    };
  }
}

