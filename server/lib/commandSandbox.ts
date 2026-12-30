import { spawnSync } from 'child_process';
import { buildSafeSubprocessEnv } from './localSecurity';
import { buildCmdScript } from './windowsCommand';

export type SandboxMode = 'off' | 'workspace-write' | 'read-only';

export type SandboxBackendKind = 'bwrap' | 'sandbox-exec' | 'unshare' | 'restricted-env';

export interface SandboxConfig {
  mode: SandboxMode;
  allowNetwork?: boolean;
}

export interface SandboxCapabilities {
  platform: NodeJS.Platform;
  recommendedBackend: SandboxBackendKind;
  availableBackends: SandboxBackendKind[];
  supportsNetworkIsolation: boolean;
  supportsFilesystemIsolation: boolean;
  notes: string;
}

export interface SandboxedSpawnSpec {
  executable: string;
  args: string[];
  /** Must be passed to `spawn`. Without it, Node escapes the command's quotes in a way cmd.exe doesn't understand. */
  windowsVerbatimArguments: boolean;
  env: NodeJS.ProcessEnv;
  backendUsed: SandboxBackendKind;
  mode: SandboxMode;
  networkIsolated: boolean;
  filesystemIsolated: boolean;
}

let cachedCapabilities: SandboxCapabilities | null = null;

function commandWorks(bin: string, probeArgs: string[]): boolean {
  try {
    const res = spawnSync(bin, probeArgs, {
      stdio: 'ignore',
      timeout: 2500,
      windowsHide: true,
    });
    return res.status === 0;
  } catch {
    return false;
  }
}

/**
 * Probes host OS kernel sandbox capabilities (bubblewrap, macOS Seatbelt sandbox-exec,
 * Linux user/net unshare) and verifies whether unprivileged sandboxing actually works
 * inside the current host/container kernel.
 */
export function detectSandboxCapabilities(forceRefresh = false): SandboxCapabilities {
  if (cachedCapabilities && !forceRefresh) {
    return cachedCapabilities;
  }

  const platform = process.platform;
  const available: SandboxBackendKind[] = [];

  if (platform === 'linux') {
    if (
      commandWorks('bwrap', [
        '--ro-bind',
        '/',
        '/',
        '--proc',
        '/proc',
        '--dev',
        '/dev',
        '--',
        '/bin/true',
      ])
    ) {
      available.push('bwrap');
    }
    if (commandWorks('unshare', ['--user', '--map-root-user', '/bin/true'])) {
      available.push('unshare');
    }
  } else if (platform === 'darwin') {
    if (commandWorks('sandbox-exec', ['-p', '(version 1) (allow default)', '/usr/bin/true'])) {
      available.push('sandbox-exec');
    }
  }

  available.push('restricted-env');

  const recommended = available[0];
  const supportsNetworkIsolation =
    recommended === 'bwrap' || recommended === 'sandbox-exec' || recommended === 'unshare';
  const supportsFilesystemIsolation = recommended === 'bwrap' || recommended === 'sandbox-exec';

  let notes = 'Host environment uses stripped-secret subprocess isolation.';
  if (recommended === 'bwrap') {
    notes = 'Linux Bubblewrap (bwrap) namespace & mount isolation available.';
  } else if (recommended === 'sandbox-exec') {
    notes = 'macOS Seatbelt (sandbox-exec) filesystem & network isolation available.';
  } else if (recommended === 'unshare') {
    notes = 'Linux unshare user & network namespace isolation available.';
  } else if (platform === 'linux') {
    notes =
      'Container kernel restricts unprivileged namespaces; using stripped-secret restricted subprocess isolation with workspace confinement.';
  }

  cachedCapabilities = {
    platform,
    recommendedBackend: recommended,
    availableBackends: available,
    supportsNetworkIsolation,
    supportsFilesystemIsolation,
    notes,
  };

  return cachedCapabilities;
}

export function normalizeSandboxMode(raw: unknown): SandboxMode {
  if (raw === 'workspace-write' || raw === 'read-only' || raw === 'off') {
    return raw;
  }
  return 'off';
}

