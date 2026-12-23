import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createNetworkAccess,
  describeNetworkAccess,
  renderAccessPage,
  type AccessRequest,
} from './networkAccess';

const LAN = '192.168.1.5';
const KEY = 'a-long-enough-test-key';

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

test('the access page escapes its message', () => {
  assert.equal(renderAccessPage('<script>').includes('<script>'), false);
});
