import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  inspectWebPage,
  isBlockedBrowserSubrequestUrl,
  isBrowserInspectorAvailable,
  sanitizeInspectActions,
  validateInspectTargetUrl,
} from './browserInspector';

test('validateInspectTargetUrl allows non-Foundry local dev ports and blocks Foundry port and private/metadata IPs', async () => {
  const fakeLookup = async (host: string) => {
    if (host === 'example.com') return [{ address: '93.184.216.34' }];
    if (host === 'rebind.evil.test') return [{ address: '127.0.0.1' }];
    return [];
  };

  // Allows user's own local dev server (e.g. Vite on 5173)
  const devOk = await validateInspectTargetUrl('http://localhost:5173/dashboard', 3000, fakeLookup);
  assert.equal(devOk.ok, true);

  // Blocks Foundry's own server port (3000) to protect FOUNDRY_TOKEN and /api/*
  const selfBlocked = await validateInspectTargetUrl('http://127.0.0.1:3000/', 3000, fakeLookup);
  assert.equal(selfBlocked.ok, false);

  // Blocks privileged loopback ports
  const privPortBlocked = await validateInspectTargetUrl('http://localhost:80/', 3000, fakeLookup);
  assert.equal(privPortBlocked.ok, false);

  // Blocks cloud metadata & private RFC1918 IPs
  const metaBlocked = await validateInspectTargetUrl('http://169.254.169.254/latest', 3000, fakeLookup);
  assert.equal(metaBlocked.ok, false);

  // Blocks DNS rebinding to loopback
  const rebindBlocked = await validateInspectTargetUrl('https://rebind.evil.test/', 3000, fakeLookup);
  assert.equal(rebindBlocked.ok, false);

  // Allows verified public HTTPS URLs
  const pubOk = await validateInspectTargetUrl('https://example.com/docs', 3000, fakeLookup);
  assert.equal(pubOk.ok, true);
});

test('isBlockedBrowserSubrequestUrl guards redirects and subresources from Foundry port, file://, and metadata hosts', () => {
  assert.equal(isBlockedBrowserSubrequestUrl('http://127.0.0.1:3000/api/storage/state', 3000), true);
  assert.equal(isBlockedBrowserSubrequestUrl('http://localhost:3000/', 3000), true);
  assert.equal(isBlockedBrowserSubrequestUrl('http://[::1]:3000/', 3000), true);
  assert.equal(isBlockedBrowserSubrequestUrl('file:///etc/passwd', 3000), true);
  assert.equal(isBlockedBrowserSubrequestUrl('http://169.254.169.254/latest/meta-data/', 3000), true);
  assert.equal(isBlockedBrowserSubrequestUrl('http://metadata.google.internal/computeMetadata/v1/', 3000), true);
  assert.equal(isBlockedBrowserSubrequestUrl('http://10.0.0.5:8080/internal', 3000), true);

  assert.equal(isBlockedBrowserSubrequestUrl('http://localhost:5173/app.js', 3000), false);
  assert.equal(isBlockedBrowserSubrequestUrl('https://example.com/assets/logo.png', 3000), false);
  assert.equal(isBlockedBrowserSubrequestUrl('data:image/png;base64,AAAA', 3000), false);
});

test('sanitizeInspectActions validates and bounds declarative browser actions', () => {
  const actions = sanitizeInspectActions([
    { type: 'click', selector: 'button[type="submit"]' },
    { type: 'fill', selector: '#email', value: 'user@example.com' },
    { type: 'press', key: 'Enter' },
    { type: 'wait', ms: 999999 },
    { type: 'eval', code: 'evil()' },
  ]);
  assert.equal(actions.length, 4);
  assert.equal(actions[3].ms, 5000);
});

test('inspection works with playwright-cli installed by npm, and falls back to Edge on Windows', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'foundry playwright & cli-'));
  const logFile = path.join(dir, 'calls.log');
  const cliFile = path.join(dir, 'cli.cjs');
  fs.writeFileSync(
    cliFile,
    `const fs = require('fs');
const [session, command, value] = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(logFile)}, [command ?? session, value?.startsWith('--browser') ? value : ''].join(' ').trim() + '\\n');
if (value === '--browser=chromium' && process.platform === 'win32') {
  console.error('Browser is not installed');
  process.exit(1);
}
if (command === 'run-code') {
  const file = value.match(/^--filename=(.*)$/)?.[1];
  const script = eval('(' + (file ? fs.readFileSync(file, 'utf8') : value) + ')');
  const url = /"url":"([^"]+)"/.exec(script)[1];
  console.log('### Result\\n' + JSON.stringify(JSON.stringify({ title: typeof script, bodyText: url })));
}`
  );
  fs.writeFileSync(path.join(dir, 'playwright-cli.cmd'), '@echo off\r\nnode "%~dp0\\cli.cjs" %*\r\n');
  fs.writeFileSync(path.join(dir, 'playwright-cli'), `#!/bin/sh\nexec node "${cliFile}" "$@"\n`, { mode: 0o755 });
  const originalPath = process.env.PATH;
  process.env.PATH = `${dir}${path.delimiter}${originalPath}`;
  try {
    assert.equal(isBrowserInspectorAvailable(true), true);
    const result = await inspectWebPage({ url: 'http://localhost:5173/?a=1&b=%PATH%', blockedServerPort: 3000 });
    assert.equal(result.error, undefined);
    assert.equal(result.title, 'function');
    assert.match(result.domSummary, /localhost:5173\/\?a=1&b=%PATH%/);
    const opened = process.platform === 'win32' ? ['open --browser=chromium', 'open --browser=msedge'] : ['open --browser=chromium'];
    assert.deepEqual(fs.readFileSync(logFile, 'utf8').trim().split('\n'), ['--version', ...opened, 'run-code', 'close']);
  } finally {
    process.env.PATH = originalPath;
    isBrowserInspectorAvailable(true);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
