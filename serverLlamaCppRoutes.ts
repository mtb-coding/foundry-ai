import { spawn, type ChildProcess } from 'child_process';
import express from 'express';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { buildSafeSubprocessEnv, normalizeSafeOpenAiBase } from './localSecurity';
import { isSensitiveSystemDirectory } from './workspacePaths';
import {
  buildLlamaServerArgs,
  deriveLlamaServerOrigin,
  formatLlamaServerCommandPreview,
  isAllowedLlamaBinaryName,
  isUnifiedLlamaCliBinary,
  normalizeLlamaCppConfig,
  serializeLlamaPresetIni,
  type LlamaCppManagedStatus,
  type LlamaCppServerConfig,
} from './src/utils/llamaCppManager';

const MAX_LOG_LINES = 80;

interface ManagedLlamaRuntime {
  child: ChildProcess | null;
  pid: number | null;
  binary: string | null;
  endpoint: string;
  presetPath: string;
  startedAt: number | null;
  lastExitCode: number | null;
  lastError: string | null;
  recentLogs: string[];
  commandPreview: string;
}

function getManagedConfigDir(): string {
  const dbPath = (process.env.FOUNDRY_DB_PATH || '').trim();
  if (dbPath) {
    return path.resolve(path.dirname(dbPath));
  }
  return path.resolve(os.homedir(), '.foundry');
}

function getManagedPresetPath(): { configDir: string; presetPath: string } {
  const configDir = getManagedConfigDir();
  const presetPath = path.resolve(configDir, 'llama-models.ini');
  if (!presetPath.startsWith(configDir + path.sep)) {
    throw new Error('Resolved preset path escaped Foundry configuration directory.');
  }
  return { configDir, presetPath };
}

/**
 * Expands common home-directory prefixes (~, %USERPROFILE%, $env:USERPROFILE, $HOME)
 * safely without invoking a shell.
 */
