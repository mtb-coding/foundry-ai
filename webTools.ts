import dns from 'dns/promises';
import fs from 'fs';
import net from 'net';
import tls from 'tls';

export interface NodeCaTrustResult {
  applied: boolean;
  totalCerts: number;
  defaultCerts: number;
  systemCerts: number;
  envCerts: number;
}

const PEM_CERT_BLOCK_RE = /-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g;
let cachedCaTrustResult: NodeCaTrustResult | null = null;

function extractPemCertificatesFromFile(filePath: string): string[] {
  try {
    const trimmed = filePath.trim();
    if (!trimmed || !fs.existsSync(trimmed)) return [];
    const stat = fs.statSync(trimmed);
    if (!stat.isFile() || stat.size > 10 * 1024 * 1024) return [];
    const content = fs.readFileSync(trimmed, 'utf8');
    const matches = content.match(PEM_CERT_BLOCK_RE);
    return matches ? matches.map((m) => m.trim()) : [];
  } catch {
    return [];
  }
}

/**
 * Merges Node's bundled CA certificates with the host OS trust store (`tls.getCACertificates('system')`)
 * and any custom CA bundles specified via `SSL_CERT_FILE`, `REQUESTS_CA_BUNDLE`, or `NODE_EXTRA_CA_CERTS`.
 * Strictly preserves full TLS certificate verification (never disables `rejectUnauthorized`).
 */
export function ensureNodeSystemCaCertificates(options?: {
  force?: boolean;
  env?: NodeJS.ProcessEnv;
}): NodeCaTrustResult {
  if (cachedCaTrustResult && !options?.force) {
    return cachedCaTrustResult;
  }

  const tlsExt = tls as typeof tls & {
    getCACertificates?: (type?: 'default' | 'system' | 'bundled' | 'extra') => string[];
    setDefaultCACertificates?: (certs: readonly string[]) => void;
  };

  if (
    typeof tlsExt.getCACertificates !== 'function' ||
    typeof tlsExt.setDefaultCACertificates !== 'function'
  ) {
    const result: NodeCaTrustResult = {
      applied: false,
      totalCerts: 0,
      defaultCerts: 0,
      systemCerts: 0,
      envCerts: 0,
    };
    if (!options?.force) cachedCaTrustResult = result;
    return result;
  }

  const env = options?.env || process.env;
  const seen = new Set<string>();
  const merged: string[] = [];
  const addCerts = (list: readonly string[]): number => {
    let added = 0;
    for (const raw of list) {
      const normalized = raw.trim();
      if (!normalized || seen.has(normalized)) continue;
      seen.add(normalized);
      merged.push(normalized);
      added += 1;
    }
    return added;
  };

  let defaultCerts = 0;
  let systemCerts = 0;
  let envCerts = 0;

  try {
    defaultCerts = addCerts(tlsExt.getCACertificates('default') || []);
  } catch {
    // ignore if unavailable
  }
  try {
    systemCerts = addCerts(tlsExt.getCACertificates('system') || []);
  } catch {
    // ignore on platforms without OS trust store access
  }

  for (const key of ['SSL_CERT_FILE', 'REQUESTS_CA_BUNDLE', 'NODE_EXTRA_CA_CERTS']) {
    const rawPath = env[key];
    if (rawPath) {
      envCerts += addCerts(extractPemCertificatesFromFile(rawPath));
    }
  }

  let applied = false;
  if (merged.length > 0 && (systemCerts > 0 || envCerts > 0)) {
    try {
      tlsExt.setDefaultCACertificates(merged);
      applied = true;
    } catch {
      applied = false;
    }
  }

  const result: NodeCaTrustResult = {
    applied,
    totalCerts: merged.length,
    defaultCerts,
    systemCerts,
    envCerts,
  };
  if (!options?.force) cachedCaTrustResult = result;
  return result;
}

// Automatically align Node's TLS trust store with OS/system root CAs on module load.
ensureNodeSystemCaCertificates();

export interface WebSearchResult {
  title: string;
  url: string;
  snippet: string;
}

export interface ExtractedWebImage {
  url: string;
  alt: string;
}

export interface WebFetchResult {
  ok: boolean;
  url: string;
  finalUrl?: string;
  title?: string;
  contentType?: string;
  markdown?: string;
  isImage?: boolean;
  images?: ExtractedWebImage[];
  truncated?: boolean;
  error?: string;
}

export interface WebImageResult {
  title: string;
  imageUrl: string;
  thumbnailUrl?: string;
  sourceUrl: string;
  width?: number;
  height?: number;
  attribution?: string;
  provider?: string;
}

export interface WebImageSearchResponse {
  ok: boolean;
  query: string;
  provider?: string;
  images: WebImageResult[];
  error?: string;
}

export type WebImageProxyResult =
  | { ok: true; finalUrl: string; contentType: string; buffer: Buffer }
  | { ok: false; status: number; error: string };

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
const MAX_WEB_IMAGE_BYTES = 5 * 1024 * 1024; // 5 MB
const MAX_REDIRECTS = 3;
const FETCH_TIMEOUT_MS = 10_000;
const USER_AGENT =
  'Mozilla/5.0 (X11; Linux x86_64; rv:132.0) Gecko/20100101 Firefox/132.0';
const API_USER_AGENT =
  'FoundryLocalStudio/1.0 (https://github.com/mtb-coding/foundry-ai; local coding assistant)';

const SAFE_RASTER_IMAGE_MIMES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/gif',
  'image/webp',
  'image/avif',
  'image/bmp',
  'image/x-icon',
  'image/vnd.microsoft.icon',
]);

export function normalizeSafeImageMime(rawContentType: string | null | undefined): string | null {
  const mime = (rawContentType || '').toLowerCase().split(';')[0].trim();
  if (!SAFE_RASTER_IMAGE_MIMES.has(mime)) return null;
  return mime === 'image/jpg' ? 'image/jpeg' : mime;
}

function sanitizeMarkdownAlt(raw: string | undefined, fallback = 'Web image'): string {
  const cleaned = decodeHtmlEntities(raw || '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/[[\]()]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return (cleaned || fallback).slice(0, 140);
}

function deriveImageTitleFromUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    const segment = decodeURIComponent(parsed.pathname.split('/').filter(Boolean).pop() || '');
    const stem = segment.replace(/\.[a-z0-9]{2,5}$/i, '').replace(/[_+-]+/g, ' ').trim();
    if (stem && stem.length >= 2) {
      return sanitizeMarkdownAlt(stem, parsed.hostname);
    }
    return parsed.hostname;
  } catch {
    return 'Web image';
  }
}

