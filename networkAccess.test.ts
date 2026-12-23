import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createNetworkAccess,
  describeNetworkAccess,
  renderAccessPage,
  resolveTrustedPreviewHost,
  type AccessRequest,
} from './networkAccess';

const LAN = '192.168.1.5';
const KEY = 'a-long-enough-test-key';
const AIS_DEV_SERVICE = 'ais-dev-abc123def456';
const AIS_DEV_HOST = `${AIS_DEV_SERVICE}-359062133908.us-central1.run.app`;
const AIS_DEV_ORIGIN = `https://${AIS_DEV_HOST}`;

function setup(env: NodeJS.ProcessEnv = {}, extra: { isProduction?: boolean; host?: string } = {}) {
  let time = 0;
  const access = createNetworkAccess({
    host: extra.host ?? '0.0.0.0',
    env: { FOUNDRY_ACCESS_KEY: KEY, ...env },
    isProduction: extra.isProduction ?? true,
    listAddresses: () => [LAN],
    now: () => time,
  });
  assert.ok(access);
  const ask = (overrides: Partial<AccessRequest> = {}) =>
    access.check({
      method: 'GET',
      path: '/',
      remoteAddress: '192.168.1.77',
      localPort: 3000,
      ...overrides,
      headers: { host: `${LAN}:3000`, ...overrides.headers },
    });
  return { access, ask, wait: (ms: number) => (time += ms) };
}

function signIn(ask: ReturnType<typeof setup>['ask']): string {
  const result = ask({ submittedKey: KEY });
  assert.equal(result.kind, 'signed-in');
  return result.kind === 'signed-in' ? result.cookie.split(';')[0] : '';
}

test('the default local setup is not affected', () => {
  assert.equal(createNetworkAccess({ host: '127.0.0.1', env: {}, isProduction: true }), null);
});

test('a key is generated when none is set, and a short one is refused', () => {
  const access = createNetworkAccess({ host: '0.0.0.0', env: {}, isProduction: true });
  assert.ok(access && access.isKeyGenerated && access.key.length >= 32);
  assert.throws(
    () => createNetworkAccess({ host: '0.0.0.0', env: { FOUNDRY_ACCESS_KEY: 'short' }, isProduction: true }),
    /at least 16/
  );
});

test('only this computer gets in without a key', () => {
  const { ask } = setup();
  const local = { host: 'localhost:3000' };
  assert.equal(ask({ remoteAddress: '127.0.0.1', headers: local }).kind, 'local');
  assert.equal(ask({ remoteAddress: '::ffff:127.0.0.1', headers: local }).kind, 'local');

  // A network client can send any Host header, so the header alone proves nothing.
  assert.equal(ask({ headers: local }).kind, 'denied');
  assert.equal(ask({ path: '/api/workspace/exec', headers: local }).kind, 'denied');
  assert.equal(
    ask({ remoteAddress: '127.0.0.1', headers: { ...local, 'x-forwarded-for': '203.0.113.9' } }).kind,
    'denied'
  );
});

test('the key signs in with a cookie that does not contain the key', () => {
  const { ask } = setup();
  assert.deepEqual(ask(), { kind: 'denied', status: 401, reason: '' });
  const cookie = signIn(ask);
  assert.equal(cookie.includes(KEY), false);
  assert.equal(ask({ path: '/api/workspace/exec', headers: { cookie } }).kind, 'granted');
  assert.equal(ask({ headers: { cookie: `${cookie}0` } }).kind, 'denied');
  assert.equal(ask({ localPort: 3001, headers: { host: `${LAN}:3001`, cookie } }).kind, 'denied');
});

test('other sites cannot use a signed-in browser', () => {
  const { ask } = setup();
  const cookie = signIn(ask);
  const api = (headers: Record<string, string>) =>
    ask({ method: 'POST', path: '/api/workspace/exec', headers: { cookie, ...headers } });
  assert.equal(api({ origin: `http://${LAN}:3000` }).kind, 'granted');
  assert.equal(api({ origin: 'https://evil.example' }).kind, 'denied');
  assert.equal(api({ origin: 'null' }).kind, 'denied');
  assert.equal(api({ host: 'evil.example:3000', origin: 'http://evil.example:3000' }).kind, 'denied');
});

test('extra host names must be listed', () => {
  const headers = { host: 'foundry.example', origin: 'https://foundry.example' };
  assert.equal(setup().ask({ submittedKey: KEY, headers }).kind, 'denied');
  const { ask } = setup({ FOUNDRY_ALLOWED_HOSTS: 'other.example, foundry.example' });
  assert.equal(ask({ submittedKey: KEY, headers }).kind, 'signed-in');
});

