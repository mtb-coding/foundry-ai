import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CornerDownLeft,
  Eraser,
  Keyboard,
  Play,
  Plus,
  Radio,
  RefreshCw,
  Shield,
  Square,
  Terminal as TerminalIcon,
  Trash2,
} from 'lucide-react';
import type { SandboxMode, WorkspaceFile } from '../types/harness';
import {
  closeTerminalApi,
  listTerminalsApi,
  readTerminalApi,
  signalTerminalApi,
  startTerminalApi,
  streamTerminalApi,
  writeTerminalApi,
  type TerminalSessionDto,
} from '../utils/harnessAdvancedApi';
import { parseAnsiSegments } from '../utils/ansiFormat';

interface TerminalPanelProps {
  workspaceFiles: Record<string, WorkspaceFile>;
  diskRoot?: string;
  sandboxMode: SandboxMode;
  sandboxAllowNetwork: boolean;
  onOpenSandboxSettings?: () => void;
}

const SANDBOX_LABEL: Record<SandboxMode, string> = {
  off: 'Sandbox Off',
  'workspace-write': 'Workspace-Write',
  'read-only': 'Read-Only',
};

const MAX_CLIENT_BUFFER_CHARS = 200_000;

export const TerminalPanel: React.FC<TerminalPanelProps> = ({
  workspaceFiles,
  diskRoot,
  sandboxMode,
  sandboxAllowNetwork,
  onOpenSandboxSettings,
}) => {
  const [sessions, setSessions] = useState<TerminalSessionDto[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [output, setOutput] = useState<string>('');
  const [streamConnected, setStreamConnected] = useState(false);
  const [liveKeysMode, setLiveKeysMode] = useState(false);
  const [commandInput, setCommandInput] = useState<string>('');
  const [stdinInput, setStdinInput] = useState<string>('');
  const [stdinHistory, setStdinHistory] = useState<string[]>([]);
  const [historyIndex, setHistoryIndex] = useState<number>(-1);
  const [starting, setStarting] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const outputRef = useRef<HTMLPreElement | null>(null);
  const stdinRef = useRef<HTMLInputElement | null>(null);

  const selectedSession = sessions.find((s) => s.id === selectedId) || null;
  const ansiSegments = useMemo(() => parseAnsiSegments(output), [output]);

  const refreshList = useCallback(async () => {
    const list = await listTerminalsApi();
    setSessions(list);
    setSelectedId((prev) => {
      if (prev && list.some((s) => s.id === prev)) return prev;
      return list[0]?.id || null;
    });
  }, []);

  const refreshOutputSnapshot = useCallback(async (id: string) => {
    const res = await readTerminalApi(id, { tailLines: 240 });
    if (res.ok) {
      setOutput(res.output || '');
      if (res.session) {
        setSessions((prev) => prev.map((s) => (s.id === id ? res.session! : s)));
      }
    }
  }, []);

  useEffect(() => {
    void refreshList();
    const timer = window.setInterval(() => {
      void refreshList();
    }, 5000);
    return () => window.clearInterval(timer);
  }, [refreshList]);

  // Real-time SSE terminal stream (replaces high-frequency polling)
  useEffect(() => {
    if (!selectedId) {
      setOutput('');
      setStreamConnected(false);
      return;
    }

    const controller = new AbortController();
    setStreamConnected(true);

    void streamTerminalApi(selectedId, {
      signal: controller.signal,
      onSnapshot: ({ session, output: snapOut }) => {
        setOutput(snapOut);
        setSessions((prev) => prev.map((s) => (s.id === session.id ? session : s)));
      },
      onOutput: (chunk) => {
        setOutput((prev) => {
          const next = prev + chunk;
          return next.length > MAX_CLIENT_BUFFER_CHARS
            ? next.slice(next.length - MAX_CLIENT_BUFFER_CHARS)
            : next;
        });
      },
      onExit: (exitCode, exitedAt) => {
        setStreamConnected(false);
        setSessions((prev) =>
          prev.map((s) =>
            s.id === selectedId
              ? { ...s, status: 'exited', exitCode, exitedAt }
              : s
          )
        );
      },
      onError: () => {
        setStreamConnected(false);
      },
    }).finally(() => {
      if (!controller.signal.aborted) {
        setStreamConnected(false);
      }
    });

    return () => {
      controller.abort();
    };
  }, [selectedId]);

  useEffect(() => {
    if (outputRef.current) {
      outputRef.current.scrollTop = outputRef.current.scrollHeight;
    }
  }, [output]);

  const handleStart = async (explicitCommand?: string) => {
    if (starting) return;
    setStarting(true);
    setError(null);
    const cmd = (explicitCommand !== undefined ? explicitCommand : commandInput).trim();
    const res = await startTerminalApi({
      command: cmd || undefined,
      name: cmd ? cmd.slice(0, 28) : 'Interactive Shell',
      workspaceFiles,
      diskRoot,
      sandboxMode,
      sandboxAllowNetwork,
      usePty: true,
    });
    setStarting(false);
    if (!res.ok || !res.session) {
      setError(res.error || 'Could not start terminal session.');
      return;
    }
    if (explicitCommand === undefined) setCommandInput('');
    await refreshList();
    setSelectedId(res.session.id);
    window.setTimeout(() => {
      if (!cmd) {
        if (liveKeysMode) outputRef.current?.focus();
        else stdinRef.current?.focus();
      }
    }, 150);
  };

  const handleSendStdin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedId || sending) return;
    setSending(true);
    setError(null);
    const trimmed = stdinInput.trim();
    const payload = stdinInput.endsWith('\n') ? stdinInput : `${stdinInput}\n`;
    const res = await writeTerminalApi(selectedId, payload);
    setSending(false);
    if (!res.ok) {
      setError(res.error || 'Could not send input to terminal.');
      return;
    }
    if (trimmed) {
      setStdinHistory((prev) =>
        prev[0] === trimmed ? prev : [trimmed, ...prev].slice(0, 50)
      );
    }
    setHistoryIndex(-1);
    setStdinInput('');
  };

  const handleStdinKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowUp' && stdinHistory.length > 0) {
      e.preventDefault();
      const nextIdx = Math.min(stdinHistory.length - 1, historyIndex + 1);
      setHistoryIndex(nextIdx);
      setStdinInput(stdinHistory[nextIdx] || '');
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (historyIndex <= 0) {
        setHistoryIndex(-1);
        setStdinInput('');
      } else {
        const nextIdx = historyIndex - 1;
        setHistoryIndex(nextIdx);
        setStdinInput(stdinHistory[nextIdx] || '');
      }
    }
  };

  // Direct live keystroke forwarding when Live Keys mode is active and viewport is focused
  const handleViewportKeyDown = (e: React.KeyboardEvent<HTMLPreElement>) => {
    if (!liveKeysMode || !selectedId || selectedSession?.status !== 'running') return;

    let seq: string | null = null;
    if (e.ctrlKey && !e.metaKey && !e.altKey) {
      const k = e.key.toLowerCase();
      if (k === 'c') seq = '\x03';
      else if (k === 'd') seq = '\x04';
      else if (k === 'l') seq = '\x0c';
      else if (k === 'z') seq = '\x1a';
    } else if (!e.ctrlKey && !e.metaKey && !e.altKey) {
      if (e.key === 'Enter') seq = '\r';
      else if (e.key === 'Backspace') seq = '\x7f';
      else if (e.key === 'Tab') seq = '\t';
      else if (e.key === 'Escape') seq = '\x1b';
      else if (e.key === 'ArrowUp') seq = '\x1b[A';
      else if (e.key === 'ArrowDown') seq = '\x1b[B';
      else if (e.key === 'ArrowRight') seq = '\x1b[C';
      else if (e.key === 'ArrowLeft') seq = '\x1b[D';
      else if (e.key.length === 1) seq = e.key;
    }

    if (seq !== null) {
      e.preventDefault();
      void writeTerminalApi(selectedId, seq);
    }
  };

  const handleClearView = () => {
    setOutput('');
  };

  const handleSignal = async (sig: 'SIGINT' | 'SIGTERM') => {
    if (!selectedId) return;
    setError(null);
    const res = await signalTerminalApi(selectedId, sig);
    if (!res.ok) {
      setError(res.error || `Failed to send ${sig}.`);
      return;
    }
    window.setTimeout(() => {
      void refreshList();
    }, 200);
  };

  const handleClose = async (id: string) => {
    setError(null);
    await closeTerminalApi(id);
    await refreshList();
  };

  return (
    <div
      data-testid="terminal-panel"
      className="h-full flex flex-col bg-white dark:bg-[#0E0E11] text-zinc-900 dark:text-zinc-100"
    >
      {/* Top Toolbar */}
      <div className="shrink-0 px-4 py-2.5 border-b border-zinc-200/80 dark:border-white/[0.06] bg-[#FAFAFA] dark:bg-[#121216] space-y-2">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <TerminalIcon className="w-3.5 h-3.5 text-zinc-500 dark:text-zinc-400 shrink-0" />
            <span className="text-xs font-medium text-zinc-800 dark:text-zinc-200 truncate">
              Persistent Terminals
            </span>
            <button
              type="button"
              data-testid="terminal-sandbox-badge"
              onClick={onOpenSandboxSettings}
              title="Configure OS-level command sandbox in Settings"
              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-medium border transition-colors ${
                sandboxMode === 'off'
                  ? 'border-zinc-200 dark:border-white/[0.08] text-zinc-500 dark:text-zinc-400 hover:border-zinc-300 dark:hover:border-white/[0.18] hover:text-zinc-800 dark:hover:text-zinc-200'
                  : 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/20'
              }`}
            >
              <Shield className="w-2.5 h-2.5" />
              {SANDBOX_LABEL[sandboxMode]}
            </button>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              data-testid="terminal-new-shell-btn"
              disabled={starting}
              onClick={() => void handleStart('')}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-950 hover:opacity-90 disabled:opacity-50 transition-opacity"
            >
              <Plus className="w-3 h-3" />
              New Shell
            </button>
            <button
              type="button"
              onClick={() => {
                void refreshList();
                if (selectedId) void refreshOutputSnapshot(selectedId);
              }}
              aria-label="Refresh terminals"
              title="Refresh terminals"
              className="p-1.5 rounded-lg text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-200/60 dark:hover:bg-white/[0.06] transition-colors"
            >
              <RefreshCw className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* Quick Command Launcher */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void handleStart();
          }}
          className="flex items-center gap-1.5"
        >
          <input
            type="text"
            aria-label="Run persistent command"
            data-testid="terminal-command-input"
            value={commandInput}
            onChange={(e) => setCommandInput(e.target.value)}
            placeholder="Run persistent command (e.g. npm run dev, pytest -f, or blank for shell)..."
            className="flex-1 min-w-0 px-2.5 py-1.5 rounded-lg text-xs font-mono bg-white dark:bg-[#18181D] border border-zinc-200 dark:border-white/[0.09] text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 focus:outline-none focus:ring-1 focus:ring-zinc-400 dark:focus:ring-zinc-600"
          />
          <button
            type="submit"
            data-testid="terminal-start-cmd-btn"
            disabled={starting}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium border border-zinc-200 dark:border-white/[0.1] bg-white dark:bg-[#1C1C22] text-zinc-800 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-white/[0.06] disabled:opacity-50 transition-colors shrink-0"
          >
            <Play className="w-3 h-3" />
            Start
          </button>
        </form>
      </div>

      {error && (
        <div className="shrink-0 px-4 py-2 text-xs bg-red-500/10 text-red-700 dark:text-red-300 border-b border-red-500/20">
          {error}
        </div>
      )}

      {/* Session Strip */}
      {sessions.length > 0 && (
        <div className="shrink-0 flex items-center gap-1.5 px-3 py-1.5 overflow-x-auto border-b border-zinc-200/70 dark:border-white/[0.06] bg-zinc-50/70 dark:bg-[#101014]">
          {sessions.map((sess) => {
            const active = sess.id === selectedId;
            return (
              <div
                key={sess.id}
                className={`inline-flex items-center gap-1.5 pl-2.5 pr-1.5 py-1 rounded-lg text-[11px] border shrink-0 transition-colors ${
                  active
                    ? 'bg-white dark:bg-[#222228] border-zinc-300 dark:border-white/[0.16] text-zinc-950 dark:text-zinc-100'
                    : 'bg-transparent border-transparent text-zinc-500 dark:text-zinc-400 hover:bg-zinc-200/50 dark:hover:bg-white/[0.04]'
                }`}
              >
                <button
                  type="button"
                  data-testid={`terminal-session-tab-${sess.id}`}
                  onClick={() => setSelectedId(sess.id)}
                  className="inline-flex items-center gap-1.5 text-left"
                >
                  <span
                    className={`w-1.5 h-1.5 rounded-full ${
                      sess.status === 'running'
                        ? 'bg-emerald-500'
                        : sess.exitCode === 0
                        ? 'bg-zinc-400'
                        : 'bg-amber-500'
                    }`}
                  />
                  <span className="font-mono max-w-[140px] truncate">{sess.name || sess.id}</span>
                  {sess.pty && (
                    <span className="text-[9px] uppercase tracking-wide text-zinc-400">PTY</span>
                  )}
                </button>
                <button
                  type="button"
                  data-testid={`terminal-close-${sess.id}`}
                  onClick={() => void handleClose(sess.id)}
                  aria-label={`Close terminal ${sess.name || sess.id}`}
                  title="Close terminal"
                  className="p-0.5 rounded text-zinc-400 hover:text-red-500 transition-colors"
                >
                  <Trash2 className="w-3 h-3" />
                </button>
              </div>
            );
          })}
        </div>
      )}

      {/* Terminal Output Viewport */}
      {selectedSession ? (
        <div className="flex-1 min-h-0 flex flex-col bg-[#0B0B0F] text-zinc-100">
          <div className="shrink-0 flex items-center justify-between gap-2 px-3.5 py-1.5 border-b border-white/[0.07] text-[11px] text-zinc-400">
            <div className="flex items-center gap-2 min-w-0 font-mono">
              <span className="truncate text-zinc-200">{selectedSession.command}</span>
              <span className="text-zinc-500">·</span>
              <span className="shrink-0">
                {selectedSession.status === 'running'
                  ? `Running (PID ${selectedSession.pid ?? '—'})`
                  : `Exited (${selectedSession.exitCode ?? '—'})`}
              </span>
              {selectedSession.status === 'running' && streamConnected && (
                <span
                  data-testid="terminal-live-stream-indicator"
                  className="inline-flex items-center gap-1 text-[10px] text-emerald-400 shrink-0"
                  title="Real-time SSE output streaming active"
                >
                  <Radio className="w-2.5 h-2.5" />
                  Live
                </span>
              )}
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              {selectedSession.status === 'running' && (
                <button
                  type="button"
                  data-testid="terminal-live-keys-toggle"
                  onClick={() => {
                    setLiveKeysMode((prev) => {
                      const next = !prev;
                      if (next) {
                        window.setTimeout(() => outputRef.current?.focus(), 20);
                      }
                      return next;
                    });
                  }}
                  title="Send keystrokes (Ctrl-C, Tab, Arrows, Enter) directly when terminal viewport is focused"
                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] transition-colors ${
                    liveKeysMode
                      ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/35'
                      : 'bg-white/[0.05] hover:bg-white/[0.12] text-zinc-300'
                  }`}
                >
                  <Keyboard className="w-2.5 h-2.5" />
                  {liveKeysMode ? 'Live Keys ON' : 'Live Keys'}
                </button>
              )}
              <button
                type="button"
                data-testid="terminal-clear-btn"
                onClick={handleClearView}
                title="Clear terminal view"
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-white/[0.05] hover:bg-white/[0.12] text-zinc-300 text-[10px] transition-colors"
              >
                <Eraser className="w-2.5 h-2.5" />
                Clear
              </button>
              {selectedSession.status === 'running' && (
                <>
                  <button
                    type="button"
                    data-testid="terminal-sigint-btn"
                    onClick={() => void handleSignal('SIGINT')}
                    className="px-2 py-0.5 rounded bg-white/[0.07] hover:bg-white/[0.14] text-zinc-200 text-[10px] font-mono transition-colors"
                  >
                    Ctrl-C
                  </button>
                  <button
                    type="button"
                    data-testid="terminal-stop-btn"
                    onClick={() => void handleSignal('SIGTERM')}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-red-500/20 hover:bg-red-500/30 text-red-200 text-[10px] transition-colors"
                  >
                    <Square className="w-2.5 h-2.5" />
                    Stop
                  </button>
                </>
              )}
            </div>
          </div>

          <pre
            ref={outputRef}
            tabIndex={0}
            onKeyDown={handleViewportKeyDown}
            data-testid="terminal-output"
            className={`flex-1 min-h-0 overflow-auto p-3.5 text-xs font-mono leading-relaxed whitespace-pre-wrap break-words text-zinc-200 selection:bg-blue-500/40 focus:outline-none ${
              liveKeysMode ? 'ring-1 ring-inset ring-emerald-500/30' : ''
            }`}
          >
            {ansiSegments.length > 0 ? (
              ansiSegments.map((seg, idx) => (
                <span
                  key={idx}
                  className={`${seg.colorClass || ''} ${seg.bold ? 'font-semibold' : ''} ${
                    seg.dim ? 'opacity-65' : ''
                  }`}
                >
                  {seg.text}
                </span>
              ))
            ) : selectedSession.status === 'running' ? (
              <span className="text-zinc-500">(waiting for output...)</span>
            ) : (
              <span className="text-zinc-500">(no output)</span>
            )}
          </pre>

          {/* Interactive Stdin Bar */}
          <form
            onSubmit={handleSendStdin}
            className="shrink-0 flex items-center gap-2 px-3 py-2 border-t border-white/[0.08] bg-[#111116]"
          >
            <span className="text-xs font-mono text-emerald-400 select-none">$</span>
            <input
              ref={stdinRef}
              type="text"
              aria-label="Send input to terminal"
              data-testid="terminal-stdin-input"
              disabled={selectedSession.status !== 'running' || sending}
              value={stdinInput}
              onChange={(e) => {
                setStdinInput(e.target.value);
                setHistoryIndex(-1);
              }}
              onKeyDown={handleStdinKeyDown}
              placeholder={
                selectedSession.status === 'running'
                  ? liveKeysMode
                    ? 'Live Keys active on output above — or type a full line here...'
                    : 'Type command and press Enter (↑/↓ history)...'
                  : 'Process exited — start a new terminal above'
              }
              className="flex-1 min-w-0 bg-transparent text-xs font-mono text-zinc-100 placeholder:text-zinc-500 focus:outline-none disabled:opacity-50"
            />
            <button
              type="submit"
              data-testid="terminal-stdin-send-btn"
              disabled={selectedSession.status !== 'running' || sending}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[11px] font-medium bg-white/[0.08] hover:bg-white/[0.15] text-zinc-200 disabled:opacity-40 transition-colors"
            >
              <CornerDownLeft className="w-3 h-3" />
              Send
            </button>
          </form>
        </div>
      ) : (
        <div className="flex-1 flex flex-col items-center justify-center px-6 text-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-zinc-100 dark:bg-white/[0.05] border border-zinc-200/80 dark:border-white/[0.08] flex items-center justify-center">
            <TerminalIcon className="w-5 h-5 text-zinc-500 dark:text-zinc-400" />
          </div>
          <div className="space-y-1 max-w-sm">
            <div className="text-sm font-medium text-zinc-900 dark:text-zinc-100">
              No active terminal sessions
            </div>
            <p className="text-xs text-zinc-500 dark:text-zinc-400 leading-relaxed">
              Launch an interactive PTY shell or long-running dev server/watcher with real-time streaming output and direct keystrokes.
            </p>
          </div>
          <button
            type="button"
            disabled={starting}
            onClick={() => void handleStart('')}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl text-xs font-medium bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-950 hover:opacity-90 transition-opacity"
          >
            <Plus className="w-3.5 h-3.5" />
            Launch Shell
          </button>
        </div>
      )}
    </div>
  );
};
