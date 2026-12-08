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

export async function fetchProxiedWebImage(
  rawUrl: string,
  signal?: AbortSignal
): Promise<ProxiedWebImageResult> {
  const url = rawUrl.trim();
  if (!/^https?:\/\//i.test(url)) {
    return { ok: false, error: 'Only public http(s) image URLs are supported.' };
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
    return existingPromise;
  }

  const loadPromise: Promise<ProxiedWebImageResult> = (async () => {
    try {
      const res = await fetch('/api/web/image', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...foundryAuthHeaders(),
        },
        body: JSON.stringify({ url }),
        signal,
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
      proxiedImageInFlight.delete(url);
    }
  })();

  proxiedImageInFlight.set(url, loadPromise);
  return loadPromise;
}