function isLikelyUnsafeOrNonRasterImageUrl(url: string): boolean {
  const lower = url.toLowerCase();
  const pathPart = lower.split(/[?#]/)[0];
  if (/\.(?:svg|svgz|tif|tiff|pdf|ogg|ogv|webm|mp4|mp3|wav|ico)$/i.test(pathPart)) {
    return true;
  }
  return false;
}

function isLikelyDecorativeOrTrackingImage(
  url: string,
  widthAttr?: string,
  heightAttr?: string
): boolean {
  if (isLikelyUnsafeOrNonRasterImageUrl(url)) return true;
  const lower = url.toLowerCase();
  if (
    /(?:1x1|spacer|pixel|beacon|blank\.gif|transparent\.gif|doubleclick\.net|googlesyndication|facebook\.com\/tr|analytics|tracking|gravatar\.com\/avatar|emoji|twemoji|s\.w\.org\/images\/core\/emoji|(?:^|[/_-])(?:grey[-_]?)?placeholder(?:\.[a-z0-9]+)?(?:[?#]|$)|loading[-_]?spinner)/i.test(
      lower
    )
  ) {
    return true;
  }
  const parseDim = (val?: string): number | null => {
    if (!val) return null;
    const m = val.trim().match(/^(\d+(?:\.\d+)?)(?:px)?$/i);
    return m ? Number(m[1]) : null;
  };
  const w = parseDim(widthAttr);
  const h = parseDim(heightAttr);
  if ((w !== null && w < 48) || (h !== null && h < 48)) {
    return true;
  }
  return false;
}

function extractAttrValue(attrs: string, name: string): string | undefined {
  const re = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'=<>` + '`' + `]+))`, 'i');
  const match = attrs.match(re);
  if (!match) return undefined;
  return decodeHtmlEntities(match[1] ?? match[2] ?? match[3] ?? '').trim();
}

function pickUrlFromSrcset(srcset: string | undefined, sourceUrl?: string): string | null {
  if (!srcset) return null;
  const candidates = srcset
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const tokens = part.split(/\s+/);
      const raw = tokens[0] || '';
      const descriptor = tokens[1] || '';
      const widthMatch = descriptor.match(/^(\d+)w$/i);
      const densityMatch = descriptor.match(/^(\d+(?:\.\d+)?)x$/i);
      const score = widthMatch
        ? Number(widthMatch[1])
        : densityMatch
        ? Number(densityMatch[1]) * 600
        : 400;
      return { raw, score };
    })
    .sort((a, b) => Math.abs(a.score - 1000) - Math.abs(b.score - 1000));

  for (const c of candidates) {
    const resolved = resolveSafeHttpUrl(c.raw, sourceUrl);
    if (resolved && !isLikelyUnsafeOrNonRasterImageUrl(resolved)) {
      return resolved;
    }
  }
  return null;
}

function extractBestImgSrc(attrs: string, sourceUrl?: string): string | null {
  const attrPriority = ['data-src', 'data-original', 'data-lazy-src', 'src'];
  for (const attr of attrPriority) {
    const val = extractAttrValue(attrs, attr);
    if (!val || /^data:/i.test(val)) continue;
    const resolved = resolveSafeHttpUrl(val, sourceUrl);
    if (resolved && !isLikelyUnsafeOrNonRasterImageUrl(resolved)) {
      return resolved;
    }
  }
  const srcset = extractAttrValue(attrs, 'data-srcset') || extractAttrValue(attrs, 'srcset');
  return pickUrlFromSrcset(srcset, sourceUrl);
}

function extractOpenGraphImage(html: string, sourceUrl?: string): ExtractedWebImage | null {
  const metaMatches = html.matchAll(/<meta\b([^>]+)>/gi);
  for (const match of metaMatches) {
    const attrs = match[1] || '';
    const prop = (extractAttrValue(attrs, 'property') || extractAttrValue(attrs, 'name') || '').toLowerCase();
    if (prop === 'og:image' || prop === 'og:image:secure_url' || prop === 'twitter:image') {
      const content = extractAttrValue(attrs, 'content');
      if (!content) continue;
      const resolved = resolveSafeHttpUrl(content, sourceUrl);
      if (resolved && !isLikelyDecorativeOrTrackingImage(resolved)) {
        return { url: resolved, alt: deriveImageTitleFromUrl(resolved) };
      }
    }
  }
  return null;
}

function looksLikeHtmlOrSvgPayload(buf: Buffer): boolean {
  const head = buf.subarray(0, 512).toString('utf8').trimStart().toLowerCase();
  return (
    head.startsWith('<svg') ||
    head.startsWith('<?xml') ||
    head.startsWith('<!doctype') ||
    head.startsWith('<html') ||
    head.startsWith('<script')
  );
}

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
    // Block all ::* shorthand / 0000::/16 (includes ::127.0.0.1, ::7f00:1, ::ffff:0:*, etc.)
    if (zoneStripped.startsWith('::')) return true;
    const firstHextet = zoneStripped.split(':')[0] || '0';
    const firstVal = parseInt(firstHextet, 16);
    if (Number.isNaN(firstVal) || firstVal === 0) return true;
    if ((firstVal & 0xfe00) === 0xfc00) return true; // fc00::/7 unique local
    if ((firstVal & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
    if ((firstVal & 0xff00) === 0xff00) return true; // ff00::/8 multicast
    if (zoneStripped.startsWith('64:ff9b:')) return true; // 64:ff9b::/96 NAT64 embedded IPv4
    if (zoneStripped.startsWith('100::')) return true; // 100::/64 discard-only prefix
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

/**
 * Linear-time, quote-aware HTML tag stripper. Unlike `/<[^>]+>/g`, this never splits on
 * literal `>` characters inside double- or single-quoted attributes (such as embedded JSON
 * `data-props` payloads on Hugging Face, GitHub, or Next.js/SvelteKit SSR pages).
 */
function stripHtmlTags(html: string, replacement = ''): string {
  const parts: string[] = [];
  let cursor = 0;
  let i = 0;
  while (i < html.length) {
    const lt = html.indexOf('<', i);
    if (lt === -1) break;
    const nextCh = html[lt + 1];
    if (!nextCh || !/[a-zA-Z/!?]/.test(nextCh)) {
      i = lt + 1;
      continue;
    }
    if (html.startsWith('<!--', lt)) {
      parts.push(html.slice(cursor, lt));
      const commentEnd = html.indexOf('-->', lt + 4);
      i = commentEnd === -1 ? html.length : commentEnd + 3;
      cursor = i;
      continue;
    }
    const gt = findTagCloseIndex(html, lt);
    if (gt === -1) {
      parts.push(html.slice(cursor, lt));
      cursor = html.length;
      break;
    }
    parts.push(html.slice(cursor, lt));
    if (replacement) parts.push(replacement);
    i = gt + 1;
    cursor = i;
  }
  if (cursor < html.length) {
    parts.push(html.slice(cursor));
  }
  return parts.join('');
}

function stripTags(html: string): string {
  return decodeHtmlEntities(stripHtmlTags(html, ' '))
    .replace(/[ \t]+/g, ' ')
    .trim();
}

const WIKIMEDIA_ROOT_DOMAINS = [
  'wikipedia.org',
  'wikimedia.org',
  'wiktionary.org',
  'wikibooks.org',
  'wikiquote.org',
  'wikisource.org',
  'wikinews.org',
  'wikiversity.org',
  'wikivoyage.org',
  'wikidata.org',
  'mediawiki.org',
];

export function isWikimediaHost(hostname: string): boolean {
  const lower = hostname.trim().toLowerCase();
  return WIKIMEDIA_ROOT_DOMAINS.some((root) => lower === root || lower.endsWith(`.${root}`));
}

const HTML_VOID_ELEMENTS = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input',
  'link', 'meta', 'param', 'source', 'track', 'wbr',
]);

const HTML_RAW_TEXT_ELEMENTS = new Set(['script', 'style', 'noscript', 'textarea', 'title']);

const STRIP_ALWAYS_TAGS = new Set([
  'script', 'style', 'noscript', 'svg', 'iframe', 'canvas', 'template',
  'nav', 'footer', 'aside', 'dialog', 'form', 'menu', 'select',
]);

const STRIP_ARIA_ROLES = new Set([
  'navigation', 'banner', 'contentinfo', 'complementary', 'search',
  'dialog', 'alertdialog', 'menubar', 'menu', 'toolbar',
]);

const STRIP_ID_RE =
  /^(?:p-lang-btn|p-lang-btn-sticky-header|p-views|p-cactions|p-tb|p-personal|p-search|mw-navigation|mw-head|mw-panel|catlinks|toc|gtoc|toc-picker|column2|sidebar|table-of-contents|breadcrumbs|cookie-banner|cookie-consent|consent-banner|onetrust-consent-sdk|siteSub|contentSub|jump-to-nav)$/i;

const STRIP_CLASS_TOKEN_RE =
  /^(?:mw-editsection|mw-jump-link|mw-empty-elt|mw-indicators|mw-portlet-lang|interlanguage-link|vector-page-titlebar|vector-page-toolbar|vector-column-start|vector-column-end|vector-header-container|vector-dropdown-content|vector-toc|navbox|navbox-styles|vertical-navbox|sistersitebox|printfooter|catlinks|noprint|noexcerpt|shortdescription|skip-to-content|skip-link|sr-only|visually-hidden|screen-reader-text|toc|table-of-contents|picker-header|breadcrumbs|breadcrumb|cookie-banner|cookie-consent|consent-banner|js-repo-nav|UnderlineNav|pagehead-actions|AppHeader|HeaderMenu)$/i;

function findTagCloseIndex(html: string, startIdx: number): number {
  let quote: '"' | "'" | null = null;
  for (let i = startIdx + 1; i < html.length; i++) {
    const ch = html[i];
    if (quote) {
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '>') {
      return i;
    }
  }
  return -1;
}

function findRawTextCloseEnd(html: string, afterOpenIdx: number, tagName: string): number {
  const closeNeedle = `</${tagName}`;
  const lower = html.toLowerCase();
  let searchFrom = afterOpenIdx;
  while (searchFrom < lower.length) {
    const closeIdx = lower.indexOf(closeNeedle, searchFrom);
    if (closeIdx === -1) return html.length;
    const afterName = closeIdx + closeNeedle.length;
    const nextCh = lower[afterName];
    if (!nextCh || nextCh === '>' || /\s/.test(nextCh)) {
      const gt = lower.indexOf('>', afterName);
      return gt === -1 ? html.length : gt + 1;
    }
    searchFrom = afterName;
  }
  return html.length;
}

function parseTagToken(
  html: string,
  ltIdx: number,
  gtIdx: number
): { isClosing: boolean; tagName: string; attrs: string; selfClosing: boolean } | null {
  let pos = ltIdx + 1;
  while (pos < gtIdx && /\s/.test(html[pos])) pos += 1;
  if (pos >= gtIdx) return null;
  const isClosing = html[pos] === '/';
  if (isClosing) {
    pos += 1;
    while (pos < gtIdx && /\s/.test(html[pos])) pos += 1;
  }
  const nameStart = pos;
  while (pos < gtIdx && /[a-zA-Z0-9:-]/.test(html[pos])) pos += 1;
  if (pos === nameStart) return null;
  const tagName = html.slice(nameStart, pos).toLowerCase();
  const attrs = isClosing ? '' : html.slice(pos, gtIdx);
  const selfClosing =
    !isClosing && (html[gtIdx - 1] === '/' || HTML_VOID_ELEMENTS.has(tagName));
  return { isClosing, tagName, attrs, selfClosing };
}

function shouldStripElementByAttrs(attrs: string): boolean {
  if (!attrs || !attrs.trim()) return false;
  if (/(?:^|\s)hidden(?=\s|$|=\s*["']?(?:hidden)?["']?(?:\s|$))/i.test(attrs)) {
    return true;
  }
  const ariaHidden = extractAttrValue(attrs, 'aria-hidden');
  if (ariaHidden && ariaHidden.toLowerCase() === 'true') {
    return true;
  }
  const ariaModal = extractAttrValue(attrs, 'aria-modal');
  if (ariaModal && ariaModal.toLowerCase() === 'true') {
    return true;
  }
  const styleVal = extractAttrValue(attrs, 'style');
  if (styleVal && /\bdisplay\s*:\s*none\b/i.test(styleVal)) {
    return true;
  }
  const roleVal = extractAttrValue(attrs, 'role');
  if (roleVal && STRIP_ARIA_ROLES.has(roleVal.toLowerCase())) {
    return true;
  }
  const idVal = extractAttrValue(attrs, 'id');
  if (idVal && STRIP_ID_RE.test(idVal)) {
    return true;
  }
  const classVal = extractAttrValue(attrs, 'class');
  if (classVal && classVal.split(/\s+/).some((token) => STRIP_CLASS_TOKEN_RE.test(token))) {
    return true;
  }
  return false;
}

/**
 * Extracts the inner HTML of the first balanced element matching `matchesOpenTag` in O(n) time.
 * Handles nested elements of the same tag name as well as pages truncated before the closing tag.
 */
function extractBalancedElementInnerHtml(
  html: string,
  matchesOpenTag: (tagName: string, attrs: string) => boolean
): string | null {
  let i = 0;
  let targetTag: string | null = null;
  let innerStart = -1;
  let depth = 0;

  while (i < html.length) {
    const lt = html.indexOf('<', i);
    if (lt === -1) break;

    if (html.startsWith('<!--', lt)) {
      const commentEnd = html.indexOf('-->', lt + 4);
      i = commentEnd === -1 ? html.length : commentEnd + 3;
      continue;
    }
    if (html[lt + 1] === '!' || html[lt + 1] === '?') {
      const gt = findTagCloseIndex(html, lt);
      i = gt === -1 ? html.length : gt + 1;
      continue;
    }

    const gt = findTagCloseIndex(html, lt);
    if (gt === -1) break;

    const token = parseTagToken(html, lt, gt);
    if (!token) {
      i = lt + 1;
      continue;
    }

    if (targetTag === null) {
      if (!token.isClosing && matchesOpenTag(token.tagName, token.attrs)) {
        if (token.selfClosing) return '';
        targetTag = token.tagName;
        innerStart = gt + 1;
        depth = 1;
        i = gt + 1;
        continue;
      }
      if (!token.isClosing && !token.selfClosing && HTML_RAW_TEXT_ELEMENTS.has(token.tagName)) {
        i = findRawTextCloseEnd(html, gt + 1, token.tagName);
        continue;
      }
      i = gt + 1;
      continue;
    }

    if (token.tagName === targetTag) {
      if (token.isClosing) {
        depth -= 1;
        if (depth === 0) {
          return html.slice(innerStart, lt);
        }
      } else if (!token.selfClosing) {
        depth += 1;
      }
      i = gt + 1;
      continue;
    }

    if (!token.isClosing && !token.selfClosing && HTML_RAW_TEXT_ELEMENTS.has(token.tagName)) {
      i = findRawTextCloseEnd(html, gt + 1, token.tagName);
      continue;
    }

    i = gt + 1;
  }

  return targetTag !== null && innerStart >= 0 ? html.slice(innerStart) : null;
}

/**
 * Strips comments and balanced non-content elements (scripts, styles, navigation/sidebars,
 * hidden/aria-hidden blocks, and MediaWiki interlanguage/toolbar/edit-link chrome) in O(n) time.
 */
function removeNonContentHtmlElements(html: string): string {
  const parts: string[] = [];
  let cursor = 0;
  let i = 0;

  while (i < html.length) {
    const lt = html.indexOf('<', i);
    if (lt === -1) break;

    if (html.startsWith('<!--', lt)) {
      parts.push(html.slice(cursor, lt));
      const commentEnd = html.indexOf('-->', lt + 4);
      i = commentEnd === -1 ? html.length : commentEnd + 3;
      cursor = i;
      continue;
    }
    if (html[lt + 1] === '!' || html[lt + 1] === '?') {
      const gt = findTagCloseIndex(html, lt);
      i = gt === -1 ? html.length : gt + 1;
      continue;
    }

    const gt = findTagCloseIndex(html, lt);
    if (gt === -1) break;

    const token = parseTagToken(html, lt, gt);
    if (!token) {
      i = lt + 1;
      continue;
    }

    if (
      !token.isClosing &&
      (STRIP_ALWAYS_TAGS.has(token.tagName) || shouldStripElementByAttrs(token.attrs))
    ) {
      parts.push(html.slice(cursor, lt));
      if (token.selfClosing) {
        i = gt + 1;
      } else if (HTML_RAW_TEXT_ELEMENTS.has(token.tagName)) {
        i = findRawTextCloseEnd(html, gt + 1, token.tagName);
      } else {
        const skipTag = token.tagName;
        let depth = 1;
        let j = gt + 1;
        while (j < html.length && depth > 0) {
          const nextLt = html.indexOf('<', j);
          if (nextLt === -1) {
            j = html.length;
            break;
          }
          if (html.startsWith('<!--', nextLt)) {
            const commentEnd = html.indexOf('-->', nextLt + 4);
            j = commentEnd === -1 ? html.length : commentEnd + 3;
            continue;
          }
          if (html[nextLt + 1] === '!' || html[nextLt + 1] === '?') {
            const nextGt = findTagCloseIndex(html, nextLt);
            j = nextGt === -1 ? html.length : nextGt + 1;
            continue;
          }
          const nextGt = findTagCloseIndex(html, nextLt);
          if (nextGt === -1) {
            j = html.length;
            break;
          }
          const innerTok = parseTagToken(html, nextLt, nextGt);
          if (!innerTok) {
            j = nextLt + 1;
            continue;
          }
          if (innerTok.tagName === skipTag) {
            if (innerTok.isClosing) depth -= 1;
            else if (!innerTok.selfClosing) depth += 1;
            j = nextGt + 1;
          } else if (
            !innerTok.isClosing &&
            !innerTok.selfClosing &&
            HTML_RAW_TEXT_ELEMENTS.has(innerTok.tagName)
          ) {
            j = findRawTextCloseEnd(html, nextGt + 1, innerTok.tagName);
          } else {
            j = nextGt + 1;
          }
        }
        i = j;
      }
      cursor = i;
      continue;
    }

    if (!token.isClosing && !token.selfClosing && HTML_RAW_TEXT_ELEMENTS.has(token.tagName)) {
      i = findRawTextCloseEnd(html, gt + 1, token.tagName);
      continue;
    }

    i = gt + 1;
  }

  parts.push(html.slice(cursor));
  return parts.join('');
}

function extractMetaDescription(html: string): string {
  const metaMatches = html.matchAll(/<meta\b([^>]+)>/gi);
  for (const match of metaMatches) {
    const attrs = match[1] || '';
    const name = (extractAttrValue(attrs, 'name') || extractAttrValue(attrs, 'property') || '').toLowerCase();
    if (name === 'description' || name === 'og:description') {
      const content = extractAttrValue(attrs, 'content');
      if (content) return content.trim();
    }
  }
  return '';
}

function countOpeningTag(html: string, targetTag: string, maxCount = 5): number {
  let count = 0;
  let i = 0;
  const target = targetTag.toLowerCase();
  while (i < html.length && count < maxCount) {
    const lt = html.indexOf('<', i);
    if (lt === -1) break;
    if (html.startsWith('<!--', lt)) {
      const end = html.indexOf('-->', lt + 4);
      i = end === -1 ? html.length : end + 3;
      continue;
    }
    const gt = findTagCloseIndex(html, lt);
    if (gt === -1) break;
    const tok = parseTagToken(html, lt, gt);
    if (tok && !tok.isClosing && tok.tagName === target) {
      count += 1;
    }
    if (tok && !tok.isClosing && !tok.selfClosing && HTML_RAW_TEXT_ELEMENTS.has(tok.tagName)) {
      i = findRawTextCloseEnd(html, gt + 1, tok.tagName);
      continue;
    }
    i = gt + 1;
  }
  return count;
}

function extractEmbeddedGitHubContent(
  html: string
): { kind: 'readme'; richTextHtml: string } | { kind: 'blob'; path: string; rawLines: string[] } | null {
  const scriptRe = /<script\b[^>]*type=["']application\/json["'][^>]*>([\s\S]*?)<\/script>/gi;
  for (const match of html.matchAll(scriptRe)) {
    const rawJson = match[1];
    if (!rawJson) continue;
    if (!rawJson.includes('"richText"') && !rawJson.includes('"rawLines"')) continue;
    try {
      const parsed = JSON.parse(rawJson) as Record<string, unknown>;
      const payload = (parsed.payload as Record<string, unknown> | undefined) ?? parsed;

      const repoRoute = payload.codeViewRepoRoute as Record<string, unknown> | undefined;
      const overview = repoRoute?.overview as Record<string, unknown> | undefined;
      const overviewFiles = overview?.overviewFiles as Array<Record<string, unknown>> | undefined;
      if (Array.isArray(overviewFiles)) {
        const readme = overviewFiles.find(
          (f) => typeof f?.richText === 'string' && String(f.richText).trim().length > 40
        );
        if (readme && typeof readme.richText === 'string') {
          return { kind: 'readme', richTextHtml: readme.richText };
        }
      }

      const blob = payload.blob as Record<string, unknown> | undefined;
      if (blob && Array.isArray(blob.rawLines) && blob.rawLines.length > 0) {
        const lines = blob.rawLines.filter((l): l is string => typeof l === 'string');
        if (lines.length > 0) {
          const path = typeof payload.path === 'string' ? payload.path : '';
          return { kind: 'blob', path, rawLines: lines };
        }
      }
    } catch {
      // ignore non-matching JSON script blocks
    }
  }
  return null;
}

function inferCodeFenceLanguage(filePath: string): string {
  const ext = filePath.split('.').pop()?.toLowerCase() || '';
  const map: Record<string, string> = {
    ts: 'ts', tsx: 'tsx', js: 'js', jsx: 'jsx', mjs: 'js', cjs: 'js',
    py: 'python', rs: 'rust', go: 'go', java: 'java', kt: 'kotlin',
    c: 'c', h: 'c', cpp: 'cpp', hpp: 'cpp', cs: 'csharp', rb: 'ruby',
    php: 'php', sh: 'bash', bash: 'bash', zsh: 'bash', ps1: 'powershell',
    json: 'json', yaml: 'yaml', yml: 'yaml', toml: 'toml', xml: 'xml',
    html: 'html', css: 'css', scss: 'scss', sql: 'sql', graphql: 'graphql',
    dockerfile: 'dockerfile', makefile: 'makefile',
  };
  return map[ext] || '';
}

export function htmlToCleanMarkdown(
  html: string,
  sourceUrl?: string
): { title: string; markdown: string; images: ExtractedWebImage[] } {
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch ? stripTags(titleMatch[1]) : '';
  const metaDescription = extractMetaDescription(html);
  const ogImage = extractOpenGraphImage(html, sourceUrl);

  const sourceHost = (() => {
    if (!sourceUrl) return '';
    try {
      return new URL(sourceUrl).hostname.toLowerCase();
    } catch {
      return '';
    }
  })();

  // GitHub repo overview & blob pages render their primary content inside embedded JSON
  // script payloads while `<main>` is dominated by navigation, login links, and file tables.
  if (sourceHost === 'github.com' || sourceHost === 'www.github.com') {
    const embedded = extractEmbeddedGitHubContent(html);
    if (embedded?.kind === 'blob') {
      const content = embedded.rawLines.join('\n');
      const isPlainDoc = /\.(?:md|mdx|markdown|txt|rst)$/i.test(embedded.path);
      const lang = isPlainDoc ? '' : inferCodeFenceLanguage(embedded.path);
      const heading = embedded.path || title || 'GitHub file';
      const body = isPlainDoc ? content : `\`\`\`${lang}\n${content}\n\`\`\``;
      return {
        title: title || heading,
        markdown: `# ${heading}\n\n${body}`.trim(),
        images: ogImage ? [{ url: ogImage.url, alt: sanitizeMarkdownAlt(title || ogImage.alt, 'GitHub preview') }] : [],
      };
    }
    if (embedded?.kind === 'readme') {
      const readmeConverted = htmlToCleanMarkdown(
        `<html><head><title>${title}</title></head><body>${embedded.richTextHtml}</body></html>`,
        sourceUrl
      );
      const intro = metaDescription && !readmeConverted.markdown.includes(metaDescription)
        ? `> ${metaDescription}\n\n`
        : '';
      const combined = `${intro}${readmeConverted.markdown}`.trim();
      return {
        title: title || readmeConverted.title,
        markdown: combined,
        images: readmeConverted.images.length > 0
          ? readmeConverted.images
          : ogImage
          ? [{ url: ogImage.url, alt: sanitizeMarkdownAlt(title || ogImage.alt, 'Repository preview') }]
          : [],
      };
    }
  }

  // Extract primary body container (supports truncated large HTML documents cleanly)
  let working = extractBalancedElementInnerHtml(html, (tag) => tag === 'body') ?? html;

  // Prefer MediaWiki/Wikipedia article body (#mw-content-text) when present so interlanguage links,
  // page toolbars, and sidebars never crowd out the article text.
  const firstHeadingHtml = extractBalancedElementInnerHtml(
    working,
    (tag, attrs) => tag === 'h1' && extractAttrValue(attrs, 'id')?.toLowerCase() === 'firstheading'
  );
  const mwContentHtml = extractBalancedElementInnerHtml(
    working,
    (tag, attrs) =>
      (tag === 'div' || tag === 'section') &&
      extractAttrValue(attrs, 'id')?.toLowerCase() === 'mw-content-text'
  );
  let headingPrefix = '';
  let isMediaWikiPage = false;

  if (mwContentHtml && stripTags(mwContentHtml).length >= 100) {
    working = mwContentHtml;
    headingPrefix = firstHeadingHtml ? stripTags(firstHeadingHtml) : '';
    isMediaWikiPage = true;
  } else {
    // Prefer dedicated API documentation body (#apicontent, e.g. Node.js docs) before falling back to <main>/<article>
    const apiContentHtml = extractBalancedElementInnerHtml(
      working,
      (tag, attrs) =>
        (tag === 'div' || tag === 'section') &&
        extractAttrValue(attrs, 'id')?.toLowerCase() === 'apicontent'
    );
    if (apiContentHtml && stripTags(apiContentHtml).length >= 200) {
      working = apiContentHtml;
    } else {
      const mainHtml = extractBalancedElementInnerHtml(
        working,
        (tag, attrs) =>
          tag === 'main' || extractAttrValue(attrs, 'role')?.toLowerCase() === 'main'
      );
      if (mainHtml && stripTags(mainHtml).length >= 200) {
        working = mainHtml;
        // If `<main>` contains a single primary `<article>` (not a feed/listing of many cards),
        // prefer `<article>` to drop breadcrumbs, repo toolbars, and right-rail chrome.
        const articleCount = countOpeningTag(working, 'article', 3);
        if (articleCount >= 1 && articleCount <= 2) {
          const articleHtml = extractBalancedElementInnerHtml(working, (tag) => tag === 'article');
          if (articleHtml && stripTags(articleHtml).length >= 400) {
            working = articleHtml;
          }
        }
      } else {
        const articleCount = countOpeningTag(working, 'article', 3);
        if (articleCount >= 1 && articleCount <= 2) {
          const articleHtml = extractBalancedElementInnerHtml(working, (tag) => tag === 'article');
          if (articleHtml && stripTags(articleHtml).length >= 250) {
            working = articleHtml;
          }
        }
      }
    }
  }

  // Remove non-content elements (scripts, styles, nav/aside/footer, forms, dialogs, hidden blocks, wiki/docs chrome)
  working = removeNonContentHtmlElements(working);

  // Preserve fenced code blocks before collapsing whitespace
  const codePlaceholders: string[] = [];
  working = working.replace(/<pre\b[^>]*>([\s\S]*?)<\/pre>/gi, (_m, inner) => {
    const langMatch = inner.match(/<code\b[^>]*class=["'][^"']*(?:language|lang)-([a-zA-Z0-9_+-]+)/i);
    const lang = langMatch ? langMatch[1].toLowerCase() : '';
    const codeText = decodeHtmlEntities(stripHtmlTags(inner, '')).replace(/^\n+|\n+$/g, '');
    const token = `__FOUNDRY_CODE_BLOCK_${codePlaceholders.length}__`;
    codePlaceholders.push(`\`\`\`${lang}\n${codeText}\n\`\`\``);
    return `\n\n${token}\n\n`;
  });

  // Extract meaningful content images before stripping tags
  const extractedImages: ExtractedWebImage[] = [];
  const seenImageUrls = new Set<string>();
  const imagePlaceholders: string[] = [];
  const MAX_EXTRACTED_IMAGES = 10;

  working = working.replace(/<img\b([^>]*?)\/?>/gi, (_m, attrs: string) => {
    if (extractedImages.length >= MAX_EXTRACTED_IMAGES) return '';
    const resolved = extractBestImgSrc(attrs, sourceUrl);
    if (!resolved) return '';
    const widthAttr = extractAttrValue(attrs, 'width');
    const heightAttr = extractAttrValue(attrs, 'height');
    if (isLikelyDecorativeOrTrackingImage(resolved, widthAttr, heightAttr)) {
      return '';
    }
    const dedupeKey = resolved.replace(/#.*$/, '');
    if (seenImageUrls.has(dedupeKey)) return '';
    seenImageUrls.add(dedupeKey);

    const rawAlt = extractAttrValue(attrs, 'alt') || extractAttrValue(attrs, 'title') || '';
    const alt = sanitizeMarkdownAlt(rawAlt, deriveImageTitleFromUrl(resolved));
    extractedImages.push({ url: resolved, alt });

    const token = `__FOUNDRY_IMG_BLOCK_${imagePlaceholders.length}__`;
    imagePlaceholders.push(`![${alt}](${resolved})`);
    return `\n\n${token}\n\n`;
  });

  // Inline code
  working = working.replace(/<code\b[^>]*>([\s\S]*?)<\/code>/gi, (_m, inner) => {
    const txt = stripTags(inner).replace(/`/g, "'");
    return txt ? `\`${txt}\`` : '';
  });

  // Headings (strip trailing anchor/permalink glyphs like `¶`, `#`, zero-width spaces)
  for (let level = 1; level <= 6; level++) {
    const hashes = '#'.repeat(level);
    const re = new RegExp(`<h${level}\\b[^>]*>([\\s\\S]*?)<\\/h${level}>`, 'gi');
    working = working.replace(re, (_m, inner) => {
      const txt = stripTags(inner)
        .replace(/\u200b/g, '')
        .replace(/\s*[¶#§]+$/, '')
        .trim();
      return txt ? `\n\n${hashes} ${txt}\n\n` : '';
    });
  }

  const compactWikiInternalLinks = isWikimediaHost(sourceHost) || isMediaWikiPage;

  // Links (preserve image tokens inside anchor tags if no text label)
  working = working.replace(
    /<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi,
    (_m, href, inner) => {
      const imgTokens = inner.match(/__FOUNDRY_IMG_BLOCK_\d+__/g);
      const label = stripTags(inner.replace(/__FOUNDRY_IMG_BLOCK_\d+__/g, ''));
      const resolved = resolveSafeHttpUrl(href, sourceUrl);
      const imgPart = imgTokens ? `\n\n${imgTokens.join('\n\n')}\n\n` : '';
      if (!label) return imgPart;
      let omitWikiInternalUrl = false;
      if (compactWikiInternalLinks && resolved) {
        try {
          const target = new URL(resolved);
          const targetHost = target.hostname.toLowerCase();
          if (
            (targetHost === sourceHost || isWikimediaHost(targetHost)) &&
            (target.pathname.startsWith('/wiki/') ||
              target.pathname.startsWith('/w/') ||
              target.pathname.startsWith('/title/'))
          ) {
            omitWikiInternalUrl = true;
          }
        } catch {
          // keep link as-is
        }
      }
      return `${imgPart}${resolved && !omitWikiInternalUrl ? `[${label}](${resolved})` : label}`;
    }
  );

  // Blockquotes, lists, breaks, paragraphs, table cells
  working = working
    .replace(/<blockquote\b[^>]*>([\s\S]*?)<\/blockquote>/gi, (_m, inner) => {
      const txt = stripTags(inner);
      return txt ? `\n\n> ${txt}\n\n` : '';
    })
    .replace(/<li\b[^>]*>([\s\S]*?)<\/li>/gi, (_m, inner) => {
      const txt = decodeHtmlEntities(stripHtmlTags(inner, ' ')).replace(/\s+/g, ' ').trim();
      return txt ? `\n- ${txt}` : '';
    })
    .replace(/<(?:tr)\b[^>]*>/gi, '\n')
    .replace(/<(?:td|th)\b[^>]*>([\s\S]*?)<\/(?:td|th)>/gi, (_m, inner) => {
      const txt = stripTags(inner);
      return txt ? ` ${txt} |` : '';
    })
    .replace(/<hr\b[^>]*\/?>/gi, '\n\n---\n\n')
    .replace(/<br\b[^>]*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|section|header|ul|ol|table|dl|dt|dd|figure|figcaption)>/gi, '\n\n');

  working = decodeHtmlEntities(stripHtmlTags(working, ''));

  // Normalize lines while preserving code blocks & images
  working = working
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trimEnd())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  // Restore code blocks & images
  codePlaceholders.forEach((block, idx) => {
    working = working.replace(`__FOUNDRY_CODE_BLOCK_${idx}__`, block.trim());
  });
  imagePlaceholders.forEach((imgMd, idx) => {
    working = working.replace(`__FOUNDRY_IMG_BLOCK_${idx}__`, imgMd);
  });

  if (extractedImages.length === 0 && ogImage) {
    extractedImages.push({
      url: ogImage.url,
      alt: sanitizeMarkdownAlt(title || ogImage.alt, 'Page preview image'),
    });
  }

  const displayHeading = headingPrefix || title;
  const finalMarkdown = displayHeading && !working.startsWith('#')
    ? `# ${displayHeading}\n\n${working}`
    : working;

  return {
    title,
    markdown: finalMarkdown.replace(/\n{3,}/g, '\n\n').trim(),
    images: extractedImages,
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

function clipMarkdownResult(markdown: string, maxChars: number): { clipped: string; charTruncated: boolean } {
  const charTruncated = markdown.length > maxChars;
  const clipped = charTruncated
    ? `${markdown.slice(0, maxChars)}\n\n...[truncated at ${maxChars} chars]`
    : markdown;
  return { clipped, charTruncated };
}

async function fetchValidatedJsonOrText(
  targetUrl: string,
  fetchFn: typeof fetch,
  lookupFn: LookupAllFn | undefined,
  accept: string
): Promise<{ ok: true; text: string; contentType: string; truncated: boolean } | null> {
  const validated = await validatePublicFetchUrl(targetUrl, lookupFn);
  if (!validated.ok) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetchFn(validated.url.toString(), {
      method: 'GET',
      redirect: 'manual',
      headers: {
        'User-Agent': API_USER_AGENT,
        Accept: accept,
      },
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      return null;
    }
    const contentType = (res.headers.get('content-type') || 'text/plain').toLowerCase();
    const mimeType = contentType.split(';')[0].trim();
    if (
      /^(?:image|audio|video|font)\//.test(mimeType) ||
      /^application\/(?:octet-stream|pdf|zip|gzip|x-tar|wasm|vnd\.)/.test(mimeType)
    ) {
      await res.body?.cancel().catch(() => {});
      return null;
    }
    const { text, truncated } = await readResponseTextWithLimit(res);
    return { ok: true, text, contentType: mimeType, truncated };
  } catch {
    clearTimeout(timer);
    return null;
  }
}

export function resolveGitHubBlobRawUrl(url: URL): { rawUrl: string; owner: string; repo: string; filePath: string } | null {
  const host = url.hostname.toLowerCase();
  if (host !== 'github.com' && host !== 'www.github.com') return null;
  const parts = url.pathname.split('/').filter(Boolean);
  // /{owner}/{repo}/blob/{ref}/{path...}
  if (parts.length < 5 || parts[2] !== 'blob') return null;
  const [owner, repo, , ref, ...rest] = parts;
  if (!owner || !repo || !ref || rest.length === 0) return null;
  const filePath = rest.join('/');
  return {
    rawUrl: `https://raw.githubusercontent.com/${owner}/${repo}/${ref}/${filePath}`,
    owner,
    repo,
    filePath: decodeURIComponent(filePath),
  };
}

async function tryFetchGitHubRawBlob(
  url: URL,
  originalUrl: string,
  maxChars: number,
  fetchFn: typeof fetch,
  lookupFn: LookupAllFn | undefined
): Promise<WebFetchResult | null> {
  const parsed = resolveGitHubBlobRawUrl(url);
  if (!parsed) return null;
  const fetched = await fetchValidatedJsonOrText(
    parsed.rawUrl,
    fetchFn,
    lookupFn,
    'text/plain, text/markdown, */*;q=0.5'
  );
  if (!fetched) return null;
  const isPlainDoc = /\.(?:md|mdx|markdown|txt|rst)$/i.test(parsed.filePath);
  const lang = isPlainDoc ? '' : inferCodeFenceLanguage(parsed.filePath);
  const trimmed = fetched.text.replace(/^\n+|\n+$/g, '');
  const body = isPlainDoc ? trimmed : `\`\`\`${lang}\n${trimmed}\n\`\`\``;
  const title = `${parsed.owner}/${parsed.repo}: ${parsed.filePath}`;
  const fullMarkdown = `# ${title}\n\nSource: ${url.toString()}\n\n${body}`.trim();
  const { clipped, charTruncated } = clipMarkdownResult(fullMarkdown, maxChars);
  return {
    ok: true,
    url: originalUrl,
    finalUrl: url.toString(),
    title,
    contentType: fetched.contentType || 'text/plain',
    markdown: clipped,
    truncated: fetched.truncated || charTruncated,
  };
}

export function parseStackExchangeQuestionUrl(url: URL): { site: string; questionId: string } | null {
  const host = url.hostname.toLowerCase().replace(/^www\./, '');
  const standaloneSites: Record<string, string> = {
    'stackoverflow.com': 'stackoverflow',
    'superuser.com': 'superuser',
    'serverfault.com': 'serverfault',
    'askubuntu.com': 'askubuntu',
    'mathoverflow.net': 'mathoverflow',
    'stackapps.com': 'stackapps',
  };
  let site = standaloneSites[host];
  if (!site && host.endsWith('.stackexchange.com')) {
    site = host.slice(0, -'.stackexchange.com'.length);
  }
  if (!site || !/^[a-z0-9.-]+$/.test(site)) return null;
  const match = url.pathname.match(/^\/(?:questions|q)\/(\d+)(?:\/|$)/i);
  if (!match) return null;
  return { site, questionId: match[1] };
}

async function tryFetchStackExchangeQuestion(
  url: URL,
  originalUrl: string,
  maxChars: number,
  fetchFn: typeof fetch,
  lookupFn: LookupAllFn | undefined
): Promise<WebFetchResult | null> {
  const parsed = parseStackExchangeQuestionUrl(url);
  if (!parsed) return null;

  const qEndpoint = `https://api.stackexchange.com/2.3/questions/${parsed.questionId}?site=${encodeURIComponent(parsed.site)}&filter=withbody`;
  const aEndpoint = `https://api.stackexchange.com/2.3/questions/${parsed.questionId}/answers?order=desc&sort=votes&pagesize=4&site=${encodeURIComponent(parsed.site)}&filter=withbody`;

  const [qRes, aRes] = await Promise.all([
    fetchValidatedJsonOrText(qEndpoint, fetchFn, lookupFn, 'application/json'),
    fetchValidatedJsonOrText(aEndpoint, fetchFn, lookupFn, 'application/json'),
  ]);
  if (!qRes) return null;

  try {
    const qJson = JSON.parse(qRes.text) as {
      items?: Array<{
        title?: string;
        body?: string;
        score?: number;
        tags?: string[];
        is_answered?: boolean;
        answer_count?: number;
        owner?: { display_name?: string };
      }>;
    };
    const question = qJson.items?.[0];
    if (!question || !question.title) return null;

    const title = decodeHtmlEntities(question.title).trim();
    const tags = Array.isArray(question.tags) && question.tags.length > 0
      ? `Tags: ${question.tags.map((t) => `\`${t}\``).join(', ')}`
      : '';
    const metaBits = [
      typeof question.score === 'number' ? `Score: ${question.score}` : '',
      typeof question.answer_count === 'number' ? `Answers: ${question.answer_count}` : '',
      question.owner?.display_name ? `Asked by: ${decodeHtmlEntities(question.owner.display_name)}` : '',
      tags,
    ].filter(Boolean);

    const qBodyMd = question.body
      ? htmlToCleanMarkdown(`<body>${question.body}</body>`, url.toString()).markdown
      : '';

    const sections: string[] = [
      `# ${title}`,
      metaBits.length > 0 ? metaBits.join(' · ') : '',
      qBodyMd,
    ].filter(Boolean);

    if (aRes) {
      try {
        const aJson = JSON.parse(aRes.text) as {
          items?: Array<{
            body?: string;
            score?: number;
            is_accepted?: boolean;
            owner?: { display_name?: string };
          }>;
        };
        const answers = (aJson.items || []).slice(0, 4);
        answers.forEach((ans, idx) => {
          if (!ans.body) return;
          const badge = ans.is_accepted ? 'Accepted Answer' : `Answer ${idx + 1}`;
          const scoreLabel = typeof ans.score === 'number' ? `Score: ${ans.score}` : '';
          const authorLabel = ans.owner?.display_name ? `by ${decodeHtmlEntities(ans.owner.display_name)}` : '';
          const header = [badge, scoreLabel, authorLabel].filter(Boolean).join(' · ');
          const ansMd = htmlToCleanMarkdown(`<body>${ans.body}</body>`, url.toString()).markdown;
          sections.push(`## ${header}\n\n${ansMd}`);
        });
      } catch {
        // return question even if answers JSON failed
      }
    }

    const fullMarkdown = sections.join('\n\n---\n\n').trim();
    const { clipped, charTruncated } = clipMarkdownResult(fullMarkdown, maxChars);
    return {
      ok: true,
      url: originalUrl,
      finalUrl: url.toString(),
      title,
      contentType: 'application/json',
      markdown: clipped,
      truncated: qRes.truncated || charTruncated,
    };
  } catch {
    return null;
  }
}

export function parseNpmPackageUrl(url: URL): { packageName: string; encodedName: string } | null {
  const host = url.hostname.toLowerCase().replace(/^www\./, '');
  if (host !== 'npmjs.com') return null;
  const parts = url.pathname.split('/').filter(Boolean);
  if (parts[0] !== 'package' || parts.length < 2) return null;
  let packageName = '';
  if (parts[1].startsWith('@')) {
    if (parts.length < 3) return null;
    packageName = `${decodeURIComponent(parts[1])}/${decodeURIComponent(parts[2])}`;
  } else {
    packageName = decodeURIComponent(parts[1]);
  }
  if (!packageName || /[\s\\<>]/.test(packageName)) return null;
  return { packageName, encodedName: encodeURIComponent(packageName) };
}

async function tryFetchNpmPackage(
  url: URL,
  originalUrl: string,
  maxChars: number,
  fetchFn: typeof fetch,
  lookupFn: LookupAllFn | undefined
): Promise<WebFetchResult | null> {
  const parsed = parseNpmPackageUrl(url);
  if (!parsed) return null;

  const registryUrl = `https://registry.npmjs.org/${parsed.encodedName}/latest`;
  const readmeUrl = `https://cdn.jsdelivr.net/npm/${parsed.packageName}/README.md`;
  const [metaRes, readmeRes] = await Promise.all([
    fetchValidatedJsonOrText(registryUrl, fetchFn, lookupFn, 'application/json'),
    fetchValidatedJsonOrText(readmeUrl, fetchFn, lookupFn, 'text/markdown, text/plain, */*;q=0.5'),
  ]);
  if (!metaRes) return null;

  try {
    const pkg = JSON.parse(metaRes.text) as {
      name?: string;
      version?: string;
      description?: string;
      license?: string;
      homepage?: string;
      keywords?: string[];
      repository?: string | { url?: string };
      dependencies?: Record<string, string>;
    };
    const name = pkg.name || parsed.packageName;
    const version = pkg.version ? `@${pkg.version}` : '';
    const title = `${name}${version} — npm`;
    const repoUrl = typeof pkg.repository === 'string'
      ? pkg.repository
      : pkg.repository?.url || '';
    const cleanRepo = repoUrl.replace(/^git\+/, '').replace(/\.git$/, '');

    const lines: string[] = [`# ${name}${version}`];
    if (pkg.description) lines.push('', pkg.description);
    lines.push('', `Install: \`npm install ${name}\``);

    const metaRows: string[] = [];
    if (pkg.license) metaRows.push(`- **License:** ${pkg.license}`);
    if (pkg.homepage) metaRows.push(`- **Homepage:** ${pkg.homepage}`);
    if (cleanRepo) metaRows.push(`- **Repository:** ${cleanRepo}`);
    if (Array.isArray(pkg.keywords) && pkg.keywords.length > 0) {
      metaRows.push(`- **Keywords:** ${pkg.keywords.slice(0, 12).join(', ')}`);
    }
    if (pkg.dependencies && Object.keys(pkg.dependencies).length > 0) {
      const deps = Object.entries(pkg.dependencies)
        .slice(0, 15)
        .map(([k, v]) => `\`${k}@${v}\``)
        .join(', ');
      metaRows.push(`- **Dependencies:** ${deps}`);
    }
    if (metaRows.length > 0) {
      lines.push('', ...metaRows);
    }

    if (readmeRes && readmeRes.text.trim()) {
      lines.push('', '---', '', readmeRes.text.trim());
    }

    const fullMarkdown = lines.join('\n').trim();
    const { clipped, charTruncated } = clipMarkdownResult(fullMarkdown, maxChars);
    return {
      ok: true,
      url: originalUrl,
      finalUrl: url.toString(),
      title,
      contentType: 'application/json',
      markdown: clipped,
      truncated: Boolean(readmeRes?.truncated) || charTruncated,
    };
  } catch {
    return null;
  }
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

    // For GitHub blob URLs, fetch the raw source file directly so we get actual file contents
    // instead of GitHub's React navigation shell. Falls back to normal HTML fetch if unavailable.
    if (redirects === 0) {
      const ghRaw = await tryFetchGitHubRawBlob(
        validation.url,
        rawUrl,
        maxChars,
        fetchFn,
        lookupFn
      );
      if (ghRaw) return ghRaw;
    }

    const hostLower = validation.url.hostname.toLowerCase();
    const useApiUa = isWikimediaHost(hostLower);

    let res: Response | null = null;
    let lastFetchErr: unknown = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
      try {
        res = await fetchFn(validation.url.toString(), {
          method: 'GET',
          redirect: 'manual',
          headers: {
            'User-Agent': useApiUa ? API_USER_AGENT : USER_AGENT,
            Accept: 'text/markdown;q=0.95, text/html;q=0.9, text/plain;q=0.8, application/json;q=0.8, */*;q=0.5',
          },
          signal: controller.signal,
        });
        clearTimeout(timer);
        lastFetchErr = null;
        break;
      } catch (err) {
        clearTimeout(timer);
        lastFetchErr = err;
        const info = formatNetworkOrTlsError(err, 'Failed to fetch URL.');
        if (attempt === 0 && info.isRetryable) {
          continue;
        }
        break;
      }
    }

    if (!res) {
      const info = formatNetworkOrTlsError(lastFetchErr, 'Failed to fetch URL.');
      return { ok: false, url: rawUrl, error: info.message };
    }

    try {

      if (res.status >= 300 && res.status < 400) {
        await res.body?.cancel().catch(() => {});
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
        await res.body?.cancel().catch(() => {});
        if (res.status === 403 || res.status === 429) {
          const seFallback = await tryFetchStackExchangeQuestion(
            validation.url,
            rawUrl,
            maxChars,
            fetchFn,
            lookupFn
          );
          if (seFallback) return seFallback;

          const npmFallback = await tryFetchNpmPackage(
            validation.url,
            rawUrl,
            maxChars,
            fetchFn,
            lookupFn
          );
          if (npmFallback) return npmFallback;
        }
        return {
          ok: false,
          url: rawUrl,
          finalUrl: validation.url.toString(),
          error:
            res.status === 403 || res.status === 429
              ? `Remote server returned HTTP ${res.status} (access blocked or rate-limited by the site).`
              : `Remote server returned HTTP ${res.status}.`,
        };
      }

      const contentType = (res.headers.get('content-type') || 'text/plain').toLowerCase();
      const mimeType = contentType.split(';')[0].trim();

      // Handle direct safe raster image URLs cleanly
      const safeImageMime = normalizeSafeImageMime(mimeType);
      if (safeImageMime) {
        if (res.body) {
          await res.body.cancel().catch(() => {});
        }
        const finalUrl = validation.url.toString();
        const imgTitle = deriveImageTitleFromUrl(finalUrl);
        return {
          ok: true,
          url: rawUrl,
          finalUrl,
          title: imgTitle,
          contentType: safeImageMime,
          isImage: true,
          markdown: `![${imgTitle}](${finalUrl})\n\nDirect web image (${safeImageMime}).`,
          images: [{ url: finalUrl, alt: imgTitle }],
          truncated: false,
        };
      }

      if (
        /^(?:image|audio|video|font)\//.test(mimeType) ||
        /^application\/(?:octet-stream|pdf|zip|gzip|x-tar|wasm|vnd\.)/.test(mimeType)
      ) {
        return {
          ok: false,
          url: rawUrl,
          finalUrl: validation.url.toString(),
          error: `Unsupported binary content type (${mimeType}). Only HTML, Markdown, JSON, plain text, and raster image URLs can be fetched.`,
        };
      }
      const { text, truncated: bodyTruncated } = await readResponseTextWithLimit(res);

      let title = '';
      let markdown = '';
      let images: ExtractedWebImage[] = [];

      if (contentType.includes('text/html') || contentType.includes('application/xhtml')) {
        const converted = htmlToCleanMarkdown(text, validation.url.toString());
        title = converted.title;
        markdown = converted.markdown;
        images = converted.images;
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
        ...(images.length > 0 ? { images } : {}),
        truncated: bodyTruncated || charTruncated,
      };
    } catch (err) {
      const info = formatNetworkOrTlsError(err, 'Failed to fetch URL.');
      return { ok: false, url: rawUrl, error: info.message };
    }
  }
}

