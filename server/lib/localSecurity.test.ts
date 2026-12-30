import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildSafeSubprocessEnv,
  generateFoundryToken,
  injectFoundryToken,
  isAllowedApiHost,
  isAllowedApiOrigin,
  isApiPath,
  isLoopbackBindHost,
  isNullOriginStaticAssetPath,
  isVoiceApiKeyAllowedForTarget,
  normalizeSafeOllamaBase,
  normalizeSafeVoiceBase,
  requiresFoundryToken,
  tokensMatch,
} from './localSecurity';

test('loopback bind hosts, token-protected routes, and safe Ollama base URLs', () => {
  assert.equal(isLoopbackBindHost('127.0.0.1'), true);
  assert.equal(isLoopbackBindHost('localhost'), true);
  assert.equal(isLoopbackBindHost('::1'), true);
  assert.equal(isLoopbackBindHost('0.0.0.0'), false);
  assert.equal(isLoopbackBindHost('192.168.1.5'), false);

  assert.equal(requiresFoundryToken('/api/workspace/exec'), true);
  assert.equal(requiresFoundryToken('/api/workspace/write'), true);
  assert.equal(requiresFoundryToken('/api/ollama/pull'), true);
  assert.equal(requiresFoundryToken('/api/ollama/delete'), true);
  assert.equal(requiresFoundryToken('/api/ollama/unload'), true);
  assert.equal(requiresFoundryToken('/api/ollama/health'), true);
  assert.equal(requiresFoundryToken('/api/ollama/chat'), true);
  assert.equal(requiresFoundryToken('/api/web/fetch'), true);
  assert.equal(requiresFoundryToken('/api/web/search'), true);
  assert.equal(requiresFoundryToken('/index.html'), false);

  assert.equal(normalizeSafeOllamaBase('http://127.0.0.1:11434/'), 'http://127.0.0.1:11434');
  assert.equal(normalizeSafeOllamaBase('http://192.168.1.50:11434'), 'http://192.168.1.50:11434');
  assert.equal(normalizeSafeOllamaBase('http://169.254.169.254/latest/meta-data/'), null);
  assert.equal(normalizeSafeOllamaBase('http://[::ffff:169.254.169.254]/'), null);
  assert.equal(normalizeSafeOllamaBase('http://[::ffff:a9fe:a9fe]/'), null);
  assert.equal(normalizeSafeOllamaBase('http://[::ffff:0.0.0.0]:11434'), null);
  assert.equal(normalizeSafeOllamaBase('http://[fe90::1]:11434'), null);
  assert.equal(normalizeSafeOllamaBase('http://metadata.google.internal'), null);
  assert.equal(normalizeSafeOllamaBase('http://metadata.goog'), null);
  assert.equal(normalizeSafeOllamaBase('http://0.0.0.0:11434'), null);
  assert.equal(normalizeSafeOllamaBase('http://user:pass@127.0.0.1:11434'), null);
  assert.equal(normalizeSafeOllamaBase('file:///etc/passwd'), null);
});

test('isNullOriginStaticAssetPath allows only explicit static assets and never HTML or SPA fallback routes', () => {
  assert.equal(isNullOriginStaticAssetPath('/assets/main-abc.js'), true);
  assert.equal(isNullOriginStaticAssetPath('/assets/style.css'), true);
  assert.equal(isNullOriginStaticAssetPath('/src/main.tsx'), true);
  assert.equal(isNullOriginStaticAssetPath('/@vite/client'), true);
  assert.equal(isNullOriginStaticAssetPath('/fonts/inter.woff2'), true);

  assert.equal(isNullOriginStaticAssetPath('/'), false);
  assert.equal(isNullOriginStaticAssetPath('/index.html'), false);
  assert.equal(isNullOriginStaticAssetPath('/preview.html'), false);
  assert.equal(isNullOriginStaticAssetPath('/anything'), false);
  assert.equal(isNullOriginStaticAssetPath('/nested/spa/route'), false);
  assert.equal(isNullOriginStaticAssetPath('/api/ollama/health'), false);
});

test('Host and Origin allow only the local app', () => {
  assert.equal(isAllowedApiHost('127.0.0.1:3000', 3000), true);
  assert.equal(isAllowedApiHost('localhost:3000', 3000), true);
  assert.equal(isAllowedApiHost('[::1]:3000', 3000), true);
  assert.equal(isAllowedApiHost('127.0.0.1', 3000), true);
  assert.equal(isAllowedApiHost('LOCALHOST:3000', 3000), true);
  assert.equal(isAllowedApiHost('127.0.0.1:9999', 3000), false);
  assert.equal(isAllowedApiHost('evil.example', 3000), false);
  assert.equal(isAllowedApiHost('192.168.1.5:3000', 3000), false);
  assert.equal(isAllowedApiHost(undefined, 3000), false);

  assert.equal(isAllowedApiOrigin(undefined, 3000), true);
  assert.equal(isAllowedApiOrigin('', 3000), true);
  assert.equal(isAllowedApiOrigin('http://127.0.0.1:3000', 3000), true);
  assert.equal(isAllowedApiOrigin('http://localhost:3000', 3000), true);
  assert.equal(isAllowedApiOrigin('http://[::1]:3000', 3000), true);
  assert.equal(isAllowedApiOrigin('https://evil.example', 3000), false);
  assert.equal(isAllowedApiOrigin('http://127.0.0.1:9999', 3000), false);
  assert.equal(isAllowedApiOrigin('null', 3000), false);
});

