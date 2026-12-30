import { spawn, type ChildProcessWithoutNullStreams } from 'child_process';
import { killChildTree } from './terminalManager';
import { resolveProgramSpawn } from './windowsCommand';
import { buildSafeSubprocessEnv } from './localSecurity';

export interface McpServerConfig {
  id: string;
  name: string;
  transport: 'stdio' | 'http';
  enabled: boolean;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  headers?: Record<string, string>;
  autoApprove?: boolean;
}

export interface McpToolDescriptor {
  serverId: string;
  serverName: string;
  originalName: string;
  namespacedName: string;
  description: string;
  inputSchema: {
    type?: string;
    properties?: Record<string, Record<string, unknown>>;
    required?: string[];
  };
  autoApprove?: boolean;
}

export interface McpValidationResult {
  ok: boolean;
  error?: string;
}

const METADATA_HOSTS = new Set([
  '169.254.169.254',
  'metadata.google.internal',
  'metadata',
  'fd00:ec2::254',
  '0.0.0.0',
  '::',
]);

function sanitizeSlug(raw: string, maxLen = 20): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return (cleaned || 'server').slice(0, maxLen);
}

/**
 * Builds an OpenAI/Ollama-compatible namespaced tool identifier (`mcp__<server>__<tool>`),
 * capped at 64 chars and restricted to `[a-zA-Z0-9_-]`.
 */
export function buildMcpToolName(serverNameOrId: string, toolName: string): string {
  const serverSlug = sanitizeSlug(serverNameOrId, 18);
  const toolSlug = toolName
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 38) || 'tool';
  return `mcp__${serverSlug}__${toolSlug}`.slice(0, 64);
}

export function isMcpToolName(name: string): boolean {
  return name.startsWith('mcp__') && name.split('__').length >= 3;
}