const TLS_ERROR_CODES = new Set([
  'CERT_HAS_EXPIRED',
  'CERT_NOT_YET_VALID',
  'CERT_REVOKED',
  'CERT_SIGNATURE_FAILURE',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'UNABLE_TO_GET_ISSUER_CERT',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'ERR_TLS_CERT_ALTNAME_INVALID',
  'ERR_TLS_HANDSHAKE_TIMEOUT',
  'HOSTNAME_MISMATCH',
]);

const RETRYABLE_NET_CODES = new Set([
  'ECONNRESET',
  'ETIMEDOUT',
  'EPIPE',
  'EAI_AGAIN',
  'UND_ERR_SOCKET',
  'UND_ERR_CONNECT_TIMEOUT',
  'ERR_TLS_HANDSHAKE_TIMEOUT',
]);

export function formatNetworkOrTlsError(
  err: unknown,
  fallback = 'Network request failed.'
): { message: string; isTls: boolean; isRetryable: boolean } {
  const rec = (err && typeof err === 'object' ? err : {}) as {
    name?: string;
    message?: string;
    code?: string;
    cause?: { code?: string; message?: string; reason?: string };
  };
  if (rec.name === 'AbortError') {
    return { message: 'Request timed out.', isTls: false, isRetryable: true };
  }
  const code = String(rec.cause?.code || rec.code || '').toUpperCase();
  const detail = String(rec.cause?.message || rec.cause?.reason || rec.message || '').trim();
  const isTls =
    TLS_ERROR_CODES.has(code) ||
    code.startsWith('ERR_SSL_') ||
    code.startsWith('ERR_TLS_') ||
    /certificate|ssl|tls handshake|unable to verify|self[- ]signed|x509/i.test(detail);
  const isTransientTls =
    code === 'ERR_TLS_HANDSHAKE_TIMEOUT' ||
    /unexpected eof|eof occurred in violation of protocol|handshake timeout/i.test(detail);
  const isRetryable =
    isTransientTls ||
    RETRYABLE_NET_CODES.has(code) ||
    /socket hang up|econnreset|other side closed/i.test(detail);

  if (isTls) {
    const reason = code || detail || 'certificate verification error';
    return {
      message: `TLS/SSL certificate error (${reason}). Verify system root certificates or proxy TLS settings.`,
      isTls: true,
      isRetryable,
    };
  }
  if (detail && detail.toLowerCase() !== 'fetch failed') {
    return { message: detail, isTls: false, isRetryable };
  }
  if (code) {
    return { message: `${fallback} (${code})`, isTls: false, isRetryable };
  }
  return { message: fallback, isTls: false, isRetryable };
}

