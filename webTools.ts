import dns from 'dns/promises';
import net from 'net';

export interface WebSearchResult {
  title: string;
  url: string;
  snippet: string;
}

export interface WebFetchResult {
  ok: boolean;
  url: string;
  finalUrl?: string;
  title?: string;
  contentType?: string;
  markdown?: string;
  truncated?: boolean;
  error?: string;
}

export type WebSearchTopic = 'general' | 'news';
export type WebSearchRecency = 'day' | 'week' | 'month' | 'year';

export interface WebSearchOptions {
  topic?: WebSearchTopic;
  recency?: WebSearchRecency;
}

export interface WebSearchResponse {
  ok: boolean;
  query: string;
  provider?: string;
  results: WebSearchResult[];
  error?: string;
}

const MAX_DOWNLOAD_BYTES = 1_500_000; // 1.5 MB
const MAX_REDIRECTS = 3;
const FETCH_TIMEOUT_MS = 10_000;
const USER_AGENT =
  'Mozilla/5.0 (X11; Linux x86_64; rv:132.0) Gecko/20100101 Firefox/132.0';
const API_USER_AGENT =
  'FoundryLocalStudio/1.0 (https://localhost; local coding assistant)';

function ipv4ToInt(ip: string): number | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    if (!/^\d+$/.test(part)) return null;
    const n = Number(part);
    if (n < 0 || n > 255) return null;
    value = (value << 8) | n;
  }
  return value >>> 0;
}

export function isBlockedIpAddress(rawIp: string): boolean {
  const ip = rawIp.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!ip) return true;

  // Handle IPv4-mapped IPv6 like ::ffff:127.0.0.1 or ::ffff:7f00:1
  const mappedV4 = ip.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i);
  if (mappedV4) {
    return isBlockedIpAddress(mappedV4[1]);
  }
  const mappedHex = ip.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i);
  if (mappedHex) {
    const hi = parseInt(mappedHex[1], 16);
    const lo = parseInt(mappedHex[2], 16);
    const v4 = `${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`;
    return isBlockedIpAddress(v4);
  }

  const version = net.isIP(ip);
  if (version === 4) {
    const n = ipv4ToInt(ip);
    if (n === null) return true;
    const a = (n >>> 24) & 255;
    const b = (n >>> 16) & 255;
    if (a === 0) return true; // 0.0.0.0/8
    if (a === 10) return true; // 10.0.0.0/8 private
    if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
    if (a === 127) return true; // 127.0.0.0/8 loopback
    if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local / cloud metadata
    if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 private
    if (a === 192 && b === 168) return true; // 192.168.0.0/16 private
    if (a === 192 && b === 0 && ((n >>> 8) & 255) === 0) return true; // 192.0.0.0/24
    if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 benchmark
    if (a >= 224) return true; // multicast & reserved
    return false;
  }

  if (version === 6) {
    const zoneStripped = ip.split('%')[0];
    if (zoneStripped === '::' || zoneStripped === '::1') return true;
    const firstHextet = zoneStripped.split(':')[0] || '0';
    const firstVal = parseInt(firstHextet, 16);
    if (Number.isNaN(firstVal)) return true;
    if ((firstVal & 0xfe00) === 0xfc00) return true; // fc00::/7 unique local
    if ((firstVal & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
    if ((firstVal & 0xff00) === 0xff00) return true; // ff00::/8 multicast
    if (zoneStripped.startsWith('0:') || zoneStripped.startsWith('0000:')) return true;
    return false;
  }

  return true;
}

export type LookupAllFn = (hostname: string) => Promise<Array<{ address: string }>>;

export async function validatePublicFetchUrl(
  rawUrl: string,
  lookupFn: LookupAllFn = (host) => dns.lookup(host, { all: true })
): Promise<{ ok: true; url: URL } | { ok: false; error: string }> {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return { ok: false, error: 'URL is required.' };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: 'Invalid URL format. Must start with http:// or https://.' };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, error: 'Only http:// and https:// URLs are allowed.' };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: 'URLs with embedded credentials are not allowed.' };
  }

  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    !hostname ||
    hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal') ||
    hostname === 'metadata.google.internal'
  ) {
    return { ok: false, error: 'Fetching local or internal network addresses is not allowed.' };
  }

  if (net.isIP(hostname)) {
    if (isBlockedIpAddress(hostname)) {
      return { ok: false, error: 'Fetching loopback, private, or link-local IP addresses is not allowed.' };
    }
    return { ok: true, url: parsed };
  }

  try {
    const records = await lookupFn(hostname);
    if (!records || records.length === 0) {
      return { ok: false, error: `Could not resolve hostname: ${hostname}` };
    }
    for (const rec of records) {
      if (isBlockedIpAddress(rec.address)) {
        return {
          ok: false,
          error: 'Target hostname resolves to a private, loopback, or restricted IP address.',
        };
      }
    }
  } catch {
    return { ok: false, error: `Could not resolve hostname: ${hostname}` };
  }

  return { ok: true, url: parsed };
}

