import { spawn, spawnSync, type ChildProcess } from 'child_process';
import crypto from 'crypto';
import fs from 'fs';
import {
  buildSandboxedSpawnSpec,
  detectSandboxCapabilities,
  normalizeSandboxMode,
  type SandboxBackendKind,
  type SandboxConfig,
  type SandboxMode,
} from './commandSandbox';

export interface TerminalSessionSummary {
  id: string;
  name: string;
  command: string;
  cwd: string;
  status: 'running' | 'exited';
  exitCode: number | null;
  pid: number | null;
  pty: boolean;
  sandboxMode: SandboxMode;
  sandboxBackend: SandboxBackendKind;
  startedAt: number;
  exitedAt?: number;
  outputLength: number;
}

export interface TerminalReadResult {
  session: TerminalSessionSummary;
  output: string;
  nextOffset: number;
  truncated: boolean;
}

export type TerminalEvent =
  | { type: 'output'; chunk: string; offset: number }
  | { type: 'exit'; exitCode: number | null; exitedAt: number };

interface InternalTerminalSession {
  id: string;
  name: string;
  command: string;
  cwd: string;
  tempDir?: string;
  pty: boolean;
  sandboxMode: SandboxMode;
  sandboxBackend: SandboxBackendKind;
  status: 'running' | 'exited';
  exitCode: number | null;
  pid: number | null;
  startedAt: number;
  exitedAt?: number;
  child: ChildProcess;
  buffer: string;
  baseOffset: number;
  totalWritten: number;
  subscribers: Set<(event: TerminalEvent) => void>;
}

const MAX_TERMINAL_SESSIONS = 12;
const MAX_BUFFER_CHARS = 256 * 1024;

let python3AvailableCache: boolean | null = null;

function isPython3PtyAvailable(): boolean {
  if (python3AvailableCache !== null) return python3AvailableCache;
  if (process.platform === 'win32') {
    python3AvailableCache = false;
    return false;
  }
  try {
    const res = spawnSync('python3', ['-c', 'import pty, os, select, sys'], {
      stdio: 'ignore',
      timeout: 2000,
    });
    python3AvailableCache = res.status === 0;
  } catch {
    python3AvailableCache = false;
  }
  return python3AvailableCache;
}

/**
 * Python stdlib PTY bridge that allocates a real POSIX pseudoterminal and forwards
 * stdin/stdout cleanly with exit-code propagation, avoiding native C++ addon builds.
 */
const PYTHON_PTY_BRIDGE = `
import errno, fcntl, os, pty, select, signal, subprocess, sys, termios

argv = sys.argv[1:]
if not argv:
    sys.exit(2)

master_fd, slave_fd = pty.openpty()

def _setup_ctty():
    os.setsid()
    try:
        fcntl.ioctl(slave_fd, termios.TIOCSCTTY, 0)
    except Exception:
        pass

proc = subprocess.Popen(
    argv,
    stdin=slave_fd,
    stdout=slave_fd,
    stderr=slave_fd,
    preexec_fn=_setup_ctty,
    close_fds=True,
)
os.close(slave_fd)

def _forward_sig(signum, _frame):
    try:
        os.killpg(proc.pid, signum)
    except Exception:
        pass

signal.signal(signal.SIGINT, _forward_sig)
signal.signal(signal.SIGTERM, _forward_sig)

stdin_fd = sys.stdin.fileno()
stdin_open = True

try:
    while True:
        rlist = [master_fd]
        if stdin_open:
            rlist.append(stdin_fd)
        try:
            ready, _, _ = select.select(rlist, [], [], 0.1)
        except InterruptedError:
            continue

        if master_fd in ready:
            try:
                data = os.read(master_fd, 4096)
                if not data:
                    break
                os.write(sys.stdout.fileno(), data)
            except OSError as e:
                if e.errno == errno.EIO:
                    break
                raise

        if stdin_open and stdin_fd in ready:
            try:
                in_data = os.read(stdin_fd, 4096)
                if not in_data:
                    stdin_open = False
                else:
                    os.write(master_fd, in_data)
            except OSError:
                stdin_open = False

        if proc.poll() is not None:
            # Drain any trailing output from master_fd
            while True:
                r, _, _ = select.select([master_fd], [], [], 0.02)
                if master_fd not in r:
                    break
                try:
                    tail = os.read(master_fd, 4096)
                    if not tail:
                        break
                    os.write(sys.stdout.fileno(), tail)
                except OSError:
                    break
            break
finally:
    try:
        os.close(master_fd)
    except OSError:
        pass

code = proc.wait()
sys.exit(code if code >= 0 else 128 + abs(code))
`.trim();

