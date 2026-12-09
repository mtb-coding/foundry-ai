import { spawn } from 'child_process';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { createServer as createViteServer } from 'vite';
import {
  buildSafeSubprocessEnv,
  generateFoundryToken,
  injectFoundryToken,
  isAllowedApiHost,
  isAllowedApiOrigin,
  isLoopbackBindHost,
  isNullOriginStaticAssetPath,
  normalizeSafeOllamaBase,
  normalizeSafeOpenAiBase,
  tokensMatch,
} from './localSecurity';
import {
  deleteWorkspaceFile,
  isSensitiveSystemDirectory,
  isSensitiveWorkspaceFile,
  resolveSafeWritePath,
} from './workspacePaths';
import {
  ensureNodeSystemCaCertificates,
  fetchPublicUrlAsMarkdown,
  fetchPublicWebImage,
  searchWebFree,
  searchWebImagesFree,
} from './webTools';

ensureNodeSystemCaCertificates();
import { compileLatexLocal } from './latexCompiler';
import { extractPdfFromBase64 } from './documentExtractor';
import {
  computeNextRoutineRunAt,
  FoundrySqliteStore,
  type StoredRoutineLike,
} from './sqliteStore';
import {
  McpClientManager,
  validateMcpServerConfig,
  type McpServerConfig,
} from './mcpBridge';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export function clampCommandTimeoutMs(timeoutSec?: number): number {
  const num = Number(timeoutSec);
  if (!Number.isFinite(num) || num <= 0) return 30_000;
  return Math.max(1_000, Math.min(120_000, Math.round(num * 1000)));
}

function killProcessTree(pid: number | undefined): void {
  if (!pid || pid <= 0) return;
  if (process.platform === 'win32') {
    try {
      const killer = spawn('taskkill', ['/pid', String(pid), '/t', '/f'], {
        stdio: 'ignore',
        windowsHide: true,
      });
      killer.unref?.();
    } catch {
      try {
        process.kill(pid, 'SIGTERM');
      } catch {
        // already exited
      }
    }
    return;
  }

  try {
    // Kill entire process group started with detached: true
    process.kill(-pid, 'SIGTERM');
  } catch {
    try {
      process.kill(pid, 'SIGTERM');
    } catch {
      // already exited
    }
  }
  const hardKillTimer = setTimeout(() => {
    try {
      process.kill(-pid, 'SIGKILL');
    } catch {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        // already exited
      }
    }
  }, 500);
  hardKillTimer.unref?.();
}

async function runWorkspaceCommand(
  command: string,
  cwd: string,
  options: {
    timeoutMs?: number;
    maxBytes?: number;
    onChunk?: (stream: 'stdout' | 'stderr', chunk: string) => void;
    signal?: AbortSignal;
  } = {}
): Promise<{ exitCode: number; stdout: string; stderr: string; timedOut?: boolean }> {
  const timeoutMs = options.timeoutMs ?? 30_000;
  const maxBytes = options.maxBytes ?? 1024 * 1024;
  const effectiveCommand =
    process.platform === 'win32' && /^python3(?:\s|$)/i.test(command.trim())
      ? command.trim().replace(/^python3(?=\s|$)/i, 'python')
      : command;
  return new Promise((resolve) => {
    const child = spawn(effectiveCommand, {
      cwd,
      env: buildSafeSubprocessEnv(),
      shell: true,
      detached: process.platform !== 'win32',
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    let settled = false;
    let timedOut = false;

    const finish = (result: { exitCode: number; stdout: string; stderr: string; timedOut?: boolean }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);
      resolve(result);
    };

    const onAbort = () => {
      killProcessTree(child.pid);
      finish({
        exitCode: 130,
        stdout,
        stderr: stderr ? `${stderr}\nCommand aborted.` : 'Command aborted.',
      });
    };

    if (options.signal?.aborted) {
      onAbort();
      return;
    }
    options.signal?.addEventListener('abort', onAbort, { once: true });

    const timer = setTimeout(() => {
      timedOut = true;
      killProcessTree(child.pid);
      const timeoutNote = `Command timed out after ${Math.round(timeoutMs / 1000)}s.`;
      options.onChunk?.('stderr', `\n${timeoutNote}`);
      finish({
        exitCode: 124,
        stdout,
        stderr: stderr ? `${stderr}\n${timeoutNote}` : timeoutNote,
        timedOut: true,
      });
    }, timeoutMs);

    child.stdout?.on('data', (chunk: Buffer | string) => {
      const text = chunk.toString();
      if (stdout.length < maxBytes) {
        const piece = text.slice(0, maxBytes - stdout.length);
        stdout += piece;
        if (piece) options.onChunk?.('stdout', piece);
      }
    });

    child.stderr?.on('data', (chunk: Buffer | string) => {
      const text = chunk.toString();
      if (stderr.length < maxBytes) {
        const piece = text.slice(0, maxBytes - stderr.length);
        stderr += piece;
        if (piece) options.onChunk?.('stderr', piece);
      }
    });

    child.on('error', (err) => {
      finish({ exitCode: 1, stdout, stderr: err.message || 'Command failed' });
    });

    child.on('close', (code) => {
      finish({ exitCode: typeof code === 'number' ? code : 1, stdout, stderr, timedOut });
    });
  });
}

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '127.0.0.1';
const FOUNDRY_TOKEN = generateFoundryToken();
const DEFAULT_OLLAMA_URL = 'http://127.0.0.1:11434';

const IGNORED_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  '.next',
  '__pycache__',
  '.venv',
  'venv',
  '.playwright-cli',
]);

