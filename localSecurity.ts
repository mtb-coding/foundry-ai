import crypto from 'crypto';

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1']);
const LOOPBACK_BIND_HOSTS = new Set(['127.0.0.1', 'localhost', '::1']);

export const TOKEN_PROTECTED_PATHS = new Set([
  '/api/ollama/health',
  '/api/ollama/ps',
  '/api/ollama/show',
  '/api/ollama/embed',
  '/api/ollama/embeddings',
  '/api/ollama/chat',
  '/api/ollama/unload',
  '/api/ollama/delete',
  '/api/ollama/pull',
]);

export function generateFoundryToken(): string {
  return crypto.randomBytes(32).toString('hex');
}

export function isLoopbackBindHost(host: string): boolean {
  return LOOPBACK_BIND_HOSTS.has(host.trim().toLowerCase());
}

export function requiresFoundryToken(pathname: string): boolean {
  return pathname.startsWith('/api/');
}

export function normalizeSafeOllamaBase(rawUrl: string | undefined, defaultUrl = 'http://127.0.0.1:11434'): string | null {
  const candidate = (rawUrl || defaultUrl).trim().replace(/\/+$/, '');
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    if (parsed.username || parsed.password) {
      return null;
    }
    const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (
      !host ||
      host === '0.0.0.0' ||
      host === '::' ||
      host === 'metadata.google.internal' ||
      host.startsWith('169.254.') ||
      host.startsWith('fe80:')
    ) {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

export function parseHostHeader(
  hostHeader: string | undefined
): { hostname: string; port: string | null } | null {
  if (typeof hostHeader !== 'string') return null;
  const host = hostHeader.trim().toLowerCase();
  if (!host) return null;

  if (host.startsWith('[')) {
    const end = host.indexOf(']');
    if (end === -1) return null;
    const hostname = host.slice(1, end);
    const rest = host.slice(end + 1);
    if (rest && !rest.startsWith(':')) return null;
    const port = rest.startsWith(':') ? rest.slice(1) : null;
    if (port !== null && !/^\d+$/.test(port)) return null;
    return { hostname, port };
  }

  const colon = host.lastIndexOf(':');
  if (colon !== -1 && /^\d+$/.test(host.slice(colon + 1))) {
    return { hostname: host.slice(0, colon), port: host.slice(colon + 1) };
  }
  return { hostname: host, port: null };
}

export function isAllowedApiHost(hostHeader: string | undefined, port: number): boolean {
  const parsed = parseHostHeader(hostHeader);
  if (!parsed || !LOOPBACK_HOSTS.has(parsed.hostname)) return false;
  if (parsed.port !== null && parsed.port !== String(port)) return false;
  return true;
}

export function isAllowedApiOrigin(origin: string | undefined, port: number): boolean {
  if (origin === undefined || origin === '') return true;
  try {
    const url = new URL(origin);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
    if (!LOOPBACK_HOSTS.has(url.hostname.toLowerCase())) return false;
    const actualPort = url.port || (url.protocol === 'https:' ? '443' : '80');
    return actualPort === String(port);
  } catch {
    return false;
  }
}

export function tokensMatch(provided: string | undefined, expected: string): boolean {
  if (typeof provided !== 'string' || typeof expected !== 'string') return false;
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  if (a.length !== b.length) {
    crypto.timingSafeEqual(b, b);
    return false;
  }
  return crypto.timingSafeEqual(a, b);
}

export function injectFoundryToken(html: string, token: string): string {
  const meta = `<meta name="foundry-token" content="${token}">`;
  if (/<meta\s+name=["']foundry-token["']/i.test(html)) {
    return html.replace(
      /<meta\s+name=["']foundry-token["'][^>]*>/i,
      meta
    );
  }
  if (/<head[^>]*>/i.test(html)) {
    return html.replace(/<head([^>]*)>/i, `<head$1>\n    ${meta}`);
  }
  return `${meta}\n${html}`;
}
