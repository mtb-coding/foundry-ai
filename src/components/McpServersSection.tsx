import React, { useState } from 'react';
import {
  CheckCircle2,
  Globe,
  Loader2,
  Plug,
  Plus,
  RefreshCw,
  Terminal,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import type { McpServerConfig, McpToolDescriptor } from '../types/harness';
import { testMcpServerConnection } from '../utils/mcpClient';

interface McpServersSectionProps {
  servers: McpServerConfig[];
  discoveredTools: McpToolDescriptor[];
  onChangeServers: (next: McpServerConfig[]) => void;
  onRefreshTools?: () => void;
}

function parseShellLikeArgs(raw: string): string[] {
  const args: string[] = [];
  let current = '';
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (quote) {
      if (ch === quote) {
        quote = null;
      } else {
        current += ch;
      }
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (/\s/.test(ch)) {
      if (current) {
        args.push(current);
        current = '';
      }
    } else {
      current += ch;
    }
  }
  if (current) args.push(current);
  return args;
}

export const McpServersSection: React.FC<McpServersSectionProps> = ({
  servers,
  discoveredTools,
  onChangeServers,
  onRefreshTools,
}) => {
  const [adding, setAdding] = useState(false);
  const [transport, setTransport] = useState<'http' | 'stdio'>('http');
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [authHeader, setAuthHeader] = useState('');
  const [command, setCommand] = useState('');
  const [argsText, setArgsText] = useState('');
  const [autoApprove, setAutoApprove] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [testResults, setTestResults] = useState<
    Record<string, { ok: boolean; count: number; toolNames: string[]; error?: string }>
  >({});

  const resetForm = () => {
    setName('');
    setUrl('');
    setAuthHeader('');
    setCommand('');
    setArgsText('');
    setAutoApprove(false);
    setFormError(null);
  };

  const handleAddServer = () => {
    const trimmedName = name.trim();
    if (!trimmedName) {
      setFormError('Enter a server name (e.g. "GitHub" or "Filesystem").');
      return;
    }

    if (transport === 'http') {
      const trimmedUrl = url.trim();
      if (!trimmedUrl) {
        setFormError('Enter an HTTP/HTTPS MCP server URL.');
        return;
      }
      try {
        const parsed = new URL(trimmedUrl);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
          setFormError('URL must start with http:// or https://.');
          return;
        }
      } catch {
        setFormError('Enter a valid URL (e.g. http://127.0.0.1:8081/mcp).');
        return;
      }
    } else if (!command.trim()) {
      setFormError('Enter a command executable (e.g. "npx", "node", or "python3").');
      return;
    }

    const newServer: McpServerConfig = {
      id: `mcp-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      name: trimmedName,
      transport,
      enabled: true,
      autoApprove,
      ...(transport === 'http'
        ? {
            url: url.trim(),
            ...(authHeader.trim() ? { headers: { Authorization: authHeader.trim() } } : {}),
          }
        : {
            command: command.trim(),
            args: parseShellLikeArgs(argsText.trim()),
          }),
    };

    onChangeServers([...servers, newServer]);
    resetForm();
    setAdding(false);
  };

  const handleToggleEnabled = (id: string) => {
    onChangeServers(
      servers.map((s) => (s.id === id ? { ...s, enabled: !s.enabled } : s))
    );
  };

  const handleToggleAutoApprove = (id: string) => {
    onChangeServers(
      servers.map((s) => (s.id === id ? { ...s, autoApprove: !s.autoApprove } : s))
    );
  };

  const handleDelete = (id: string) => {
    onChangeServers(servers.filter((s) => s.id !== id));
    setTestResults((prev) => {
      const copy = { ...prev };
      delete copy[id];
      return copy;
    });
  };

  const handleTest = async (server: McpServerConfig) => {
    setTestingId(server.id);
    const res = await testMcpServerConnection(server);
    setTestingId(null);
    setTestResults((prev) => ({
      ...prev,
      [server.id]: {
        ok: res.ok,
        count: res.tools.length,
        toolNames: res.tools.map((t) => t.originalName),
        error: res.error,
      },
    }));
    if (res.ok) {
      onRefreshTools?.();
    }
  };

  return (
    <section className="space-y-3" data-testid="mcp-servers-section">
      <div className="flex items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-medium text-zinc-900 dark:text-zinc-200 flex items-center gap-2">
            <Plug className="w-4 h-4 text-zinc-400 dark:text-zinc-500" />
            MCP Servers (Model Context Protocol)
          </h3>
          <p className="text-xs text-zinc-500 mt-0.5">
            Connect external stdio or HTTP MCP servers to expose their tools in Agent Mode.
          </p>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          {servers.some((s) => s.enabled) && onRefreshTools && (
            <button
              type="button"
              onClick={onRefreshTools}
              aria-label="Refresh MCP tools"
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-zinc-200 dark:border-white/[0.1] text-xs font-medium text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-white/[0.06] transition-colors whitespace-nowrap"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Sync Tools
            </button>
          )}
          <button
            type="button"
            data-testid="mcp-add-toggle-btn"
            onClick={() => {
              setAdding((v) => !v);
              setFormError(null);
            }}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 dark:bg-zinc-100 dark:hover:bg-white text-white dark:text-zinc-950 text-xs font-medium transition-colors whitespace-nowrap"
          >
            {adding ? <X className="w-3.5 h-3.5" /> : <Plus className="w-3.5 h-3.5" />}
            {adding ? 'Close' : 'Add Server'}
          </button>
        </div>
      </div>

      {adding && (
        <div
          data-testid="mcp-add-form"
          className="p-3.5 rounded-xl border border-zinc-200 dark:border-white/[0.1] bg-zinc-50 dark:bg-[#101014] space-y-3"
        >
          <div className="flex items-center gap-1 p-0.5 rounded-lg bg-zinc-200/70 dark:bg-white/[0.06] w-fit">
            <button
              type="button"
              onClick={() => {
                setTransport('http');
                setFormError(null);
              }}
              className={`px-3 py-1 rounded-md text-xs font-medium transition-colors ${
                transport === 'http'
                  ? 'bg-white dark:bg-[#1E1E24] text-zinc-900 dark:text-zinc-100 shadow-sm'
                  : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200'
              }`}
            >
              HTTP / SSE
            </button>
            <button
              type="button"
              onClick={() => {
                setTransport('stdio');
                setFormError(null);
              }}
              className={`px-3 py-1 rounded-md text-xs font-medium transition-colors ${
                transport === 'stdio'
                  ? 'bg-white dark:bg-[#1E1E24] text-zinc-900 dark:text-zinc-100 shadow-sm'
                  : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200'
              }`}
            >
              Local Stdio
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <div className="space-y-1">
              <label htmlFor="mcp-name-input" className="block text-xs text-zinc-600 dark:text-zinc-400">
                Server Name
              </label>
              <input
                id="mcp-name-input"
                type="text"
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                  setFormError(null);
                }}
                placeholder="e.g. GitHub, Notion, Local Tools"
                className="w-full px-2.5 py-1.5 rounded-lg border border-zinc-200 dark:border-white/[0.1] bg-white dark:bg-[#18181C] text-xs text-zinc-900 dark:text-zinc-100 focus:outline-none focus:border-blue-500"
              />
            </div>

            {transport === 'http' ? (
              <div className="space-y-1">
                <label htmlFor="mcp-url-input" className="block text-xs text-zinc-600 dark:text-zinc-400">
                  Endpoint URL
                </label>
                <input
                  id="mcp-url-input"
                  type="url"
                  value={url}
                  onChange={(e) => {
                    setUrl(e.target.value);
                    setFormError(null);
                  }}
                  placeholder="http://127.0.0.1:8081/mcp"
                  className="w-full px-2.5 py-1.5 rounded-lg border border-zinc-200 dark:border-white/[0.1] bg-white dark:bg-[#18181C] text-xs font-mono text-zinc-900 dark:text-zinc-100 focus:outline-none focus:border-blue-500"
                />
              </div>
            ) : (
              <div className="space-y-1">
                <label htmlFor="mcp-cmd-input" className="block text-xs text-zinc-600 dark:text-zinc-400">
                  Executable Command
                </label>
                <input
                  id="mcp-cmd-input"
                  type="text"
                  value={command}
                  onChange={(e) => {
                    setCommand(e.target.value);
                    setFormError(null);
                  }}
                  placeholder="npx, node, python3, uvx"
                  className="w-full px-2.5 py-1.5 rounded-lg border border-zinc-200 dark:border-white/[0.1] bg-white dark:bg-[#18181C] text-xs font-mono text-zinc-900 dark:text-zinc-100 focus:outline-none focus:border-blue-500"
                />
              </div>
            )}
          </div>

          {transport === 'http' ? (
            <div className="space-y-1">
              <label htmlFor="mcp-auth-input" className="block text-xs text-zinc-600 dark:text-zinc-400">
                Optional Authorization Header
              </label>
              <input
                id="mcp-auth-input"
                type="password"
                value={authHeader}
                onChange={(e) => setAuthHeader(e.target.value)}
                placeholder="Bearer your-token (optional)"
                className="w-full px-2.5 py-1.5 rounded-lg border border-zinc-200 dark:border-white/[0.1] bg-white dark:bg-[#18181C] text-xs font-mono text-zinc-900 dark:text-zinc-100 focus:outline-none focus:border-blue-500"
              />
            </div>
          ) : (
            <div className="space-y-1">
              <label htmlFor="mcp-args-input" className="block text-xs text-zinc-600 dark:text-zinc-400">
                Arguments (space-separated, quotes supported)
              </label>
              <input
                id="mcp-args-input"
                type="text"
                value={argsText}
                onChange={(e) => setArgsText(e.target.value)}
                placeholder="-y @modelcontextprotocol/server-filesystem /path/to/dir"
                className="w-full px-2.5 py-1.5 rounded-lg border border-zinc-200 dark:border-white/[0.1] bg-white dark:bg-[#18181C] text-xs font-mono text-zinc-900 dark:text-zinc-100 focus:outline-none focus:border-blue-500"
              />
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <label className="inline-flex items-center gap-2 text-xs text-zinc-600 dark:text-zinc-300 cursor-pointer">
              <input
                type="checkbox"
                checked={autoApprove}
                onChange={(e) => setAutoApprove(e.target.checked)}
                className="rounded border-zinc-300 dark:border-zinc-700"
              />
              Auto-approve tool calls from this server (otherwise prompt before running)
            </label>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  resetForm();
                  setAdding(false);
                }}
                className="px-2.5 py-1.5 rounded-lg text-xs text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100"
              >
                Cancel
              </button>
              <button
                type="button"
                data-testid="mcp-save-server-btn"
                onClick={handleAddServer}
                className="px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-medium transition-colors"
              >
                Save Server
              </button>
            </div>
          </div>

          {formError && (
            <div data-testid="mcp-form-error" className="text-xs text-red-500 dark:text-red-400">
              {formError}
            </div>
          )}
        </div>
      )}

      {servers.length === 0 ? (
        <div className="p-3.5 rounded-xl border border-dashed border-zinc-200 dark:border-white/[0.1] text-xs text-zinc-500 dark:text-zinc-400">
          No MCP servers configured. Add a local stdio server or HTTP/SSE MCP endpoint to extend the agent with external tools.
        </div>
      ) : (
        <div className="divide-y divide-zinc-200/70 dark:divide-white/[0.06] rounded-xl border border-zinc-200 dark:border-white/[0.08] overflow-hidden">
          {servers.map((srv) => {
            const liveTools = discoveredTools.filter((t) => t.serverId === srv.id);
            const testInfo = testResults[srv.id];
            const isTesting = testingId === srv.id;
            return (
              <div
                key={srv.id}
                data-testid="mcp-server-row"
                className="p-3 bg-white dark:bg-[#141418] space-y-2"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-start gap-2.5 min-w-0">
                    <input
                      type="checkbox"
                      aria-label={`Enable ${srv.name}`}
                      checked={srv.enabled}
                      onChange={() => handleToggleEnabled(srv.id)}
                      className="mt-1 rounded border-zinc-300 dark:border-zinc-700"
                    />
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 text-xs">
                        <span className="font-semibold text-zinc-900 dark:text-zinc-100 truncate">
                          {srv.name}
                        </span>
                        <span className="text-zinc-400" aria-hidden="true">·</span>
                        <span className="inline-flex items-center gap-1 text-[11px] font-mono text-zinc-500 dark:text-zinc-400">
                          {srv.transport === 'http' ? (
                            <Globe className="w-3 h-3" />
                          ) : (
                            <Terminal className="w-3 h-3" />
                          )}
                          {srv.transport}
                        </span>
                        {liveTools.length > 0 && (
                          <>
                            <span className="text-zinc-400" aria-hidden="true">·</span>
                            <span className="text-[11px] font-mono tabular-nums text-emerald-600 dark:text-emerald-400">
                              {liveTools.length} tool{liveTools.length === 1 ? '' : 's'}
                            </span>
                          </>
                        )}
                      </div>
                      <div className="text-[11px] font-mono text-zinc-500 dark:text-zinc-400 truncate mt-0.5">
                        {srv.transport === 'http'
                          ? srv.url
                          : `${srv.command} ${(srv.args || []).join(' ')}`.trim()}
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    <label className="inline-flex items-center gap-1 text-[11px] text-zinc-500 dark:text-zinc-400 cursor-pointer mr-1">
                      <input
                        type="checkbox"
                        checked={Boolean(srv.autoApprove)}
                        onChange={() => handleToggleAutoApprove(srv.id)}
                        className="rounded border-zinc-300 dark:border-zinc-700"
                      />
                      Auto-approve
                    </label>
                    <button
                      type="button"
                      disabled={isTesting}
                      onClick={() => handleTest(srv)}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-zinc-200 dark:border-white/[0.1] text-[11px] font-medium text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-white/[0.06] disabled:opacity-50"
                    >
                      {isTesting ? (
                        <Loader2 className="w-3 h-3 animate-spin" />
                      ) : (
                        'Test'
                      )}
                    </button>
                    <button
                      type="button"
                      aria-label={`Remove ${srv.name}`}
                      onClick={() => handleDelete(srv.id)}
                      className="p-1 rounded-lg text-zinc-400 hover:text-red-500 hover:bg-red-500/10 transition-colors"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                {testInfo && (
                  <div
                    className={`flex items-start gap-1.5 text-[11px] ${
                      testInfo.ok
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : 'text-red-500 dark:text-red-400'
                    }`}
                  >
                    {testInfo.ok ? (
                      <CheckCircle2 className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                    ) : (
                      <XCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                    )}
                    <span className="break-words">
                      {testInfo.ok
                        ? `Connected — ${testInfo.count} tool${testInfo.count === 1 ? '' : 's'} discovered${
                            testInfo.toolNames.length > 0
                              ? `: ${testInfo.toolNames.slice(0, 6).join(', ')}${
                                  testInfo.toolNames.length > 6 ? '…' : ''
                                }`
                              : ''
                          }`
                        : testInfo.error || 'Connection failed'}
                    </span>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
};