async function readResponseBufferWithLimit(
  res: Response,
  maxBytes = MAX_WEB_IMAGE_BYTES
): Promise<{ buffer: Buffer; exceeded: boolean }> {
  if (!res.body) {
    const ab = await res.arrayBuffer();
    if (ab.byteLength > maxBytes) {
      return { buffer: Buffer.alloc(0), exceeded: true };
    }
    return { buffer: Buffer.from(ab), exceeded: false };
  }

  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      return { buffer: Buffer.alloc(0), exceeded: true };
    }
    chunks.push(value);
  }

  return { buffer: Buffer.concat(chunks.map((c) => Buffer.from(c))), exceeded: false };
}

export async function fetchPublicWebImage(
  rawUrl: string,
  options?: {
    maxBytes?: number;
    lookupFn?: LookupAllFn;
    fetchFn?: typeof fetch;
  }
): Promise<WebImageProxyResult> {
  const maxBytes = Math.max(64 * 1024, Math.min(MAX_WEB_IMAGE_BYTES, Number(options?.maxBytes || MAX_WEB_IMAGE_BYTES)));
  const fetchFn = options?.fetchFn || fetch;
  const lookupFn = options?.lookupFn;

  let currentUrl = rawUrl.trim();
  let redirects = 0;

  while (true) {
    const validation = await validatePublicFetchUrl(currentUrl, lookupFn);
    if (!validation.ok) {
      return { ok: false, status: 400, error: validation.error };
    }

    const hostLower = validation.url.hostname.toLowerCase();
    const useApiUa = isWikimediaHost(hostLower);
    let res: Response | null = null;
    let lastImgErr: unknown = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
      try {
        res = await fetchFn(validation.url.toString(), {
          method: 'GET',
          redirect: 'manual',
          headers: {
            'User-Agent': useApiUa ? API_USER_AGENT : USER_AGENT,
            Accept: 'image/avif,image/webp,image/png,image/jpeg,image/gif,*/*;q=0.5',
          },
          signal: controller.signal,
        });
        clearTimeout(timer);
        lastImgErr = null;
        break;
      } catch (err) {
        clearTimeout(timer);
        lastImgErr = err;
        const info = formatNetworkOrTlsError(err, 'Failed to fetch web image.');
        if (attempt === 0 && info.isRetryable) {
          continue;
        }
        break;
      }
    }

    if (!res) {
      const info = formatNetworkOrTlsError(lastImgErr, 'Failed to fetch web image.');
      return { ok: false, status: 502, error: info.message };
    }

    try {

      if (res.status >= 300 && res.status < 400) {
        await res.body?.cancel().catch(() => {});
        const location = res.headers.get('location');
        if (!location) {
          return { ok: false, status: 502, error: `Redirect (${res.status}) missing Location header.` };
        }
        if (redirects >= MAX_REDIRECTS) {
          return { ok: false, status: 502, error: 'Too many redirects.' };
        }
        currentUrl = new URL(location, validation.url).toString();
        redirects += 1;
        continue;
      }

      if (!res.ok) {
        await res.body?.cancel().catch(() => {});
        return { ok: false, status: 502, error: `Image server returned HTTP ${res.status}.` };
      }

      const contentTypeHeader = res.headers.get('content-type') || '';
      const safeMime = normalizeSafeImageMime(contentTypeHeader);
      if (!safeMime) {
        if (res.body) await res.body.cancel().catch(() => {});
        const reported = contentTypeHeader.split(';')[0].trim() || 'unknown';
        return {
          ok: false,
          status: 415,
          error: `Unsupported or unsafe image type (${reported}). Only raster images (PNG, JPEG, WebP, GIF, AVIF, BMP) are allowed.`,
        };
      }

      const contentLength = Number(res.headers.get('content-length') || '0');
      if (Number.isFinite(contentLength) && contentLength > maxBytes) {
        if (res.body) await res.body.cancel().catch(() => {});
        return { ok: false, status: 413, error: `Image exceeds maximum size of ${Math.round(maxBytes / (1024 * 1024))} MB.` };
      }

      const { buffer, exceeded } = await readResponseBufferWithLimit(res, maxBytes);
      if (exceeded) {
        return { ok: false, status: 413, error: `Image exceeds maximum size of ${Math.round(maxBytes / (1024 * 1024))} MB.` };
      }
      if (buffer.byteLength === 0) {
        return { ok: false, status: 502, error: 'Empty image response.' };
      }
      if (looksLikeHtmlOrSvgPayload(buffer)) {
        return { ok: false, status: 415, error: 'Upstream response did not contain safe raster image data.' };
      }

      return {
        ok: true,
        finalUrl: validation.url.toString(),
        contentType: safeMime,
        buffer,
      };
    } catch (err) {
      const info = formatNetworkOrTlsError(err, 'Failed to fetch web image.');
      return { ok: false, status: 502, error: info.message };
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
  tlsError?: string;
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
): Promise<{ ok: boolean; status: number; data: unknown; tlsError?: string }> {
  for (let attempt = 0; attempt < 2; attempt++) {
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
    } catch (err) {
      clearTimeout(timer);
      const info = formatNetworkOrTlsError(err);
      if (attempt === 0 && info.isRetryable) {
        continue;
      }
      return { ok: false, status: 0, data: null, ...(info.isTls ? { tlsError: info.message } : {}) };
    }
  }
  return { ok: false, status: 0, data: null };
}