export function validateMcpServerConfig(config: Partial<McpServerConfig>): McpValidationResult {
  if (!config || typeof config !== 'object') {
    return { ok: false, error: 'MCP server config is required.' };
  }
  const name = String(config.name || '').trim();
  if (!name) {
    return { ok: false, error: 'MCP server name is required.' };
  }
  if (config.transport !== 'stdio' && config.transport !== 'http') {
    return { ok: false, error: 'Transport must be "stdio" or "http".' };
  }

  if (config.transport === 'http') {
    const rawUrl = String(config.url || '').trim();
    if (!rawUrl) {
      return { ok: false, error: 'HTTP MCP server URL is required.' };
    }
    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      return { ok: false, error: 'Invalid MCP server URL.' };
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return { ok: false, error: 'MCP server URL must use http:// or https://.' };
    }
    if (parsed.username || parsed.password) {
      return { ok: false, error: 'Credentials embedded in URL are not allowed; use custom headers.' };
    }
    const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (METADATA_HOSTS.has(host) || host.startsWith('169.254.')) {
      return { ok: false, error: `Blocked metadata or unspecified host: ${host}` };
    }
    return { ok: true };
  }

  // stdio transport validation
  const command = String(config.command || '').trim();
  if (!command) {
    return { ok: false, error: 'Stdio MCP server command is required (e.g. "npx", "node", "python3").' };
  }
  if (/[\0\r\n]/.test(command)) {
    return { ok: false, error: 'Command contains invalid control characters.' };
  }
  if (/[;&|`$<>]/.test(command)) {
    return {
      ok: false,
      error: 'Stdio command must be an executable name or path without shell operators.',
    };
  }
  if (config.args !== undefined && !Array.isArray(config.args)) {
    return { ok: false, error: 'Command args must be an array of strings.' };
  }
  if (Array.isArray(config.args)) {
    for (const a of config.args) {
      if (typeof a !== 'string' || /[\0\r\n]/.test(a)) {
        return { ok: false, error: 'Each command argument must be a clean string.' };
      }
    }
  }
  return { ok: true };
}

export function formatMcpCallResult(result: unknown): string {
  if (!result || typeof result !== 'object') {
    return typeof result === 'string' ? result : JSON.stringify(result ?? '');
  }
  const rec = result as {
    isError?: boolean;
    content?: Array<{
      type?: string;
      text?: string;
      mimeType?: string;
      uri?: string;
      resource?: { text?: string; uri?: string };
    }>;
  };
  if (Array.isArray(rec.content)) {
    const parts: string[] = [];
    for (const item of rec.content) {
      if (!item || typeof item !== 'object') continue;
      if (item.type === 'text' && typeof item.text === 'string') {
        parts.push(item.text);
      } else if (item.type === 'resource' && item.resource) {
        parts.push(
          item.resource.text
            ? `[Resource ${item.resource.uri || ''}]\n${item.resource.text}`
            : `[Resource ${item.resource.uri || ''}]`
        );
      } else if (item.type === 'image') {
        parts.push(`[Image content (${item.mimeType || 'image'})]`);
      } else {
        parts.push(JSON.stringify(item));
      }
    }
    const text = parts.join('\n').trim();
    if (rec.isError) {
      return `MCP tool error: ${text || 'Unknown error'}`;
    }
    return text || '(MCP tool returned empty output)';
  }
  return JSON.stringify(result, null, 2);
}

interface PendingRpc {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

class StdioMcpConnection {
  private child: ChildProcessWithoutNullStreams | null = null;
  private buffer = '';
  private nextId = 1;
  private pending = new Map<number, PendingRpc>();
  private initialized = false;
  private initPromise: Promise<void> | null = null;
  private stderrTail = '';
  public readonly configSignature: string;

  constructor(private readonly config: McpServerConfig) {
    this.configSignature = JSON.stringify({
      command: config.command,
      args: config.args || [],
      env: config.env || {},
    });
  }

  private ensureProcess(): ChildProcessWithoutNullStreams {
    if (this.child && !this.child.killed && this.child.exitCode === null) {
      return this.child;
    }
    const safeEnv = {
      ...buildSafeSubprocessEnv(),
      ...(this.config.env || {}),
    };
    const program = resolveProgramSpawn(
      String(this.config.command).trim(),
      this.config.args || [],
      safeEnv
    );
    const child = spawn(program.executable, program.args, {
      shell: false,
      windowsVerbatimArguments: program.windowsVerbatimArguments,
      env: safeEnv,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    this.child = child;
    this.buffer = '';
    this.initialized = false;
    this.initPromise = null;

    const MAX_STDIO_BUFFER_BYTES = 8 * 1024 * 1024;
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      this.buffer += chunk;
      if (this.buffer.length > MAX_STDIO_BUFFER_BYTES) {
        this.buffer = '';
        this.rejectAll(new Error('MCP server stdout exceeded 8 MB without a message delimiter.'));
        this.close();
        return;
      }
      let nlIdx: number;
      while ((nlIdx = this.buffer.indexOf('\n')) !== -1) {
        const line = this.buffer.slice(0, nlIdx).trim();
        this.buffer = this.buffer.slice(nlIdx + 1);
        if (!line) continue;
        try {
          const msg = JSON.parse(line) as {
            id?: number;
            result?: unknown;
            error?: { message?: string; code?: number };
          };
          if (typeof msg.id === 'number' && this.pending.has(msg.id)) {
            const entry = this.pending.get(msg.id)!;
            this.pending.delete(msg.id);
            clearTimeout(entry.timer);
            if (msg.error) {
              entry.reject(new Error(msg.error.message || `MCP RPC error ${msg.error.code ?? ''}`));
            } else {
              entry.resolve(msg.result);
            }
          }
        } catch {
          // ignore non-JSON log lines on stdout
        }
      }
    });

    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk: string) => {
      this.stderrTail = (this.stderrTail + chunk).slice(-1200);
    });

    child.on('error', (err) => {
      this.rejectAll(new Error(`MCP process error: ${err.message}`));
      this.child = null;
    });

    child.on('close', (code) => {
      const detail = this.stderrTail.trim() ? ` (${this.stderrTail.trim().slice(-240)})` : '';
      this.rejectAll(new Error(`MCP server exited with code ${code ?? 'unknown'}${detail}`));
      this.child = null;
      this.initialized = false;
      this.initPromise = null;
    });

    return child;
  }

  private rejectAll(err: Error): void {
    for (const [, entry] of this.pending) {
      clearTimeout(entry.timer);
      entry.reject(err);
    }
    this.pending.clear();
  }

  private sendNotification(method: string, params?: Record<string, unknown>): void {
    const child = this.ensureProcess();
    const payload = JSON.stringify({ jsonrpc: '2.0', method, ...(params ? { params } : {}) });
    child.stdin.write(`${payload}\n`);
  }

  async request(method: string, params?: Record<string, unknown>, timeoutMs = 25_000): Promise<unknown> {
    if (method !== 'initialize' && !this.initialized) {
      await this.initialize();
    }
    return this.rawRequest(method, params, timeoutMs);
  }

  private rawRequest(method: string, params?: Record<string, unknown>, timeoutMs = 25_000): Promise<unknown> {
    const child = this.ensureProcess();
    const id = this.nextId++;
    const payload = JSON.stringify({
      jsonrpc: '2.0',
      id,
      method,
      ...(params ? { params } : {}),
    });

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`MCP request "${method}" timed out after ${Math.round(timeoutMs / 1000)}s.`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try {
        child.stdin.write(`${payload}\n`);
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  async initialize(): Promise<void> {
    if (this.initialized) return;
    if (this.initPromise) return this.initPromise;
    this.initPromise = (async () => {
      await this.rawRequest(
        'initialize',
        {
          protocolVersion: '2024-11-05',
          capabilities: {},
          clientInfo: { name: 'foundry', version: '1.0.0' },
        },
        // The first time, `npx` and `uvx` download the server before they start it.
        60_000
      );
      this.sendNotification('notifications/initialized');
      this.initialized = true;
    })().catch((err) => {
      this.initPromise = null;
      throw err;
    });
    return this.initPromise;
  }

  close(): void {
    this.rejectAll(new Error('MCP connection closed'));
    if (this.child && !this.child.killed) {
      // `npx` starts the server as a child process, which would otherwise keep running on Windows.
      killChildTree(this.child, 'SIGTERM');
    }
    this.child = null;
    this.initialized = false;
    this.initPromise = null;
  }
}

async function parseHttpMcpResponse(res: Response): Promise<unknown> {
  const contentType = (res.headers.get('content-type') || '').toLowerCase();
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}: ${text.slice(0, 300) || res.statusText}`);
  }
  if (!text.trim()) return {};

  // Handle Streamable HTTP SSE responses (`data: {...}\n\n`)
  const trimmedStart = text.trimStart();
  if (
    contentType.includes('text/event-stream') ||
    trimmedStart.startsWith('event:') ||
    trimmedStart.startsWith('data:') ||
    trimmedStart.startsWith(':')
  ) {
    const lines = text.split(/\r?\n/);
    let lastParsed: { result?: unknown; error?: { message?: string } } | null = null;
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed.startsWith('data:')) continue;
      const jsonStr = trimmed.slice(5).trim();
      if (!jsonStr || jsonStr === '[DONE]') continue;
      try {
        lastParsed = JSON.parse(jsonStr) as { result?: unknown; error?: { message?: string } };
      } catch {
        // skip non-JSON SSE events
      }
    }
    if (lastParsed?.error) {
      throw new Error(lastParsed.error.message || 'MCP HTTP SSE error');
    }
    if (lastParsed && 'result' in lastParsed) return lastParsed.result;
    return lastParsed || {};
  }

  let parsed: { result?: unknown; error?: { message?: string } };
  try {
    parsed = JSON.parse(text) as { result?: unknown; error?: { message?: string } };
  } catch {
    throw new Error(`Invalid JSON response from MCP server: ${text.slice(0, 160)}`);
  }
  if (parsed.error) {
    throw new Error(parsed.error.message || 'MCP HTTP JSON-RPC error');
  }
  return 'result' in parsed ? parsed.result : parsed;
}

