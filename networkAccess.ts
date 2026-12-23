import crypto from 'crypto';
import os from 'os';
import {
  isAllowedApiHost,
  isLoopbackBindHost,
  isNullOriginStaticAssetPath,
  parseHostHeader,
  tokensMatch,
} from './localSecurity';

export const ACCESS_FORM_PATH = '/__foundry/access';
const MIN_KEY_LENGTH = 16;
const COOKIE_MAX_AGE_SECONDS = 30 * 24 * 60 * 60;
const MAX_FAILURES_PER_MINUTE = 10;

export interface AccessRequest {
  method: string;
  path: string;
  remoteAddress: string | undefined;
  localPort: number;
  headers: Record<string, string | string[] | undefined>;
  /** From `?key=` or the access form. */
  submittedKey?: string;
}

export type AccessDecision =
  /** From this computer. The normal localhost checks still apply. */
  | { kind: 'local' }
  /** From the network, with a valid key. */
  | { kind: 'granted' }
  /** A file that holds no secrets, which sandboxed previews load without cookies. */
  | { kind: 'public' }
  | { kind: 'signed-in'; cookie: string }
  | { kind: 'denied'; status: 401 | 403 | 429; reason: string };

export interface NetworkAccess {
  key: string;
  isKeyGenerated: boolean;
  check(req: AccessRequest): AccessDecision;
}

function isLoopbackAddress(address: string | undefined): boolean {
  const plain = (address || '').toLowerCase().replace(/^::ffff:/, '');
  return plain === '::1' || /^127\.\d+\.\d+\.\d+$/.test(plain);
}

/** The IPv4 and IPv6 addresses other devices can use to reach this computer. */
export function listNetworkAddresses(interfaces = os.networkInterfaces()): string[] {
  return Object.values(interfaces)
    .flatMap((list) => list || [])
    .filter((entry) => !entry.internal && !/^(?:169\.254\.|fe80:)/i.test(entry.address))
    .map((entry) => entry.address.toLowerCase());
}

function readCookie(header: string | undefined, name: string): string | undefined {
  for (const part of (header || '').split(';')) {
    const [key, value] = part.trim().split('=');
    if (key === name) return value;
  }
  return undefined;
}

const single = (value: string | string[] | undefined): string | undefined =>
  Array.isArray(value) ? value[0] : value;

/**
 * Guards Foundry when devices other than this computer can reach it. Returns null when they can't,
 * so the default setup is unchanged. Throws when FOUNDRY_ACCESS_KEY is too short, because the key
 * gives access to a shell on this computer.
 */