async function fetchApiJson<T>(
  url: string,
  fetchFn: typeof fetch,
  timeoutMs = 5500
): Promise<T | null> {
  const res = await fetchJsonWithTimeout(url, fetchFn, timeoutMs);
  return res.ok ? (res.data as T) : null;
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

  let lastTlsError: string | undefined;
  for (let attempt = 0; attempt < 2; attempt++) {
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
    } catch (err) {
      clearTimeout(timer);
      const info = formatNetworkOrTlsError(err);
      if (info.isTls) lastTlsError = info.message;
      if (attempt === 0 && info.isRetryable) {
        continue;
      }
      break;
    }
  }
  return {
    provider: 'google-news',
    ok: false,
    results: [],
    ...(lastTlsError ? { tlsError: lastTlsError } : {}),
  };
}

async function searchDuckDuckGoHtml(
  encoded: string,
  limit: number,
  recency: WebSearchRecency | undefined,
  fetchFn: typeof fetch
): Promise<{ provider: string; results: WebSearchResult[]; tlsError?: string } | null> {
  const dfParam = recency ? `&df=${DDG_RECENCY_MAP[recency]}` : '';
  let ddgChallenged = false;
  let lastTlsError: string | undefined;
  for (const candidate of [
    { name: 'duckduckgo-html', url: `https://html.duckduckgo.com/html/?q=${encoded}${dfParam}`, timeoutMs: 6500 },
    { name: 'duckduckgo-lite', url: `https://lite.duckduckgo.com/lite/?q=${encoded}${dfParam}`, timeoutMs: 4500 },
  ]) {
    if (ddgChallenged) break;
    for (let attempt = 0; attempt < 2; attempt++) {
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
        break;
      } catch (err) {
        clearTimeout(timer);
        const info = formatNetworkOrTlsError(err);
        if (info.isTls) lastTlsError = info.message;
        if (attempt === 0 && info.isRetryable) {
          continue;
        }
        break;
      }
    }
  }
  return lastTlsError ? { provider: 'duckduckgo-html', results: [], tlsError: lastTlsError } : null;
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
  let tlsErrorMessage: string | undefined;

  // 0. For news/current-events queries, run real-time Google News RSS (sorted newest-first with pubDate)
  //    in parallel with recency-filtered DuckDuckGo HTML (for direct fetchable publisher links).
  if (newsMode) {
    const [newsBucket, ddgMatch] = await Promise.all([
      searchGoogleNewsRss(query, limit, effectiveRecency, fetchFn),
      searchDuckDuckGoHtml(encoded, Math.min(limit, 4), effectiveRecency, fetchFn),
    ]);
    if (newsBucket.tlsError) tlsErrorMessage = newsBucket.tlsError;
    if (ddgMatch?.tlsError) tlsErrorMessage = ddgMatch.tlsError;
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
  if (ddgResult?.tlsError) tlsErrorMessage = ddgResult.tlsError;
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
    error: tlsErrorMessage || 'Search providers are unreachable offline or temporarily unavailable.',
  };
}