export function decodeHtmlEntities(input: string): string {
  const named: Record<string, string> = {
    '&amp;': '&',
    '&lt;': '<',
    '&gt;': '>',
    '&quot;': '"',
    '&#39;': "'",
    '&apos;': "'",
    '&nbsp;': ' ',
    '&mdash;': '—',
    '&ndash;': '–',
    '&hellip;': '...',
    '&copy;': '©',
    '&middot;': '·',
  };
  return input
    .replace(/&(?:amp|lt|gt|quot|apos|nbsp|mdash|ndash|hellip|copy|middot|#39);/gi, (m) => {
      return named[m.toLowerCase()] ?? m;
    })
    .replace(/&#(\d+);/g, (_m, dec) => {
      const code = Number(dec);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : '';
    })
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : '';
    });
}

function resolveSafeHttpUrl(href: string, baseUrl?: string): string | null {
  const clean = decodeHtmlEntities(href).trim();
  if (!clean || clean.startsWith('#') || /^(?:javascript|data|vbscript):/i.test(clean)) {
    return null;
  }
  try {
    const resolved = baseUrl ? new URL(clean, baseUrl) : new URL(clean);
    if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') return null;
    return resolved.toString();
  } catch {
    return null;
  }
}

function stripTags(html: string): string {
  return decodeHtmlEntities(html.replace(/<[^>]+>/g, ' '))
    .replace(/[ \t]+/g, ' ')
    .trim();
}

export function htmlToCleanMarkdown(
  html: string,
  sourceUrl?: string
): { title: string; markdown: string } {
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch ? stripTags(titleMatch[1]) : '';

  // Prefer <main> or <article> when it contains meaningful body text
  let working = html;
  const bodyMatch = html.match(/<body[^>]*>([\s\S]*?)<\/body>/i);
  if (bodyMatch) working = bodyMatch[1];

  const mainMatch = working.match(/<(?:main|article)\b[^>]*>([\s\S]*?)<\/(?:main|article)>/i);
  if (mainMatch && stripTags(mainMatch[1]).length >= 200) {
    working = mainMatch[1];
  }

  // Remove non-content elements
  working = working
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style|noscript|svg|iframe|canvas|template|nav|footer|aside)\b[^>]*>[\s\S]*?<\/\1>/gi, '');

  // Preserve fenced code blocks before collapsing whitespace
  const codePlaceholders: string[] = [];
  working = working.replace(/<pre\b[^>]*>([\s\S]*?)<\/pre>/gi, (_m, inner) => {
    const langMatch = inner.match(/<code\b[^>]*class=["'][^"']*(?:language|lang)-([a-zA-Z0-9_+-]+)/i);
    const lang = langMatch ? langMatch[1].toLowerCase() : '';
    const codeText = decodeHtmlEntities(inner.replace(/<[^>]+>/g, '')).replace(/^\n+|\n+$/g, '');
    const token = `__FOUNDRY_CODE_BLOCK_${codePlaceholders.length}__`;
    codePlaceholders.push(`\n\n\`\`\`${lang}\n${codeText}\n\`\`\`\n\n`);
    return token;
  });

  // Inline code
  working = working.replace(/<code\b[^>]*>([\s\S]*?)<\/code>/gi, (_m, inner) => {
    const txt = stripTags(inner).replace(/`/g, "'");
    return txt ? `\`${txt}\`` : '';
  });

  // Headings
  for (let level = 1; level <= 6; level++) {
    const hashes = '#'.repeat(level);
    const re = new RegExp(`<h${level}\\b[^>]*>([\\s\\S]*?)<\\/h${level}>`, 'gi');
    working = working.replace(re, (_m, inner) => {
      const txt = stripTags(inner);
      return txt ? `\n\n${hashes} ${txt}\n\n` : '';
    });
  }

  // Links
  working = working.replace(
    /<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi,
    (_m, href, inner) => {
      const label = stripTags(inner);
      if (!label) return '';
      const resolved = resolveSafeHttpUrl(href, sourceUrl);
      return resolved ? `[${label}](${resolved})` : label;
    }
  );

  // Blockquotes, lists, breaks, paragraphs, table cells
  working = working
    .replace(/<blockquote\b[^>]*>([\s\S]*?)<\/blockquote>/gi, (_m, inner) => {
      const txt = stripTags(inner);
      return txt ? `\n\n> ${txt}\n\n` : '';
    })
    .replace(/<li\b[^>]*>([\s\S]*?)<\/li>/gi, (_m, inner) => {
      const txt = decodeHtmlEntities(inner.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
      return txt ? `\n- ${txt}` : '';
    })
    .replace(/<(?:tr)\b[^>]*>/gi, '\n')
    .replace(/<(?:td|th)\b[^>]*>([\s\S]*?)<\/(?:td|th)>/gi, (_m, inner) => {
      const txt = stripTags(inner);
      return txt ? ` ${txt} |` : '';
    })
    .replace(/<hr\b[^>]*\/?>/gi, '\n\n---\n\n')
    .replace(/<br\b[^>]*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|section|header|ul|ol|table|dl|dt|dd)>/gi, '\n\n')
    .replace(/<[^>]+>/g, '');

  working = decodeHtmlEntities(working);

  // Normalize lines while preserving code blocks
  working = working
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trimEnd())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  // Restore code blocks
  codePlaceholders.forEach((block, idx) => {
    working = working.replace(`__FOUNDRY_CODE_BLOCK_${idx}__`, block.trim());
  });

  const finalMarkdown = title && !working.startsWith('#')
    ? `# ${title}\n\n${working}`
    : working;

  return {
    title,
    markdown: finalMarkdown.replace(/\n{3,}/g, '\n\n').trim(),
  };
}

async function readResponseTextWithLimit(
  res: Response,
  maxBytes = MAX_DOWNLOAD_BYTES
): Promise<{ text: string; truncated: boolean }> {
  if (!res.body) {
    const txt = await res.text();
    if (txt.length > maxBytes) {
      return { text: txt.slice(0, maxBytes), truncated: true };
    }
    return { text: txt, truncated: false };
  }

  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let truncated = false;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    if (total + value.byteLength > maxBytes) {
      const remaining = Math.max(0, maxBytes - total);
      if (remaining > 0) {
        chunks.push(value.subarray(0, remaining));
      }
      truncated = true;
      await reader.cancel().catch(() => {});
      break;
    }
    chunks.push(value);
    total += value.byteLength;
  }

  const merged = Buffer.concat(chunks.map((c) => Buffer.from(c)));
  return { text: merged.toString('utf-8'), truncated };
}