export function expandUserHomePath(rawPath: string): string {
  const trimmed = (rawPath || '').trim().replace(/^["']|["']$/g, '');
  if (!trimmed) return '';
  const home = os.homedir();
  if (trimmed === '~') return home;
  if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
    return path.resolve(home, trimmed.slice(2));
  }
  const envHomeMatch = trimmed.match(/^(?:\$env:USERPROFILE|%USERPROFILE%|\$HOME|\$\{HOME\})(?:[\\/](.*))?$/i);
  if (envHomeMatch) {
    const rest = envHomeMatch[1] || '';
    return rest ? path.resolve(home, rest) : home;
  }
  return path.resolve(trimmed);
}

function findExecutableOnPath(candidates: string[]): string | null {
  const pathEnv = process.env.PATH || '';
  const sep = process.platform === 'win32' ? ';' : ':';
  const dirs = pathEnv
    .split(sep)
    .map((d) => d.trim().replace(/^"|"$/g, ''))
    .filter(Boolean);

  for (const name of candidates) {
    for (const dir of dirs) {
      const full = path.join(dir, name);
      try {
        const stat = fs.statSync(full);
        if (!stat.isFile()) continue;
        if (process.platform !== 'win32') {
          fs.accessSync(full, fs.constants.X_OK);
        }
        return full;
      } catch {
        // continue scanning PATH
      }
    }
  }
  return null;
}

function detectLlamaBinary(): string | null {
  const candidates =
    process.platform === 'win32'
      ? ['llama-server.exe', 'llama.exe']
      : ['llama-server', 'llama'];
  return findExecutableOnPath(candidates);
}

function resolveRequestedBinary(requestedPath: string): {
  binary: string | null;
  error?: string;
} {
  const trimmed = (requestedPath || '').trim();
  if (!trimmed) {
    const detected = detectLlamaBinary();
    if (!detected) {
      return {
        binary: null,
        error:
          'Could not find llama-server (or llama) on PATH. Install llama.cpp or specify the full path to llama-server.',
      };
    }
    return { binary: detected };
  }

  if (!isAllowedLlamaBinaryName(trimmed)) {
    return {
      binary: null,
      error: 'Binary must be llama-server (or llama) executable.',
    };
  }

  if (trimmed.includes('/') || trimmed.includes('\\')) {
    const expanded = expandUserHomePath(trimmed);
    try {
      if (!fs.statSync(expanded).isFile()) {
        return { binary: null, error: `Configured binary path is not a file: ${expanded}` };
      }
    } catch {
      return {
        binary: null,
        error: `Configured binary not found: ${expanded}`,
      };
    }
    return { binary: expanded };
  }

  const found = findExecutableOnPath([trimmed]);
  if (!found) {
    return {
      binary: null,
      error: `Executable "${trimmed}" was not found on PATH.`,
    };
  }
  return { binary: found };
}

function resolveUpstreamLlamaOrigin(req: express.Request): string | null {
  const rawHeader = req.header('x-openai-url') || (req.query.url as string | undefined);
  const safeBase = normalizeSafeOpenAiBase(rawHeader, 'http://127.0.0.1:8080/v1');
  if (!safeBase) return null;
  return deriveLlamaServerOrigin(safeBase);
}

function buildUpstreamAuthHeaders(): Record<string, string> {
  const apiKey = (process.env.OPENAI_COMPAT_API_KEY || '').trim();
  const headers: Record<string, string> = {};
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  return headers;
}

export function createLlamaCppRouter() {
  const router = express.Router();
  const { presetPath: initialPresetPath } = getManagedPresetPath();

  const runtime: ManagedLlamaRuntime = {
    child: null,
    pid: null,
    binary: null,
    endpoint: 'http://127.0.0.1:8080/v1',
    presetPath: initialPresetPath,
    startedAt: null,
    lastExitCode: null,
    lastError: null,
    recentLogs: [],
    commandPreview: '',
  };

  const appendLogChunk = (chunk: Buffer | string) => {
    const text = chunk.toString('utf8');
    for (const rawLine of text.split(/\r?\n/)) {
      const line = rawLine.trimEnd();
      if (!line) continue;
      runtime.recentLogs.push(line.slice(0, 400));
      if (runtime.recentLogs.length > MAX_LOG_LINES) {
        runtime.recentLogs.splice(0, runtime.recentLogs.length - MAX_LOG_LINES);
      }
    }
  };

  const stopManagedProcess = async (): Promise<void> => {
    const proc = runtime.child;
    if (!proc) return;
    runtime.child = null;
    runtime.pid = null;
    runtime.startedAt = null;
    if (proc.exitCode !== null || proc.killed) return;

    await new Promise<void>((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        clearTimeout(killTimer);
        resolve();
      };
      proc.once('exit', done);
      proc.once('error', done);
      try {
        proc.kill('SIGTERM');
      } catch {
        done();
        return;
      }
      const killTimer = setTimeout(() => {
        try {
          if (proc.exitCode === null) proc.kill('SIGKILL');
        } catch {
          // already gone
        }
        done();
      }, 3000);
    });
  };

  const cleanupSync = () => {
    const proc = runtime.child;
    if (proc && proc.exitCode === null && !proc.killed) {
      try {
        proc.kill('SIGTERM');
      } catch {
        // ignore during process exit
      }
    }
  };
  process.once('exit', cleanupSync);
  process.once('SIGINT', cleanupSync);
  process.once('SIGTERM', cleanupSync);

  const buildStatusPayload = (configOverride?: Partial<LlamaCppServerConfig>): LlamaCppManagedStatus => {
    const detectedBinary = detectLlamaBinary();
    const { presetPath } = getManagedPresetPath();
    const normalized = normalizeLlamaCppConfig(configOverride);
    const previewBinary = normalized.binaryPath || detectedBinary || 'llama-server';
    const previewModelsDir = normalized.modelsDir
      ? expandUserHomePath(normalized.modelsDir)
      : '';
    const previewArgs = buildLlamaServerArgs(
      normalized,
      previewModelsDir,
      presetPath,
      isUnifiedLlamaCliBinary(previewBinary)
    );
    const isRunning = Boolean(runtime.child && runtime.child.exitCode === null && !runtime.child.killed);
    return {
      running: isRunning,
      pid: isRunning ? runtime.pid : null,
      binary: runtime.binary,
      detectedBinary,
      endpoint: isRunning ? runtime.endpoint : `http://${normalized.host}:${normalized.port}/v1`,
      presetPath,
      startedAt: isRunning ? runtime.startedAt : null,
      lastExitCode: runtime.lastExitCode,
      lastError: runtime.lastError,
      recentLogs: [...runtime.recentLogs],
      commandPreview:
        isRunning && runtime.commandPreview
          ? runtime.commandPreview
          : formatLlamaServerCommandPreview(previewBinary, previewArgs),
    };
  };

  const writePresetFile = (rawConfig: Partial<LlamaCppServerConfig> | undefined) => {
    const normalized = normalizeLlamaCppConfig(rawConfig);
    const { configDir, presetPath } = getManagedPresetPath();
    fs.mkdirSync(configDir, { recursive: true });
    const iniContent = serializeLlamaPresetIni(normalized);
    fs.writeFileSync(presetPath, iniContent, { encoding: 'utf8', mode: 0o600 });
    const detectedBinary = detectLlamaBinary();
    const previewBinary = normalized.binaryPath || detectedBinary || 'llama-server';
    const resolvedModelsDir = expandUserHomePath(normalized.modelsDir);
    const args = buildLlamaServerArgs(
      normalized,
      resolvedModelsDir,
      presetPath,
      isUnifiedLlamaCliBinary(previewBinary)
    );
    return {
      normalized,
      presetPath,
      iniContent,
      resolvedModelsDir,
      commandPreview: formatLlamaServerCommandPreview(previewBinary, args),
    };
  };

  // --- Proxy Routes for llama-server Router API (/props, /models, /models/load, /models/unload) ---

  router.get('/props', async (req, res) => {
    const origin = resolveUpstreamLlamaOrigin(req);
    if (!origin) {
      res.status(400).json({ ok: false, error: 'Invalid llama.cpp server URL.' });
      return;
    }
    const model = typeof req.query.model === 'string' ? req.query.model.trim() : '';
    const query = model ? `?model=${encodeURIComponent(model)}` : '';
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      const upstream = await fetch(`${origin}/props${query}`, {
        method: 'GET',
        headers: buildUpstreamAuthHeaders(),
        signal: controller.signal,
        redirect: 'error',
      });
      clearTimeout(timer);
      const text = await upstream.text();
      if (!upstream.ok) {
        res.status(upstream.status).json({
          ok: false,
          error: text || `Upstream /props returned HTTP ${upstream.status}`,
        });
        return;
      }
      res.status(200).type('application/json').send(text);
    } catch (err) {
      clearTimeout(timer);
      res.status(502).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Unable to reach llama-server /props',
      });
    }
  });

  router.get('/models', async (req, res) => {
    const origin = resolveUpstreamLlamaOrigin(req);
    if (!origin) {
      res.status(400).json({ ok: false, error: 'Invalid llama.cpp server URL.' });
      return;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      let upstream = await fetch(`${origin}/models`, {
        method: 'GET',
        headers: buildUpstreamAuthHeaders(),
        signal: controller.signal,
        redirect: 'error',
      });
      if (upstream.status === 404) {
        upstream = await fetch(`${origin}/v1/models`, {
          method: 'GET',
          headers: buildUpstreamAuthHeaders(),
          signal: controller.signal,
          redirect: 'error',
        });
      }
      clearTimeout(timer);
      const text = await upstream.text();
      if (!upstream.ok) {
        res.status(upstream.status).json({
          ok: false,
          error: text || `Upstream /models returned HTTP ${upstream.status}`,
        });
        return;
      }
      res.status(200).type('application/json').send(text);
    } catch (err) {
      clearTimeout(timer);
      res.status(502).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Unable to reach llama-server /models',
      });
    }
  });

  router.post('/models/load', async (req, res) => {
    const origin = resolveUpstreamLlamaOrigin(req);
    if (!origin) {
      res.status(400).json({ ok: false, error: 'Invalid llama.cpp server URL.' });
      return;
    }
    const model = typeof req.body?.model === 'string' ? req.body.model.trim() : '';
    if (!model || model.length > 512 || /[\r\n\0]/.test(model)) {
      res.status(400).json({ ok: false, error: 'Valid model identifier is required.' });
      return;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 120_000);
    try {
      const upstream = await fetch(`${origin}/models/load`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...buildUpstreamAuthHeaders() },
        body: JSON.stringify({ model }),
        signal: controller.signal,
        redirect: 'error',
      });
      clearTimeout(timer);
      const text = await upstream.text();
      if (!upstream.ok) {
        res.status(upstream.status).json({
          ok: false,
          error: text || `llama-server /models/load returned HTTP ${upstream.status}`,
        });
        return;
      }
      res.status(200).type('application/json').send(text || JSON.stringify({ ok: true }));
    } catch (err) {
      clearTimeout(timer);
      res.status(502).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Failed to load model on llama-server',
      });
    }
  });

  router.post('/models/unload', async (req, res) => {
    const origin = resolveUpstreamLlamaOrigin(req);
    if (!origin) {
      res.status(400).json({ ok: false, error: 'Invalid llama.cpp server URL.' });
      return;
    }
    const model = typeof req.body?.model === 'string' ? req.body.model.trim() : '';
    if (!model || model.length > 512 || /[\r\n\0]/.test(model)) {
      res.status(400).json({ ok: false, error: 'Valid model identifier is required.' });
      return;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15_000);
    try {
      const upstream = await fetch(`${origin}/models/unload`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...buildUpstreamAuthHeaders() },
        body: JSON.stringify({ model }),
        signal: controller.signal,
        redirect: 'error',
      });
      clearTimeout(timer);
      const text = await upstream.text();
      if (!upstream.ok) {
        res.status(upstream.status).json({
          ok: false,
          error: text || `llama-server /models/unload returned HTTP ${upstream.status}`,
        });
        return;
      }
      res.status(200).type('application/json').send(text || JSON.stringify({ ok: true }));
    } catch (err) {
      clearTimeout(timer);
      res.status(502).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Failed to unload model on llama-server',
      });
    }
  });

  // --- Managed llama-server Process & models.ini Preset Routes ---

  router.post('/server/status', (req, res) => {
    try {
      const status = buildStatusPayload(req.body?.config);
      res.status(200).json({ ok: true, status });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Unable to read llama-server status',
      });
    }
  });

  router.post('/server/preset', (req, res) => {
    try {
      const result = writePresetFile(req.body?.config);
      res.status(200).json({
        ok: true,
        presetPath: result.presetPath,
        iniContent: result.iniContent,
        commandPreview: result.commandPreview,
      });
    } catch (err) {
      res.status(400).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Unable to write models.ini preset',
      });
    }
  });

  const handleStartOrRestart = async (req: express.Request, res: express.Response, restart: boolean) => {
    try {
      const normalized = normalizeLlamaCppConfig(req.body?.config);
      const resolvedModelsDir = expandUserHomePath(normalized.modelsDir);

      if (!resolvedModelsDir || !fs.existsSync(resolvedModelsDir)) {
        runtime.lastError = `Models folder does not exist: ${resolvedModelsDir || '(empty)'}`;
        res.status(400).json({
          ok: false,
          error: runtime.lastError,
          status: buildStatusPayload(normalized),
        });
        return;
      }

      const stat = fs.statSync(resolvedModelsDir);
      if (!stat.isDirectory()) {
        runtime.lastError = `Models path is not a folder: ${resolvedModelsDir}`;
        res.status(400).json({
          ok: false,
          error: runtime.lastError,
          status: buildStatusPayload(normalized),
        });
        return;
      }

      if (isSensitiveSystemDirectory(resolvedModelsDir)) {
        runtime.lastError = 'Refusing to scan a protected system directory for models.';
        res.status(400).json({
          ok: false,
          error: runtime.lastError,
          status: buildStatusPayload(normalized),
        });
        return;
      }

      const binCheck = resolveRequestedBinary(normalized.binaryPath);
      if (!binCheck.binary) {
        runtime.lastError = binCheck.error || 'llama-server executable not found.';
        res.status(400).json({
          ok: false,
          error: runtime.lastError,
          status: buildStatusPayload(normalized),
        });
        return;
      }

      if (restart && runtime.child) {
        await stopManagedProcess();
      } else if (runtime.child && runtime.child.exitCode === null && !runtime.child.killed) {
        writePresetFile(normalized);
        res.status(200).json({ ok: true, status: buildStatusPayload(normalized) });
        return;
      }

      const { presetPath } = writePresetFile(normalized);

      const args = buildLlamaServerArgs(
        normalized,
        resolvedModelsDir,
        presetPath,
        isUnifiedLlamaCliBinary(binCheck.binary)
      );

      runtime.recentLogs = [];
      runtime.lastError = null;
      runtime.lastExitCode = null;
      runtime.binary = binCheck.binary;
      runtime.endpoint = `http://${normalized.host}:${normalized.port}/v1`;
      runtime.presetPath = presetPath;
      runtime.commandPreview = formatLlamaServerCommandPreview(binCheck.binary, args);

      const child = spawn(binCheck.binary, args, {
        shell: false,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: buildSafeSubprocessEnv(),
        windowsHide: true,
      });

      runtime.child = child;
      runtime.pid = child.pid ?? null;
      runtime.startedAt = Date.now();

      child.stdout?.on('data', appendLogChunk);
      child.stderr?.on('data', appendLogChunk);

      let earlyError: string | null = null;
      child.on('error', (err) => {
        earlyError = err.message;
        runtime.lastError = err.message;
        if (runtime.child === child) {
          runtime.child = null;
          runtime.pid = null;
        }
      });
      child.on('exit', (code) => {
        runtime.lastExitCode = code;
        if (code && code !== 0) {
          const tail = runtime.recentLogs.slice(-3).join(' | ');
          runtime.lastError = tail || `llama-server exited with code ${code}`;
        }
        if (runtime.child === child) {
          runtime.child = null;
          runtime.pid = null;
        }
      });

      // Wait briefly to catch immediate launch failures (bad flags, port in use, missing DLL)
      await new Promise((r) => setTimeout(r, 650));

      if (earlyError || child.exitCode !== null) {
        res.status(500).json({
          ok: false,
          error: earlyError || runtime.lastError || `llama-server exited immediately (code ${child.exitCode})`,
          status: buildStatusPayload(normalized),
        });
        return;
      }

      res.status(200).json({ ok: true, status: buildStatusPayload(normalized) });
    } catch (err) {
      runtime.lastError = err instanceof Error ? err.message : 'Failed to start llama-server';
      res.status(500).json({
        ok: false,
        error: runtime.lastError,
        status: buildStatusPayload(req.body?.config),
      });
    }
  };

  router.post('/server/start', (req, res) => {
    void handleStartOrRestart(req, res, false);
  });

  router.post('/server/restart', (req, res) => {
    void handleStartOrRestart(req, res, true);
  });

  router.post('/server/stop', async (_req, res) => {
    try {
      await stopManagedProcess();
      res.status(200).json({ ok: true, status: buildStatusPayload() });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Failed to stop llama-server',
      });
    }
  });

  return router;
}