interface ImageProviderBucket {
  provider: string;
  ok: boolean;
  images: WebImageResult[];
  tlsError?: string;
}

function cleanCommonsFileTitle(rawTitle: string): string {
  return rawTitle
    .replace(/^File:/i, '')
    .replace(/\.[a-z0-9]{2,5}$/i, '')
    .replace(/[_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

async function searchWikipediaPageImages(
  encoded: string,
  limit: number,
  fetchFn: typeof fetch
): Promise<ImageProviderBucket> {
  const url = `https://en.wikipedia.org/w/api.php?action=query&generator=search&gsrsearch=${encoded}&gsrlimit=${Math.min(
    10,
    limit + 4
  )}&prop=pageimages|info&piprop=thumbnail|original&pithumbsize=1200&inprop=url&format=json`;
  const data = await fetchApiJson<{
    query?: {
      pages?: Record<
        string,
        {
          index?: number;
          title?: string;
          fullurl?: string;
          thumbnail?: { source?: string; width?: number; height?: number };
          original?: { source?: string; width?: number; height?: number };
        }
      >;
    };
  }>(url, fetchFn, 6000);
  if (!data) return { provider: 'wikipedia-images', ok: false, images: [] };

  const pages = Object.values(data.query?.pages || {}).sort(
    (a, b) => (a.index ?? 999) - (b.index ?? 999)
  );
  const images: WebImageResult[] = [];
  for (const page of pages) {
    if (images.length >= limit) break;
    const thumb = page.thumbnail;
    const orig = page.original;
    const chosenUrl =
      (thumb?.source && !isLikelyUnsafeOrNonRasterImageUrl(thumb.source) ? thumb.source : null) ||
      (orig?.source && !isLikelyUnsafeOrNonRasterImageUrl(orig.source) ? orig.source : null);
    if (!chosenUrl) continue;
    const safeImg = resolveSafeHttpUrl(chosenUrl);
    if (!safeImg) continue;
    const w = thumb?.source === chosenUrl ? thumb.width : orig?.width;
    const h = thumb?.source === chosenUrl ? thumb.height : orig?.height;
    if ((w && w < 120) || (h && h < 90)) continue;

    const title = sanitizeMarkdownAlt(page.title, deriveImageTitleFromUrl(safeImg));
    const sourceUrl =
      resolveSafeHttpUrl(page.fullurl || '') ||
      `https://en.wikipedia.org/wiki/${encodeURIComponent((page.title || '').replace(/ /g, '_'))}`;
    images.push({
      title,
      imageUrl: safeImg,
      thumbnailUrl: thumb?.source ? resolveSafeHttpUrl(thumb.source) || safeImg : safeImg,
      sourceUrl,
      width: w,
      height: h,
      attribution: 'Wikipedia',
      provider: 'wikipedia-images',
    });
  }
  return { provider: 'wikipedia-images', ok: true, images };
}

async function searchWikimediaCommonsImages(
  encoded: string,
  limit: number,
  fetchFn: typeof fetch
): Promise<ImageProviderBucket> {
  const url = `https://commons.wikimedia.org/w/api.php?action=query&generator=search&gsrnamespace=6&gsrsearch=${encoded}&gsrlimit=${Math.min(
    12,
    limit + 6
  )}&prop=imageinfo&iiprop=url|size|mime|extmetadata&iiurlwidth=1200&format=json`;
  const data = await fetchApiJson<{
    query?: {
      pages?: Record<
        string,
        {
          index?: number;
          title?: string;
          imageinfo?: Array<{
            url?: string;
            thumburl?: string;
            descriptionurl?: string;
            width?: number;
            height?: number;
            thumbwidth?: number;
            thumbheight?: number;
            mime?: string;
            extmetadata?: {
              Artist?: { value?: string };
              LicenseShortName?: { value?: string };
              ImageDescription?: { value?: string };
            };
          }>;
        }
      >;
    };
  }>(url, fetchFn, 6500);
  if (!data) return { provider: 'wikimedia-commons', ok: false, images: [] };

  const pages = Object.values(data.query?.pages || {}).sort(
    (a, b) => (a.index ?? 999) - (b.index ?? 999)
  );
  const images: WebImageResult[] = [];
  for (const page of pages) {
    if (images.length >= limit) break;
    const info = page.imageinfo?.[0];
    if (!info) continue;
    if (!normalizeSafeImageMime(info.mime)) continue;
    const rawImage =
      (info.width && info.width > 1600 && info.thumburl ? info.thumburl : info.url) || info.thumburl;
    if (!rawImage) continue;
    const safeImg = resolveSafeHttpUrl(rawImage);
    if (!safeImg || isLikelyUnsafeOrNonRasterImageUrl(safeImg)) continue;
    const w = rawImage === info.thumburl ? info.thumbwidth || info.width : info.width;
    const h = rawImage === info.thumburl ? info.thumbheight || info.height : info.height;
    if ((w && w < 180) || (h && h < 120)) continue;

    const cleanTitle = sanitizeMarkdownAlt(
      cleanCommonsFileTitle(page.title || ''),
      deriveImageTitleFromUrl(safeImg)
    );
    const artist = stripTags(info.extmetadata?.Artist?.value || '').slice(0, 60);
    const license = stripTags(info.extmetadata?.LicenseShortName?.value || '').slice(0, 40);
    const attribution = [artist, license].filter(Boolean).join(' · ') || 'Wikimedia Commons';

    images.push({
      title: cleanTitle,
      imageUrl: safeImg,
      thumbnailUrl: info.thumburl ? resolveSafeHttpUrl(info.thumburl) || safeImg : safeImg,
      sourceUrl: resolveSafeHttpUrl(info.descriptionurl || '') || safeImg,
      width: w,
      height: h,
      attribution,
      provider: 'wikimedia-commons',
    });
  }
  return { provider: 'wikimedia-commons', ok: true, images };
}

async function searchOpenverseImages(
  encoded: string,
  limit: number,
  fetchFn: typeof fetch
): Promise<ImageProviderBucket> {
  const url = `https://api.openverse.org/v1/images/?q=${encoded}&page_size=${Math.min(
    10,
    limit + 2
  )}&mature=false`;
  const data = await fetchApiJson<{
    results?: Array<{
      title?: string;
      url?: string;
      thumbnail?: string;
      foreign_landing_url?: string;
      width?: number;
      height?: number;
      creator?: string;
      license?: string;
      source?: string;
    }>;
  }>(url, fetchFn, 5000);
  if (!data) return { provider: 'openverse', ok: false, images: [] };

  const images: WebImageResult[] = [];
  for (const item of data.results || []) {
    if (images.length >= limit) break;
    const safeImg = resolveSafeHttpUrl(item.url || '');
    if (!safeImg || isLikelyUnsafeOrNonRasterImageUrl(safeImg)) continue;
    if ((item.width && item.width < 180) || (item.height && item.height < 120)) continue;

    const title = sanitizeMarkdownAlt(item.title, deriveImageTitleFromUrl(safeImg));
    const attribution =
      [item.creator, item.license ? item.license.toUpperCase() : '', item.source]
        .filter(Boolean)
        .join(' · ') || 'Openverse';
    images.push({
      title,
      imageUrl: safeImg,
      thumbnailUrl: item.thumbnail ? resolveSafeHttpUrl(item.thumbnail) || safeImg : safeImg,
      sourceUrl: resolveSafeHttpUrl(item.foreign_landing_url || '') || safeImg,
      width: item.width,
      height: item.height,
      attribution,
      provider: 'openverse',
    });
  }
  return { provider: 'openverse', ok: true, images };
}

export function interleaveImageResults(
  buckets: Array<{ provider: string; images: WebImageResult[] }>,
  limit: number
): { images: WebImageResult[]; providers: string[] } {
  const nonEmpty = buckets.filter((b) => b.images.length > 0);
  const seenUrls = new Set<string>();
  const merged: WebImageResult[] = [];
  const usedProviders = new Set<string>();
  const cursors = nonEmpty.map(() => 0);

  let progressed = true;
  while (merged.length < limit && progressed) {
    progressed = false;
    for (let i = 0; i < nonEmpty.length && merged.length < limit; i++) {
      const bucket = nonEmpty[i];
      while (cursors[i] < bucket.images.length) {
        const candidate = bucket.images[cursors[i]++];
        const normKey = candidate.imageUrl.replace(/#.*$/, '').toLowerCase();
        if (seenUrls.has(normKey)) continue;
        seenUrls.add(normKey);
        merged.push(candidate);
        usedProviders.add(bucket.provider);
        progressed = true;
        break;
      }
    }
  }

  return { images: merged, providers: Array.from(usedProviders) };
}

export function parseBingImageResults(rawHtml: string, limit = 8): WebImageResult[] {
  const images: WebImageResult[] = [];
  const seen = new Set<string>();
  const attrRegex = /\bm="(\{[^"]+\})"/g;
  let match: RegExpExecArray | null;
  while ((match = attrRegex.exec(rawHtml)) !== null && images.length < limit) {
    try {
      const parsed = JSON.parse(decodeHtmlEntities(match[1])) as {
        murl?: string;
        turl?: string;
        purl?: string;
        t?: string;
        desc?: string;
      };
      const safeImg = resolveSafeHttpUrl(String(parsed.murl || ''));
      if (!safeImg || isLikelyUnsafeOrNonRasterImageUrl(safeImg)) continue;
      const key = safeImg.replace(/#.*$/, '').toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      const safeThumb = resolveSafeHttpUrl(String(parsed.turl || '')) || safeImg;
      const safeSource = resolveSafeHttpUrl(String(parsed.purl || '')) || safeImg;
      let host = '';
      try {
        host = new URL(safeSource).hostname.replace(/^www\./i, '');
      } catch {
        host = '';
      }
      const title = sanitizeMarkdownAlt(
        (parsed.t || parsed.desc || '').trim(),
        deriveImageTitleFromUrl(safeImg)
      );
      images.push({
        title,
        imageUrl: safeImg,
        thumbnailUrl: safeThumb,
        sourceUrl: safeSource,
        attribution: host ? `Bing Images · ${host}` : 'Bing Images',
        provider: 'bing-images',
      });
    } catch {
      // ignore malformed candidate
    }
  }
  return images;
}

async function searchBingImages(
  encoded: string,
  limit: number,
  fetchFn: typeof fetch
): Promise<ImageProviderBucket> {
  const count = Math.min(24, Math.max(10, limit * 2 + 6));
  const candidates = [
    `https://www.bing.com/images/async?q=${encoded}&first=1&count=${count}&adlt=moderate`,
    `https://www.bing.com/images/search?q=${encoded}&form=HDRSC2&first=1`,
  ];
  let anyOk = false;
  let lastTlsError: string | undefined;
  for (const url of candidates) {
    for (let attempt = 0; attempt < 2; attempt++) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 6500);
      try {
        const res = await fetchFn(url, {
          method: 'GET',
          headers: {
            'User-Agent': USER_AGENT,
            Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
            'Accept-Language': 'en-US,en;q=0.9',
          },
          signal: controller.signal,
        });
        clearTimeout(timer);
        if (!res.ok) break;
        anyOk = true;
        const html = await res.text();
        const parsed = parseBingImageResults(html, limit);
        if (parsed.length > 0) {
          return { provider: 'bing-images', ok: true, images: parsed };
        }
        break;
      } catch (err) {
        clearTimeout(timer);
        const info = formatNetworkOrTlsError(err);
        if (info.isTls) lastTlsError = info.message;
        if (attempt === 0 && info.isRetryable) {
          continue;
        }
        break;
      }
    }
  }
  return {
    provider: 'bing-images',
    ok: anyOk,
    images: [],
    ...(lastTlsError ? { tlsError: lastTlsError } : {}),
  };
}