export function createNetworkAccess(options: {
  host: string;
  env?: NodeJS.ProcessEnv;
  isProduction: boolean;
  listAddresses?: () => string[];
  now?: () => number;
}): NetworkAccess | null {
  const env = options.env ?? process.env;
  const listAddresses = options.listAddresses ?? listNetworkAddresses;
  const now = options.now ?? Date.now;
  const configuredKey = (env.FOUNDRY_ACCESS_KEY || '').trim();
  if (isLoopbackBindHost(options.host) && !configuredKey) return null;
  if (configuredKey && configuredKey.length < MIN_KEY_LENGTH) {
    throw new Error(`FOUNDRY_ACCESS_KEY must have at least ${MIN_KEY_LENGTH} characters.`);
  }
  const key = configuredKey || crypto.randomBytes(24).toString('base64url');
  // The cookie holds a value derived from the key, so reading a cookie doesn't reveal the key.
  const cookieValue = crypto.createHmac('sha256', key).update('foundry-access').digest('hex');
  const extraHosts = (env.FOUNDRY_ALLOWED_HOSTS || '')
    .split(',')
    .map((entry) => parseHostHeader(entry))
    .filter((entry) => entry !== null);
  const machineName = os.hostname().toLowerCase();
  const failures = new Map<string, { count: number; since: number }>();

  const isAllowedHost = (hostHeader: string | undefined, port: number): boolean => {
    if (isAllowedApiHost(hostHeader, port)) return true;
    const host = parseHostHeader(hostHeader);
    if (!host) return false;
    if (
      extraHosts.some(
        (extra) => extra.hostname === host.hostname && (!extra.port || extra.port === host.port)
      )
    ) {
      return true;
    }
    return (
      (host.port ?? '80') === String(port) &&
      [machineName, `${machineName}.local`, ...listAddresses()].includes(host.hostname)
    );
  };

  const isSameOrigin = (origin: string, hostHeader: string | undefined): boolean => {
    try {
      const url = new URL(origin);
      return url.host === new URL(`${url.protocol}//${hostHeader}`).host;
    } catch {
      return false;
    }
  };

  const recentFailures = (address: string) => {
    const entry = failures.get(address);
    if (entry && now() - entry.since < 60_000) return entry;
    failures.delete(address);
    return null;
  };

  const recordFailure = (address: string) => {
    const entry = recentFailures(address);
    if (entry) entry.count += 1;
    else {
      if (failures.size > 1000) failures.clear();
      failures.set(address, { count: 1, since: now() });
    }
  };

  return {
    key,
    isKeyGenerated: !configuredKey,
    check(req) {
      const host = single(req.headers.host);
      const origin = single(req.headers.origin);
      const cookieName = `foundry_access_${req.localPort}`;
      // A reverse proxy on this computer connects from loopback on behalf of someone else.
      const isProxied = Boolean(
        req.headers['x-forwarded-for'] || req.headers['x-forwarded-host'] || req.headers.forwarded
      );
      if (
        !isProxied &&
        isLoopbackAddress(req.remoteAddress) &&
        isAllowedApiHost(host, req.localPort)
      ) {
        return { kind: 'local' };
      }

      if (!isAllowedHost(host, req.localPort)) {
        return {
          kind: 'denied',
          status: 403,
          reason: 'This address is not allowed. Add it to FOUNDRY_ALLOWED_HOSTS to use it.',
        };
      }
      if (
        options.isProduction &&
        (req.method === 'GET' || req.method === 'HEAD') &&
        (req.path === '/preview.html' || isNullOriginStaticAssetPath(req.path))
      ) {
        return { kind: 'public' };
      }
      if (origin && !isSameOrigin(origin, host)) {
        return { kind: 'denied', status: 403, reason: 'Forbidden origin' };
      }

      if (req.submittedKey !== undefined) {
        const address = req.remoteAddress || 'unknown';
        if ((recentFailures(address)?.count ?? 0) >= MAX_FAILURES_PER_MINUTE) {
          return { kind: 'denied', status: 429, reason: 'Too many attempts. Try again in a minute.' };
        }
        if (tokensMatch(req.submittedKey.trim(), key)) {
          failures.delete(address);
          const secure = single(req.headers['x-forwarded-proto']) === 'https' ? '; Secure' : '';
          return {
            kind: 'signed-in',
            cookie: `${cookieName}=${cookieValue}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${COOKIE_MAX_AGE_SECONDS}${secure}`,
          };
        }
        recordFailure(address);
        return { kind: 'denied', status: 401, reason: 'That key is not correct.' };
      }
      if (tokensMatch(readCookie(single(req.headers.cookie), cookieName), cookieValue)) {
        return { kind: 'granted' };
      }
      return { kind: 'denied', status: 401, reason: '' };
    },
  };
}

export function renderAccessPage(reason: string): string {
  const message = reason.replace(/[&<>"]/g, (char) => `&#${char.charCodeAt(0)};`);
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Foundry access key</title>
<style>
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #111113; color: #ededef; font: 15px/1.5 system-ui, sans-serif; }
  form { width: min(340px, calc(100vw - 48px)); display: grid; gap: 12px; }
  h1 { font-size: 20px; margin: 0; }
  p { margin: 0; color: #a1a1aa; font-size: 13px; }
  [role=alert] { color: #fca5a5; }
  input, button { font: inherit; padding: 10px 12px; border-radius: 10px; border: 1px solid #3f3f46; }
  input { background: #18181b; color: inherit; }
  button { background: #ededef; color: #111113; font-weight: 600; cursor: pointer; }
</style>
</head>
<body>
<form method="post" action="${ACCESS_FORM_PATH}">
  <h1>Enter the access key</h1>
  <p>Foundry shows the key in the window where it was started.</p>
  ${message ? `<p role="alert">${message}</p>` : ''}
  <input type="password" name="key" aria-label="Access key" autocomplete="current-password" autofocus required>
  <button type="submit">Open Foundry</button>
</form>
</body>
</html>`;
}

/** Startup message. A key the user set is not printed, because logs may be shared. */
export function describeNetworkAccess(
  access: NetworkAccess,
  host: string,
  port: number,
  addresses = listNetworkAddresses()
): string {
  if (isLoopbackBindHost(host)) {
    return 'Requests that reach Foundry through a proxy need the key from FOUNDRY_ACCESS_KEY.';
  }
  const isWildcard = ['0.0.0.0', '::', '[::]'].includes(host.trim());
  const reachable = isWildcard ? addresses.filter((address) => !address.includes(':')) : [host];
  const query = access.isKeyGenerated ? `?key=${access.key}` : '';
  return [
    'Other devices can reach Foundry. Anyone with the access key can run commands on this computer.',
    ...reachable.map((address) => `  http://${address}:${port}/${query}`),
    access.isKeyGenerated
      ? 'The key changes at every start. Set FOUNDRY_ACCESS_KEY to keep the same one.'
      : 'Use the key from FOUNDRY_ACCESS_KEY.',
    'The connection is not encrypted, so use it only on networks you trust.',
  ].join('\n');
}