test('static files are public in production, but pages, API and the dev server are not', () => {
  const { ask } = setup();
  assert.equal(ask({ path: '/assets/main.js', headers: { origin: 'null' } }).kind, 'public');
  assert.equal(ask({ path: '/preview.html' }).kind, 'public');
  for (const path of ['/', '/index.html', '/anything', '/api/storage/state', '/API/x.js', '/PREVIEW.html']) {
    assert.equal(ask({ path }).kind, 'denied', path);
  }
  assert.equal(ask({ method: 'POST', path: '/assets/main.js' }).kind, 'denied');
  const dev = setup({}, { isProduction: false });
  assert.equal(dev.ask({ path: '/src/main.tsx' }).kind, 'denied');
});

test('guessing is limited per address', () => {
  const { ask, wait } = setup();
  for (let i = 0; i < 10; i++) ask({ submittedKey: 'wrong' });
  const blocked = ask({ submittedKey: KEY });
  assert.equal(blocked.kind === 'denied' && blocked.status, 429);
  assert.equal(ask({ submittedKey: KEY, remoteAddress: '192.168.1.78' }).kind, 'signed-in');
  wait(61_000);
  assert.equal(ask({ submittedKey: KEY }).kind, 'signed-in');
});

test('the startup message links a generated key and never prints a configured one', () => {
  const generated = createNetworkAccess({ host: '0.0.0.0', env: {}, isProduction: true });
  assert.ok(generated);
  assert.ok(
    describeNetworkAccess(generated, '0.0.0.0', 3000, [LAN, 'fd00::1']).includes(
      `http://${LAN}:3000/?key=${generated.key}`
    )
  );
  assert.equal(describeNetworkAccess(setup().access, '0.0.0.0', 3000, [LAN]).includes(KEY), false);
});

test('the access page escapes its message and hint', () => {
  assert.equal(renderAccessPage('<script>', '<img onerror=1>').includes('<script>'), false);
  assert.equal(renderAccessPage('ok', '<img onerror=1>').includes('<img'), false);
});

test('resolveTrustedPreviewHost only trusts matching AI Studio dev preview containers when no key is set', () => {
  assert.deepEqual(
    resolveTrustedPreviewHost({ K_SERVICE: AIS_DEV_SERVICE, APP_URL: AIS_DEV_ORIGIN }),
    { hostname: AIS_DEV_HOST, origin: AIS_DEV_ORIGIN }
  );
  // Explicit FOUNDRY_ACCESS_KEY always overrides trusted preview mode
  assert.equal(
    resolveTrustedPreviewHost({
      K_SERVICE: AIS_DEV_SERVICE,
      APP_URL: AIS_DEV_ORIGIN,
      FOUNDRY_ACCESS_KEY: KEY,
    }),
    null
  );
  // Shared preview (ais-pre-*) and non-AI-Studio Cloud Run services must NOT bypass the access key
  assert.equal(
    resolveTrustedPreviewHost({
      K_SERVICE: 'ais-pre-abc123def456',
      APP_URL: 'https://ais-pre-abc123def456-359062133908.us-central1.run.app',
    }),
    null
  );
  assert.equal(
    resolveTrustedPreviewHost({
      K_SERVICE: 'my-public-service',
      APP_URL: 'https://my-public-service-123.us-central1.run.app',
    }),
    null
  );
  // Mismatched APP_URL or non-HTTPS APP_URL is rejected
  assert.equal(
    resolveTrustedPreviewHost({
      K_SERVICE: AIS_DEV_SERVICE,
      APP_URL: 'https://ais-dev-other-359062133908.us-central1.run.app',
    }),
    null
  );
  assert.equal(
    resolveTrustedPreviewHost({
      K_SERVICE: AIS_DEV_SERVICE,
      APP_URL: `http://${AIS_DEV_HOST}`,
    }),
    null
  );
});