export async function fetchPublicUrlAsMarkdown(
  rawUrl: string,
  options?: {
    maxChars?: number;
    lookupFn?: LookupAllFn;
    fetchFn?: typeof fetch;
  }
): Promise<WebFetchResult> {
  const maxChars = Math.max(500, Math.min(30_000, Number(options?.maxChars || 14_000)));
  const fetchFn = options?.fetchFn || fetch;
  const lookupFn = options?.lookupFn;

  let currentUrl = rawUrl.trim();
  let redirects = 0;

  while (true) {
    const validation = await validatePublicFetchUrl(currentUrl, lookupFn);
    if (!validation.ok) {
      return { ok: false, url: rawUrl, error: validation.error };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

    try {
      const res = await fetchFn(validation.url.toString(), {
        method: 'GET',
        redirect: 'manual',
        headers: {
          'User-Agent': USER_AGENT,
          Accept: 'text/html, text/markdown, text/plain, application/json;q=0.9, */*;q=0.5',
        },
        signal: controller.signal,
      });
      clearTimeout(timer);

      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get('location');
        if (!location) {
          return { ok: false, url: rawUrl, error: `Redirect response (${res.status}) missing Location header.` };
        }
        if (redirects >= MAX_REDIRECTS) {
          return { ok: false, url: rawUrl, error: 'Too many redirects.' };
        }
        currentUrl = new URL(location, validation.url).toString();
        redirects += 1;
        continue;
      }

      if (!res.ok) {
        return {
          ok: false,
          url: rawUrl,
          finalUrl: validation.url.toString(),
          error: `Remote server returned HTTP ${res.status}.`,
        };
      }

      const contentType = (res.headers.get('content-type') || 'text/plain').toLowerCase();
      const mimeType = contentType.split(';')[0].trim();
      if (
        /^(?:image|audio|video|font)\//.test(mimeType) ||
        /^application\/(?:octet-stream|pdf|zip|gzip|x-tar|wasm|vnd\.)/.test(mimeType)
      ) {
        return {
          ok: false,
          url: rawUrl,
          finalUrl: validation.url.toString(),
          error: `Unsupported binary content type (${mimeType}). Only HTML, Markdown, JSON, and plain text pages can be fetched.`,
        };
      }
      const { text, truncated: bodyTruncated } = await readResponseTextWithLimit(res);

      let title = '';
      let markdown = '';

      if (contentType.includes('text/html') || contentType.includes('application/xhtml')) {
        const converted = htmlToCleanMarkdown(text, validation.url.toString());
        title = converted.title;
        markdown = converted.markdown;
      } else if (contentType.includes('application/json')) {
        try {
          markdown = `\`\`\`json\n${JSON.stringify(JSON.parse(text), null, 2)}\n\`\`\``;
        } catch {
          markdown = text.trim();
        }
      } else {
        markdown = text.trim();
      }

      const charTruncated = markdown.length > maxChars;
      const clipped = charTruncated
        ? `${markdown.slice(0, maxChars)}\n\n...[truncated at ${maxChars} chars]`
        : markdown;

      return {
        ok: true,
        url: rawUrl,
        finalUrl: validation.url.toString(),
        title: title || validation.url.hostname,
        contentType: contentType.split(';')[0].trim(),
        markdown: clipped,
        truncated: bodyTruncated || charTruncated,
      };
    } catch (err) {
      clearTimeout(timer);
      const msg =
        (err as Error)?.name === 'AbortError'
          ? 'Request timed out after 10s.'
          : err instanceof Error
          ? err.message
          : 'Failed to fetch URL.';
      return { ok: false, url: rawUrl, error: msg };
    }
  }
}

