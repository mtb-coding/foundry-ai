import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { createServer as createViteServer } from 'vite';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const DEFAULT_OLLAMA_URL = 'http://127.0.0.1:11434';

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

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '50mb' }));

  // Health & version check for local Ollama daemon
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
        res.json({
          ok: false,
          endpoint: base,
          error: `Ollama responded with HTTP ${tagsRes.status}`,
        });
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
      const message = err instanceof Error ? err.message : 'Unable to reach Ollama daemon';
      res.json({
        ok: false,
        endpoint: base,
        error: message,
      });
    }
  });

  // Model metadata inspection (/api/show)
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

  // Streaming chat proxy (/api/chat)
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

  // Streaming model pull proxy (/api/pull)
  app.post('/api/ollama/pull', async (req, res) => {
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

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Foundry server listening on http://localhost:${PORT}`);
  });
}

startServer();