test('AI Studio dev preview loads through the platform proxy while enforcing host and origin security', () => {
  const access = createNetworkAccess({
    host: '0.0.0.0',
    env: { K_SERVICE: AIS_DEV_SERVICE, APP_URL: AIS_DEV_ORIGIN },
    isProduction: false,
    listAddresses: () => [LAN],
  });
  assert.ok(access);
  assert.equal(access.trustedPreviewOrigin, AIS_DEV_ORIGIN);
  assert.match(describeNetworkAccess(access, '0.0.0.0', 3000), /AI Studio preview access/);

  const proxyHeaders = {
    host: 'localhost:3000',
    'x-forwarded-host': AIS_DEV_HOST,
    'x-forwarded-for': '203.0.113.10',
    'x-forwarded-proto': 'https',
  };

  // Document load and same-origin API calls through AI Studio's nginx proxy succeed
  assert.equal(
    access.check({
      method: 'GET',
      path: '/',
      remoteAddress: '::ffff:127.0.0.1',
      localPort: 3000,
      headers: proxyHeaders,
    }).kind,
    'granted'
  );
  assert.equal(
    access.check({
      method: 'POST',
      path: '/api/storage/sessions',
      remoteAddress: '127.0.0.1',
      localPort: 3000,
      headers: { ...proxyHeaders, origin: AIS_DEV_ORIGIN },
    }).kind,
    'granted'
  );

  // Studio sandbox iframe (Origin: null) can load preview.html and dev static modules, but never HTML or /api/*
  assert.equal(
    access.check({
      method: 'GET',
      path: '/preview.html',
      remoteAddress: '127.0.0.1',
      localPort: 3000,
      headers: proxyHeaders,
    }).kind,
    'public'
  );
  assert.equal(
    access.check({
      method: 'GET',
      path: '/src/preview-runner.tsx',
      remoteAddress: '127.0.0.1',
      localPort: 3000,
      headers: { ...proxyHeaders, origin: 'null' },
    }).kind,
    'public'
  );
  assert.equal(
    access.check({
      method: 'POST',
      path: '/api/workspace/exec',
      remoteAddress: '127.0.0.1',
      localPort: 3000,
      headers: { ...proxyHeaders, origin: 'null' },
    }).kind,
    'denied'
  );
  assert.equal(
    access.check({
      method: 'GET',
      path: '/',
      remoteAddress: '127.0.0.1',
      localPort: 3000,
      headers: { ...proxyHeaders, origin: 'null' },
    }).kind,
    'denied'
  );

  // Cross-site origins, HTTP downgrade, wrong forwarded hosts, and non-loopback spoofed proxies are denied
  assert.equal(
    access.check({
      method: 'POST',
      path: '/api/workspace/exec',
      remoteAddress: '127.0.0.1',
      localPort: 3000,
      headers: { ...proxyHeaders, origin: 'https://evil.example' },
    }).kind,
    'denied'
  );
  assert.equal(
    access.check({
      method: 'POST',
      path: '/api/workspace/exec',
      remoteAddress: '127.0.0.1',
      localPort: 3000,
      headers: { ...proxyHeaders, origin: `http://${AIS_DEV_HOST}` },
    }).kind,
    'denied'
  );
  const badHost = access.check({
    method: 'GET',
    path: '/',
    remoteAddress: '127.0.0.1',
    localPort: 3000,
    headers: { ...proxyHeaders, 'x-forwarded-host': 'evil.example' },
  });
  assert.equal(badHost.kind === 'denied' && badHost.status, 403);
  assert.equal(
    access.check({
      method: 'GET',
      path: '/',
      remoteAddress: '192.168.1.99',
      localPort: 3000,
      headers: proxyHeaders,
    }).kind,
    'denied'
  );
});

test('explicit FOUNDRY_ACCESS_KEY works behind HTTPS reverse proxy and iframe cookies use SameSite=None Partitioned', () => {
  const access = createNetworkAccess({
    host: '0.0.0.0',
    env: {
      K_SERVICE: AIS_DEV_SERVICE,
      APP_URL: AIS_DEV_ORIGIN,
      FOUNDRY_ACCESS_KEY: KEY,
    },
    isProduction: false,
    listAddresses: () => [LAN],
  });
  assert.ok(access);
  assert.equal(access.trustedPreviewOrigin, undefined);

  const proxyHeaders = {
    host: 'localhost:3000',
    'x-forwarded-host': AIS_DEV_HOST,
    'x-forwarded-for': '203.0.113.10',
    'x-forwarded-proto': 'https',
    origin: AIS_DEV_ORIGIN,
  };

  // Unauthenticated request is still denied when FOUNDRY_ACCESS_KEY is configured
  assert.equal(
    access.check({
      method: 'GET',
      path: '/',
      remoteAddress: '127.0.0.1',
      localPort: 3000,
      headers: proxyHeaders,
    }).kind,
    'denied'
  );

  // Submitting the key through nginx succeeds and sets an iframe-compatible partitioned cookie
  const signedIn = access.check({
    method: 'POST',
    path: '/__foundry/access',
    remoteAddress: '127.0.0.1',
    localPort: 3000,
    headers: proxyHeaders,
    submittedKey: KEY,
  });
  assert.equal(signedIn.kind, 'signed-in');
  if (signedIn.kind === 'signed-in') {
    assert.match(signedIn.cookie, /HttpOnly/);
    assert.match(signedIn.cookie, /SameSite=None/);
    assert.match(signedIn.cookie, /Secure/);
    assert.match(signedIn.cookie, /Partitioned/);
  }
});