function escapeSeatbeltString(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

export function buildSeatbeltProfile(
  cwd: string,
  mode: Exclude<SandboxMode, 'off'>,
  allowNetwork: boolean
): string {
  const safeCwd = escapeSeatbeltString(cwd);
  const lines = [
    '(version 1)',
    '(allow default)',
    '(deny file-write*)',
    '(allow file-write* (subpath "/tmp") (subpath "/private/tmp") (subpath "/dev"))',
  ];
  if (mode === 'workspace-write') {
    lines.push(`(allow file-write* (subpath "${safeCwd}"))`);
  }
  if (!allowNetwork) {
    lines.push('(deny network*)');
    lines.push('(allow network* (local ip "localhost:*"))');
  }
  return lines.join('\n');
}

/**
 * Wraps a shell command into an OS-sandboxed argv specification (never interpolating
 * workspace paths or commands into another shell string).
 */
export function buildSandboxedSpawnSpec(
  command: string,
  cwd: string,
  config: SandboxConfig = { mode: 'off', allowNetwork: false },
  capabilities: SandboxCapabilities = detectSandboxCapabilities(),
  baseEnv: NodeJS.ProcessEnv = process.env
): SandboxedSpawnSpec {
  const mode = normalizeSandboxMode(config.mode);
  const allowNetwork = Boolean(config.allowNetwork);
  const safeEnv: NodeJS.ProcessEnv = {
    ...buildSafeSubprocessEnv(baseEnv),
    FOUNDRY_SANDBOX_MODE: mode,
  };

  const isWindows = process.platform === 'win32';
  const shellBin = isWindows ? 'cmd.exe' : '/bin/sh';
  let shellArgs = ['-c', command];
  if (isWindows) {
    const script = /[\r\n]/.test(command.trim()) ? buildCmdScript(command) : null;
    Object.assign(safeEnv, script?.env);
    // With /s, cmd.exe removes the outer quotes and runs everything between them unchanged.
    shellArgs = ['/d', ...(script ? ['/v:on'] : []), '/s', '/c', `"${script?.command ?? command}"`];
  }

  if (mode === 'off') {
    return {
      executable: shellBin,
      args: shellArgs,
      windowsVerbatimArguments: isWindows,
      env: safeEnv,
      backendUsed: 'restricted-env',
      mode: 'off',
      networkIsolated: false,
      filesystemIsolated: false,
    };
  }

  const backend = capabilities.recommendedBackend;

  if (backend === 'bwrap') {
    const args: string[] = [
      '--die-with-parent',
      '--ro-bind',
      '/',
      '/',
      '--dev',
      '/dev',
      '--proc',
      '/proc',
      '--tmpfs',
      '/tmp',
    ];
    if (mode === 'workspace-write') {
      args.push('--bind', cwd, cwd);
    } else {
      args.push('--ro-bind', cwd, cwd);
    }
    if (!allowNetwork) {
      args.push('--unshare-net');
    }
    args.push('--chdir', cwd, '--', '/bin/sh', '-c', command);
    return {
      executable: 'bwrap',
      args,
      windowsVerbatimArguments: false,
      env: safeEnv,
      backendUsed: 'bwrap',
      mode,
      networkIsolated: !allowNetwork,
      filesystemIsolated: true,
    };
  }

  if (backend === 'sandbox-exec') {
    const profile = buildSeatbeltProfile(cwd, mode, allowNetwork);
    return {
      executable: 'sandbox-exec',
      args: ['-p', profile, '/bin/sh', '-c', command],
      windowsVerbatimArguments: false,
      env: safeEnv,
      backendUsed: 'sandbox-exec',
      mode,
      networkIsolated: !allowNetwork,
      filesystemIsolated: true,
    };
  }

  if (backend === 'unshare') {
    const args: string[] = ['--user', '--map-root-user'];
    if (!allowNetwork) {
      args.push('--net');
    }
    args.push('--', '/bin/sh', '-c', command);
    return {
      executable: 'unshare',
      args,
      windowsVerbatimArguments: false,
      env: safeEnv,
      backendUsed: 'unshare',
      mode,
      networkIsolated: !allowNetwork,
      filesystemIsolated: false,
    };
  }

  // Fallback: restricted-env isolation (works everywhere including locked-down containers)
  if (mode === 'read-only') {
    safeEnv.FOUNDRY_READ_ONLY = '1';
  }
  if (!allowNetwork) {
    safeEnv.HTTP_PROXY = 'http://127.0.0.1:0';
    safeEnv.HTTPS_PROXY = 'http://127.0.0.1:0';
    safeEnv.NO_PROXY = 'localhost,127.0.0.1';
  }
  return {
    executable: shellBin,
    args: shellArgs,
    windowsVerbatimArguments: isWindows,
    env: safeEnv,
    backendUsed: 'restricted-env',
    mode,
    networkIsolated: false,
    filesystemIsolated: false,
  };
}