class HttpMcpConnection {
  private sessionId: string | null = null;
  private initialized = false;
  private nextId = 1;
  public readonly configSignature: string;

  constructor(private readonly config: McpServerConfig) {
    this.configSignature = JSON.stringify({
      url: config.url,
      headers: config.headers || {},
    });
  }

  private async rpc(method: string, params?: Record<string, unknown>, timeoutMs = 25_000): Promise<unknown> {
    const url = String(this.config.url || '').trim();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        ...(this.config.headers || {}),
      };
      if (this.sessionId) {
        headers['Mcp-Session-Id'] = this.sessionId;
      }
      const res = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: this.nextId++,
          method,
          ...(params ? { params } : {}),
        }),
        signal: controller.signal,
        redirect: 'error',
      });
      const sid = res.headers.get('mcp-session-id');
      if (sid) this.sessionId = sid;
      return await parseHttpMcpResponse(res);
    } finally {
      clearTimeout(timer);
    }
  }

  async initialize(): Promise<void> {
    if (this.initialized) return;
    await this.rpc(
      'initialize',
      {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'foundry', version: '1.0.0' },
      },
      12_000
    );
    // Fire best-effort notifications/initialized with bounded timeout
    const notifController = new AbortController();
    const notifTimer = setTimeout(() => notifController.abort(), 5_000);
    try {
      const url = String(this.config.url || '').trim();
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        ...(this.config.headers || {}),
      };
      if (this.sessionId) headers['Mcp-Session-Id'] = this.sessionId;
      await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
        signal: notifController.signal,
        redirect: 'error',
      });
    } catch {
      // Optional on stateless servers
    } finally {
      clearTimeout(notifTimer);
    }
    this.initialized = true;
  }

  async request(method: string, params?: Record<string, unknown>, timeoutMs = 25_000): Promise<unknown> {
    if (!this.initialized) {
      await this.initialize();
    }
    return this.rpc(method, params, timeoutMs);
  }

  close(): void {
    this.initialized = false;
    this.sessionId = null;
  }
}