const BINARY_EXTS = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.pdf', '.zip', '.tar', '.gz',
  '.exe', '.dll', '.so', '.dylib', '.bin', '.woff', '.woff2', '.ttf', '.mp3', '.mp4',
]);

function normalizeOllamaBase(rawUrl: string | undefined): string | null {
  return normalizeSafeOllamaBase(rawUrl, DEFAULT_OLLAMA_URL);
}

function scanDirectoryFiles(rootDir: string, maxFiles = 400): Record<string, string> {
  const out: Record<string, string> = {};
  const resolvedRoot = fs.realpathSync(path.resolve(rootDir));

  const walk = (dir: string) => {
    if (Object.keys(out).length >= maxFiles) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      if (Object.keys(out).length >= maxFiles) break;
      if (IGNORED_DIRS.has(entry.name)) continue;
      if (entry.isSymbolicLink()) continue;

      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase();
        if (BINARY_EXTS.has(ext)) continue;
        try {
          const stat = fs.statSync(full);
          if (stat.size > 512 * 1024) continue;
          const rel = path.relative(resolvedRoot, full).replace(/\\/g, '/');
          if (isSensitiveWorkspaceFile(rel)) continue;
          out[rel] = fs.readFileSync(full, 'utf-8');
        } catch {
          // skip unreadable files
        }
      }
    }
  };

  walk(resolvedRoot);
  return out;
}