export function killChildTree(child: ChildProcess, signal: NodeJS.Signals): void {
  const pid = child.pid;
  if (!pid || pid <= 0) return;
  if (process.platform === 'win32') {
    try {
      if (signal === 'SIGKILL' || signal === 'SIGTERM') {
        const killer = spawn('taskkill', ['/pid', String(pid), '/t', '/f'], {
          stdio: 'ignore',
          windowsHide: true,
        });
        killer.unref?.();
        return;
      }
      child.kill(signal);
    } catch {
      // already exited
    }
    return;
  }

  try {
    process.kill(-pid, signal);
  } catch {
    try {
      child.kill(signal);
    } catch {
      // already exited
    }
  }
}

export class TerminalManager {
  private sessions = new Map<string, InternalTerminalSession>();

  private toSummary(s: InternalTerminalSession): TerminalSessionSummary {
    return {
      id: s.id,
      name: s.name,
      command: s.command,
      cwd: s.cwd,
      status: s.status,
      exitCode: s.exitCode,
      pid: s.pid,
      pty: s.pty,
      sandboxMode: s.sandboxMode,
      sandboxBackend: s.sandboxBackend,
      startedAt: s.startedAt,
      exitedAt: s.exitedAt,
      outputLength: s.totalWritten,
    };
  }

  private appendOutput(session: InternalTerminalSession, chunk: string): void {
    if (!chunk) return;
    session.buffer += chunk;
    session.totalWritten += chunk.length;
    if (session.buffer.length > MAX_BUFFER_CHARS) {
      const overflow = session.buffer.length - MAX_BUFFER_CHARS;
      session.buffer = session.buffer.slice(overflow);
      session.baseOffset += overflow;
    }
    const evt: TerminalEvent = {
      type: 'output',
      chunk,
      offset: session.totalWritten,
    };
    for (const sub of session.subscribers) {
      try {
        sub(evt);
      } catch {
        // ignore subscriber errors
      }
    }
  }