export class McpClientManager {
  private connections = new Map<string, StdioMcpConnection | HttpMcpConnection>();

  private getOrCreateConnection(config: McpServerConfig): StdioMcpConnection | HttpMcpConnection {
    const validation = validateMcpServerConfig(config);
    if (!validation.ok) {
      throw new Error(validation.error || 'Invalid MCP server config');
    }

    const existing = this.connections.get(config.id);
    const nextSig =
      config.transport === 'stdio'
        ? JSON.stringify({ command: config.command, args: config.args || [], env: config.env || {} })
        : JSON.stringify({ url: config.url, headers: config.headers || {} });

    if (existing && existing.configSignature === nextSig) {
      return existing;
    }
    if (existing) {
      existing.close();
      this.connections.delete(config.id);
    }

    const conn =
      config.transport === 'stdio'
        ? new StdioMcpConnection(config)
        : new HttpMcpConnection(config);
    this.connections.set(config.id, conn);
    return conn;
  }

  async listToolsForServer(config: McpServerConfig): Promise<McpToolDescriptor[]> {
    const conn = this.getOrCreateConnection(config);
    const res = (await conn.request('tools/list', {}, 20_000)) as {
      tools?: Array<{
        name?: string;
        description?: string;
        inputSchema?: Record<string, unknown>;
      }>;
    };
    const rawTools = Array.isArray(res?.tools) ? res.tools : [];
    const seen = new Set<string>();
    const out: McpToolDescriptor[] = [];

    for (const t of rawTools) {
      if (!t || typeof t.name !== 'string' || !t.name.trim()) continue;
      let namespacedName = buildMcpToolName(config.name || config.id, t.name);
      let suffix = 2;
      while (seen.has(namespacedName)) {
        namespacedName = `${buildMcpToolName(config.name || config.id, t.name).slice(0, 60)}_${suffix++}`;
      }
      seen.add(namespacedName);

      const schemaObj =
        t.inputSchema && typeof t.inputSchema === 'object'
          ? (t.inputSchema as McpToolDescriptor['inputSchema'])
          : { type: 'object', properties: {}, required: [] };

      out.push({
        serverId: config.id,
        serverName: config.name,
        originalName: t.name,
        namespacedName,
        description: String(t.description || `MCP tool ${t.name} from ${config.name}`).slice(0, 260),
        inputSchema: {
          type: schemaObj.type || 'object',
          properties: schemaObj.properties || {},
          required: Array.isArray(schemaObj.required) ? schemaObj.required : [],
        },
        autoApprove: Boolean(config.autoApprove),
      });
    }
    return out;
  }

  async callTool(
    config: McpServerConfig,
    originalToolName: string,
    args: Record<string, unknown>
  ): Promise<{ ok: boolean; output: string; error?: string }> {
    try {
      const conn = this.getOrCreateConnection(config);
      const raw = await conn.request(
        'tools/call',
        { name: originalToolName, arguments: args || {} },
        30_000
      );
      const formatted = formatMcpCallResult(raw);
      const isErr = Boolean((raw as { isError?: boolean } | null)?.isError);
      return { ok: !isErr, output: formatted, ...(isErr ? { error: formatted } : {}) };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'MCP tool call failed';
      return { ok: false, output: `MCP error (${config.name}/${originalToolName}): ${msg}`, error: msg };
    }
  }

  disconnect(serverId: string): void {
    const conn = this.connections.get(serverId);
    if (conn) {
      conn.close();
      this.connections.delete(serverId);
    }
  }

  disconnectAll(): void {
    for (const conn of this.connections.values()) {
      conn.close();
    }
    this.connections.clear();
  }
}