test('tokens match in constant time and inject into index HTML', () => {
  const token = generateFoundryToken();
  assert.equal(token.length, 64);
  assert.equal(tokensMatch(token, token), true);
  assert.equal(tokensMatch('nope', token), false);
  assert.equal(tokensMatch(undefined, token), false);
  assert.equal(tokensMatch(token, token + 'x'), false);

  const injected = injectFoundryToken('<html><head><title>Foundry</title></head></html>', token);
  assert.match(injected, new RegExp(`<meta name="foundry-token" content="${token}">`));
  const replaced = injectFoundryToken(injected, 'abcd');
  assert.match(replaced, /content="abcd"/);
  assert.equal(replaced.includes(token), false);
});

test('buildSafeSubprocessEnv strips host secrets while preserving runtime toolchain variables', () => {
  const safe = buildSafeSubprocessEnv({
    PATH: '/usr/local/bin:/usr/bin',
    HOME: '/home/dev',
    LANG: 'en_US.UTF-8',
    NODE_ENV: 'development',
    PYTHONPATH: '/workspace',
    OPENAI_API_KEY: 'sk-test-secret',
    GEMINI_API_KEY: 'AIza-fake',
    AWS_SECRET_ACCESS_KEY: 'aws-secret',
    GITHUB_TOKEN: 'ghp_123456',
    DATABASE_URL: 'postgres://user:pass@db/app',
    FOUNDRY_TOKEN: 'local-token',
    CUSTOM_PASSWORD: 'hunter2',
  });

  assert.equal(safe.PATH, '/usr/local/bin:/usr/bin');
  assert.equal(safe.HOME, '/home/dev');
  assert.equal(safe.LANG, 'en_US.UTF-8');
  assert.equal(safe.NODE_ENV, 'development');
  assert.equal(safe.PYTHONPATH, '/workspace');

  assert.equal(safe.OPENAI_API_KEY, undefined);
  assert.equal(safe.GEMINI_API_KEY, undefined);
  assert.equal(safe.AWS_SECRET_ACCESS_KEY, undefined);
  assert.equal(safe.GITHUB_TOKEN, undefined);
  assert.equal(safe.DATABASE_URL, undefined);
  assert.equal(safe.FOUNDRY_TOKEN, undefined);
  assert.equal(safe.CUSTOM_PASSWORD, undefined);
});

test('normalizeSafeVoiceBase requires explicit valid URL and rejects metadata/empty inputs', () => {
  assert.equal(normalizeSafeVoiceBase(undefined), null);
  assert.equal(normalizeSafeVoiceBase(''), null);
  assert.equal(normalizeSafeVoiceBase('   '), null);
  assert.equal(normalizeSafeVoiceBase('http://127.0.0.1:8880/v1///'), 'http://127.0.0.1:8880/v1');
  assert.equal(normalizeSafeVoiceBase('http://169.254.169.254/v1'), null);
  assert.equal(normalizeSafeVoiceBase('http://user:pass@127.0.0.1:8880/v1'), null);
});

test('isVoiceApiKeyAllowedForTarget limits LOCAL_VOICE_API_KEY to loopback or explicit allowlist', () => {
  assert.equal(isVoiceApiKeyAllowedForTarget('http://127.0.0.1:8880/v1', {}), true);
  assert.equal(isVoiceApiKeyAllowedForTarget('http://localhost:11434/v1', {}), true);
  assert.equal(isVoiceApiKeyAllowedForTarget('http://[::1]:8000/v1', {}), true);
  assert.equal(isVoiceApiKeyAllowedForTarget('http://tts.localhost:8880/v1', {}), true);

  // Non-loopback hosts must not receive LOCAL_VOICE_API_KEY unless explicitly allowlisted
  assert.equal(isVoiceApiKeyAllowedForTarget('https://evil.example/v1', {}), false);
  assert.equal(isVoiceApiKeyAllowedForTarget('http://192.168.1.50:8880/v1', {}), false);

  const envWithAllowlist = {
    LOCAL_VOICE_ALLOWED_HOSTS: '192.168.1.50:8880, voice.lan, https://audio.internal:8443',
  };
  assert.equal(isVoiceApiKeyAllowedForTarget('http://192.168.1.50:8880/v1', envWithAllowlist), true);
  assert.equal(isVoiceApiKeyAllowedForTarget('http://192.168.1.50:9999/v1', envWithAllowlist), false);
  assert.equal(isVoiceApiKeyAllowedForTarget('http://voice.lan:8000/v1', envWithAllowlist), true);
  assert.equal(isVoiceApiKeyAllowedForTarget('https://audio.internal:8443/v1', envWithAllowlist), true);
  assert.equal(isVoiceApiKeyAllowedForTarget('https://evil.example/v1', envWithAllowlist), false);
});



test('API paths are recognised in any case, as Express does', () => {
  for (const path of ['/api', '/api/workspace/exec', '/API/workspace/exec', '/Api/x.js']) {
    assert.equal(isApiPath(path), true, path);
    assert.equal(isNullOriginStaticAssetPath(path), false, path);
  }
  assert.equal(isApiPath('/apiary'), false);
});
