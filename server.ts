import 'dotenv/config';
import { spawn } from 'child_process';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { createServer as createViteServer } from 'vite';
import {
  GoogleGenAI,
  ThinkingLevel,
  type Content,
  type FunctionDeclaration,
} from '@google/genai';
import {
  CLOUD_PROVIDERS,
  convertAnthropicResponseToOpenAi,
  convertAnthropicSseEventToOpenAiChunks,
  convertGeminiChunkToOpenAiSse,
  convertOpenAiRequestToAnthropic,
  convertOpenAiRequestToGemini,
  createAnthropicStreamBridgeState,
  createGeminiStreamBridgeState,
  getCloudProviderApiKey,
  isCloudProviderId,
  isValidCloudModelId,
  listCloudProviderStatuses,
  sanitizeCloudErrorMessage,
  type CloudProviderId,
} from './cloudProviders';
import {
  buildSafeSubprocessEnv,
  generateFoundryToken,
  injectFoundryToken,
  isAllowedApiHost,
  isAllowedApiOrigin,
  isLoopbackBindHost,
  isNullOriginStaticAssetPath,
  isVoiceApiKeyAllowedForTarget,
  normalizeSafeCloudBase,
  normalizeSafeOllamaBase,
  normalizeSafeOpenAiBase,
  normalizeSafeVoiceBase,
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
  validatePublicFetchUrl,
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
import {
  buildSandboxedSpawnSpec,
  detectSandboxCapabilities,
  normalizeSandboxMode,
  type SandboxConfig,
} from './commandSandbox';
import { TerminalManager } from './terminalManager';
import {
  buildRepoSymbolMap,
  findSymbolDefinition,
  findSymbolReferences,
  runWorkspaceDiagnostics,
} from './codeIntel';
import { inspectWebPage, isBrowserInspectorAvailable } from './browserInspector';
import {
  commitGitChanges,
  createSubAgentWorktree,
  discardGitFile,
  getGitDiff,
  getGitStatus,
  removeSubAgentWorktree,
  stageGitFiles,
  switchGitBranch,
  unstageGitFiles,
} from './gitManager';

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
    sandbox?: SandboxConfig;
    onChunk?: (stream: 'stdout' | 'stderr', chunk: string) => void;
    signal?: AbortSignal;
  } = {}
): Promise<{
  exitCode: number;
  stdout: string;
  stderr: string;
  timedOut?: boolean;
  sandboxBackend?: string;
}> {
  const timeoutMs = options.timeoutMs ?? 30_000;
  const maxBytes = options.maxBytes ?? 1024 * 1024;
  const effectiveCommand =
    process.platform === 'win32' && /^python3(?:\s|$)/i.test(command.trim())
      ? command.trim().replace(/^python3(?=\s|$)/i, 'python')
      : command;
  const spec = buildSandboxedSpawnSpec(effectiveCommand, cwd, options.sandbox);
  return new Promise((resolve) => {
    const child = spawn(spec.executable, spec.args, {
      cwd,
      env: spec.env,
      shell: false,
      detached: process.platform !== 'win32',
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    let settled = false;
    let timedOut = false;

    const finish = (result: {
      exitCode: number;
      stdout: string;
      stderr: string;
      timedOut?: boolean;
      sandboxBackend?: string;
    }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);
      resolve({ ...result, sandboxBackend: spec.backendUsed });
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

  const fetchWithBoundedTimeout = async (
    url: string,
    init: RequestInit,
    timeoutMs: number,
    externalSignal?: AbortSignal
  ): Promise<{ upstream: globalThis.Response; clear: () => void; abort: () => void }> => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const onExternalAbort = () => controller.abort();
    if (externalSignal) {
      if (externalSignal.aborted) {
        controller.abort();
      } else {
        externalSignal.addEventListener('abort', onExternalAbort, { once: true });
      }
    }
    const cleanup = () => {
      clearTimeout(timer);
      if (externalSignal) {
        externalSignal.removeEventListener('abort', onExternalAbort);
      }
    };
    try {
      const upstream = await fetch(url, {
        ...init,
        signal: controller.signal,
      });
      return { upstream, clear: cleanup, abort: () => controller.abort() };
    } catch (err) {
      cleanup();
      throw err;
    }
  };

  app.get('/api/ollama/ps', async (req, res) => {
    const base = normalizeOllamaBase(req.header('x-ollama-url'));
    if (!base) {
      res.status(400).json({ models: [] });
      return;
    }
    let clearTimer: (() => void) | null = null;
    try {
      const { upstream, clear } = await fetchWithBoundedTimeout(
        `${base}/api/ps`,
        { redirect: 'error' },
        10_000
      );
      clearTimer = clear;
      const text = await upstream.text();
      res.status(upstream.status).type('application/json').send(text);
    } catch {
      res.json({ models: [] });
    } finally {
      clearTimer?.();
    }
  });

  app.post('/api/ollama/unload', requireFoundryToken, async (req, res) => {
    const base = normalizeOllamaBase(req.header('x-ollama-url'));
    if (!base) {
      res.status(400).json({ error: 'Invalid Ollama URL' });
      return;
    }
    let clearTimer: (() => void) | null = null;
    try {
      const { upstream, clear } = await fetchWithBoundedTimeout(
        `${base}/api/generate`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ model: req.body?.model, keep_alive: 0 }),
          redirect: 'error',
        },
        20_000
      );
      clearTimer = clear;
      const text = await upstream.text();
      res.status(upstream.status).type('application/json').send(text);
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : 'Unload failed' });
    } finally {
      clearTimer?.();
    }
  });

  app.post('/api/ollama/delete', requireFoundryToken, async (req, res) => {
    const base = normalizeOllamaBase(req.header('x-ollama-url'));
    if (!base) {
      res.status(400).json({ error: 'Invalid Ollama URL' });
      return;
    }
    let clearTimer: (() => void) | null = null;
    try {
      const { upstream, clear } = await fetchWithBoundedTimeout(
        `${base}/api/delete`,
        {
          method: 'DELETE',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: req.body?.name }),
          redirect: 'error',
        },
        30_000
      );
      clearTimer = clear;
      const text = await upstream.text();
      res.status(upstream.status).send(text || '{}');
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : 'Delete failed' });
    } finally {
      clearTimer?.();
    }
  });

  app.post('/api/ollama/show', async (req, res) => {
    const base = normalizeOllamaBase(req.header('x-ollama-url'));
    if (!base) {
      res.status(400).json({ error: 'Invalid Ollama URL' });
      return;
    }
    let clearTimer: (() => void) | null = null;
    try {
      const { upstream, clear } = await fetchWithBoundedTimeout(
        `${base}/api/show`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(req.body),
          redirect: 'error',
        },
        15_000
      );
      clearTimer = clear;
      const data = await upstream.text();
      res.status(upstream.status).type('application/json').send(data);
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : 'Upstream Ollama error' });
    } finally {
      clearTimer?.();
    }
  });

  app.post('/api/ollama/embed', async (req, res) => {
    const base = normalizeOllamaBase(req.header('x-ollama-url'));
    if (!base) {
      res.status(400).json({ error: 'Invalid Ollama URL' });
      return;
    }
    let clearTimer: (() => void) | null = null;
    try {
      const { upstream, clear } = await fetchWithBoundedTimeout(
        `${base}/api/embed`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(req.body),
          redirect: 'error',
        },
        60_000
      );
      clearTimer = clear;
      const data = await upstream.text();
      res.status(upstream.status).type('application/json').send(data);
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : 'Embedding request failed' });
    } finally {
      clearTimer?.();
    }
  });

  app.post('/api/ollama/embeddings', async (req, res) => {
    const base = normalizeOllamaBase(req.header('x-ollama-url'));
    if (!base) {
      res.status(400).json({ error: 'Invalid Ollama URL' });
      return;
    }
    let clearTimer: (() => void) | null = null;
    try {
      const { upstream, clear } = await fetchWithBoundedTimeout(
        `${base}/api/embeddings`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(req.body),
          redirect: 'error',
        },
        60_000
      );
      clearTimer = clear;
      const data = await upstream.text();
      res.status(upstream.status).type('application/json').send(data);
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : 'Embedding request failed' });
    } finally {
      clearTimer?.();
    }
  });

  app.post('/api/ollama/chat', async (req, res) => {
    const base = normalizeOllamaBase(req.header('x-ollama-url'));
    if (!base) {
      res.status(400).json({ error: 'Invalid Ollama URL' });
      return;
    }

    const controller = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) controller.abort();
    });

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

  app.post('/api/ollama/systemone', requireFoundryToken, async (req, res) => {
    const base = normalizeOllamaBase(req.header('x-ollama-url'));
    if (!base) {
      res.status(400).json({ error: 'Invalid Ollama URL' });
      return;
    }

    const controller = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) controller.abort();
    });

    try {
      const upstream = await fetch(`${base}/v1/systemone`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(req.body),
        signal: controller.signal,
        redirect: 'error',
      });

      const text = await upstream.text().catch(() => '');
      if (!upstream.ok) {
        res.status(upstream.status || 502).json({
          error: text.trim() || `Ollama /v1/systemone returned HTTP ${upstream.status}`,
        });
        return;
      }

      try {
        res.json(JSON.parse(text));
      } catch {
        res.status(502).json({ error: 'Ollama /v1/systemone returned non-JSON output.' });
      }
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') {
        if (!res.headersSent) res.status(499).end();
        return;
      }
      if (!res.headersSent) {
        res.status(502).json({
          error: err instanceof Error ? err.message : 'Failed to connect to Ollama /v1/systemone',
        });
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
    res.on('close', () => {
      if (!res.writableEnded) controller.abort();
    });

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
    let realDir: string;
    try {
      if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
        res.status(404).json({ ok: false, error: `Directory not found: ${resolved}` });
        return;
      }
      realDir = fs.realpathSync(resolved);
    } catch {
      res.status(404).json({ ok: false, error: `Directory not accessible: ${resolved}` });
      return;
    }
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

  const resolveSafeProjectDirectory = (
    rawDirInput: unknown
  ): { ok: true; dir: string } | { ok: false; status: number; error: string } => {
    const rawDir = String(rawDirInput || '').trim();
    const candidate = !rawDir || rawDir === '.' ? process.cwd() : path.resolve(rawDir);
    let realDir: string;
    try {
      if (!fs.existsSync(candidate) || !fs.statSync(candidate).isDirectory()) {
        return { ok: false, status: 404, error: `Directory not found: ${candidate}` };
      }
      realDir = fs.realpathSync(candidate);
    } catch {
      return { ok: false, status: 404, error: `Directory not accessible: ${candidate}` };
    }
    if (isSensitiveSystemDirectory(realDir)) {
      return {
        ok: false,
        status: 403,
        error: 'Access to sensitive system or credential directories is blocked.',
      };
    }
    return { ok: true, dir: realDir };
  };

  const MAX_ATTACH_DISK_FILE_BYTES = 10 * 1024 * 1024;
  const DISK_MIME_BY_EXT: Record<string, string> = {
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.webp': 'image/webp',
    '.gif': 'image/gif',
    '.pdf': 'application/pdf',
    '.zip': 'application/zip',
    '.gz': 'application/gzip',
    '.tar': 'application/x-tar',
    '.csv': 'text/csv',
    '.tsv': 'text/tab-separated-values',
    '.json': 'application/json',
    '.md': 'text/markdown',
    '.txt': 'text/plain',
    '.html': 'text/html',
    '.css': 'text/css',
    '.js': 'text/javascript',
    '.ts': 'text/typescript',
    '.tsx': 'text/typescript',
    '.py': 'text/x-python',
    '.svg': 'image/svg+xml',
    '.xml': 'application/xml',
    '.yaml': 'application/yaml',
    '.yml': 'application/yaml',
    '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  };
  const RASTER_IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif']);

  app.post('/api/workspace/read-file', requireFoundryToken, (req, res) => {
    const rawDir = String(req.body?.directory || '').trim();
    const rawRelPath = String(req.body?.path || '').trim();
    if (!rawDir || !rawRelPath) {
      res.status(400).json({ ok: false, error: 'Both directory and path are required.' });
      return;
    }
    const resolved = resolveSafeProjectDirectory(rawDir);
    if (!resolved.ok) {
      res.status(resolved.status).json({ ok: false, error: resolved.error });
      return;
    }
    const normalizedRel = rawRelPath.replace(/\\/g, '/').replace(/^\/+/, '');
    const candidate = path.resolve(resolved.dir, normalizedRel);
    if (!candidate.startsWith(resolved.dir + path.sep)) {
      res.status(403).json({ ok: false, error: 'Path escapes the linked workspace directory.' });
      return;
    }
    try {
      if (!fs.existsSync(candidate)) {
        res.status(404).json({ ok: false, error: `File not found on disk: ${normalizedRel}` });
        return;
      }
      const realTarget = fs.realpathSync(candidate);
      if (!realTarget.startsWith(resolved.dir + path.sep)) {
        res.status(403).json({ ok: false, error: 'Symlink target escapes the linked workspace directory.' });
        return;
      }
      const stat = fs.statSync(realTarget);
      if (!stat.isFile()) {
        res.status(400).json({ ok: false, error: `Path is not a regular file: ${normalizedRel}` });
        return;
      }
      if (stat.size > MAX_ATTACH_DISK_FILE_BYTES) {
        res.status(413).json({
          ok: false,
          error: `File exceeds the 10 MB attachment limit (${(stat.size / (1024 * 1024)).toFixed(1)} MB).`,
        });
        return;
      }
      const buf = fs.readFileSync(realTarget);
      const ext = path.extname(realTarget).toLowerCase();
      const name = path.basename(realTarget);
      const mimeType = DISK_MIME_BY_EXT[ext] || (BINARY_EXTS.has(ext) ? 'application/octet-stream' : 'text/plain');
      const isRaster = RASTER_IMAGE_EXTS.has(ext);
      const hasNullByte = !isRaster && !BINARY_EXTS.has(ext) && buf.subarray(0, 8192).includes(0);
      if (isRaster) {
        const base64 = buf.toString('base64');
        res.json({
          ok: true,
          name,
          path: normalizedRel,
          mimeType,
          size: stat.size,
          kind: 'image',
          base64,
        });
        return;
      }
      if (BINARY_EXTS.has(ext) || hasNullByte) {
        res.json({
          ok: true,
          name,
          path: normalizedRel,
          mimeType: BINARY_EXTS.has(ext) ? mimeType : 'application/octet-stream',
          size: stat.size,
          kind: 'file',
          base64: buf.toString('base64'),
        });
        return;
      }
      res.json({
        ok: true,
        name,
        path: normalizedRel,
        mimeType,
        size: stat.size,
        kind: 'text',
        textContent: buf.toString('utf-8'),
      });
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : 'Failed to read file' });
    }
  });

  const DISK_REPO_RULE_FILES = [
    'FOUNDRY.md',
    'AGENTS.md',
    'CLAUDE.md',
    '.cursorrules',
    '.github/copilot-instructions.md',
  ];

  app.post('/api/workspace/repo-rules', requireFoundryToken, (req, res) => {
    const rawDir = String(req.body?.directory || '').trim();
    if (!rawDir) {
      res.json({ ok: true, files: {} });
      return;
    }
    const resolved = resolveSafeProjectDirectory(rawDir);
    if (!resolved.ok) {
      res.status(resolved.status).json({ ok: false, files: {}, error: resolved.error });
      return;
    }
    const found: Record<string, string> = {};
    for (const rel of DISK_REPO_RULE_FILES) {
      try {
        const target = path.join(resolved.dir, rel);
        if (!fs.existsSync(target)) continue;
        const realTarget = fs.realpathSync(target);
        if (
          realTarget !== resolved.dir &&
          !realTarget.startsWith(resolved.dir + path.sep)
        ) {
          continue;
        }
        const stat = fs.statSync(realTarget);
        if (!stat.isFile() || stat.size > 32 * 1024) continue;
        found[rel] = fs.readFileSync(realTarget, 'utf-8');
      } catch {
        // skip unreadable rule files
      }
    }
    res.json({ ok: true, files: found });
  });

  const prepareExecDirectory = (
    directory: string,
    files: Record<string, string>
  ): { ok: true; cwd: string; tempDir: string } | { ok: false; status: number; error: string } => {
    let cwd = directory ? path.resolve(directory) : '';
    let tempDir = '';
    let validExistingDir = false;
    if (cwd) {
      try {
        if (fs.existsSync(cwd) && fs.statSync(cwd).isDirectory()) {
          const realCwd = fs.realpathSync(cwd);
          if (isSensitiveSystemDirectory(realCwd)) {
            return {
              ok: false,
              status: 403,
              error: 'Running commands inside sensitive system or credential directories is blocked.',
            };
          }
          cwd = realCwd;
          validExistingDir = true;
        }
      } catch {
        validExistingDir = false;
      }
    }
    if (!validExistingDir) {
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

    const sandbox: SandboxConfig = {
      mode: normalizeSandboxMode(req.body?.sandboxMode),
      allowNetwork: Boolean(req.body?.sandboxAllowNetwork),
    };

    try {
      const result = await runWorkspaceCommand(command, prep.cwd, {
        timeoutMs,
        sandbox,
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
    const sandbox: SandboxConfig = {
      mode: normalizeSandboxMode(req.body?.sandboxMode),
      allowNetwork: Boolean(req.body?.sandboxAllowNetwork),
    };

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
        sandbox,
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

  // OS Command Sandbox Capabilities & Persistent Interactive Terminals (PTY / Background Processes)
  const terminalManager = new TerminalManager();
  process.on('exit', () => {
    terminalManager.closeAll();
  });

  app.get('/api/sandbox/status', requireFoundryToken, (_req, res) => {
    res.json({
      ok: true,
      capabilities: detectSandboxCapabilities(),
      browserInspectorAvailable: isBrowserInspectorAvailable(),
    });
  });

  app.get('/api/terminal/list', requireFoundryToken, (_req, res) => {
    res.json({ ok: true, sessions: terminalManager.listSessions() });
  });

  app.post('/api/terminal/start', requireFoundryToken, (req, res) => {
    const command = typeof req.body?.command === 'string' ? req.body.command : '';
    const name = typeof req.body?.name === 'string' ? req.body.name : '';
    const directory = req.body?.directory ? String(req.body.directory).trim() : '';
    const files = (req.body?.files || {}) as Record<string, string>;
    const sandbox: SandboxConfig = {
      mode: normalizeSandboxMode(req.body?.sandboxMode),
      allowNetwork: Boolean(req.body?.sandboxAllowNetwork),
    };
    const usePty = req.body?.usePty !== false;

    const prep = prepareExecDirectory(directory, files);
    if (!prep.ok) {
      res.status(prep.status).json({ ok: false, error: prep.error });
      return;
    }

    try {
      const session = terminalManager.startSession({
        command,
        name,
        cwd: prep.cwd,
        tempDir: prep.tempDir || undefined,
        sandbox,
        usePty,
      });
      res.json({ ok: true, session });
    } catch (err) {
      if (prep.tempDir) {
        try {
          fs.rmSync(prep.tempDir, { recursive: true, force: true });
        } catch {
          // ignore cleanup failure
        }
      }
      res.status(400).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Unable to start terminal session',
      });
    }
  });

  app.get('/api/terminal/:id/read', requireFoundryToken, (req, res) => {
    const id = String(req.params.id || '').trim();
    const sinceOffset =
      req.query.sinceOffset !== undefined ? Number(req.query.sinceOffset) : undefined;
    const tailLines = req.query.tailLines !== undefined ? Number(req.query.tailLines) : undefined;
    const result = terminalManager.readSession(id, { sinceOffset, tailLines });
    if (!result) {
      res.status(404).json({ ok: false, error: 'Terminal session not found.' });
      return;
    }
    res.json({ ok: true, ...result });
  });

  app.post('/api/terminal/:id/write', requireFoundryToken, (req, res) => {
    const id = String(req.params.id || '').trim();
    const input = typeof req.body?.input === 'string' ? req.body.input : '';
    const result = terminalManager.writeInput(id, input);
    res.status(result.ok ? 200 : 400).json(result);
  });

  app.post('/api/terminal/:id/signal', requireFoundryToken, (req, res) => {
    const id = String(req.params.id || '').trim();
    const rawSig = String(req.body?.signal || 'SIGINT').toUpperCase();
    const signal =
      rawSig === 'SIGTERM' || rawSig === 'SIGKILL' ? rawSig : 'SIGINT';
    const result = terminalManager.signalSession(id, signal);
    res.status(result.ok ? 200 : 404).json(result);
  });

  app.get('/api/terminal/:id/stream', requireFoundryToken, (req, res) => {
    const id = String(req.params.id || '').trim();
    const initial = terminalManager.readSession(id);
    if (!initial) {
      res.status(404).json({ ok: false, error: 'Terminal session not found.' });
      return;
    }

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    const sendEvent = (payload: Record<string, unknown>) => {
      if (res.writableEnded) return;
      try {
        res.write(`data: ${JSON.stringify(payload)}\n\n`);
      } catch {
        // client disconnected
      }
    };

    sendEvent({
      type: 'snapshot',
      session: initial.session,
      output: initial.output,
      nextOffset: initial.nextOffset,
    });

    if (initial.session.status === 'exited') {
      res.end();
      return;
    }

    const unsubscribe = terminalManager.subscribe(id, (evt) => {
      if (evt.type === 'output') {
        sendEvent({ type: 'output', chunk: evt.chunk, offset: evt.offset });
      } else if (evt.type === 'exit') {
        sendEvent({ type: 'exit', exitCode: evt.exitCode, exitedAt: evt.exitedAt });
        clearInterval(pingTimer);
        unsubscribe?.();
        if (!res.writableEnded) res.end();
      }
    });

    const pingTimer = setInterval(() => {
      if (!res.writableEnded) {
        try {
          res.write(': ping\n\n');
        } catch {
          clearInterval(pingTimer);
          unsubscribe?.();
        }
      }
    }, 15_000);
    pingTimer.unref?.();

    req.on('close', () => {
      clearInterval(pingTimer);
      unsubscribe?.();
    });
  });

  app.delete('/api/terminal/:id', requireFoundryToken, (req, res) => {
    const id = String(req.params.id || '').trim();
    const ok = terminalManager.closeSession(id);
    res.status(ok ? 200 : 404).json({ ok, ...(ok ? {} : { error: 'Terminal session not found.' }) });
  });

  // Git Workflow & Isolated Sub-Agent Worktree Endpoints
  app.post('/api/git/status', requireFoundryToken, (req, res) => {
    const resolved = resolveSafeProjectDirectory(req.body?.directory);
    if (!resolved.ok) {
      res.status(resolved.status).json({ ok: false, isRepo: false, error: resolved.error });
      return;
    }
    res.json(getGitStatus(resolved.dir));
  });

  app.post('/api/git/diff', requireFoundryToken, (req, res) => {
    const resolved = resolveSafeProjectDirectory(req.body?.directory);
    if (!resolved.ok) {
      res.status(resolved.status).json({ ok: false, diff: '', error: resolved.error });
      return;
    }
    const filePath = typeof req.body?.filePath === 'string' ? req.body.filePath : undefined;
    const staged = Boolean(req.body?.staged);
    res.json(getGitDiff(resolved.dir, { filePath, staged }));
  });

  app.post('/api/git/stage', requireFoundryToken, (req, res) => {
    const resolved = resolveSafeProjectDirectory(req.body?.directory);
    if (!resolved.ok) {
      res.status(resolved.status).json({ ok: false, error: resolved.error });
      return;
    }
    const paths = Array.isArray(req.body?.paths)
      ? req.body.paths.map((p: unknown) => String(p))
      : [];
    const result = stageGitFiles(resolved.dir, paths);
    res.status(result.ok ? 200 : 400).json(result);
  });

  app.post('/api/git/unstage', requireFoundryToken, (req, res) => {
    const resolved = resolveSafeProjectDirectory(req.body?.directory);
    if (!resolved.ok) {
      res.status(resolved.status).json({ ok: false, error: resolved.error });
      return;
    }
    const paths = Array.isArray(req.body?.paths)
      ? req.body.paths.map((p: unknown) => String(p))
      : [];
    const result = unstageGitFiles(resolved.dir, paths);
    res.status(result.ok ? 200 : 400).json(result);
  });

  app.post('/api/git/discard', requireFoundryToken, (req, res) => {
    const resolved = resolveSafeProjectDirectory(req.body?.directory);
    if (!resolved.ok) {
      res.status(resolved.status).json({ ok: false, error: resolved.error });
      return;
    }
    const filePath = String(req.body?.filePath || '');
    const result = discardGitFile(resolved.dir, filePath);
    res.status(result.ok ? 200 : 400).json(result);
  });

  app.post('/api/git/commit', requireFoundryToken, (req, res) => {
    const resolved = resolveSafeProjectDirectory(req.body?.directory);
    if (!resolved.ok) {
      res.status(resolved.status).json({ ok: false, error: resolved.error });
      return;
    }
    const message = String(req.body?.message || '');
    const result = commitGitChanges(resolved.dir, message);
    res.status(result.ok ? 200 : 400).json(result);
  });

  app.post('/api/git/checkout', requireFoundryToken, (req, res) => {
    const resolved = resolveSafeProjectDirectory(req.body?.directory);
    if (!resolved.ok) {
      res.status(resolved.status).json({ ok: false, error: resolved.error });
      return;
    }
    const branch = String(req.body?.branch || '');
    const create = Boolean(req.body?.create);
    const result = switchGitBranch(resolved.dir, branch, create);
    res.status(result.ok ? 200 : 400).json(result);
  });

  app.post('/api/git/worktree/create', requireFoundryToken, (req, res) => {
    const resolved = resolveSafeProjectDirectory(req.body?.directory);
    if (!resolved.ok) {
      res.status(resolved.status).json({ ok: false, error: resolved.error });
      return;
    }
    const label = String(req.body?.label || 'subagent');
    const result = createSubAgentWorktree(resolved.dir, label);
    res.status(result.ok ? 200 : 400).json(result);
  });

  app.post('/api/git/worktree/cleanup', requireFoundryToken, (req, res) => {
    const resolved = resolveSafeProjectDirectory(req.body?.directory);
    if (!resolved.ok) {
      res.status(resolved.status).json({ ok: false, error: resolved.error });
      return;
    }
    const worktreePath = String(req.body?.worktreePath || '');
    const branchName = typeof req.body?.branchName === 'string' ? req.body.branchName : undefined;
    const result = removeSubAgentWorktree(resolved.dir, worktreePath, branchName);
    res.status(result.ok ? 200 : 400).json(result);
  });

  // Code Intelligence: Multi-language Repo Symbol Map, Go-to-Definition, Find-References, and Live Diagnostics
  app.post('/api/code-intel/repo-map', requireFoundryToken, (req, res) => {
    const files =
      req.body?.files && typeof req.body.files === 'object'
        ? (req.body.files as Record<string, string>)
        : {};
    const pathFilter = typeof req.body?.pathFilter === 'string' ? req.body.pathFilter : undefined;
    const maxFiles = req.body?.maxFiles !== undefined ? Number(req.body.maxFiles) : undefined;
    const result = buildRepoSymbolMap(files, { pathFilter, maxFiles });
    res.json({ ok: true, ...result });
  });

  app.post('/api/code-intel/diagnostics', requireFoundryToken, async (req, res) => {
    const files =
      req.body?.files && typeof req.body.files === 'object'
        ? (req.body.files as Record<string, string>)
        : {};
    const rawDir = req.body?.directory ? String(req.body.directory).trim() : '';
    let safeDiskRoot: string | undefined;
    if (rawDir) {
      const resolved = path.resolve(rawDir);
      try {
        if (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()) {
          const real = fs.realpathSync(resolved);
          if (!isSensitiveSystemDirectory(real)) {
            safeDiskRoot = real;
          }
        }
      } catch {
        // ignore invalid/unreadable directory hint
      }
    }
    const runTsc = req.body?.runTsc !== false;
    try {
      const result = await runWorkspaceDiagnostics(files, { diskRoot: safeDiskRoot, runTsc });
      res.json(result);
    } catch (err) {
      res.status(500).json({
        ok: false,
        engines: [],
        durationMs: 0,
        errorCount: 1,
        warningCount: 0,
        diagnostics: [],
        error: err instanceof Error ? err.message : 'Diagnostics failed',
      });
    }
  });

  app.post('/api/code-intel/definition', requireFoundryToken, (req, res) => {
    const files =
      req.body?.files && typeof req.body.files === 'object'
        ? (req.body.files as Record<string, string>)
        : {};
    const symbol = String(req.body?.symbol || '').trim();
    const pathHint = typeof req.body?.pathHint === 'string' ? req.body.pathHint : undefined;
    if (!symbol) {
      res.status(400).json({ ok: false, matches: [], error: 'symbol is required.' });
      return;
    }
    const matches = findSymbolDefinition(files, symbol, pathHint);
    res.json({ ok: true, matches });
  });

  app.post('/api/code-intel/references', requireFoundryToken, (req, res) => {
    const files =
      req.body?.files && typeof req.body.files === 'object'
        ? (req.body.files as Record<string, string>)
        : {};
    const symbol = String(req.body?.symbol || '').trim();
    const maxResults =
      req.body?.maxResults !== undefined ? Number(req.body.maxResults) : undefined;
    if (!symbol) {
      res.status(400).json({ ok: false, matches: [], error: 'symbol is required.' });
      return;
    }
    const matches = findSymbolReferences(files, symbol, { maxResults });
    res.json({ ok: true, matches });
  });

  // Agent-Usable Headless Browser Verification (blocks Foundry's own port & private/metadata IPs)
  app.post('/api/browser/inspect', requireFoundryToken, async (req, res) => {
    const url = String(req.body?.url || '').trim();
    const viewport =
      req.body?.viewport && typeof req.body.viewport === 'object'
        ? {
            width: Number(req.body.viewport.width || 1280),
            height: Number(req.body.viewport.height || 800),
          }
        : undefined;
    const waitMs = req.body?.waitMs !== undefined ? Number(req.body.waitMs) : undefined;
    const actions = Array.isArray(req.body?.actions) ? req.body.actions : undefined;
    const captureScreenshot = req.body?.captureScreenshot !== false;
    const listenPort = req.socket.localPort || PORT;

    const result = await inspectWebPage({
      url,
      viewport,
      waitMs,
      actions,
      captureScreenshot,
      blockedServerPort: listenPort,
    });
    res.status(result.ok ? 200 : 400).json(result);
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

  // OpenAI-Compatible Local Server Proxy (LM Studio, llama.cpp, vLLM, MLX, custom local)
  app.get('/api/openai/models', requireFoundryToken, async (req, res) => {
    const base = normalizeSafeOpenAiBase(
      req.header('x-openai-url') || (req.query.url as string | undefined)
    );
    if (!base) {
      res.status(400).json({ ok: false, error: 'Invalid OpenAI-compatible URL.' });
      return;
    }
    const apiKey = (process.env.OPENAI_COMPAT_API_KEY || '').trim();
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
    const apiKey = (process.env.OPENAI_COMPAT_API_KEY || '').trim();
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

    const controller = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) controller.abort();
    });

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

  app.post('/api/openai/embeddings', requireFoundryToken, async (req, res) => {
    const base = normalizeSafeOpenAiBase(req.header('x-openai-url'));
    if (!base) {
      res.status(400).json({ error: 'Invalid OpenAI-compatible URL.' });
      return;
    }
    const apiKey = (process.env.OPENAI_COMPAT_API_KEY || '').trim();
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

    let clearTimer: (() => void) | null = null;
    try {
      const { upstream, clear } = await fetchWithBoundedTimeout(
        `${base}/embeddings`,
        {
          method: 'POST',
          headers,
          body: JSON.stringify({
            model: String(req.body?.model || ''),
            input: req.body?.inputs ?? req.body?.input ?? [],
          }),
          redirect: 'error',
        },
        60_000
      );
      clearTimer = clear;
      if (!upstream.ok) {
        const errText = await upstream.text().catch(() => `HTTP ${upstream.status}`);
        res.status(upstream.status || 502).json({ error: errText });
        return;
      }
      const data = (await upstream.json()) as { data?: Array<{ embedding?: number[] }> };
      const embeddings = Array.isArray(data.data)
        ? data.data.map((item) => item.embedding).filter((vec): vec is number[] => Array.isArray(vec))
        : [];
      res.json({ embeddings });
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'OpenAI-compatible embeddings failed',
      });
    } finally {
      clearTimer?.();
    }
  });

  // Local OpenAI-Compatible Voice Models (TTS: Kokoro-FastAPI, Speaches, Orpheus, Piper, MLX-Audio; STT: Whisper.cpp, Faster-Whisper)
  const ALLOWED_TTS_FORMATS = new Set(['mp3', 'wav', 'opus', 'ogg', 'flac', 'aac']);
  const ALLOWED_STT_MIMES: Record<string, string> = {
    'audio/webm': 'webm',
    'audio/ogg': 'ogg',
    'audio/wav': 'wav',
    'audio/x-wav': 'wav',
    'audio/mp4': 'm4a',
    'audio/m4a': 'm4a',
    'audio/mpeg': 'mp3',
    'audio/mp3': 'mp3',
    'audio/flac': 'flac',
  };
  const MAX_TTS_RESPONSE_BYTES = 25 * 1024 * 1024;
  const MAX_STT_AUDIO_BYTES = 15 * 1024 * 1024;
  const VOICE_MODEL_HINT_RE =
    /(?:^|[:/_-])(lfm[\d.]*-?audio|phonon|kokoro|orpheus|piper|bark|parler|chatterbox|f5-?tts|xtts|cosyvoice|whisper|tts|speech|voice|audio)(?:$|[:/_-])/i;

  const buildVoiceAuthHeaders = (
    targetBaseUrl: string,
    extra: Record<string, string> = {}
  ): Record<string, string> => {
    const headers: Record<string, string> = { ...extra };
    const voiceApiKey = (process.env.LOCAL_VOICE_API_KEY || '').trim();
    if (voiceApiKey && isVoiceApiKeyAllowedForTarget(targetBaseUrl)) {
      headers.Authorization = `Bearer ${voiceApiKey}`;
    }
    return headers;
  };

  app.get('/api/voice/health', requireFoundryToken, async (req, res) => {
    const rawUrl = req.header('x-voice-url') || (req.query.url as string | undefined);
    const base = normalizeSafeVoiceBase(rawUrl);
    if (!base) {
      res.status(400).json({ ok: false, error: 'Missing or invalid local voice server URL.' });
      return;
    }

    const headers = buildVoiceAuthHeaders(base);

    const discoveredModels: string[] = [];
    const discoveredVoices: string[] = [];
    let anyReachable = false;
    let voiceEndpointReachable = false;
    let ollamaTagsFallbackUsed = false;
    let lastError = '';

    const probeJson = async (url: string, isVoiceSpecific = false) => {
      let clearTimer: (() => void) | null = null;
      try {
        const { upstream, clear } = await fetchWithBoundedTimeout(
          url,
          { method: 'GET', headers, redirect: 'error' },
          4_500
        );
        clearTimer = clear;
        if (!upstream.ok) {
          lastError = `HTTP ${upstream.status}`;
          return null;
        }
        anyReachable = true;
        if (isVoiceSpecific) voiceEndpointReachable = true;
        return await upstream.json().catch(() => null);
      } catch (err) {
        lastError = err instanceof Error ? err.message : 'Connection refused';
        return null;
      } finally {
        clearTimer?.();
      }
    };

    const [modelsPayload, voicesPayload] = await Promise.all([
      probeJson(`${base}/models`),
      probeJson(`${base}/audio/voices`, true),
    ]);

    if (modelsPayload && Array.isArray((modelsPayload as { data?: unknown[] }).data)) {
      for (const item of (modelsPayload as { data: Array<{ id?: unknown }> }).data) {
        if (typeof item?.id === 'string' && item.id.trim()) {
          discoveredModels.push(item.id.trim());
        }
      }
    }

    if (discoveredModels.length === 0) {
      const origin = new URL(base).origin;
      const tagsPayload = await probeJson(`${origin}/api/tags`);
      if (tagsPayload && Array.isArray((tagsPayload as { models?: unknown[] }).models)) {
        ollamaTagsFallbackUsed = true;
        for (const item of (tagsPayload as { models: Array<{ name?: unknown; model?: unknown }> }).models) {
          const name = typeof item?.name === 'string' ? item.name.trim() : typeof item?.model === 'string' ? item.model.trim() : '';
          if (name) discoveredModels.push(name);
        }
      }
    }

    if (voicesPayload) {
      const rawVoices = Array.isArray(voicesPayload)
        ? voicesPayload
        : Array.isArray((voicesPayload as { voices?: unknown[] }).voices)
        ? (voicesPayload as { voices: unknown[] }).voices
        : Array.isArray((voicesPayload as { data?: unknown[] }).data)
        ? (voicesPayload as { data: unknown[] }).data
        : [];
      for (const v of rawVoices) {
        if (typeof v === 'string' && v.trim()) {
          discoveredVoices.push(v.trim());
        } else if (v && typeof v === 'object') {
          const id = (v as { id?: unknown; name?: unknown }).id ?? (v as { name?: unknown }).name;
          if (typeof id === 'string' && id.trim()) {
            discoveredVoices.push(id.trim());
          }
        }
      }
    }

    if (!anyReachable) {
      res.status(502).json({
        ok: false,
        models: [],
        voices: [],
        error: `Could not connect to local voice server (${lastError || 'unreachable'}).`,
      });
      return;
    }

    const uniqueModels = Array.from(new Set(discoveredModels)).slice(0, 100);
    const uniqueVoices = Array.from(new Set(discoveredVoices)).slice(0, 200);
    const hasVoiceModels =
      voiceEndpointReachable ||
      uniqueVoices.length > 0 ||
      uniqueModels.some((m) => VOICE_MODEL_HINT_RE.test(m));

    const warning =
      !hasVoiceModels && (ollamaTagsFallbackUsed || uniqueModels.length > 0)
        ? 'Server is reachable, but no audio/voice models or voices were detected. Pull a voice model (e.g. lfm3-audio or phonon) or point to a local TTS/STT server.'
        : undefined;

    res.json({
      ok: true,
      models: uniqueModels,
      voices: uniqueVoices,
      hasVoiceModels,
      ...(warning ? { warning } : {}),
    });
  });

  app.post('/api/voice/tts', requireFoundryToken, async (req, res) => {
    const base = normalizeSafeVoiceBase(req.header('x-voice-url'));
    if (!base) {
      res.status(400).json({ error: 'Missing or invalid local TTS server URL.' });
      return;
    }

    const inputText = typeof req.body?.input === 'string' ? req.body.input.trim() : '';
    if (!inputText) {
      res.status(400).json({ error: 'Missing text input for speech synthesis.' });
      return;
    }
    if (inputText.length > 4096) {
      res.status(400).json({ error: 'TTS chunk exceeds maximum length of 4096 characters.' });
      return;
    }

    const model =
      typeof req.body?.model === 'string' && req.body.model.trim()
        ? req.body.model.trim().slice(0, 128)
        : 'kokoro';
    const voice =
      typeof req.body?.voice === 'string' && req.body.voice.trim()
        ? req.body.voice.trim().slice(0, 128)
        : 'af_heart';
    const rawFormat =
      typeof req.body?.response_format === 'string'
        ? req.body.response_format.trim().toLowerCase()
        : 'mp3';
    const responseFormat = ALLOWED_TTS_FORMATS.has(rawFormat) ? rawFormat : 'mp3';
    const rawSpeed = Number(req.body?.speed);
    const speed = Number.isFinite(rawSpeed) ? Math.max(0.5, Math.min(2.0, rawSpeed)) : 1.0;

    const headers = buildVoiceAuthHeaders(base, { 'Content-Type': 'application/json' });

    const clientDisconnect = new AbortController();
    const onClientClose = () => {
      if (!res.writableEnded) clientDisconnect.abort();
    };
    res.on('close', onClientClose);

    let clearTimer: (() => void) | null = null;
    try {
      const { upstream, clear, abort } = await fetchWithBoundedTimeout(
        `${base}/audio/speech`,
        {
          method: 'POST',
          headers,
          body: JSON.stringify({
            model,
            input: inputText,
            voice,
            response_format: responseFormat,
            speed,
          }),
          redirect: 'error',
        },
        45_000,
        clientDisconnect.signal
      );
      clearTimer = clear;

      if (!upstream.ok) {
        const errText = await upstream.text().catch(() => `HTTP ${upstream.status}`);
        res.status(upstream.status || 502).json({
          error: errText.trim().slice(0, 400) || `Local TTS server returned HTTP ${upstream.status}`,
        });
        return;
      }

      const declaredLength = Number(upstream.headers.get('content-length'));
      if (Number.isFinite(declaredLength) && declaredLength > MAX_TTS_RESPONSE_BYTES) {
        abort();
        res.status(502).json({ error: 'Local TTS audio response exceeded 25 MB safety cap.' });
        return;
      }

      const rawContentType = (upstream.headers.get('content-type') || '').toLowerCase();
      const safeContentType =
        rawContentType.startsWith('audio/') || rawContentType === 'application/octet-stream'
          ? rawContentType.split(';')[0]
          : responseFormat === 'wav'
          ? 'audio/wav'
          : responseFormat === 'ogg' || responseFormat === 'opus'
          ? 'audio/ogg'
          : 'audio/mpeg';

      if (!upstream.body) {
        const arrayBuf = await upstream.arrayBuffer();
        if (arrayBuf.byteLength === 0) {
          res.status(502).json({ error: 'Local TTS server returned empty audio.' });
          return;
        }
        if (arrayBuf.byteLength > MAX_TTS_RESPONSE_BYTES) {
          res.status(502).json({ error: 'Local TTS audio response exceeded 25 MB safety cap.' });
          return;
        }
        res.setHeader('Content-Type', safeContentType);
        res.setHeader('Cache-Control', 'no-store');
        res.send(Buffer.from(arrayBuf));
        return;
      }

      const reader = upstream.body.getReader();
      let totalBytes = 0;
      let startedStreaming = false;
      try {
        while (true) {
          if (clientDisconnect.signal.aborted || res.destroyed) {
            await reader.cancel().catch(() => {});
            abort();
            return;
          }
          const { done, value } = await reader.read();
          if (done) break;
          if (!value || value.byteLength === 0) continue;

          totalBytes += value.byteLength;
          if (totalBytes > MAX_TTS_RESPONSE_BYTES) {
            await reader.cancel().catch(() => {});
            abort();
            if (!startedStreaming && !res.headersSent) {
              res.status(502).json({ error: 'Local TTS audio response exceeded 25 MB safety cap.' });
            } else if (!res.destroyed) {
              res.destroy();
            }
            return;
          }

          if (!startedStreaming) {
            startedStreaming = true;
            res.status(200);
            res.setHeader('Content-Type', safeContentType);
            res.setHeader('Cache-Control', 'no-store');
          }

          const canContinue = res.write(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
          if (!canContinue && !res.destroyed) {
            await new Promise<void>((resolve) => {
              const onDone = () => {
                res.off('drain', onDone);
                res.off('close', onDone);
                resolve();
              };
              res.once('drain', onDone);
              res.once('close', onDone);
            });
          }
        }
      } finally {
        reader.releaseLock();
      }

      if (!startedStreaming) {
        if (!res.headersSent) {
          res.status(502).json({ error: 'Local TTS server returned empty audio.' });
        }
        return;
      }

      if (!res.writableEnded && !res.destroyed) {
        res.end();
      }
    } catch (err) {
      if (clientDisconnect.signal.aborted) return;
      if (!res.headersSent) {
        res.status(502).json({
          error: err instanceof Error ? err.message : 'Failed to reach local TTS server.',
        });
      } else if (!res.destroyed) {
        res.destroy();
      }
    } finally {
      res.off('close', onClientClose);
      clearTimer?.();
    }
  });

  const sttRawBinaryParser = express.raw({
    type: ['audio/*', 'application/octet-stream'],
    limit: '16mb',
  });

  app.post('/api/voice/stt', requireFoundryToken, sttRawBinaryParser, async (req, res) => {
    const base = normalizeSafeVoiceBase(req.header('x-voice-stt-url'));
    if (!base) {
      res.status(400).json({ ok: false, error: 'Missing or invalid local STT server URL.' });
      return;
    }

    let audioBuffer: Buffer;
    let rawMimeInput: string;
    let rawModelInput: unknown;

    if (Buffer.isBuffer(req.body)) {
      audioBuffer = req.body;
      rawMimeInput =
        req.header('x-voice-stt-mime') || req.header('content-type') || 'audio/webm';
      rawModelInput = req.header('x-voice-stt-model');
    } else {
      const audioBase64 = typeof req.body?.audioBase64 === 'string' ? req.body.audioBase64.trim() : '';
      if (!audioBase64) {
        res.status(400).json({ ok: false, error: 'Missing recorded audio payload.' });
        return;
      }
      try {
        audioBuffer = Buffer.from(audioBase64, 'base64');
      } catch {
        res.status(400).json({ ok: false, error: 'Invalid base64 audio payload.' });
        return;
      }
      rawMimeInput = typeof req.body?.mimeType === 'string' ? req.body.mimeType : 'audio/webm';
      rawModelInput = req.body?.model;
    }

    if (audioBuffer.byteLength === 0 || audioBuffer.byteLength > MAX_STT_AUDIO_BYTES) {
      res.status(400).json({
        ok: false,
        error: 'Audio recording is empty or exceeds the 15 MB limit.',
      });
      return;
    }

    const rawMime = rawMimeInput.split(';')[0].trim().toLowerCase();
    const ext = ALLOWED_STT_MIMES[rawMime] || 'webm';
    const safeMime = ALLOWED_STT_MIMES[rawMime] ? rawMime : 'audio/webm';
    const model =
      typeof rawModelInput === 'string' && rawModelInput.trim()
        ? rawModelInput.trim().slice(0, 128)
        : 'whisper-1';

    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(audioBuffer)], { type: safeMime }), `speech.${ext}`);
    form.append('model', model);
    form.append('response_format', 'json');

    const headers = buildVoiceAuthHeaders(base);
    const clientDisconnect = new AbortController();
    const onClientClose = () => {
      if (!res.writableEnded) clientDisconnect.abort();
    };
    res.on('close', onClientClose);

    let clearTimer: (() => void) | null = null;
    try {
      const { upstream, clear } = await fetchWithBoundedTimeout(
        `${base}/audio/transcriptions`,
        {
          method: 'POST',
          headers,
          body: form,
          redirect: 'error',
        },
        45_000,
        clientDisconnect.signal
      );
      clearTimer = clear;

      const textBody = await upstream.text().catch(() => '');
      if (!upstream.ok) {
        res.status(upstream.status || 502).json({
          ok: false,
          error: textBody.trim().slice(0, 400) || `Local STT server returned HTTP ${upstream.status}`,
        });
        return;
      }

      let transcript = '';
      try {
        const parsed = JSON.parse(textBody) as { text?: unknown };
        transcript = typeof parsed?.text === 'string' ? parsed.text.trim() : '';
      } catch {
        transcript = textBody.trim();
      }

      res.json({ ok: true, text: transcript });
    } catch (err) {
      if (clientDisconnect.signal.aborted) return;
      if (!res.headersSent) {
        res.status(502).json({
          ok: false,
          error: err instanceof Error ? err.message : 'Failed to reach local STT server.',
        });
      }
    } finally {
      res.off('close', onClientClose);
      clearTimer?.();
    }
  });

  // Cloud LLM Providers (Server-side environment API keys only; keys never leave the server)
  const createGeminiClient = (): GoogleGenAI | null => {
    const apiKey = getCloudProviderApiKey('gemini');
    if (!apiKey) return null;
    return new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
  };

  // Dedicated v1beta client for Gemini Decisions API (`gemini-decision-2` / `gemini-decision-1`)
  const createGeminiDecisionsClient = (): GoogleGenAI | null => {
    const apiKey = getCloudProviderApiKey('gemini');
    if (!apiKey) return null;
    return new GoogleGenAI({
      apiKey,
      apiVersion: 'v1beta',
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
  };

  const ALLOWED_DECISION_MODELS = new Set(['gemini-decision-2', 'gemini-decision-1']);

  app.get('/api/routing/status', requireFoundryToken, (_req, res) => {
    res.json({
      ok: true,
      geminiDecisionAvailable: Boolean(getCloudProviderApiKey('gemini')),
      supportedDecisionModels: ['gemini-decision-2', 'gemini-decision-1'],
    });
  });

  app.post('/api/routing/decide', requireFoundryToken, async (req, res) => {
    const startedAt = Date.now();
    try {
      const body = (req.body || {}) as {
        decisionModel?: string;
        promptText?: string;
        executionMode?: string;
        hasImages?: boolean;
        images?: Array<{ base64?: string; mimeType?: string }>;
        candidates?: Array<{
          key?: string;
          label?: string;
          model?: string;
          description?: string;
        }>;
      };

      const modelId = String(body.decisionModel || '').trim();
      if (!ALLOWED_DECISION_MODELS.has(modelId)) {
        res.status(400).json({
          ok: false,
          code: 'INVALID_DECISION_MODEL',
          error: 'Decision model must be "gemini-decision-2" or "gemini-decision-1".',
        });
        return;
      }

      const decisionsAi = createGeminiDecisionsClient();
      if (!decisionsAi) {
        res.status(503).json({
          ok: false,
          code: 'MISSING_API_KEY',
          error: 'GEMINI_API_KEY is not configured on the server for Decisions API routing.',
        });
        return;
      }

      const rawCandidates = Array.isArray(body.candidates) ? body.candidates : [];
      const criteria: Record<string, string> = {};
      for (const item of rawCandidates) {
        const key = String(item?.key || '')
          .trim()
          .replace(/[^A-Za-z0-9_-]/g, '')
          .slice(0, 64);
        if (!key || criteria[key] !== undefined) continue;
        const desc = String(item?.description || item?.label || '')
          .trim()
          .slice(0, 400);
        criteria[key] = desc;
      }

      const optionKeys = Object.keys(criteria);
      if (optionKeys.length < 2 || optionKeys.length > 255) {
        res.status(400).json({
          ok: false,
          code: 'INVALID_CANDIDATES',
          error: 'At least 2 distinct routing candidates are required.',
        });
        return;
      }

      const promptText = String(body.promptText || '').trim().slice(0, 12_000);
      const executionMode = String(body.executionMode || 'agent').trim().slice(0, 32);
      const hasImages = Boolean(body.hasImages);

      const inputBlocks: Array<
        | { type: 'text'; text: string }
        | { type: 'image'; data: string; mime_type: string; resolution: 'low' }
      > = [];

      const contextHeader = `Execution mode: ${executionMode}\nAttached images: ${
        hasImages ? 'yes' : 'no'
      }\nUser request:\n${promptText || '(image-only request)'}`;
      inputBlocks.push({ type: 'text', text: contextHeader });

      const rawImages = Array.isArray(body.images) ? body.images.slice(0, 2) : [];
      for (const img of rawImages) {
        const rawB64 = String(img?.base64 || '')
          .replace(/^data:[^;]+;base64,/i, '')
          .trim();
        const mimeType = String(img?.mimeType || 'image/png').trim();
        if (
          rawB64 &&
          rawB64.length <= 8_000_000 &&
          /^image\/(png|jpeg|jpg|webp|gif)$/i.test(mimeType)
        ) {
          inputBlocks.push({
            type: 'image',
            data: rawB64,
            mime_type: mimeType === 'image/jpg' ? 'image/jpeg' : mimeType,
            resolution: 'low',
          });
        }
      }

      const result = await decisionsAi.decisions.create({
        model: modelId,
        input: inputBlocks,
        questions: {
          route_lane: {
            type: 'choice',
            instructions:
              'Which configured local model lane is the single best match to handle this user request?',
            criteria,
          },
          needs_specialist: {
            type: 'noul',
            instructions:
              'Does this user request clearly benefit from a specialized local model (coding, deep reasoning, vision, or ultra-fast simple lookup) rather than the default general chat model?',
            criteria: {
              true_description:
                'Clearly aligns with a specialized capability such as coding/debugging, deep multi-step reasoning/math, image inspection, or a very simple fast lookup.',
              false_description:
                'General open-ended conversation, ambiguous/mixed intent, or fits the active default model equally well.',
            },
          },
        },
      });

      const laneAnswer = result.answers?.route_lane;
      const specialistAnswer = result.answers?.needs_specialist;

      if (!laneAnswer || laneAnswer.type !== 'choice' || !laneAnswer.probabilities) {
        res.status(400).json({
          ok: false,
          code: 'DECISION_BLOCKED_OR_EMPTY',
          error: 'Decision model did not return routing probabilities for this input.',
          promptFeedback: result.prompt_feedback,
        });
        return;
      }

      res.json({
        ok: true,
        decisionModel: modelId,
        choice: laneAnswer.choice,
        probabilities: laneAnswer.probabilities,
        confidence: laneAnswer.confidence,
        needsSpecialistProbability:
          specialistAnswer?.type === 'noul' ? specialistAnswer.noul : undefined,
        needsSpecialistConfidence:
          specialistAnswer?.type === 'noul' ? specialistAnswer.confidence : undefined,
        latencyMs: Date.now() - startedAt,
      });
    } catch (err) {
      const status =
        typeof (err as { status?: unknown })?.status === 'number'
          ? (err as { status: number }).status
          : 502;
      const safeStatus = status >= 400 && status < 600 ? status : 502;
      res.status(safeStatus).json({
        ok: false,
        code: 'DECISION_API_ERROR',
        error: sanitizeCloudErrorMessage(
          err instanceof Error ? err.message : 'Decisions API request failed.'
        ),
        latencyMs: Date.now() - startedAt,
      });
    }
  });

  const resolveVerifiedCloudBaseUrl = async (
    providerId: CloudProviderId,
    customEndpointHeader?: string
  ): Promise<string | null> => {
    if (providerId === 'custom_cloud') {
      // Pin to server-configured CUSTOM_CLOUD_BASE_URL when set so client headers
      // cannot redirect CUSTOM_CLOUD_API_KEY to a different destination host.
      const serverPinned = (process.env.CUSTOM_CLOUD_BASE_URL || '').trim();
      const rawCandidate = serverPinned || (customEndpointHeader || '').trim();
      const normalized = normalizeSafeCloudBase(rawCandidate);
      if (!normalized) return null;
      const dnsCheck = await validatePublicFetchUrl(normalized);
      if (!dnsCheck.ok) return null;
      return normalized;
    }
    return CLOUD_PROVIDERS[providerId].defaultBaseUrl;
  };

  const buildCloudAuthHeaders = (
    providerId: CloudProviderId,
    apiKey: string
  ): Record<string, string> => {
    if (providerId === 'anthropic') {
      return {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
        'anthropic-beta': 'prompt-caching-2024-07-31',
      };
    }
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    };
    if (providerId === 'openrouter') {
      headers['HTTP-Referer'] = process.env.APP_URL || 'http://localhost:3000';
      headers['X-Title'] = 'Foundry Studio';
    }
    return headers;
  };

  app.get('/api/cloud/providers', requireFoundryToken, (_req, res) => {
    res.json({
      ok: true,
      providers: listCloudProviderStatuses(),
    });
  });

  app.get('/api/cloud/models', requireFoundryToken, async (req, res) => {
    const rawProvider = String(req.query.provider || req.header('x-cloud-provider') || 'gemini').trim();
    if (!isCloudProviderId(rawProvider)) {
      res.status(400).json({ ok: false, error: 'Unsupported cloud provider.' });
      return;
    }
    const providerId: CloudProviderId = rawProvider;
    const def = CLOUD_PROVIDERS[providerId];
    const apiKey = getCloudProviderApiKey(providerId);
    if (!apiKey) {
      res.json({
        ok: false,
        configured: false,
        provider: providerId,
        envVar: def.envVar,
        models: [],
        error: `Set ${def.envVar} in Settings > Secrets or your server .env file.`,
      });
      return;
    }

    if (providerId === 'gemini') {
      res.json({
        ok: true,
        configured: true,
        provider: providerId,
        version: 'Google Gemini API',
        models: def.curatedModels,
      });
      return;
    }

    const baseUrl = await resolveVerifiedCloudBaseUrl(
      providerId,
      req.header('x-cloud-endpoint') || (req.query.endpoint as string | undefined)
    );
    if (!baseUrl) {
      res.json({
        ok: false,
        configured: true,
        provider: providerId,
        envVar: def.envVar,
        models: [],
        error: 'Provide a valid HTTPS base URL (e.g. https://api.provider.com/v1) or set CUSTOM_CLOUD_BASE_URL.',
      });
      return;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 6000);
    try {
      const headers = buildCloudAuthHeaders(providerId, apiKey);
      const upstream = await fetch(`${baseUrl}/models`, {
        method: 'GET',
        headers,
        signal: controller.signal,
        redirect: 'error',
      });
      clearTimeout(timer);

      if (!upstream.ok) {
        if (upstream.status === 401 || upstream.status === 403) {
          res.json({
            ok: false,
            configured: true,
            provider: providerId,
            envVar: def.envVar,
            models: [],
            error: `Authentication failed (HTTP ${upstream.status}). Check ${def.envVar} in Settings > Secrets.`,
          });
          return;
        }
        // Some providers restrict /models; fall back cleanly to curated list if available
        if (def.curatedModels.length > 0) {
          res.json({
            ok: true,
            configured: true,
            provider: providerId,
            version: def.label,
            models: def.curatedModels,
          });
          return;
        }
        const errText = await upstream.text().catch(() => `HTTP ${upstream.status}`);
        res.json({
          ok: false,
          configured: true,
          provider: providerId,
          envVar: def.envVar,
          models: [],
          error: sanitizeCloudErrorMessage(errText || `Provider returned HTTP ${upstream.status}`, apiKey),
        });
        return;
      }

      const data = (await upstream.json()) as {
        data?: Array<Record<string, unknown>>;
        models?: Array<Record<string, unknown>>;
      };
      const rawList = Array.isArray(data.data)
        ? data.data
        : Array.isArray(data.models)
        ? data.models
        : [];
      const seen = new Set<string>();
      const merged: Array<Record<string, unknown>> = [];

      // Prioritize curated models first when present, then append discovered models
      for (const c of def.curatedModels) {
        seen.add(c.id);
        merged.push(c as unknown as Record<string, unknown>);
      }
      for (const item of rawList) {
        const id = String(item.id || item.name || '').trim();
        if (!id || seen.has(id)) continue;
        // Filter out non-chat audio/moderation/whisper/dall-e utility models on OpenAI unless embedding
        if (
          providerId === 'openai' &&
          /(?:whisper|tts-|dall-e|moderation|realtime|audio|transcribe|sora|babbage|davinci)/i.test(id)
        ) {
          continue;
        }
        seen.add(id);
        merged.push(item);
      }

      res.json({
        ok: true,
        configured: true,
        provider: providerId,
        version: def.label,
        models: merged.slice(0, 120),
      });
    } catch (err) {
      clearTimeout(timer);
      if (def.curatedModels.length > 0) {
        res.json({
          ok: true,
          configured: true,
          provider: providerId,
          version: def.label,
          models: def.curatedModels,
        });
        return;
      }
      res.json({
        ok: false,
        configured: true,
        provider: providerId,
        envVar: def.envVar,
        models: [],
        error: sanitizeCloudErrorMessage(
          err instanceof Error ? err.message : `Unable to reach ${def.label}`,
          apiKey
        ),
      });
    }
  });

  app.post('/api/cloud/chat', requireFoundryToken, async (req, res) => {
    const rawProvider = String(
      req.header('x-cloud-provider') || req.body?.cloudProvider || 'gemini'
    ).trim();
    if (!isCloudProviderId(rawProvider)) {
      res.status(400).json({ error: 'Unsupported cloud provider.' });
      return;
    }
    const providerId: CloudProviderId = rawProvider;
    const def = CLOUD_PROVIDERS[providerId];
    const apiKey = getCloudProviderApiKey(providerId);
    if (!apiKey) {
      res.status(400).json({
        error: `${def.label} API key is not configured. Set ${def.envVar} in Settings > Secrets or your server .env file.`,
      });
      return;
    }

    const requestedModel = String(req.body?.model || '').trim();
    if (!isValidCloudModelId(requestedModel)) {
      res.status(400).json({ error: 'Invalid or missing cloud model identifier.' });
      return;
    }

    const wantStream = Boolean(req.body?.stream);
    const controller = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) controller.abort();
    });

    // 1) Native Google Gemini via @google/genai SDK
    if (providerId === 'gemini') {
      const ai = createGeminiClient();
      if (!ai) {
        res.status(400).json({
          error: 'GEMINI_API_KEY is not configured. Add it in Settings > Secrets.',
        });
        return;
      }

      const prepared = convertOpenAiRequestToGemini(req.body || {});
      const config: Record<string, unknown> = {};
      if (prepared.systemInstruction) {
        config.systemInstruction = prepared.systemInstruction;
      }
      if (prepared.functionDeclarations && prepared.functionDeclarations.length > 0) {
        config.tools = [
          {
            functionDeclarations: prepared.functionDeclarations as unknown as FunctionDeclaration[],
          },
        ];
      }
      // Gemini 4 & 3 series: map ThinkingLevel enum cleanly; never pass deprecated temperature/topP/topK/thinkingBudget
      const mapGeminiThinkingLevel = (
        level: 'minimal' | 'low' | 'medium' | 'high',
        isGemini4: boolean
      ): ThinkingLevel => {
        if (level === 'high') return ThinkingLevel.HIGH;
        if (level === 'medium') return ThinkingLevel.MEDIUM;
        if (level === 'minimal' && !isGemini4) return ThinkingLevel.MINIMAL;
        return ThinkingLevel.LOW;
      };
      if (prepared.isGemini4Series) {
        config.thinkingConfig = {
          includeThoughts: true,
          thinkingLevel: mapGeminiThinkingLevel(prepared.thinkingLevel, true),
        };
      } else if (/^gemini-3(?:\.0)?-(?:pro|flash(?!-lite))/i.test(prepared.model)) {
        config.thinkingConfig = {
          includeThoughts: prepared.thinkingLevel !== 'minimal',
          thinkingLevel: mapGeminiThinkingLevel(prepared.thinkingLevel, false),
        };
      }

      try {
        if (!wantStream) {
          const response = await ai.models.generateContent({
            model: prepared.model,
            contents: prepared.contents as unknown as Content[],
            config,
          });
          const rawCandidate = response.candidates?.[0] as Record<string, unknown> | undefined;
          const mapped = convertGeminiChunkToOpenAiSse(
            {
              candidates: rawCandidate ? [rawCandidate] : [],
              usageMetadata: response.usageMetadata,
            },
            createGeminiStreamBridgeState()
          );
          const firstChoice = (mapped?.choices as Array<Record<string, unknown>> | undefined)?.[0];
          const delta = (firstChoice?.delta || {}) as Record<string, unknown>;
          res.json({
            choices: [
              {
                index: 0,
                message: {
                  role: 'assistant',
                  content: typeof delta.content === 'string' ? delta.content : response.text || '',
                  ...(delta.reasoning_content ? { reasoning_content: delta.reasoning_content } : {}),
                  ...(delta.tool_calls ? { tool_calls: delta.tool_calls } : {}),
                },
                finish_reason: firstChoice?.finish_reason || 'stop',
              },
            ],
            ...(mapped?.usage ? { usage: mapped.usage } : {}),
          });
          return;
        }

        res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache, no-transform');
        res.setHeader('Connection', 'keep-alive');

        const stream = await ai.models.generateContentStream({
          model: prepared.model,
          contents: prepared.contents as unknown as Content[],
          config,
        });
        const bridgeState = createGeminiStreamBridgeState();
        for await (const chunk of stream) {
          if (controller.signal.aborted) break;
          const sseChunk = convertGeminiChunkToOpenAiSse(
            chunk as unknown as Record<string, unknown>,
            bridgeState
          );
          if (sseChunk && !res.writableEnded) {
            res.write(`data: ${JSON.stringify(sseChunk)}\n\n`);
          }
        }
        if (!res.writableEnded) {
          res.write('data: [DONE]\n\n');
          res.end();
        }
      } catch (err) {
        const msg = sanitizeCloudErrorMessage(
          err instanceof Error ? err.message : 'Gemini API request failed',
          apiKey
        );
        if (!res.headersSent) {
          res.status(502).json({ error: msg });
        } else if (!res.writableEnded) {
          try {
            res.write(`data: ${JSON.stringify({ error: { message: msg } })}\n\n`);
          } catch {
            // socket closed
          }
          res.end();
        }
      }
      return;
    }

    // 2) Native Anthropic Messages API
    if (providerId === 'anthropic') {
      const anthropicPayload = convertOpenAiRequestToAnthropic(req.body || {});
      try {
        const upstream = await fetch(`${def.defaultBaseUrl}/messages`, {
          method: 'POST',
          headers: buildCloudAuthHeaders('anthropic', apiKey),
          body: JSON.stringify(anthropicPayload),
          signal: controller.signal,
          redirect: 'error',
        });

        if (!upstream.ok) {
          const text = await upstream.text().catch(() => 'Anthropic API error');
          res.status(upstream.status || 502).json({
            error: sanitizeCloudErrorMessage(text, apiKey),
          });
          return;
        }

        if (!wantStream) {
          const data = (await upstream.json()) as Record<string, unknown>;
          res.json(convertAnthropicResponseToOpenAi(data));
          return;
        }

        if (!upstream.body) {
          res.status(502).json({ error: 'Empty streaming response from Anthropic' });
          return;
        }

        res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache, no-transform');
        res.setHeader('Connection', 'keep-alive');

        const bridgeState = createAnthropicStreamBridgeState();
        const reader = upstream.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';

        const emitAnthropicLine = (rawLine: string) => {
          const line = rawLine.trim();
          if (!line.startsWith('data:')) return;
          const jsonText = line.slice(5).trim();
          if (!jsonText || jsonText === '[DONE]') return;
          try {
            const evt = JSON.parse(jsonText) as Record<string, unknown>;
            const chunks = convertAnthropicSseEventToOpenAiChunks(evt, bridgeState);
            for (const c of chunks) {
              if (!res.writableEnded) {
                res.write(`data: ${JSON.stringify(c)}\n\n`);
              }
            }
          } catch {
            // ignore malformed keepalive lines
          }
        };

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split('\n');
          buffer = lines.pop() || '';
          for (const line of lines) emitAnthropicLine(line);
        }
        if (buffer.trim()) emitAnthropicLine(buffer);
        if (!res.writableEnded) {
          res.write('data: [DONE]\n\n');
          res.end();
        }
      } catch (err) {
        if ((err as Error)?.name === 'AbortError') {
          if (!res.writableEnded) res.end();
          return;
        }
        const msg = sanitizeCloudErrorMessage(
          err instanceof Error ? err.message : 'Anthropic request failed',
          apiKey
        );
        if (!res.headersSent) {
          res.status(502).json({ error: msg });
        } else if (!res.writableEnded) {
          try {
            res.write(`data: ${JSON.stringify({ error: { message: msg } })}\n\n`);
          } catch {
            // socket closed
          }
          res.end();
        }
      }
      return;
    }

    // 3) OpenAI-compatible Cloud Providers (OpenAI, OpenRouter, Groq, DeepSeek, Mistral, xAI, Together, Custom Cloud)
    const baseUrl = await resolveVerifiedCloudBaseUrl(providerId, req.header('x-cloud-endpoint'));
    if (!baseUrl) {
      res.status(400).json({
        error: 'Provide a valid public HTTPS base URL for Custom Cloud or set CUSTOM_CLOUD_BASE_URL on the server.',
      });
      return;
    }

    const rawThinkingLevel =
      typeof (req.body as Record<string, unknown> | undefined)?.thinking_level === 'string'
        ? String((req.body as Record<string, unknown>).thinking_level).toLowerCase()
        : '';
    const forwardBody: Record<string, unknown> = { ...(req.body || {}) };
    delete forwardBody.cloudProvider;
    delete forwardBody.think;
    delete forwardBody.thinking_level;
    delete forwardBody.max_thinking_tokens;
    delete forwardBody.prompt_caching;
    // Strip Gemini-specific thought_signature metadata before forwarding to OpenAI-compatible APIs
    if (Array.isArray(forwardBody.messages)) {
      forwardBody.messages = (forwardBody.messages as Array<Record<string, unknown>>).map((m) => {
        if (!m || !Array.isArray(m.tool_calls)) return m;
        return {
          ...m,
          tool_calls: (m.tool_calls as Array<Record<string, unknown>>).map((tc) => {
            if (!tc || typeof tc !== 'object' || !('thought_signature' in tc)) return tc;
            const copy = { ...tc };
            delete copy.thought_signature;
            return copy;
          }),
        };
      });
    }
    const modelName = String(forwardBody.model || '');
    const isOpenAiReasoning = /(?:^|\/)(?:o[134]|gpt-5)(?:$|[-:])/i.test(modelName);
    const isGrokMini = /(?:^|\/)grok-3-mini(?:$|[-:])/i.test(modelName);
    const isGptOss = /(?:^|\/)gpt-oss(?:$|[-:])/i.test(modelName);

    // OpenAI reasoning models (o1/o3/o4/gpt-5) reject temperature and use max_completion_tokens
    if (providerId === 'openai' && isOpenAiReasoning) {
      delete forwardBody.temperature;
      delete forwardBody.top_p;
      if (typeof forwardBody.max_tokens === 'number') {
        forwardBody.max_completion_tokens = forwardBody.max_tokens;
        delete forwardBody.max_tokens;
      }
    }

    // Forward reasoning_effort ONLY for models that support discrete effort levels
    if (rawThinkingLevel && (isOpenAiReasoning || isGrokMini || isGptOss)) {
      if (isGrokMini) {
        forwardBody.reasoning_effort =
          rawThinkingLevel === 'low' || rawThinkingLevel === 'minimal' || rawThinkingLevel === 'off'
            ? 'low'
            : 'high';
      } else if (/(?:^|\/)gpt-5(?:$|[-:])/i.test(modelName)) {
        forwardBody.reasoning_effort =
          rawThinkingLevel === 'minimal' ||
          rawThinkingLevel === 'low' ||
          rawThinkingLevel === 'medium' ||
          rawThinkingLevel === 'high'
            ? rawThinkingLevel
            : 'low';
      } else {
        forwardBody.reasoning_effort =
          rawThinkingLevel === 'low' || rawThinkingLevel === 'medium' || rawThinkingLevel === 'high'
            ? rawThinkingLevel
            : 'low';
      }
    }

    if (wantStream && (providerId === 'openai' || providerId === 'groq' || providerId === 'deepseek' || providerId === 'xai')) {
      forwardBody.stream_options = { include_usage: true };
    }

    try {
      const upstream = await fetch(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers: buildCloudAuthHeaders(providerId, apiKey),
        body: JSON.stringify(forwardBody),
        signal: controller.signal,
        redirect: 'error',
      });

      if (!upstream.ok) {
        const text = await upstream.text().catch(() => `${def.label} error`);
        res.status(upstream.status || 502).json({
          error: sanitizeCloudErrorMessage(text, apiKey),
        });
        return;
      }

      if (!wantStream) {
        const text = await upstream.text();
        res.status(200).type('application/json').send(text);
        return;
      }

      if (!upstream.body) {
        res.status(502).json({ error: `Empty streaming response from ${def.label}` });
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
        if (!res.writableEnded) res.end();
        return;
      }
      const msg = sanitizeCloudErrorMessage(
        err instanceof Error ? err.message : `Failed to connect to ${def.label}`,
        apiKey
      );
      if (!res.headersSent) {
        res.status(502).json({ error: msg });
      } else if (!res.writableEnded) {
        try {
          res.write(`data: ${JSON.stringify({ error: { message: msg } })}\n\n`);
        } catch {
          // socket closed
        }
        res.end();
      }
    }
  });

  app.post('/api/cloud/embeddings', requireFoundryToken, async (req, res) => {
    const rawProvider = String(
      req.header('x-cloud-provider') || req.body?.cloudProvider || 'gemini'
    ).trim();
    if (!isCloudProviderId(rawProvider)) {
      res.status(400).json({ error: 'Unsupported cloud provider.' });
      return;
    }
    const providerId: CloudProviderId = rawProvider;
    const def = CLOUD_PROVIDERS[providerId];
    const apiKey = getCloudProviderApiKey(providerId);
    if (!apiKey) {
      res.status(400).json({
        error: `Set ${def.envVar} in Settings > Secrets or your server .env file for ${def.label} embeddings.`,
      });
      return;
    }

    const inputs = Array.isArray(req.body?.inputs)
      ? req.body.inputs.map((v: unknown) => String(v))
      : [];
    if (inputs.length === 0) {
      res.json({ embeddings: [] });
      return;
    }

    if (providerId === 'gemini') {
      const ai = createGeminiClient();
      if (!ai) {
        res.status(400).json({ error: 'GEMINI_API_KEY is not configured.' });
        return;
      }
      const model = String(req.body?.model || 'gemini-embedding-2').trim() || 'gemini-embedding-2';
      if (!isValidCloudModelId(model)) {
        res.status(400).json({ error: 'Invalid embedding model identifier.' });
        return;
      }
      try {
        const result = await ai.models.embedContent({
          model,
          contents: inputs,
        });
        const embeddings = Array.isArray(result.embeddings)
          ? result.embeddings
              .map((e) => e.values)
              .filter((vec): vec is number[] => Array.isArray(vec))
          : [];
        res.json({ embeddings });
      } catch (err) {
        res.status(502).json({
          error: sanitizeCloudErrorMessage(
            err instanceof Error ? err.message : 'Gemini embedding request failed',
            apiKey
          ),
        });
      }
      return;
    }

    if (!def.supportsEmbeddings) {
      res.status(400).json({ error: `${def.label} does not expose a native embeddings endpoint.` });
      return;
    }

    const embedModel = String(req.body?.model || '').trim();
    if (!isValidCloudModelId(embedModel)) {
      res.status(400).json({ error: 'Invalid embedding model identifier.' });
      return;
    }

    const baseUrl = await resolveVerifiedCloudBaseUrl(providerId, req.header('x-cloud-endpoint'));
    if (!baseUrl) {
      res.status(400).json({ error: 'Invalid custom cloud endpoint.' });
      return;
    }

    let clearTimer: (() => void) | null = null;
    try {
      const { upstream, clear } = await fetchWithBoundedTimeout(
        `${baseUrl}/embeddings`,
        {
          method: 'POST',
          headers: buildCloudAuthHeaders(providerId, apiKey),
          body: JSON.stringify({
            model: embedModel,
            input: inputs,
          }),
          redirect: 'error',
        },
        60_000
      );
      clearTimer = clear;
      if (!upstream.ok) {
        const errText = await upstream.text().catch(() => `HTTP ${upstream.status}`);
        res.status(upstream.status || 502).json({
          error: sanitizeCloudErrorMessage(errText, apiKey),
        });
        return;
      }
      const data = (await upstream.json()) as { data?: Array<{ embedding?: number[] }> };
      const embeddings = Array.isArray(data.data)
        ? data.data.map((item) => item.embedding).filter((vec): vec is number[] => Array.isArray(vec))
        : [];
      res.json({ embeddings });
    } catch (err) {
      res.status(502).json({
        error: sanitizeCloudErrorMessage(
          err instanceof Error ? err.message : `${def.label} embeddings request failed`,
          apiKey
        ),
      });
    } finally {
      clearTimer?.();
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

      let activeRoutineSecret = '';
      const BG_ROUTINE_TIMEOUT_MS = 120_000;
      const bgController = new AbortController();
      const bgTimer = setTimeout(() => bgController.abort(), BG_ROUTINE_TIMEOUT_MS);

      try {
        const provider =
          savedSettings.provider === 'cloud' && savedSettings.cloudProvidersEnabled === true
            ? 'cloud'
            : savedSettings.provider === 'openai'
            ? 'openai'
            : 'ollama';
        let output = '';

        if (provider === 'cloud') {
          const rawCloud = String(savedSettings.cloudProvider || 'gemini').trim();
          const cloudId: CloudProviderId = isCloudProviderId(rawCloud) ? rawCloud : 'gemini';
          const apiKey = getCloudProviderApiKey(cloudId);
          if (!apiKey) {
            throw new Error(`Missing ${CLOUD_PROVIDERS[cloudId].envVar} on the server.`);
          }
          activeRoutineSecret = apiKey;
          if (cloudId === 'gemini') {
            const ai = createGeminiClient();
            if (!ai) throw new Error('GEMINI_API_KEY is not configured.');
            const resp = await Promise.race([
              ai.models.generateContent({
                model,
                contents: String(routine.prompt || ''),
                config: {
                  systemInstruction:
                    'You are a helpful scheduled routine assistant. Give a concise, structured response.',
                },
              }),
              new Promise<never>((_, reject) => {
                bgController.signal.addEventListener(
                  'abort',
                  () => reject(new Error('Background routine timed out.')),
                  { once: true }
                );
              }),
            ]);
            output = String(resp.text || '').trim();
          } else if (cloudId === 'anthropic') {
            const payload = convertOpenAiRequestToAnthropic({
              model,
              stream: false,
              max_tokens: 2048,
              messages: [
                {
                  role: 'system',
                  content: 'You are a helpful scheduled routine assistant. Give a concise, structured response.',
                },
                { role: 'user', content: String(routine.prompt || '') },
              ],
            });
            const resp = await fetch(`${CLOUD_PROVIDERS.anthropic.defaultBaseUrl}/messages`, {
              method: 'POST',
              headers: buildCloudAuthHeaders('anthropic', apiKey),
              body: JSON.stringify(payload),
              signal: bgController.signal,
              redirect: 'error',
            });
            if (!resp.ok) throw new Error(`Anthropic returned HTTP ${resp.status}`);
            const mapped = convertAnthropicResponseToOpenAi(
              (await resp.json()) as Record<string, unknown>
            );
            const first = (mapped.choices as Array<Record<string, unknown>> | undefined)?.[0];
            output = String((first?.message as Record<string, unknown> | undefined)?.content || '').trim();
          } else {
            const base = await resolveVerifiedCloudBaseUrl(
              cloudId,
              typeof savedSettings.cloudCustomEndpoint === 'string'
                ? savedSettings.cloudCustomEndpoint
                : undefined
            );
            if (!base) throw new Error('Invalid cloud endpoint configured.');
            const resp = await fetch(`${base}/chat/completions`, {
              method: 'POST',
              headers: buildCloudAuthHeaders(cloudId, apiKey),
              body: JSON.stringify({
                model,
                stream: false,
                messages: [
                  {
                    role: 'system',
                    content: 'You are a helpful scheduled routine assistant. Give a concise, structured response.',
                  },
                  { role: 'user', content: String(routine.prompt || '') },
                ],
              }),
              signal: bgController.signal,
              redirect: 'error',
            });
            if (!resp.ok) throw new Error(`${CLOUD_PROVIDERS[cloudId].label} returned HTTP ${resp.status}`);
            const data = (await resp.json()) as { choices?: Array<{ message?: { content?: string } }> };
            output = String(data?.choices?.[0]?.message?.content || '').trim();
          }
        } else if (provider === 'openai') {
          const base = normalizeSafeOpenAiBase(String(savedSettings.openaiEndpoint || ''));
          if (!base) throw new Error('Invalid OpenAI-compatible endpoint configured.');
          const apiKey = (process.env.OPENAI_COMPAT_API_KEY || '').trim();
          activeRoutineSecret = apiKey;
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
            signal: bgController.signal,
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
            signal: bgController.signal,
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
        const rawErrMsg =
          err instanceof Error
            ? err.name === 'AbortError'
              ? 'Background routine timed out.'
              : err.message
            : 'Background routine execution failed';
        const errMsg = sanitizeCloudErrorMessage(rawErrMsg, activeRoutineSecret);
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
        clearTimeout(bgTimer);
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
    res.setHeader('Cache-Control', 'no-store');
    res.type('html').send(html);
  };

  if (process.env.NODE_ENV !== 'production') {
    app.use((req, res, next) => {
      const reqPath = req.path.toLowerCase();
      if (reqPath === '/' || reqPath === '/index.html') {
        res.setHeader('Cache-Control', 'no-store');
      }
      next();
    });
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
