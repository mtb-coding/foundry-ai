import crypto from 'crypto';

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1']);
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

const STATIC_ASSET_PREFIXES = [
  '/assets/',
  '/src/',
  '/@vite/',
  '/@fs/',
  '/@id/',
  '/@react-refresh',
  '/node_modules/',
];

const STATIC_ASSET_EXTENSIONS = new Set([
  '.js',
  '.mjs',
  '.cjs',
  '.ts',
  '.tsx',
  '.jsx',
  '.css',
  '.map',
  '.woff',
  '.woff2',
  '.ttf',
  '.otf',
  '.eot',
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.gif',
  '.ico',
  '.svg',
  '.wasm',
  '.json',
]);

/**
 * Returns true only for static module/asset requests that opaque-origin (sandbox="allow-scripts")
 * preview iframes legitimately need to load. Never returns true for HTML documents, /api/*,
 * or extensionless SPA fallback routes (which serve index.html containing FOUNDRY_TOKEN).
 */
/** Express matches routes without regard to case, so `/API/...` reaches the same handlers as `/api/...`. */
export function isApiPath(pathname: string): boolean {
  return /^\/api(?:\/|$)/i.test(pathname);
}

export function isNullOriginStaticAssetPath(pathname: string): boolean {
  const clean = (pathname || '').split('?')[0].split('#')[0];
  if (!clean || clean === '/' || clean === '/index.html' || clean === '/preview.html') {
    return false;
  }
  if (isApiPath(clean)) {
    return false;
  }
  const lower = clean.toLowerCase();
  if (lower.endsWith('.html') || lower.endsWith('.htm')) {
    return false;
  }
  if (STATIC_ASSET_PREFIXES.some((prefix) => clean.startsWith(prefix))) {
    return true;
  }
  const lastDot = lower.lastIndexOf('.');
  const lastSlash = lower.lastIndexOf('/');
  if (lastDot > lastSlash && lastDot !== -1) {
    return STATIC_ASSET_EXTENSIONS.has(lower.slice(lastDot));
  }
  return false;
}

