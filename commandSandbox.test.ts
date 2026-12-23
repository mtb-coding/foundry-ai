import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  buildSandboxedSpawnSpec,
  buildSeatbeltProfile,
  detectSandboxCapabilities,
  normalizeSandboxMode,
  type SandboxCapabilities,
} from './commandSandbox';

test('normalizeSandboxMode validates modes and falls back to off', () => {
  assert.equal(normalizeSandboxMode('workspace-write'), 'workspace-write');
  assert.equal(normalizeSandboxMode('read-only'), 'read-only');
  assert.equal(normalizeSandboxMode('off'), 'off');
  assert.equal(normalizeSandboxMode('invalid'), 'off');
  assert.equal(normalizeSandboxMode(undefined), 'off');
});

test('buildSandboxedSpawnSpec constructs safe bwrap argv without shell interpolation', () => {
  const bwrapCaps: SandboxCapabilities = {
    platform: 'linux',
    recommendedBackend: 'bwrap',
    availableBackends: ['bwrap', 'restricted-env'],
    supportsNetworkIsolation: true,
    supportsFilesystemIsolation: true,
    notes: 'bwrap',
  };

  const spec = buildSandboxedSpawnSpec(
    'npm test',
    '/tmp/my workspace',
    { mode: 'workspace-write', allowNetwork: false },
    bwrapCaps,
    { PATH: '/usr/bin', GEMINI_API_KEY: 'secret-key' }
  );

  assert.equal(spec.executable, 'bwrap');
  assert.equal(spec.backendUsed, 'bwrap');
  assert.equal(spec.networkIsolated, true);
  assert.equal(spec.filesystemIsolated, true);
  assert.ok(spec.args.includes('--unshare-net'));
  assert.ok(spec.args.includes('--bind'));
  assert.ok(spec.args.includes('/tmp/my workspace'));
  assert.equal(spec.env.GEMINI_API_KEY, undefined);
  assert.equal(spec.env.PATH, '/usr/bin');

  const roSpec = buildSandboxedSpawnSpec(
    'ls -la',
    '/tmp/repo',
    { mode: 'read-only', allowNetwork: true },
    bwrapCaps
  );
  assert.ok(!roSpec.args.includes('--unshare-net'));
  assert.ok(!roSpec.args.includes('--bind'));
  assert.equal(roSpec.networkIsolated, false);
});

test('buildSeatbeltProfile restricts writes and network on macOS', () => {
  const wsProfile = buildSeatbeltProfile('/Users/dev/project', 'workspace-write', false);
  assert.ok(wsProfile.includes('(deny file-write*)'));
  assert.ok(wsProfile.includes('(allow file-write* (subpath "/Users/dev/project"))'));
  assert.ok(wsProfile.includes('(deny network*)'));

  const roProfile = buildSeatbeltProfile('/Users/dev/project', 'read-only', true);
  assert.ok(!roProfile.includes('/Users/dev/project'));
  assert.ok(!roProfile.includes('(deny network*)'));
});

test('buildSandboxedSpawnSpec builds unshare and restricted-env specs cleanly', () => {
  const unshareCaps: SandboxCapabilities = {
    platform: 'linux',
    recommendedBackend: 'unshare',
    availableBackends: ['unshare', 'restricted-env'],
    supportsNetworkIsolation: true,
    supportsFilesystemIsolation: false,
    notes: 'unshare',
  };
  const spec = buildSandboxedSpawnSpec(
    'echo hi',
    '/tmp/ws',
    { mode: 'workspace-write', allowNetwork: false },
    unshareCaps
  );
  assert.equal(spec.executable, 'unshare');
  assert.ok(spec.args.includes('--net'));

  const fallbackCaps: SandboxCapabilities = {
    platform: 'linux',
    recommendedBackend: 'restricted-env',
    availableBackends: ['restricted-env'],
    supportsNetworkIsolation: false,
    supportsFilesystemIsolation: false,
    notes: 'fallback',
  };
  const fb = buildSandboxedSpawnSpec(
    'echo hi',
    '/tmp/ws',
    { mode: 'read-only', allowNetwork: false },
    fallbackCaps
  );
  assert.equal(fb.backendUsed, 'restricted-env');
  assert.equal(fb.env.FOUNDRY_READ_ONLY, '1');
});

test('detectSandboxCapabilities returns structured host capability report', () => {
  const caps = detectSandboxCapabilities(true);
  assert.ok(Array.isArray(caps.availableBackends));
  assert.ok(caps.availableBackends.includes('restricted-env'));
  assert.ok(typeof caps.notes === 'string' && caps.notes.length > 0);
});

test('commands with double quotes run as written on every platform', () => {
  const run = (command: string) => {
    const spec = buildSandboxedSpawnSpec(command, process.cwd());
    const { status, stdout } = spawnSync(spec.executable, spec.args, {
      env: spec.env,
      windowsVerbatimArguments: spec.windowsVerbatimArguments,
      encoding: 'utf8',
    });
    return { status, stdout: stdout.trim() };
  };
  assert.deepEqual(run('node -e "console.log(1+1)"'), { status: 0, stdout: '2' });
  assert.deepEqual(run('node -e "process.exit(3)"'), { status: 3, stdout: '' });
  assert.deepEqual(run('node -p "process.argv.length" "one argument" two'), { status: 0, stdout: '3' });
  assert.deepEqual(run(`"${process.execPath}" -p "'a  b'"`), { status: 0, stdout: 'a  b' });
  assert.deepEqual(run('node -p "JSON.stringify({ a: \\"b\\" })"'), { status: 0, stdout: '{"a":"b"}' });
  assert.deepEqual(run('node -e "" && node -p "2"'), { status: 0, stdout: '2' });
});