function extractDuckDuckGoTargetUrl(rawHref: string): string | null {
  const clean = decodeHtmlEntities(rawHref).trim();
  if (!clean) return null;
  try {
    const normalized = clean.startsWith('//') ? `https:${clean}` : clean;
    const parsed = new URL(normalized, 'https://duckduckgo.com');
    const uddg = parsed.searchParams.get('uddg');
    const target = uddg ? decodeURIComponent(uddg) : parsed.toString();
    const finalUrl = new URL(target);
    if (finalUrl.protocol !== 'http:' && finalUrl.protocol !== 'https:') return null;
    if (finalUrl.hostname.endsWith('duckduckgo.com') && finalUrl.pathname.startsWith('/y.js')) {
      return null;
    }
    return finalUrl.toString();
  } catch {
    return null;
  }
}

function extractAnchorMatchesByClass(
  html: string,
  classNeedle: string
): Array<{ href: string; title: string; index: number }> {
  const matches: Array<{ href: string; title: string; index: number }> = [];
  const anchorRegex = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  let m: RegExpExecArray | null;
  while ((m = anchorRegex.exec(html)) !== null) {
    const attrs = m[1];
    const classMatch = attrs.match(/\bclass=["']([^"']*)["']/i);
    if (!classMatch || !classMatch[1].includes(classNeedle)) continue;
    const hrefMatch = attrs.match(/\bhref=["']([^"']+)["']/i);
    if (!hrefMatch) continue;
    matches.push({ href: hrefMatch[1], title: stripTags(m[2]), index: m.index });
  }
  return matches;
}

export function parseDuckDuckGoHtmlResults(html: string, maxResults = 6): WebSearchResult[] {
  const results: WebSearchResult[] = [];
  const seen = new Set<string>();

  // Standard html.duckduckgo.com result links + snippets
  const matches = extractAnchorMatchesByClass(html, 'result__a');

  for (let i = 0; i < matches.length && results.length < maxResults; i++) {
    const cur = matches[i];
    const nextIdx = i + 1 < matches.length ? matches[i + 1].index : html.length;
    const block = html.slice(cur.index, Math.min(nextIdx, cur.index + 2500));
    const snippetMatch = block.match(
      /<(?:a|div|span)\b[^>]*class=["'][^"']*result__snippet[^"']*["'][^>]*>([\s\S]*?)<\/(?:a|div|span)>/i
    );
    const url = extractDuckDuckGoTargetUrl(cur.href);
    if (!url || !cur.title || seen.has(url)) continue;
    seen.add(url);
    results.push({
      title: cur.title,
      url,
      snippet: snippetMatch ? stripTags(snippetMatch[1]) : '',
    });
  }

  // Fallback parser for lite.duckduckgo.com layout
  if (results.length === 0) {
    const liteMatches = extractAnchorMatchesByClass(html, 'result-link');
    for (let i = 0; i < liteMatches.length && results.length < maxResults; i++) {
      const cur = liteMatches[i];
      const nextIdx = i + 1 < liteMatches.length ? liteMatches[i + 1].index : html.length;
      const block = html.slice(cur.index, Math.min(nextIdx, cur.index + 2000));
      const snippetMatch = block.match(
        /<td\b[^>]*class=["'][^"']*result-snippet[^"']*["'][^>]*>([\s\S]*?)<\/td>/i
      );
      const url = extractDuckDuckGoTargetUrl(cur.href);
      if (!url || !cur.title || seen.has(url)) continue;
      seen.add(url);
      results.push({
        title: cur.title,
        url,
        snippet: snippetMatch ? stripTags(snippetMatch[1]) : '',
      });
    }
  }

  return results;
}

interface ProviderSearchBucket {
  provider: string;
  ok: boolean;
  results: WebSearchResult[];
}

function normalizeUrlForDedup(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    parsed.hash = '';
    const pathname = parsed.pathname.length > 1 ? parsed.pathname.replace(/\/+$/, '') : parsed.pathname;
    return `${parsed.protocol}//${parsed.hostname.toLowerCase()}${parsed.port ? `:${parsed.port}` : ''}${pathname}${parsed.search}`;
  } catch {
    return rawUrl;
  }
}

export function interleaveSearchResults(
  buckets: Array<{ provider: string; results: WebSearchResult[] }>,
  limit: number
): { results: WebSearchResult[]; providers: string[] } {
  const results: WebSearchResult[] = [];
  const seen = new Set<string>();
  const usedProviders = new Set<string>();
  const cursors = buckets.map(() => 0);

  let progressed = true;
  while (results.length < limit && progressed) {
    progressed = false;
    for (let b = 0; b < buckets.length && results.length < limit; b++) {
      const bucket = buckets[b];
      while (cursors[b] < bucket.results.length) {
        const candidate = bucket.results[cursors[b]++];
        const safeUrl = resolveSafeHttpUrl(candidate.url);
        const title = candidate.title.trim();
        if (!safeUrl || !title) continue;
        const key = normalizeUrlForDedup(safeUrl);
        if (seen.has(key)) continue;
        seen.add(key);
        usedProviders.add(bucket.provider);
        results.push({
          title,
          url: safeUrl,
          snippet: candidate.snippet.trim(),
        });
        progressed = true;
        break;
      }
    }
  }

  return { results, providers: Array.from(usedProviders) };
}

async function fetchJsonWithTimeout(
  url: string,
  fetchFn: typeof fetch,
  timeoutMs = 5500
): Promise<{ ok: boolean; status: number; data: unknown }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchFn(url, {
      method: 'GET',
      headers: {
        'User-Agent': API_USER_AGENT,
        Accept: 'application/json',
      },
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!res.ok) {
      return { ok: false, status: res.status, data: null };
    }
    const data = await res.json();
    return { ok: true, status: res.status, data };
  } catch {
    clearTimeout(timer);
    return { ok: false, status: 0, data: null };
  }
}

