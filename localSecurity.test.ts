import test from 'node:test';
import assert from 'node:assert/strict';
import {
  generateFoundryToken,
  injectFoundryToken,
  isAllowedApiHost,
  isAllowedApiOrigin,
  isLoopbackBindHost,
  requiresFoundryToken,
  tokensMatch,
} from './localSecurity';

test('loopback bind hosts and token-protected routes', () => {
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
  assert.equal(requiresFoundryToken('/api/web/fetch'), true);
  assert.equal(requiresFoundryToken('/api/web/search'), true);
  assert.equal(requiresFoundryToken('/api/ollama/health'), false);
  assert.equal(requiresFoundryToken('/api/ollama/chat'), false);
  assert.equal(requiresFoundryToken('/index.html'), false);
});

test('Host and Origin allow only the local app', () => {
  assert.equal(isAllowedApiHost('127.0.0.1:3000', 3000), true);
  assert.equal(isAllowedApiHost('localhost:3000', 3000), true);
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
