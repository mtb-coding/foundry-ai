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