async function searchDuckDuckGoInstant(
  encodedQuery: string,
  query: string,
  limit: number,
  fetchFn: typeof fetch
): Promise<ProviderSearchBucket> {
  const res = await fetchJsonWithTimeout(
    `https://api.duckduckgo.com/?q=${encodedQuery}&format=json&no_html=1&skip_disambig=1`,
    fetchFn
  );
  if (!res.ok || !res.data || typeof res.data !== 'object') {
    return { provider: 'duckduckgo-instant', ok: false, results: [] };
  }
  const data = res.data as {
    Heading?: string;
    AbstractText?: string;
    AbstractURL?: string;
    RelatedTopics?: Array<{
      Text?: string;
      FirstURL?: string;
      Topics?: Array<{ Text?: string; FirstURL?: string }>;
    }>;
  };
  const results: WebSearchResult[] = [];
  if (data.AbstractText && data.AbstractURL) {
    const url = resolveSafeHttpUrl(data.AbstractURL);
    if (url) {
      results.push({
        title: stripTags(data.Heading || query),
        url,
        snippet: stripTags(data.AbstractText),
      });
    }
  }
  const flatTopics: Array<{ Text?: string; FirstURL?: string }> = [];
  for (const topic of data.RelatedTopics || []) {
    if (Array.isArray(topic.Topics)) {
      flatTopics.push(...topic.Topics);
    } else {
      flatTopics.push(topic);
    }
  }
  for (const topic of flatTopics) {
    if (results.length >= limit) break;
    if (topic.FirstURL && topic.Text) {
      const url = resolveSafeHttpUrl(topic.FirstURL);
      if (url) {
        const cleanText = stripTags(topic.Text);
        results.push({
          title: cleanText.split(' - ')[0].slice(0, 90),
          url,
          snippet: cleanText,
        });
      }
    }
  }
  return { provider: 'duckduckgo-instant', ok: true, results };
}

const SEARCH_STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'from', 'that', 'this', 'what', 'when', 'where',
  'which', 'who', 'why', 'how', 'are', 'was', 'were', 'has', 'have', 'had',
  'can', 'could', 'would', 'should', 'into', 'onto', 'about', 'after', 'before',
  'latest', 'current', 'best', 'new', 'top', 'version', 'guide', 'tutorial',
]);