function requireFoundryToken(req: Request, res: Response, next: NextFunction): void {
  if (!tokensMatch(req.header('x-foundry-token'), FOUNDRY_TOKEN)) {
    res.status(401).json({ error: 'Unauthorized' });
    return;
  }
  next();
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '50mb' }));

  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    if (!req.path.startsWith('/api')) {
      // Allow opaque-origin (sandbox="allow-scripts") preview iframe to load static JS/CSS/font assets,
      // while never setting CORS headers on HTML documents, SPA fallback routes, or /api/*.
      if (req.headers.origin === 'null' && isNullOriginStaticAssetPath(req.path)) {
        res.setHeader('Access-Control-Allow-Origin', '*');
      }
      next();
      return;
    }
    const listenPort = req.socket.localPort || PORT;
    if (!isAllowedApiHost(req.headers.host, listenPort)) {
      res.status(403).json({ error: 'Forbidden host' });
      return;
    }
    if (!isAllowedApiOrigin(req.headers.origin, listenPort)) {
      res.status(403).json({ error: 'Forbidden origin' });
      return;
    }
    if (!tokensMatch(req.header('x-foundry-token'), FOUNDRY_TOKEN)) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }
    next();
  });

  app.get('/api/ollama/health', async (req, res) => {
    const base = normalizeOllamaBase(req.header('x-ollama-url') || (req.query.url as string | undefined));
    if (!base) {
      res.status(400).json({ ok: false, error: 'Invalid Ollama URL. Must use http:// or https://' });
      return;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3500);
    try {
      const [versionRes, tagsRes] = await Promise.all([
        fetch(`${base}/api/version`, { signal: controller.signal, redirect: 'error' }).catch(() => null),
        fetch(`${base}/api/tags`, { signal: controller.signal, redirect: 'error' }),
      ]);
      clearTimeout(timer);

      if (!tagsRes.ok) {
        res.json({ ok: false, endpoint: base, error: `Ollama responded with HTTP ${tagsRes.status}` });
        return;
      }

      const tagsData = (await tagsRes.json()) as { models?: unknown[] };
      const versionData = versionRes && versionRes.ok ? ((await versionRes.json()) as { version?: string }) : null;

      res.json({
        ok: true,
        endpoint: base,
        version: versionData?.version || null,
        models: tagsData.models || [],
      });
    } catch (err) {
      clearTimeout(timer);
      res.json({
        ok: false,
        endpoint: base,
        error: err instanceof Error ? err.message : 'Unable to reach Ollama daemon',
      });
    }
  });

  app.get('/api/ollama/ps', async (req, res) => {
    const base = normalizeOllamaBase(req.header('x-ollama-url'));
    if (!base) {
      res.status(400).json({ models: [] });
      return;
    }
    try {
      const upstream = await fetch(`${base}/api/ps`, { redirect: 'error' });
      const text = await upstream.text();
      res.status(upstream.status).type('application/json').send(text);
    } catch {
      res.json({ models: [] });
    }
  });

  app.post('/api/ollama/unload', requireFoundryToken, async (req, res) => {
    const base = normalizeOllamaBase(req.header('x-ollama-url'));
    if (!base) {
      res.status(400).json({ error: 'Invalid Ollama URL' });
      return;
    }
    try {
      const upstream = await fetch(`${base}/api/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: req.body?.model, keep_alive: 0 }),
        redirect: 'error',
      });
      const text = await upstream.text();
      res.status(upstream.status).type('application/json').send(text);
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : 'Unload failed' });
    }
  });

  app.post('/api/ollama/delete', requireFoundryToken, async (req, res) => {
    const base = normalizeOllamaBase(req.header('x-ollama-url'));
    if (!base) {
      res.status(400).json({ error: 'Invalid Ollama URL' });
      return;
    }
    try {
      const upstream = await fetch(`${base}/api/delete`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: req.body?.name }),
        redirect: 'error',
      });
      const text = await upstream.text();
      res.status(upstream.status).send(text || '{}');
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : 'Delete failed' });
    }
  });

  app.post('/api/ollama/show', async (req, res) => {
    const base = normalizeOllamaBase(req.header('x-ollama-url'));
    if (!base) {
      res.status(400).json({ error: 'Invalid Ollama URL' });
      return;
    }
    try {
      const upstream = await fetch(`${base}/api/show`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(req.body),
        redirect: 'error',
      });
      const data = await upstream.text();
      res.status(upstream.status).type('application/json').send(data);
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : 'Upstream Ollama error' });
    }
  });

  app.post('/api/ollama/embed', async (req, res) => {
    const base = normalizeOllamaBase(req.header('x-ollama-url'));
    if (!base) {
      res.status(400).json({ error: 'Invalid Ollama URL' });
      return;
    }
    try {
      const upstream = await fetch(`${base}/api/embed`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(req.body),
        redirect: 'error',
      });
      const data = await upstream.text();
      res.status(upstream.status).type('application/json').send(data);
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : 'Embedding request failed' });
    }
  });

  app.post('/api/ollama/embeddings', async (req, res) => {
    const base = normalizeOllamaBase(req.header('x-ollama-url'));
    if (!base) {
      res.status(400).json({ error: 'Invalid Ollama URL' });
      return;
    }
    try {
      const upstream = await fetch(`${base}/api/embeddings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(req.body),
        redirect: 'error',
      });
      const data = await upstream.text();
      res.status(upstream.status).type('application/json').send(data);
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : 'Embedding request failed' });
    }
  });

  app.post('/api/ollama/chat', async (req, res) => {
    const base = normalizeOllamaBase(req.header('x-ollama-url'));
    if (!base) {
      res.status(400).json({ error: 'Invalid Ollama URL' });
      return;
    }

    const controller = new AbortController();
    req.on('close', () => controller.abort());

    try {
      const upstream = await fetch(`${base}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(req.body),
        signal: controller.signal,
        redirect: 'error',
      });

      if (!upstream.ok || !upstream.body) {
        const text = await upstream.text().catch(() => 'Ollama error');
        res.status(upstream.status || 502).json({ error: text });
        return;
      }

      res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('Connection', 'keep-alive');

      const reader = upstream.body.getReader();
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        res.write(Buffer.from(value));
      }
      res.end();
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') {
        res.end();
        return;
      }
      if (!res.headersSent) {
        res.status(502).json({ error: err instanceof Error ? err.message : 'Failed to connect to Ollama' });
      } else {
        const msg = err instanceof Error ? err.message : 'Upstream connection dropped';
        try {
          res.write(`\n${JSON.stringify({ error: `Ollama stream interrupted: ${msg}` })}\n`);
        } catch {
          // client socket already closed
        }
        res.end();
      }
    }
  });

  app.post('/api/ollama/pull', requireFoundryToken, async (req, res) => {
    const base = normalizeOllamaBase(req.header('x-ollama-url'));
    if (!base) {
      res.status(400).json({ error: 'Invalid Ollama URL' });
      return;
    }

    const controller = new AbortController();
    req.on('close', () => controller.abort());

    try {
      const upstream = await fetch(`${base}/api/pull`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(req.body),
        signal: controller.signal,
        redirect: 'error',
      });

      if (!upstream.ok || !upstream.body) {
        const text = await upstream.text().catch(() => 'Ollama pull failed');
        res.status(upstream.status || 502).json({ error: text });
        return;
      }

      res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, no-transform');

      const reader = upstream.body.getReader();
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        res.write(Buffer.from(value));
      }
      res.end();
    } catch (err) {
      if (!res.headersSent) {
        res.status(502).json({ error: err instanceof Error ? err.message : 'Pull failed' });
      } else {
        res.end();
      }
    }
  });

  // Workspace Local Disk Sync & Command Runner
  app.post('/api/workspace/bind', requireFoundryToken, (req, res) => {
    const rawDir = String(req.body?.directory || '').trim();
    if (!rawDir) {
      res.status(400).json({ ok: false, error: 'Directory path is required.' });
      return;
    }
    const resolved = path.resolve(rawDir);
    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
      res.status(404).json({ ok: false, error: `Directory not found: ${resolved}` });
      return;
    }
    const realDir = fs.realpathSync(resolved);
    if (isSensitiveSystemDirectory(realDir)) {
      res.status(403).json({
        ok: false,
        error: 'Binding sensitive system or credential directories is blocked.',
      });
      return;
    }
    const files = scanDirectoryFiles(realDir);
    res.json({ ok: true, directory: realDir, files });
  });

  app.post('/api/workspace/write', requireFoundryToken, (req, res) => {
    const directory = String(req.body?.directory || '').trim();
    const relPath = String(req.body?.path || '').trim();
    const content = String(req.body?.content ?? '');
    const safe = resolveSafeWritePath(directory, relPath);
    if (!safe.ok) {
      res.status(safe.status).json({ ok: false, error: safe.error });
      return;
    }
    try {
      fs.mkdirSync(path.dirname(safe.target), { recursive: true });
      fs.writeFileSync(safe.target, content, 'utf-8');
      res.json({ ok: true, path: relPath });
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : 'Write failed' });
    }
  });

  app.post('/api/workspace/delete', requireFoundryToken, (req, res) => {
    const directory = String(req.body?.directory || '').trim();
    const relPath = String(req.body?.path || '').trim();
    const result = deleteWorkspaceFile(directory, relPath);
    res.status(result.status).json(result.body);
  });

  const prepareExecDirectory = (
    directory: string,
    files: Record<string, string>
  ): { ok: true; cwd: string; tempDir: string } | { ok: false; status: number; error: string } => {
    let cwd = directory ? path.resolve(directory) : '';
    let tempDir = '';
    if (cwd && fs.existsSync(cwd)) {
      const realCwd = fs.realpathSync(cwd);
      if (isSensitiveSystemDirectory(realCwd)) {
        return {
          ok: false,
          status: 403,
          error: 'Running commands inside sensitive system or credential directories is blocked.',
        };
      }
      cwd = realCwd;
    } else {
      tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'foundry-exec-'));
      for (const [rel, content] of Object.entries(files)) {
        const safe = resolveSafeWritePath(tempDir, rel);
        if (safe.ok) {
          fs.mkdirSync(path.dirname(safe.target), { recursive: true });
          fs.writeFileSync(safe.target, String(content), 'utf-8');
        }
      }
      cwd = tempDir;
    }
    return { ok: true, cwd, tempDir };
  };

  app.post('/api/workspace/exec', requireFoundryToken, async (req, res) => {
    const command = String(req.body?.command || '').trim();
    const directory = req.body?.directory ? String(req.body.directory).trim() : '';
    const files = (req.body?.files || {}) as Record<string, string>;
    const timeoutMs = clampCommandTimeoutMs(req.body?.timeoutSec);

    if (!command) {
      res.status(400).json({ exitCode: 1, stdout: '', stderr: 'Empty command' });
      return;
    }

    const prep = prepareExecDirectory(directory, files);
    if (!prep.ok) {
      res.status(prep.status).json({ exitCode: 1, stdout: '', stderr: prep.error });
      return;
    }

    const controller = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) controller.abort();
    });

    try {
      const result = await runWorkspaceCommand(command, prep.cwd, {
        timeoutMs,
        signal: controller.signal,
      });
      res.json(result);
    } catch (err: unknown) {
      const execErr = err as { code?: number; stdout?: string; stderr?: string; message?: string };
      res.json({
        exitCode: typeof execErr.code === 'number' ? execErr.code : 1,
        stdout: execErr.stdout || '',
        stderr: execErr.stderr || execErr.message || 'Command failed',
      });
    } finally {
      if (prep.tempDir) {
        try {
          fs.rmSync(prep.tempDir, { recursive: true, force: true });
        } catch {
          // ignore cleanup failure
        }
      }
    }
  });

  // Streaming NDJSON shell command execution so long tests/builds display live output
  app.post('/api/workspace/exec/stream', requireFoundryToken, async (req, res) => {
    const command = String(req.body?.command || '').trim();
    const directory = req.body?.directory ? String(req.body.directory).trim() : '';
    const files = (req.body?.files || {}) as Record<string, string>;
    const timeoutMs = clampCommandTimeoutMs(req.body?.timeoutSec);

    if (!command) {
      res.status(400).json({ exitCode: 1, stdout: '', stderr: 'Empty command' });
      return;
    }

    const prep = prepareExecDirectory(directory, files);
    if (!prep.ok) {
      res.status(prep.status).json({ exitCode: 1, stdout: '', stderr: prep.error });
      return;
    }

    res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');

    const controller = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) controller.abort();
    });

    const writeEvent = (payload: Record<string, unknown>) => {
      if (!res.writableEnded) {
        try {
          res.write(`${JSON.stringify(payload)}\n`);
        } catch {
          // client disconnected
        }
      }
    };

    try {
      const result = await runWorkspaceCommand(command, prep.cwd, {
        timeoutMs,
        signal: controller.signal,
        onChunk: (stream, chunk) => writeEvent({ type: stream, chunk }),
      });
      writeEvent({ type: 'exit', ...result });
      res.end();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Command failed';
      writeEvent({ type: 'exit', exitCode: 1, stdout: '', stderr: msg });
      res.end();
    } finally {
      if (prep.tempDir) {
        try {
          fs.rmSync(prep.tempDir, { recursive: true, force: true });
        } catch {
          // ignore cleanup failure
        }
      }
    }
  });

  // Model Context Protocol (MCP) Client Bridge (stdio + HTTP/SSE servers)
  const mcpManager = new McpClientManager();
  process.on('exit', () => {
    mcpManager.disconnectAll();
  });

  app.post('/api/mcp/test', requireFoundryToken, async (req, res) => {
    const server = req.body?.server as McpServerConfig | undefined;
    const validation = validateMcpServerConfig(server || {});
    if (!validation.ok || !server) {
      res.status(400).json({ ok: false, error: validation.error || 'Invalid MCP server config.' });
      return;
    }
    try {
      const tools = await mcpManager.listToolsForServer(server);
      res.json({ ok: true, tools });
    } catch (err) {
      res.status(502).json({
        ok: false,
        tools: [],
        error: err instanceof Error ? err.message : 'Unable to connect to MCP server',
      });
    }
  });

  app.post('/api/mcp/tools', requireFoundryToken, async (req, res) => {
    const servers = Array.isArray(req.body?.servers)
      ? (req.body.servers as McpServerConfig[])
      : [];
    const results: Array<{
      serverId: string;
      serverName: string;
      ok: boolean;
      tools: unknown[];
      error?: string;
    }> = [];
    const allTools: unknown[] = [];

    for (const srv of servers.slice(0, 12)) {
      if (!srv || !srv.enabled) continue;
      const validation = validateMcpServerConfig(srv);
      if (!validation.ok) {
        results.push({
          serverId: String(srv.id || ''),
          serverName: String(srv.name || 'MCP'),
          ok: false,
          tools: [],
          error: validation.error,
        });
        continue;
      }
      try {
        const tools = await mcpManager.listToolsForServer(srv);
        results.push({
          serverId: srv.id,
          serverName: srv.name,
          ok: true,
          tools,
        });
        allTools.push(...tools);
      } catch (err) {
        results.push({
          serverId: srv.id,
          serverName: srv.name,
          ok: false,
          tools: [],
          error: err instanceof Error ? err.message : 'Connection failed',
        });
      }
    }

    res.json({ ok: true, tools: allTools, results });
  });

  app.post('/api/mcp/call', requireFoundryToken, async (req, res) => {
    const server = req.body?.server as McpServerConfig | undefined;
    const toolName = String(req.body?.toolName || '').trim();
    const args =
      req.body?.arguments && typeof req.body.arguments === 'object'
        ? (req.body.arguments as Record<string, unknown>)
        : {};
    const validation = validateMcpServerConfig(server || {});
    if (!validation.ok || !server) {
      res.status(400).json({ ok: false, error: validation.error || 'Invalid MCP server config.' });
      return;
    }
    if (!toolName) {
      res.status(400).json({ ok: false, error: 'toolName is required.' });
      return;
    }
    const result = await mcpManager.callTool(server, toolName, args);
    res.status(result.ok ? 200 : 502).json(result);
  });

  app.post('/api/mcp/disconnect', requireFoundryToken, (req, res) => {
    const serverId = String(req.body?.serverId || '').trim();
    if (serverId) {
      mcpManager.disconnect(serverId);
    } else {
      mcpManager.disconnectAll();
    }
    res.json({ ok: true });
  });

  // Free Web Search & SSRF-Safe URL-to-Markdown Fetch
  app.post('/api/web/fetch', requireFoundryToken, async (req, res) => {
    const rawUrl = String(req.body?.url || '').trim();
    const maxChars = req.body?.maxChars !== undefined ? Number(req.body.maxChars) : undefined;
    const result = await fetchPublicUrlAsMarkdown(rawUrl, { maxChars });
    res.status(result.ok ? 200 : 400).json(result);
  });

  app.post('/api/web/search', requireFoundryToken, async (req, res) => {
    const query = String(req.body?.query || '').trim();
    const maxResults = req.body?.maxResults !== undefined ? Number(req.body.maxResults) : 6;
    const rawTopic = typeof req.body?.topic === 'string' ? req.body.topic.trim().toLowerCase() : '';
    const rawRecency = typeof req.body?.recency === 'string' ? req.body.recency.trim().toLowerCase() : '';
    const topic = rawTopic === 'news' || rawTopic === 'general' ? rawTopic : undefined;
    const recency =
      rawRecency === 'day' || rawRecency === 'week' || rawRecency === 'month' || rawRecency === 'year'
        ? rawRecency
        : undefined;
    const result = await searchWebFree(query, maxResults, fetch, { topic, recency });
    res.status(result.ok ? 200 : 502).json(result);
  });

  app.post('/api/web/images', requireFoundryToken, async (req, res) => {
    const query = String(req.body?.query || '').trim();
    const maxResults = req.body?.maxResults !== undefined ? Number(req.body.maxResults) : 6;
    const result = await searchWebImagesFree(query, maxResults, fetch);
    res.status(result.ok ? 200 : 502).json(result);
  });

  app.post('/api/web/image', requireFoundryToken, async (req, res) => {
    const rawUrl = String(req.body?.url || '').trim();
    if (!rawUrl) {
      res.status(400).json({ ok: false, error: 'Image URL is required.' });
      return;
    }
    const result = await fetchPublicWebImage(rawUrl);
    if (!result.ok) {
      res.status(result.status).json({ ok: false, error: result.error });
      return;
    }
    res.setHeader('Content-Type', result.contentType);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, max-age=300');
    res.status(200).send(result.buffer);
  });

  // Sandboxed Local LaTeX -> PDF compilation (tectonic / xelatex / pdflatex / lualatex)
  app.post('/api/latex/compile', requireFoundryToken, async (req, res) => {
    const source = typeof req.body?.source === 'string' ? req.body.source : '';
    if (!source.trim()) {
      res.status(400).json({ ok: false, available: false, error: 'LaTeX source is required.' });
      return;
    }
    const result = await compileLatexLocal(source);
    res.status(200).json(result);
  });

  // Local PDF text extraction for chat document attachments
  app.post('/api/documents/extract', requireFoundryToken, async (req, res) => {
    const base64 = typeof req.body?.base64 === 'string' ? req.body.base64 : '';
    if (!base64.trim()) {
      res.status(400).json({ ok: false, error: 'Missing document base64 payload.' });
      return;
    }
    const result = await extractPdfFromBase64(base64);
    res.status(result.ok ? 200 : 400).json(result);
  });

  // OpenAI-Compatible Provider Proxy (LM Studio, llama.cpp, vLLM, MLX, OpenRouter, custom)
  app.get('/api/openai/models', requireFoundryToken, async (req, res) => {
    const base = normalizeSafeOpenAiBase(
      req.header('x-openai-url') || (req.query.url as string | undefined)
    );
    if (!base) {
      res.status(400).json({ ok: false, error: 'Invalid OpenAI-compatible URL.' });
      return;
    }
    const apiKey = (req.header('x-provider-key') || '').trim();
    const headers: Record<string, string> = {};
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      const upstream = await fetch(`${base}/models`, {
        headers,
        signal: controller.signal,
        redirect: 'error',
      });
      clearTimeout(timer);
      const text = await upstream.text();
      if (!upstream.ok) {
        res.status(upstream.status).json({
          ok: false,
          error: text || `Upstream returned HTTP ${upstream.status}`,
        });
        return;
      }
      res.status(200).type('application/json').send(text);
    } catch (err) {
      clearTimeout(timer);
      res.status(502).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Unable to reach OpenAI-compatible endpoint',
      });
    }
  });

  app.post('/api/openai/chat', requireFoundryToken, async (req, res) => {
    const base = normalizeSafeOpenAiBase(req.header('x-openai-url'));
    if (!base) {
      res.status(400).json({ error: 'Invalid OpenAI-compatible URL.' });
      return;
    }
    const apiKey = (req.header('x-provider-key') || '').trim();
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

    const controller = new AbortController();
    req.on('close', () => controller.abort());

    try {
      const upstream = await fetch(`${base}/chat/completions`, {
        method: 'POST',
        headers,
        body: JSON.stringify(req.body),
        signal: controller.signal,
        redirect: 'error',
      });

      if (!upstream.ok) {
        const text = await upstream.text().catch(() => 'OpenAI-compatible error');
        res.status(upstream.status || 502).json({ error: text });
        return;
      }

      if (!req.body?.stream) {
        const text = await upstream.text();
        res.status(200).type('application/json').send(text);
        return;
      }

      if (!upstream.body) {
        res.status(502).json({ error: 'Empty streaming response from provider' });
        return;
      }

      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('Connection', 'keep-alive');

      const reader = upstream.body.getReader();
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        res.write(Buffer.from(value));
      }
      res.end();
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') {
        res.end();
        return;
      }
      if (!res.headersSent) {
        res.status(502).json({
          error: err instanceof Error ? err.message : 'Failed to connect to OpenAI-compatible server',
        });
      } else {
        try {
          res.write(`data: ${JSON.stringify({ error: err instanceof Error ? err.message : 'Stream interrupted' })}\n\n`);
        } catch {
          // socket closed
        }
        res.end();
      }
    }
  });

  // SQLite Persistence, FTS5 Full-Text History Search & Background Routine Execution
  const sqliteStore = new FoundrySqliteStore(process.env.FOUNDRY_DB_PATH);
  let lastClientHeartbeatAt = 0;

  app.get('/api/storage/state', requireFoundryToken, (_req, res) => {
    lastClientHeartbeatAt = Date.now();
    try {
      res.json({ ok: true, ...sqliteStore.getFullState() });
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : 'Storage read failed' });
    }
  });

  app.post('/api/storage/sessions', requireFoundryToken, (req, res) => {
    lastClientHeartbeatAt = Date.now();
    const sessions = Array.isArray(req.body?.sessions) ? req.body.sessions : null;
    if (!sessions) {
      res.status(400).json({ ok: false, error: 'sessions array is required.' });
      return;
    }
    try {
      sqliteStore.saveSessions(sessions);
      res.json({ ok: true, count: sessions.length });
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : 'Failed to save sessions' });
    }
  });

  app.post('/api/storage/routines', requireFoundryToken, (req, res) => {
    lastClientHeartbeatAt = Date.now();
    const routines = Array.isArray(req.body?.routines) ? req.body.routines : null;
    if (!routines) {
      res.status(400).json({ ok: false, error: 'routines array is required.' });
      return;
    }
    try {
      sqliteStore.saveRoutines(routines);
      res.json({ ok: true, count: routines.length });
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : 'Failed to save routines' });
    }
  });

  app.get('/api/storage/routines', requireFoundryToken, (_req, res) => {
    lastClientHeartbeatAt = Date.now();
    try {
      res.json({
        ok: true,
        routines: sqliteStore.getRoutines(),
        routineRuns: sqliteStore.getRoutineRuns(100),
      });
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : 'Failed to read routines' });
    }
  });

  app.post('/api/storage/kv/:key', requireFoundryToken, (req, res) => {
    lastClientHeartbeatAt = Date.now();
    const key = String(req.params.key || '').trim();
    if (!key) {
      res.status(400).json({ ok: false, error: 'Key is required.' });
      return;
    }
    try {
      sqliteStore.saveKv(key, req.body?.value ?? null);
      res.json({ ok: true, key });
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : 'Failed to save key' });
    }
  });

  app.post('/api/storage/migrate', requireFoundryToken, (req, res) => {
    lastClientHeartbeatAt = Date.now();
    try {
      const sessions = Array.isArray(req.body?.sessions) ? req.body.sessions : null;
      const routines = Array.isArray(req.body?.routines) ? req.body.routines : null;
      const kv = req.body?.kv && typeof req.body.kv === 'object' ? (req.body.kv as Record<string, unknown>) : null;
      if (sessions && sqliteStore.getSessions().length === 0) {
        sqliteStore.saveSessions(sessions);
      }
      if (routines && sqliteStore.getRoutines().length === 0) {
        sqliteStore.saveRoutines(routines);
      }
      if (kv) {
        for (const [k, v] of Object.entries(kv)) {
          if (sqliteStore.getKv(k) === null) {
            sqliteStore.saveKv(k, v);
          }
        }
      }
      res.json({ ok: true, ...sqliteStore.getFullState() });
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : 'Migration failed' });
    }
  });

  app.get('/api/storage/search', requireFoundryToken, (req, res) => {
    lastClientHeartbeatAt = Date.now();
    const q = String(req.query.q || '').trim();
    const limit = Number(req.query.limit || 25);
    try {
      const hits = sqliteStore.searchHistory(q, limit);
      res.json({ ok: true, query: q, hits });
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : 'Search failed', hits: [] });
    }
  });

  // Server-side background routine execution (runs due routines when no active browser tab handles them)
  const inFlightBackgroundRoutines = new Set<string>();
  const runServerBackgroundRoutinesTick = async () => {
    const now = Date.now();
    // Give an open browser tab a 25s grace window so the tab can run routines with full workspace/tool context.
    const browserGraceMs = now - lastClientHeartbeatAt < 45_000 ? 25_000 : 0;
    const routines = sqliteStore.getRoutines();
    const savedSettings = (sqliteStore.getKv<Record<string, unknown>>('foundry_settings_v1') ||
      {}) as Record<string, unknown>;
    const activeModel = String(sqliteStore.getKv<string>('foundry-active-model') || '').trim();

    for (const routine of routines) {
      if (!routine.enabled || !routine.id || inFlightBackgroundRoutines.has(routine.id)) continue;
      const dueAt = Number(routine.nextRunAt || 0);
      if (!dueAt || now < dueAt + browserGraceMs) continue;

      const model = String(routine.model || activeModel || '').trim();
      if (!model) continue;

      inFlightBackgroundRoutines.add(routine.id);
      const startedAt = Date.now();
      const runId = `bg-run-${startedAt}-${Math.random().toString(36).slice(2, 6)}`;

      try {
        const provider = savedSettings.provider === 'openai' ? 'openai' : 'ollama';
        let output = '';

        if (provider === 'openai') {
          const base = normalizeSafeOpenAiBase(String(savedSettings.openaiEndpoint || ''));
          if (!base) throw new Error('Invalid OpenAI-compatible endpoint configured.');
          const apiKey = String(savedSettings.openaiApiKey || '').trim();
          const headers: Record<string, string> = { 'Content-Type': 'application/json' };
          if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
          const resp = await fetch(`${base}/chat/completions`, {
            method: 'POST',
            headers,
            body: JSON.stringify({
              model,
              stream: false,
              messages: [
                { role: 'system', content: 'You are a helpful scheduled routine assistant. Give a concise, structured response.' },
                { role: 'user', content: String(routine.prompt || '') },
              ],
            }),
            redirect: 'error',
          });
          if (!resp.ok) throw new Error(`Provider returned HTTP ${resp.status}`);
          const data = (await resp.json()) as { choices?: Array<{ message?: { content?: string } }> };
          output = String(data?.choices?.[0]?.message?.content || '').trim();
        } else {
          const base = normalizeOllamaBase(String(savedSettings.endpoint || DEFAULT_OLLAMA_URL));
          if (!base) throw new Error('Invalid Ollama endpoint configured.');
          const resp = await fetch(`${base}/api/chat`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              model,
              stream: false,
              messages: [
                { role: 'system', content: 'You are a helpful scheduled routine assistant. Give a concise, structured response.' },
                { role: 'user', content: String(routine.prompt || '') },
              ],
            }),
            redirect: 'error',
          });
          if (!resp.ok) throw new Error(`Ollama returned HTTP ${resp.status}`);
          const data = (await resp.json()) as { message?: { content?: string } };
          output = String(data?.message?.content || '').trim();
        }

        const completedAt = Date.now();
        const runEntry = {
          id: runId,
          routineId: routine.id,
          routineName: String(routine.name || 'Scheduled Routine'),
          model,
          prompt: String(routine.prompt || ''),
          trigger: 'scheduled',
          status: 'completed',
          startedAt,
          completedAt,
          output: output || '(Completed with empty output)',
        };
        const updatedRoutine: StoredRoutineLike = {
          ...routine,
          lastRunAt: completedAt,
          queuedAt: undefined,
          nextRunAt: computeNextRoutineRunAt(routine, completedAt + 1000),
        };
        sqliteStore.recordRoutineRun(routine.id, runEntry, updatedRoutine);
      } catch (err) {
        const completedAt = Date.now();
        const errMsg = err instanceof Error ? err.message : 'Background routine execution failed';
        const isSkip = routine.offlinePolicy === 'skip';
        const runEntry = {
          id: runId,
          routineId: routine.id,
          routineName: String(routine.name || 'Scheduled Routine'),
          model,
          prompt: String(routine.prompt || ''),
          trigger: 'scheduled',
          status: isSkip ? 'skipped' : 'error',
          startedAt,
          completedAt,
          output: '',
          reason: errMsg,
        };
        const updatedRoutine: StoredRoutineLike = {
          ...routine,
          queuedAt: isSkip ? undefined : routine.queuedAt || startedAt,
          nextRunAt: computeNextRoutineRunAt(routine, completedAt + 1000),
        };
        sqliteStore.recordRoutineRun(routine.id, runEntry, updatedRoutine);
      } finally {
        inFlightBackgroundRoutines.delete(routine.id);
      }
    }
  };

  const bgRoutineTimer = setInterval(() => {
    runServerBackgroundRoutinesTick().catch(() => {
      // Ignore transient scheduler errors
    });
  }, 30_000);
  bgRoutineTimer.unref?.();

  const sendIndexedHtml = (res: Response, filePath: string) => {
    const html = injectFoundryToken(fs.readFileSync(filePath, 'utf-8'), FOUNDRY_TOKEN);
    res.type('html').send(html);
  };

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
      plugins: [
        {
          name: 'inject-foundry-token',
          transformIndexHtml(html: string, ctx?: { path?: string; originalUrl?: string }) {
            const reqPath = (ctx?.path || ctx?.originalUrl || '/').split('?')[0].toLowerCase();
            if (reqPath.endsWith('/preview.html') || reqPath === 'preview.html') {
              return html;
            }
            return injectFoundryToken(html, FOUNDRY_TOKEN);
          },
        },
      ],
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    const indexPath = path.join(distPath, 'index.html');
    app.get(['/', '/index.html'], (_req, res) => {
      sendIndexedHtml(res, indexPath);
    });
    app.use(express.static(distPath, { index: false }));
    app.get('*', (_req, res) => {
      sendIndexedHtml(res, indexPath);
    });
  }

  if (!isLoopbackBindHost(HOST)) {
    console.warn(
      `Warning: HOST is set to ${HOST}, which is not a loopback address. Workspace and model-management APIs will be reachable on that interface.`
    );
  }

  app.listen(PORT, HOST, () => {
    console.log(`Foundry server listening on http://${HOST}:${PORT}`);
  });
}

startServer();
