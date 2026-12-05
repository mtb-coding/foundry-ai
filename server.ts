import { exec } from 'child_process';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { promisify } from 'util';
import { createServer as createViteServer } from 'vite';
import {
  generateFoundryToken,
  injectFoundryToken,
  isAllowedApiHost,
  isAllowedApiOrigin,
  isLoopbackBindHost,
  tokensMatch,
} from './localSecurity';
import { deleteWorkspaceFile } from './workspacePaths';
import { fetchPublicUrlAsMarkdown, searchWebFree } from './webTools';

const execAsync = promisify(exec);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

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
  const candidate = (rawUrl || DEFAULT_OLLAMA_URL).trim().replace(/\/+$/, '');
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

function resolveContainedPath(rootDir: string, relPath: string): string | null {
  const resolvedRoot = path.resolve(rootDir);
  const cleanRel = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
  const resolvedTarget = path.resolve(resolvedRoot, cleanRel);
  if (
    resolvedTarget !== resolvedRoot &&
    !resolvedTarget.startsWith(resolvedRoot + path.sep)
  ) {
    return null;
  }
  return resolvedTarget;
}

function scanDirectoryFiles(rootDir: string, maxFiles = 400): Record<string, string> {
  const out: Record<string, string> = {};
  const resolvedRoot = path.resolve(rootDir);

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
    if (!req.path.startsWith('/api')) {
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
        fetch(`${base}/api/version`, { signal: controller.signal }).catch(() => null),
        fetch(`${base}/api/tags`, { signal: controller.signal }),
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
      const upstream = await fetch(`${base}/api/ps`);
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
    const files = scanDirectoryFiles(resolved);
    res.json({ ok: true, directory: resolved, files });
  });

  app.post('/api/workspace/write', requireFoundryToken, (req, res) => {
    const directory = String(req.body?.directory || '').trim();
    const relPath = String(req.body?.path || '').trim();
    const content = String(req.body?.content ?? '');
    if (!directory || !relPath) {
      res.status(400).json({ ok: false, error: 'directory and path are required.' });
      return;
    }
    const target = resolveContainedPath(directory, relPath);
    if (!target) {
      res.status(403).json({ ok: false, error: 'Path escapes bound workspace directory.' });
      return;
    }
    try {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, content, 'utf-8');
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

  app.post('/api/workspace/exec', requireFoundryToken, async (req, res) => {
    const command = String(req.body?.command || '').trim();
    const directory = req.body?.directory ? String(req.body.directory).trim() : '';
    const files = (req.body?.files || {}) as Record<string, string>;

    if (!command) {
      res.status(400).json({ exitCode: 1, stdout: '', stderr: 'Empty command' });
      return;
    }

    let cwd = directory ? path.resolve(directory) : '';
    let tempDir = '';

    try {
      if (!cwd || !fs.existsSync(cwd)) {
        tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'foundry-exec-'));
        for (const [rel, content] of Object.entries(files)) {
          const target = resolveContainedPath(tempDir, rel);
          if (target) {
            fs.mkdirSync(path.dirname(target), { recursive: true });
            fs.writeFileSync(target, String(content), 'utf-8');
          }
        }
        cwd = tempDir;
      }

      const { stdout, stderr } = await execAsync(command, {
        cwd,
        timeout: 15000,
        maxBuffer: 1024 * 1024,
      });
      res.json({ exitCode: 0, stdout: stdout || '', stderr: stderr || '' });
    } catch (err: unknown) {
      const execErr = err as { code?: number; stdout?: string; stderr?: string; message?: string };
      res.json({
        exitCode: typeof execErr.code === 'number' ? execErr.code : 1,
        stdout: execErr.stdout || '',
        stderr: execErr.stderr || execErr.message || 'Command failed',
      });
    } finally {
      if (tempDir) {
        try {
          fs.rmSync(tempDir, { recursive: true, force: true });
        } catch {
          // ignore cleanup failure
        }
      }
    }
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
    const result = await searchWebFree(query, maxResults);
    res.status(result.ok ? 200 : 502).json(result);
  });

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
          transformIndexHtml(html: string) {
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