function extractMeaningfulQueryTerms(query: string): string[] {
  return query
    .toLowerCase()
    .split(/[^a-z0-9+#.-]+/)
    .filter((t) => t.length >= 3 && !SEARCH_STOPWORDS.has(t));
}

async function searchMdnDocs(
  encodedQuery: string,
  rawQuery: string,
  limit: number,
  fetchFn: typeof fetch
): Promise<ProviderSearchBucket> {
  const size = Math.min(limit, 4);
  const res = await fetchJsonWithTimeout(
    `https://developer.mozilla.org/api/v1/search?q=${encodedQuery}&size=${size}`,
    fetchFn
  );
  if (!res.ok || !res.data || typeof res.data !== 'object') {
    return { provider: 'mdn', ok: false, results: [] };
  }
  const data = res.data as {
    documents?: Array<{ title?: string; mdn_url?: string; summary?: string }>;
  };
  const meaningfulTerms = extractMeaningfulQueryTerms(rawQuery);
  const results: WebSearchResult[] = [];
  for (const doc of data.documents || []) {
    if (results.length >= size) break;
    if (!doc.title || !doc.mdn_url) continue;
    const url = resolveSafeHttpUrl(doc.mdn_url, 'https://developer.mozilla.org');
    if (!url) continue;
    const cleanTitle = stripTags(doc.title);
    const cleanSummary = stripTags(doc.summary || '');
    // Filter out loose stopword-only MDN hits (e.g. JS "in" operator for "weather in tokyo")
    if (meaningfulTerms.length > 0) {
      const haystack = `${cleanTitle} ${doc.mdn_url} ${cleanSummary}`.toLowerCase();
      const matchedCount = meaningfulTerms.filter((term) => haystack.includes(term)).length;
      const requiredMatches = meaningfulTerms.length >= 3 ? 2 : 1;
      if (matchedCount < requiredMatches) continue;
    }
    results.push({
      title: `${cleanTitle} — MDN Web Docs`,
      url,
      snippet: cleanSummary,
    });
  }
  return { provider: 'mdn', ok: true, results };
}

async function searchStackOverflow(
  encodedQuery: string,
  limit: number,
  fetchFn: typeof fetch
): Promise<ProviderSearchBucket> {
  const pageSize = Math.min(limit, 5);
  const res = await fetchJsonWithTimeout(
    `https://api.stackexchange.com/2.3/search/excerpts?order=desc&sort=relevance&q=${encodedQuery}&site=stackoverflow&pagesize=${pageSize}`,
    fetchFn
  );
  if (!res.ok || !res.data || typeof res.data !== 'object') {
    return { provider: 'stackoverflow', ok: false, results: [] };
  }
  const data = res.data as {
    items?: Array<{
      item_type?: string;
      question_id?: number;
      answer_id?: number;
      title?: string;
      link?: string;
      excerpt?: string;
      tags?: string[];
      score?: number;
      answer_count?: number;
      is_answered?: boolean;
    }>;
  };
  const results: WebSearchResult[] = [];
  for (const item of data.items || []) {
    if (results.length >= pageSize) break;
    if (!item.title) continue;
    const derivedLink =
      item.link ||
      (item.item_type === 'answer' && item.answer_id
        ? `https://stackoverflow.com/a/${item.answer_id}`
        : item.question_id
          ? `https://stackoverflow.com/questions/${item.question_id}`
          : '');
    const url = resolveSafeHttpUrl(derivedLink);
    if (!url) continue;
    const meta: string[] = ['Stack Overflow'];
    if (item.is_answered) meta.push('Answered');
    if (typeof item.score === 'number') meta.push(`${item.score} votes`);
    if (typeof item.answer_count === 'number') {
      meta.push(`${item.answer_count} ${item.answer_count === 1 ? 'answer' : 'answers'}`);
    }
    if (Array.isArray(item.tags) && item.tags.length > 0) {
      meta.push(`Tags: ${item.tags.slice(0, 4).join(', ')}`);
    }
    const cleanExcerpt = item.excerpt
      ? decodeHtmlEntities(stripTags(item.excerpt)).replace(/\s+/g, ' ').trim().slice(0, 260)
      : '';
    results.push({
      title: decodeHtmlEntities(stripTags(item.title)),
      url,
      snippet: cleanExcerpt ? `${cleanExcerpt} (${meta.join(' · ')})` : meta.join(' · '),
    });
  }
  return { provider: 'stackoverflow', ok: true, results };
}

async function searchWikipediaFullText(
  encodedQuery: string,
  limit: number,
  fetchFn: typeof fetch
): Promise<ProviderSearchBucket> {
  const srLimit = Math.min(limit, 5);
  const res = await fetchJsonWithTimeout(
    `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodedQuery}&srlimit=${srLimit}&utf8=1&format=json`,
    fetchFn
  );
  if (!res.ok || !res.data) {
    return { provider: 'wikipedia', ok: false, results: [] };
  }

  const results: WebSearchResult[] = [];
  if (Array.isArray(res.data)) {
    // Support OpenSearch tuple format if returned
    const titles = Array.isArray(res.data[1]) ? (res.data[1] as string[]) : [];
    const descriptions = Array.isArray(res.data[2]) ? (res.data[2] as string[]) : [];
    const urls = Array.isArray(res.data[3]) ? (res.data[3] as string[]) : [];
    for (let i = 0; i < titles.length && results.length < srLimit; i++) {
      const url = resolveSafeHttpUrl(urls[i] || '');
      if (url && titles[i]) {
        results.push({
          title: stripTags(titles[i]),
          url,
          snippet: stripTags(descriptions[i] || `Wikipedia article for ${titles[i]}`),
        });
      }
    }
  } else if (typeof res.data === 'object') {
    const data = res.data as {
      query?: { search?: Array<{ title?: string; snippet?: string }> };
    };
    for (const entry of data.query?.search || []) {
      if (results.length >= srLimit) break;
      if (!entry.title) continue;
      const slug = encodeURIComponent(entry.title.replace(/ /g, '_'));
      const url = resolveSafeHttpUrl(`https://en.wikipedia.org/wiki/${slug}`);
      if (!url) continue;
      results.push({
        title: stripTags(entry.title),
        url,
        snippet: stripTags(entry.snippet || `Wikipedia article for ${entry.title}`),
      });
    }
  }

  return { provider: 'wikipedia', ok: true, results };
}

async function searchHackerNews(
  encodedQuery: string,
  limit: number,
  fetchFn: typeof fetch
): Promise<ProviderSearchBucket> {
  const hitsPerPage = Math.min(limit, 5);
  const res = await fetchJsonWithTimeout(
    `https://hn.algolia.com/api/v1/search?query=${encodedQuery}&tags=story&hitsPerPage=${hitsPerPage}`,
    fetchFn
  );
  if (!res.ok || !res.data || typeof res.data !== 'object') {
    return { provider: 'hackernews', ok: false, results: [] };
  }
  const data = res.data as {
    hits?: Array<{
      objectID?: string;
      title?: string;
      url?: string;
      points?: number;
      num_comments?: number;
      story_text?: string;
    }>;
  };
  const results: WebSearchResult[] = [];
  for (const hit of data.hits || []) {
    if (results.length >= hitsPerPage) break;
    if (!hit.title) continue;
    const fallbackItemUrl = hit.objectID
      ? `https://news.ycombinator.com/item?id=${encodeURIComponent(hit.objectID)}`
      : '';
    const url = resolveSafeHttpUrl(hit.url || fallbackItemUrl);
    if (!url) continue;
    const meta: string[] = ['Hacker News'];
    if (typeof hit.points === 'number') meta.push(`${hit.points} points`);
    if (typeof hit.num_comments === 'number') meta.push(`${hit.num_comments} comments`);
    const excerpt = hit.story_text ? stripTags(hit.story_text).slice(0, 180) : '';
    results.push({
      title: stripTags(hit.title),
      url,
      snippet: excerpt ? `${excerpt} (${meta.join(' · ')})` : meta.join(' · '),
    });
  }
  return { provider: 'hackernews', ok: true, results };
}

const DDG_RECENCY_MAP: Record<WebSearchRecency, string> = {
  day: 'd',
  week: 'w',
  month: 'm',
  year: 'y',
};

const GNEWS_WHEN_MAP: Record<WebSearchRecency, string> = {
  day: '1d',
  week: '7d',
  month: '30d',
  year: '1y',
};

export function isNewsLikeQuery(query: string): boolean {
  return /\b(news|headlines|breaking|current events|world news|top stories|today'?s news|latest news|what happened|happening today|recent news)\b/i.test(
    query
  );
}

function isGenericNewsQuery(query: string): boolean {
  const cleaned = query
    .toLowerCase()
    .replace(/\b(the|today|today's|latest|current|breaking|top|recent|world|global|international|daily|summary|headlines|news|stories|updates|what|is|are|in|of|for|search|find|give|me)\b/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
  return cleaned.length === 0;
}

function extractXmlTagText(block: string, tag: string): string {
  const m = block.match(new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)<\\/${tag}>`, 'i'));
  if (!m) return '';
  const inner = m[1].replace(/^<!\[CDATA\[([\s\S]*?)\]\]>$/, '$1');
  return decodeHtmlEntities(stripTags(inner)).trim();
}

export function parseGoogleNewsRss(xml: string, maxResults = 6): WebSearchResult[] {
  const items: Array<{ title: string; url: string; snippet: string; ts: number }> = [];
  const itemRegex = /<item\b[^>]*>([\s\S]*?)<\/item>/gi;
  let m: RegExpExecArray | null;
  while ((m = itemRegex.exec(xml)) !== null) {
    const block = m[1];
    const title = extractXmlTagText(block, 'title');
    const link = extractXmlTagText(block, 'link');
    const pubDate = extractXmlTagText(block, 'pubDate');
    const source = extractXmlTagText(block, 'source');
    const url = resolveSafeHttpUrl(link);
    if (!title || !url) continue;
    const parsedTs = pubDate ? Date.parse(pubDate) : NaN;
    const ts = Number.isFinite(parsedTs) ? parsedTs : 0;
    const meta: string[] = [];
    if (pubDate) meta.push(`Published: ${pubDate}`);
    if (source) meta.push(`Source: ${source}`);
    items.push({
      title,
      url,
      snippet: meta.join(' · ') || 'Google News headline',
      ts,
    });
  }

  // Sort newest headlines first so the model always sees today's news at the top
  items.sort((a, b) => b.ts - a.ts);
  const seen = new Set<string>();
  const out: WebSearchResult[] = [];
  for (const item of items) {
    if (out.length >= maxResults) break;
    const key = normalizeUrlForDedup(item.url);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ title: item.title, url: item.url, snippet: item.snippet });
  }
  return out;
}

async function searchGoogleNewsRss(
  query: string,
  limit: number,
  recency: WebSearchRecency | undefined,
  fetchFn: typeof fetch
): Promise<ProviderSearchBucket> {
  const isGeneric = isGenericNewsQuery(query);
  const isWorld = /\b(world|global|international|geopolitics)\b/i.test(query);
  const whenWindow = GNEWS_WHEN_MAP[recency || 'week'];
  const url = isGeneric
    ? isWorld
      ? 'https://news.google.com/rss/headlines/section/topic/WORLD?hl=en-US&gl=US&ceid=US:en'
      : 'https://news.google.com/rss?hl=en-US&gl=US&ceid=US:en'
    : `https://news.google.com/rss/search?q=${encodeURIComponent(`${query} when:${whenWindow}`)}&hl=en-US&gl=US&ceid=US:en`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6500);
  try {
    const res = await fetchFn(url, {
      method: 'GET',
      headers: {
        'User-Agent': USER_AGENT,
        Accept: 'application/rss+xml, application/xml, text/xml;q=0.9, */*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.9',
      },
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!res.ok) {
      return { provider: 'google-news', ok: false, results: [] };
    }
    const xml = await res.text();
    return {
      provider: 'google-news',
      ok: true,
      results: parseGoogleNewsRss(xml, limit),
    };
  } catch {
    clearTimeout(timer);
    return { provider: 'google-news', ok: false, results: [] };
  }
}

async function searchDuckDuckGoHtml(
  encoded: string,
  limit: number,
  recency: WebSearchRecency | undefined,
  fetchFn: typeof fetch
): Promise<{ provider: string; results: WebSearchResult[] } | null> {
  const dfParam = recency ? `&df=${DDG_RECENCY_MAP[recency]}` : '';
  let ddgChallenged = false;
  for (const candidate of [
    { name: 'duckduckgo-html', url: `https://html.duckduckgo.com/html/?q=${encoded}${dfParam}`, timeoutMs: 6500 },
    { name: 'duckduckgo-lite', url: `https://lite.duckduckgo.com/lite/?q=${encoded}${dfParam}`, timeoutMs: 4500 },
  ]) {
    if (ddgChallenged) break;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), candidate.timeoutMs);
    try {
      const res = await fetchFn(candidate.url, {
        method: 'GET',
        headers: {
          'User-Agent': USER_AGENT,
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'en-US,en;q=0.9',
        },
        signal: controller.signal,
      });
      clearTimeout(timer);
      if (res.status === 202) {
        ddgChallenged = true;
        break;
      }
      if (res.status === 200) {
        const html = await res.text();
        const parsed = parseDuckDuckGoHtmlResults(html, limit);
        if (parsed.length > 0) {
          return { provider: candidate.name, results: parsed };
        }
      }
    } catch {
      clearTimeout(timer);
    }
  }
  return null;
}

export async function searchWebFree(
  rawQuery: string,
  maxResults = 6,
  fetchFn: typeof fetch = fetch,
  options?: WebSearchOptions
): Promise<WebSearchResponse> {
  const query = rawQuery.trim();
  const limit = Math.max(1, Math.min(10, Number(maxResults || 6)));
  if (!query) {
    return { ok: false, query: '', results: [], error: 'Search query is required.' };
  }

  const encoded = encodeURIComponent(query);
  const newsMode = options?.topic === 'news' || isNewsLikeQuery(query);
  const effectiveRecency: WebSearchRecency | undefined = options?.recency || (newsMode ? 'week' : undefined);

  // 0. For news/current-events queries, run real-time Google News RSS (sorted newest-first with pubDate)
  //    in parallel with recency-filtered DuckDuckGo HTML (for direct fetchable publisher links).
  if (newsMode) {
    const [newsBucket, ddgMatch] = await Promise.all([
      searchGoogleNewsRss(query, limit, effectiveRecency, fetchFn),
      searchDuckDuckGoHtml(encoded, Math.min(limit, 4), effectiveRecency, fetchFn),
    ]);
    const newsBuckets: Array<{ provider: string; results: WebSearchResult[] }> = [newsBucket];
    if (ddgMatch && ddgMatch.results.length > 0) {
      newsBuckets.push({ provider: ddgMatch.provider, results: ddgMatch.results });
    }
    const { results, providers } = interleaveSearchResults(newsBuckets, limit);
    if (results.length > 0) {
      return {
        ok: true,
        query,
        provider: providers.join('+'),
        results,
      };
    }
  }

  // 1. Primary general-web search via DuckDuckGo HTML (free, no API key).
  const ddgResult = await searchDuckDuckGoHtml(encoded, limit, effectiveRecency, fetchFn);
  if (ddgResult && ddgResult.results.length > 0) {
    return { ok: true, query, provider: ddgResult.provider, results: ddgResult.results };
  }

  // 2. Fallback: parallel aggregation across verified free zero-key official JSON APIs
  const buckets = await Promise.all([
    searchDuckDuckGoInstant(encoded, query, limit, fetchFn),
    searchStackOverflow(encoded, limit, fetchFn),
    searchWikipediaFullText(encoded, limit, fetchFn),
    searchHackerNews(encoded, limit, fetchFn),
    searchMdnDocs(encoded, query, limit, fetchFn),
  ]);

  const anyProviderSucceeded = buckets.some((b) => b.ok);
  const { results, providers } = interleaveSearchResults(buckets, limit);

  if (results.length > 0) {
    return {
      ok: true,
      query,
      provider: providers.join('+'),
      results,
    };
  }

  if (anyProviderSucceeded) {
    return {
      ok: true,
      query,
      provider: 'multi-search',
      results: [],
    };
  }

  return {
    ok: false,
    query,
    results: [],
    error: 'Search providers are unreachable offline or temporarily unavailable.',
  };
}