export async function searchWebImagesFree(
  rawQuery: string,
  maxResults = 6,
  fetchFn: typeof fetch = fetch
): Promise<WebImageSearchResponse> {
  const query = rawQuery.trim();
  const limit = Math.max(1, Math.min(10, Number(maxResults || 6)));
  if (!query) {
    return { ok: false, query: '', images: [], error: 'Image search query is required.' };
  }

  const encoded = encodeURIComponent(query);
  const buckets = await Promise.all([
    searchBingImages(encoded, limit, fetchFn),
    searchWikipediaPageImages(encoded, limit, fetchFn),
    searchWikimediaCommonsImages(encoded, limit, fetchFn),
  ]);

  let anySucceeded = buckets.some((b) => b.ok);
  let { images, providers } = interleaveImageResults(buckets, limit);

  // Only query Openverse as fallback if primary providers returned fewer than requested images
  if (images.length < limit) {
    const openverse = await searchOpenverseImages(encoded, limit, fetchFn);
    anySucceeded = anySucceeded || openverse.ok;
    if (openverse.images.length > 0) {
      buckets.push(openverse);
      const merged = interleaveImageResults(buckets, limit);
      images = merged.images;
      providers = merged.providers;
    }
  }

  if (images.length > 0) {
    return {
      ok: true,
      query,
      provider: providers.join('+'),
      images,
    };
  }

  if (anySucceeded) {
    return {
      ok: true,
      query,
      provider: 'web-images',
      images: [],
    };
  }

  const tlsError = buckets.find((b) => b.tlsError)?.tlsError;
  return {
    ok: false,
    query,
    images: [],
    error: tlsError || 'Image search providers are unreachable offline or temporarily unavailable.',
  };
}