function isBlockedOllamaHost(rawHost: string): boolean {
  const host = rawHost.trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (!host) return true;
  if (
    host === '0.0.0.0' ||
    host === '::' ||
    host === '::0' ||
    host === 'metadata.google.internal' ||
    host === 'metadata.goog' ||
    host === 'instance-data' ||
    host === 'instance-data.ec2.internal'
  ) {
    return true;
  }
  if (host.startsWith('169.254.')) return true;
  // IPv6 link-local fe80::/10 covers fe80..febf
  if (/^fe[89ab][0-9a-f]:/.test(host)) return true;
  // IPv4-mapped IPv6 forms (dotted or hex, e.g., ::ffff:169.254.169.254, ::ffff:a9fe:a9fe, ::ffff:0.0.0.0, ::ffff:0:0)
  const v4MappedDotted = host.match(/^(?:::ffff:|0:0:0:0:0:ffff:)(\d+\.\d+\.\d+\.\d+)$/);
  if (v4MappedDotted) {
    const mapped = v4MappedDotted[1];
    if (mapped === '0.0.0.0' || mapped.startsWith('169.254.')) return true;
  }
  const v4MappedHex = host.match(/^(?:::ffff:|0:0:0:0:0:ffff:)([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (v4MappedHex) {
    const hi = parseInt(v4MappedHex[1], 16);
    const lo = parseInt(v4MappedHex[2], 16);
    if ((hi === 0 && lo === 0) || hi === 0xa9fe) return true;
  }
  return false;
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
    if (isBlockedOllamaHost(parsed.hostname)) {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

export function normalizeSafeOpenAiBase(
  rawUrl: string | undefined,
  defaultUrl = 'http://127.0.0.1:1234/v1'
): string | null {
  const candidate = (rawUrl || defaultUrl).trim().replace(/\/+$/, '');
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    if (parsed.username || parsed.password) {
      return null;
    }
    if (isBlockedOllamaHost(parsed.hostname)) {
      return null;
    }
    const cleanPath = parsed.pathname.replace(/\/+$/, '');
    return `${parsed.origin}${cleanPath}`;
  } catch {
    return null;
  }
}

/**
 * Validates a local voice server base URL. Unlike normalizeSafeOpenAiBase,
 * missing/empty URLs return null instead of silently defaulting to LM Studio.
 */
export function normalizeSafeVoiceBase(rawUrl: string | undefined): string | null {
  const candidate = (rawUrl || '').trim().replace(/\/+$/, '');
  if (!candidate) return null;
  return normalizeSafeOpenAiBase(candidate, '');
}

function isLoopbackVoiceHostname(rawHost: string): boolean {
  const host = rawHost.trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (!host) return false;
  if (LOOPBACK_HOSTS.has(host) || host.endsWith('.localhost')) return true;
  if (/^127\.\d+\.\d+\.\d+$/.test(host)) return true;
  const v4Mapped = host.match(/^(?:::ffff:|0:0:0:0:0:ffff:)(\d+\.\d+\.\d+\.\d+)$/);
  if (v4Mapped && /^127\./.test(v4Mapped[1])) return true;
  const v4MappedHex = host.match(/^(?:::ffff:|0:0:0:0:0:ffff:)([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (v4MappedHex) {
    const hi = parseInt(v4MappedHex[1], 16);
    if (((hi >> 8) & 255) === 127) return true;
  }
  return false;
}

/**
 * Returns true when it is safe to forward LOCAL_VOICE_API_KEY to targetBaseUrl:
 * either the target is a loopback address or explicitly listed in LOCAL_VOICE_ALLOWED_HOSTS.
 */
export function isVoiceApiKeyAllowedForTarget(
  targetBaseUrl: string,
  env: NodeJS.ProcessEnv = process.env
): boolean {
  try {
    const parsed = new URL(targetBaseUrl);
    if (isLoopbackVoiceHostname(parsed.hostname)) return true;

    const rawAllowlist = (env.LOCAL_VOICE_ALLOWED_HOSTS || '').trim();
    if (!rawAllowlist) return false;

    const targetHost = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    const targetHostPort = parsed.host.toLowerCase();
    const targetOrigin = parsed.origin.toLowerCase();

    for (const rawEntry of rawAllowlist.split(',')) {
      const entry = rawEntry.trim().toLowerCase().replace(/\/+$/, '');
      if (!entry) continue;
      if (entry === targetOrigin || entry === targetHostPort || entry === targetHost) {
        return true;
      }
      if (entry.startsWith('http://') || entry.startsWith('https://')) {
        try {
          const allowedUrl = new URL(entry);
          if (allowedUrl.origin.toLowerCase() === targetOrigin) return true;
        } catch {
          // ignore malformed allowlist entry
        }
      }
    }
    return false;
  } catch {
    return false;
  }
}

function isPrivateOrLoopbackHost(rawHost: string): boolean {
  const host = rawHost.trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (!host || isBlockedOllamaHost(host)) return true;
  if (
    LOOPBACK_HOSTS.has(host) ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    return true;
  }
  if (/^127\./.test(host) || /^10\./.test(host) || /^192\.168\./.test(host) || /^0\./.test(host)) {
    return true;
  }
  const m100 = host.match(/^100\.(\d+)\./);
  if (m100) {
    const oct = Number(m100[1]);
    if (oct >= 64 && oct <= 127) return true;
  }
  const m172 = host.match(/^172\.(\d+)\./);
  if (m172) {
    const oct = Number(m172[1]);
    if (oct >= 16 && oct <= 31) return true;
  }
  const m198 = host.match(/^198\.(\d+)\./);
  if (m198 && (Number(m198[1]) === 18 || Number(m198[1]) === 19)) {
    return true;
  }
  const firstOctet = host.match(/^(\d+)\.\d+\.\d+\.\d+$/);
  if (firstOctet && Number(firstOctet[1]) >= 224) {
    return true;
  }
  if (/^f[cd][0-9a-f]{2}:/.test(host) || /^ff[0-9a-f]{2}:/.test(host)) return true;
  const v4Mapped = host.match(/^(?:::ffff:|0:0:0:0:0:ffff:)(\d+\.\d+\.\d+\.\d+)$/);
  if (v4Mapped) {
    return isPrivateOrLoopbackHost(v4Mapped[1]);
  }
  const v4MappedHex = host.match(/^(?:::ffff:|0:0:0:0:0:ffff:)([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (v4MappedHex) {
    const hi = parseInt(v4MappedHex[1], 16);
    const lo = parseInt(v4MappedHex[2], 16);
    const dotted = `${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`;
    return isPrivateOrLoopbackHost(dotted);
  }
  return false;
}

/**
 * Validates a custom cloud API base URL, requiring HTTPS and rejecting loopback,
 * link-local, metadata, and RFC1918 private network destinations to prevent SSRF.
 */
export function normalizeSafeCloudBase(rawUrl: string | undefined): string | null {
  const candidate = (rawUrl || '').trim().replace(/\/+$/, '');
  if (!candidate) return null;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'https:') return null;
    if (parsed.username || parsed.password) return null;
    if (isPrivateOrLoopbackHost(parsed.hostname)) return null;
    const cleanPath = parsed.pathname.replace(/\/+$/, '');
    return `${parsed.origin}${cleanPath}`;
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
    const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (!LOOPBACK_HOSTS.has(host)) return false;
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

const SENSITIVE_ENV_KEY_RE =
  /(?:^|_)(?:API_KEY|APIKEY|SECRET|SECRET_KEY|ACCESS_KEY|PRIVATE_KEY|TOKEN|AUTH_TOKEN|SESSION_TOKEN|PASSWORD|PASSWD|CREDENTIAL|CREDENTIALS|DATABASE_URL|CONNECTION_STRING|SIGNING_KEY|WEBHOOK_SECRET|ENCRYPTION_KEY)$/i;

const SENSITIVE_ENV_PREFIXES = [
  'AWS_SECRET',
  'AWS_SESSION_TOKEN',
  'AWS_ACCESS_KEY',
  'OPENAI_',
  'OPENAI_COMPAT_',
  'ANTHROPIC_',
  'GEMINI_',
  'OPENROUTER_',
  'GROQ_',
  'DEEPSEEK_',
  'MISTRAL_',
  'XAI_',
  'TOGETHER_',
  'CUSTOM_CLOUD_',
  'GOOGLE_API_KEY',
  'GOOGLE_APPLICATION_CREDENTIALS',
  'STRIPE_',
  'TWILIO_',
  'SENDGRID_',
  'FOUNDRY_TOKEN',
];

/**
 * Returns a copy of the host environment with credential/secret variables stripped
 * so workspace shell commands inherit standard toolchains (PATH, HOME, LANG, etc.)
 * without leaking host API keys or cloud credentials.
 */
export function buildSafeSubprocessEnv(
  sourceEnv: NodeJS.ProcessEnv = process.env
): NodeJS.ProcessEnv {
  const safe: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(sourceEnv)) {
    if (value === undefined) continue;
    const upper = key.toUpperCase();
    if (SENSITIVE_ENV_KEY_RE.test(upper)) continue;
    if (SENSITIVE_ENV_PREFIXES.some((prefix) => upper.startsWith(prefix))) continue;
    safe[key] = value;
  }
  return safe;
}