  startSession(options: {
    command?: string;
    name?: string;
    cwd: string;
    tempDir?: string;
    sandbox?: SandboxConfig;
    usePty?: boolean;
  }): TerminalSessionSummary {
    if (this.sessions.size >= MAX_TERMINAL_SESSIONS) {
      // Evict oldest exited session first before rejecting
      const oldestExited = Array.from(this.sessions.values())
        .filter((s) => s.status === 'exited')
        .sort((a, b) => a.startedAt - b.startedAt)[0];
      if (oldestExited) {
        this.closeSession(oldestExited.id);
      } else {
        throw new Error(`Maximum of ${MAX_TERMINAL_SESSIONS} active terminal sessions reached.`);
      }
    }

    const defaultShell = process.platform === 'win32' ? 'cmd.exe' : '/bin/sh';
    const command = (options.command || '').trim() || defaultShell;
    const sandboxMode = normalizeSandboxMode(options.sandbox?.mode);
    const caps = detectSandboxCapabilities();

    const spec = buildSandboxedSpawnSpec(
      command,
      options.cwd,
      { mode: sandboxMode, allowNetwork: options.sandbox?.allowNetwork },
      caps
    );

    const wantPty = options.usePty !== false && isPython3PtyAvailable();
    const spawnBin = wantPty ? 'python3' : spec.executable;
    const spawnArgs = wantPty
      ? ['-u', '-c', PYTHON_PTY_BRIDGE, spec.executable, ...spec.args]
      : spec.args;

    const child = spawn(spawnBin, spawnArgs, {
      cwd: options.cwd,
      env: {
        ...spec.env,
        TERM: 'xterm-256color',
        FORCE_COLOR: '0',
      },
      shell: false,
      windowsVerbatimArguments: spec.windowsVerbatimArguments,
      detached: process.platform !== 'win32',
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });

    const id = `term-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
    const label =
      (options.name || '').trim() ||
      (command.length > 36 ? `${command.slice(0, 36)}…` : command);

    const session: InternalTerminalSession = {
      id,
      name: label,
      command,
      cwd: options.cwd,
      tempDir: options.tempDir,
      pty: wantPty,
      sandboxMode: spec.mode,
      sandboxBackend: spec.backendUsed,
      status: 'running',
      exitCode: null,
      pid: child.pid ?? null,
      startedAt: Date.now(),
      child,
      buffer: '',
      baseOffset: 0,
      totalWritten: 0,
      subscribers: new Set(),
    };

    this.sessions.set(id, session);

    child.stdout?.on('data', (buf: Buffer | string) => {
      this.appendOutput(session, buf.toString());
    });
    child.stderr?.on('data', (buf: Buffer | string) => {
      this.appendOutput(session, buf.toString());
    });
    child.on('error', (err) => {
      this.appendOutput(session, `\n[terminal error] ${err.message}\n`);
    });
    child.on('close', (code) => {
      if (session.status === 'exited') return;
      session.status = 'exited';
      session.exitCode = typeof code === 'number' ? code : 0;
      session.exitedAt = Date.now();
      const evt: TerminalEvent = {
        type: 'exit',
        exitCode: session.exitCode,
        exitedAt: session.exitedAt,
      };
      for (const sub of session.subscribers) {
        try {
          sub(evt);
        } catch {
          // ignore
        }
      }
    });

    return this.toSummary(session);
  }

  listSessions(): TerminalSessionSummary[] {
    return Array.from(this.sessions.values())
      .sort((a, b) => b.startedAt - a.startedAt)
      .map((s) => this.toSummary(s));
  }

  getSessionSummary(id: string): TerminalSessionSummary | null {
    const s = this.sessions.get(id);
    return s ? this.toSummary(s) : null;
  }

  readSession(
    id: string,
    options: { sinceOffset?: number; tailLines?: number } = {}
  ): TerminalReadResult | null {
    const s = this.sessions.get(id);
    if (!s) return null;

    let output = s.buffer;
    let truncated = false;

    if (typeof options.sinceOffset === 'number' && Number.isFinite(options.sinceOffset)) {
      const requested = Math.max(0, Math.floor(options.sinceOffset));
      if (requested < s.baseOffset) {
        truncated = true;
      } else {
        const rel = requested - s.baseOffset;
        output = s.buffer.slice(rel);
      }
    } else if (typeof options.tailLines === 'number' && options.tailLines > 0) {
      const lines = output.split(/\r?\n/);
      if (lines.length > options.tailLines) {
        output = lines.slice(-options.tailLines).join('\n');
        truncated = true;
      }
    }

    return {
      session: this.toSummary(s),
      output,
      nextOffset: s.totalWritten,
      truncated,
    };
  }

  writeInput(id: string, data: string): { ok: boolean; error?: string } {
    const s = this.sessions.get(id);
    if (!s) return { ok: false, error: 'Terminal session not found.' };
    if (s.status !== 'running') {
      return { ok: false, error: 'Terminal session has already exited.' };
    }
    if (!s.child.stdin || s.child.stdin.destroyed) {
      return { ok: false, error: 'Terminal stdin is closed.' };
    }
    try {
      s.child.stdin.write(data);
      return { ok: true };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : 'Failed to write to terminal.',
      };
    }
  }

  signalSession(
    id: string,
    signal: 'SIGINT' | 'SIGTERM' | 'SIGKILL' = 'SIGINT'
  ): { ok: boolean; error?: string } {
    const s = this.sessions.get(id);
    if (!s) return { ok: false, error: 'Terminal session not found.' };
    if (s.status !== 'running') return { ok: true };

    if (signal === 'SIGINT' && s.pty && s.child.stdin && !s.child.stdin.destroyed) {
      try {
        s.child.stdin.write('\x03');
        return { ok: true };
      } catch {
        // fall back to OS signal
      }
    }
    killChildTree(s.child, signal);
    return { ok: true };
  }

  closeSession(id: string): boolean {
    const s = this.sessions.get(id);
    if (!s) return false;
    if (s.status === 'running') {
      killChildTree(s.child, 'SIGTERM');
      const hardTimer = setTimeout(() => {
        if (s.status === 'running') {
          killChildTree(s.child, 'SIGKILL');
        }
      }, 400);
      hardTimer.unref?.();
    }
    s.subscribers.clear();
    if (s.tempDir) {
      try {
        fs.rmSync(s.tempDir, { recursive: true, force: true });
      } catch {
        // ignore temp cleanup failure
      }
    }
    this.sessions.delete(id);
    return true;
  }

  subscribe(id: string, listener: (event: TerminalEvent) => void): (() => void) | null {
    const s = this.sessions.get(id);
    if (!s) return null;
    s.subscribers.add(listener);
    return () => {
      s.subscribers.delete(listener);
    };
  }

  closeAll(): void {
    for (const id of Array.from(this.sessions.keys())) {
      this.closeSession(id);
    }
  }
}
