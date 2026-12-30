import { spawn, type ChildProcess } from 'child_process';
import express from 'express';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { buildSafeSubprocessEnv, normalizeSafeOpenAiBase } from '../lib/localSecurity';
import { isSensitiveSystemDirectory } from '../lib/workspacePaths';
import {
  buildLlamaServerArgs,
  deriveLlamaServerOrigin,
  formatLlamaServerCommandPreview,
  formatLoopbackUrl,
  generateLlamaLaunchScript,
  isAllowedLlamaBinaryName,
  isUnifiedLlamaCliBinary,
  normalizeLlamaCppConfig,
  serializeLlamaPresetIni,
  type LlamaCppManagedStatus,
  type LlamaCppScannedCapability,
  type LlamaCppServerConfig,
  type LlamaCppServerState,
} from '../../src/utils/llamaCppManager';
import {
  findMatchingMmprojFile,
  isMmprojFilename,
  readGgufHeaderFromFile,
} from '../../src/utils/ggufMetadata';

const MAX_LOG_LINES = 80;

interface ManagedLlamaRuntime {
  child: ChildProcess | null;
  state: LlamaCppServerState;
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

function getManagedPresetPath(): { configDir: string; presetPath: string; configPath: string } {
  const configDir = getManagedConfigDir();
  const presetPath = path.resolve(configDir, 'llama-models.ini');
  const configPath = path.resolve(configDir, 'llama-server-config.json');
  if (!presetPath.startsWith(configDir + path.sep) || !configPath.startsWith(configDir + path.sep)) {
    throw new Error('Resolved preset path escaped Foundry configuration directory.');
  }
  return { configDir, presetPath, configPath };
}

function loadSavedLlamaConfigFromDisk(): LlamaCppServerConfig | null {
  try {
    const { configPath } = getManagedPresetPath();
    if (!fs.existsSync(configPath)) return null;
    const raw = fs.readFileSync(configPath, 'utf8');
    const parsed = JSON.parse(raw) as Partial<LlamaCppServerConfig>;
    if (!parsed || typeof parsed !== 'object') return null;
    return normalizeLlamaCppConfig(parsed);
  } catch {
    return null;
  }
}

async function probeLlamaServerReady(host: string, port: number, timeoutMs = 1000): Promise<boolean> {
  const origin = formatLoopbackUrl(host, port, '');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    let res = await fetch(`${origin}/health`, {
      method: 'GET',
      signal: controller.signal,
      redirect: 'error',
    });
    if (res.status === 404) {
      res = await fetch(`${origin}/models`, {
        method: 'GET',
        signal: controller.signal,
        redirect: 'error',
      });
    }
    clearTimeout(timer);
    return res.ok || res.status === 503;
  } catch {
    clearTimeout(timer);
    return false;
  }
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

export function createLlamaCppController() {
  const router = express.Router();
  const { presetPath: initialPresetPath } = getManagedPresetPath();

  const runtime: ManagedLlamaRuntime = {
    child: null,
    state: 'stopped',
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

  const buildStatusPayload = (
    configOverride?: Partial<LlamaCppServerConfig>,
    externalDetected = false
  ): LlamaCppManagedStatus => {
    const detectedBinary = detectLlamaBinary();
    const { presetPath } = getManagedPresetPath();
    const savedOnDisk = loadSavedLlamaConfigFromDisk();
    const effectiveInput = configOverride || savedOnDisk || undefined;
    const normalized = normalizeLlamaCppConfig(effectiveInput);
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
    const childAlive = Boolean(runtime.child && runtime.child.exitCode === null && !runtime.child.killed);
    let state: LlamaCppServerState = 'stopped';
    if (childAlive) {
      state = runtime.state === 'starting' ? 'starting' : 'running';
    } else if (externalDetected || runtime.state === 'external') {
      state = 'external';
    }
    const isRunning = state === 'running' || state === 'starting' || state === 'external';
    return {
      running: isRunning,
      state,
      hasSavedConfig: Boolean(savedOnDisk),
      pid: childAlive ? runtime.pid : null,
      binary: childAlive ? runtime.binary : null,
      detectedBinary,
      endpoint: childAlive ? runtime.endpoint : formatLoopbackUrl(normalized.host, normalized.port, '/v1'),
      presetPath,
      startedAt: childAlive ? runtime.startedAt : null,
      lastExitCode: runtime.lastExitCode,
      lastError: runtime.lastError,
      recentLogs: [...runtime.recentLogs],
      commandPreview:
        childAlive && runtime.commandPreview
          ? runtime.commandPreview
          : formatLlamaServerCommandPreview(previewBinary, previewArgs),
    };
  };

  const writePresetFile = (
    rawConfig: Partial<LlamaCppServerConfig> | undefined,
    alsoSaveJson = true
  ) => {
    const normalized = normalizeLlamaCppConfig(rawConfig);
    const { configDir, presetPath, configPath } = getManagedPresetPath();
    fs.mkdirSync(configDir, { recursive: true });
    const iniContent = serializeLlamaPresetIni(normalized);
    fs.writeFileSync(presetPath, iniContent, { encoding: 'utf8', mode: 0o600 });
    if (alsoSaveJson) {
      fs.writeFileSync(configPath, `${JSON.stringify(normalized, null, 2)}\n`, {
        encoding: 'utf8',
        mode: 0o600,
      });
    }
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
      configPath,
      iniContent,
      resolvedModelsDir,
      commandPreview: formatLlamaServerCommandPreview(previewBinary, args),
    };
  };

  // --- Upfront GGUF Header & mmproj Capability Scanner (zero VRAM) ---

  const collectGgufFiles = (rootDir: string, maxDepth = 3, maxFiles = 200): string[] => {
    const found: string[] = [];
    const walk = (dir: string, depth: number) => {
      if (depth > maxDepth || found.length >= maxFiles) return;
      let dirents: fs.Dirent[];
      try {
        dirents = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const d of dirents) {
        if (found.length >= maxFiles) break;
        if (d.name.startsWith('.') || d.name === 'node_modules') continue;
        const full = path.join(dir, d.name);
        if (d.isDirectory()) {
          walk(full, depth + 1);
          continue;
        }
        if (!d.name.toLowerCase().endsWith('.gguf')) continue;
        if (d.isFile()) {
          found.push(full);
          continue;
        }
        if (d.isSymbolicLink()) {
          try {
            const target = fs.realpathSync(full);
            if (target.toLowerCase().endsWith('.gguf') && !isSensitiveSystemDirectory(path.dirname(target))) {
              if (fs.statSync(target).isFile()) found.push(full);
            }
          } catch {
            // ignore broken symlink
          }
        }
      }
    };
    walk(rootDir, 0);
    return found;
  };

  router.post('/capabilities', (req, res) => {
    try {
      const entries: LlamaCppScannedCapability[] = [];
      const seenPaths = new Set<string>();
      const rawModelsDir = typeof req.body?.modelsDir === 'string' ? req.body.modelsDir.trim() : '';

      const inspectModelFile = (
        id: string,
        filePath: string,
        mmprojFiles: string[],
        modelsInSameDirCount: number
      ) => {
        const resolved = path.resolve(filePath);
        if (seenPaths.has(resolved)) return;
        if (!resolved.toLowerCase().endsWith('.gguf')) return;
        if (isSensitiveSystemDirectory(path.dirname(resolved))) return;
        let stat: fs.Stats;
        try {
          stat = fs.statSync(resolved);
          if (!stat.isFile()) return;
        } catch {
          return;
        }
        seenPaths.add(resolved);
        const header = readGgufHeaderFromFile(resolved);
        const matchedMmproj = findMatchingMmprojFile(resolved, mmprojFiles, modelsInSameDirCount);
        const isVision = Boolean(header.hasVisionKeys || matchedMmproj);
        entries.push({
          id,
          fileName: path.basename(resolved),
          sizeBytes: stat.size,
          ...(isVision ? { isVision: true } : {}),
          ...(matchedMmproj ? { hasMmproj: true } : {}),
          ...(header.chatTemplate ? { chatTemplate: header.chatTemplate } : {}),
          ...(header.nCtxTrain ? { nCtxTrain: header.nCtxTrain } : {}),
          ...(header.architecture ? { architecture: header.architecture } : {}),
          ...(header.parameterSize ? { parameterSize: header.parameterSize } : {}),
        });
      };

      if (rawModelsDir) {
        const resolvedDir = expandUserHomePath(rawModelsDir);
        if (
          resolvedDir &&
          fs.existsSync(resolvedDir) &&
          !isSensitiveSystemDirectory(resolvedDir) &&
          fs.statSync(resolvedDir).isDirectory()
        ) {
          const allGguf = collectGgufFiles(resolvedDir);
          const mmprojFiles = allGguf.filter((f) => isMmprojFilename(f));
          const modelFiles = allGguf.filter(
            (f) => !isMmprojFilename(f) && !/-\d{5}-of-\d{5}\.gguf$/i.test(f)
          );
          // Also include first shard of split GGUFs (00001-of-XXXXX)
          for (const f of allGguf) {
            if (/-00001-of-\d{5}\.gguf$/i.test(f)) modelFiles.push(f);
          }
          const dirCounts = new Map<string, number>();
          for (const mf of modelFiles) {
            const d = path.dirname(mf);
            dirCounts.set(d, (dirCounts.get(d) || 0) + 1);
          }
          for (const mf of modelFiles) {
            const relId = path.relative(resolvedDir, mf).replace(/\\/g, '/');
            inspectModelFile(relId, mf, mmprojFiles, dirCounts.get(path.dirname(mf)) || 1);
          }
        }
      }

      // Inspect explicit modelPaths (e.g. from llama-server /props model_path when modelsDir is unset)
      const rawModelPaths = req.body?.modelPaths;
      if (rawModelPaths && typeof rawModelPaths === 'object' && !Array.isArray(rawModelPaths)) {
        const pairs = Object.entries(rawModelPaths as Record<string, unknown>).slice(0, 32);
        for (const [modelId, rawPath] of pairs) {
          if (typeof rawPath !== 'string' || !rawPath.trim()) continue;
          const expanded = expandUserHomePath(rawPath);
          if (!expanded.toLowerCase().endsWith('.gguf')) continue;
          const parentDir = path.dirname(expanded);
          if (isSensitiveSystemDirectory(parentDir) || !fs.existsSync(parentDir)) continue;
          let siblingFiles: string[] = [];
          try {
            siblingFiles = fs
              .readdirSync(parentDir, { withFileTypes: true })
              .filter((d) => (d.isFile() || d.isSymbolicLink()) && d.name.toLowerCase().endsWith('.gguf'))
              .map((d) => path.join(parentDir, d.name));
          } catch {
            siblingFiles = [];
          }
          const mmprojFiles = siblingFiles.filter((f) => isMmprojFilename(f));
          const nonMmprojCount = siblingFiles.filter((f) => !isMmprojFilename(f)).length || 1;
          inspectModelFile(modelId.trim() || path.basename(expanded), expanded, mmprojFiles, nonMmprojCount);
        }
      }

      res.status(200).json({ ok: true, entries });
    } catch (err) {
      res.status(500).json({
        ok: false,
        entries: [],
        error: err instanceof Error ? err.message : 'Unable to scan GGUF model capabilities',
      });
    }
  });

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

  router.post('/server/status', async (req, res) => {
    try {
      const cfg = req.body?.config || loadSavedLlamaConfigFromDisk() || undefined;
      const normalized = normalizeLlamaCppConfig(cfg);
      const childAlive = Boolean(runtime.child && runtime.child.exitCode === null && !runtime.child.killed);
      let externalDetected = false;
      if (!childAlive) {
        externalDetected = await probeLlamaServerReady(normalized.host, normalized.port, 450);
        runtime.state = externalDetected ? 'external' : 'stopped';
      }
      const status = buildStatusPayload(cfg, externalDetected);
      res.status(200).json({ ok: true, status });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Unable to read llama-server status',
      });
    }
  });

  router.post('/server/save-config', (req, res) => {
    try {
      const result = writePresetFile(req.body?.config, true);
      res.status(200).json({
        ok: true,
        config: result.normalized,
        presetPath: result.presetPath,
        commandPreview: result.commandPreview,
        status: buildStatusPayload(result.normalized),
      });
    } catch (err) {
      res.status(400).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Unable to save llama.cpp settings',
      });
    }
  });

  router.post('/server/preset', (req, res) => {
    try {
      const result = writePresetFile(req.body?.config, true);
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

  const handleExportScript = (req: express.Request, res: express.Response) => {
    try {
      const rawPlatform = String(
        req.body?.platform || req.query.platform || (process.platform === 'win32' ? 'win' : 'unix')
      ).toLowerCase();
      const platform: 'win' | 'unix' = rawPlatform === 'win' || rawPlatform === 'windows' || rawPlatform === 'bat' ? 'win' : 'unix';
      const rawCfg = req.body?.config || loadSavedLlamaConfigFromDisk() || undefined;
      const normalized = normalizeLlamaCppConfig(rawCfg);
      const { presetPath } = getManagedPresetPath();
      const detectedBinary = detectLlamaBinary();
      const binary = normalized.binaryPath || detectedBinary || (platform === 'win' ? 'llama-server.exe' : 'llama-server');
      const modelsDir = expandUserHomePath(normalized.modelsDir);
      const script = generateLlamaLaunchScript(normalized, {
        platform,
        binary,
        modelsDir,
        presetPath,
      });
      res.status(200).json({ ok: true, ...script });
    } catch (err) {
      res.status(400).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Unable to generate launch script',
      });
    }
  };

  router.get('/server/export-script', handleExportScript);
  router.post('/server/export-script', handleExportScript);

  type LaunchResult = {
    ok: boolean;
    statusCode: number;
    adopted?: boolean;
    error?: string;
    status: LlamaCppManagedStatus;
  };
  let startInFlight: Promise<LaunchResult> | null = null;

  const launchOrAdoptManagedServerImpl = async (
    rawConfig: Partial<LlamaCppServerConfig> | undefined,
    restart: boolean
  ): Promise<LaunchResult> => {
    const resolvedInput =
      rawConfig && Object.keys(rawConfig).length > 0 ? rawConfig : loadSavedLlamaConfigFromDisk();
    if (!resolvedInput) {
      const msg =
        'No saved llama.cpp settings found yet. Configure your models folder in Settings → llama.cpp first.';
      runtime.lastError = msg;
      return { ok: false, statusCode: 400, error: msg, status: buildStatusPayload() };
    }

    const normalized = normalizeLlamaCppConfig(resolvedInput);
    const resolvedModelsDir = expandUserHomePath(normalized.modelsDir);

    if (!restart && runtime.child && runtime.child.exitCode === null && !runtime.child.killed) {
      writePresetFile(normalized, true);
      return { ok: true, statusCode: 200, status: buildStatusPayload(normalized) };
    }

    // If not restarting, adopt an already-running loopback llama-server instead of failing on port-in-use
    if (!restart) {
      const alreadyListening = await probeLlamaServerReady(normalized.host, normalized.port, 800);
      if (alreadyListening) {
        runtime.state = 'external';
        runtime.lastError = null;
        runtime.endpoint = formatLoopbackUrl(normalized.host, normalized.port, '/v1');
        try {
          writePresetFile(normalized, true);
        } catch {
          // ignore preset write error when adopting external instance
        }
        return {
          ok: true,
          statusCode: 200,
          adopted: true,
          status: buildStatusPayload(normalized, true),
        };
      }
    }

    if (!resolvedModelsDir || !fs.existsSync(resolvedModelsDir)) {
      runtime.lastError = `Models folder does not exist: ${resolvedModelsDir || '(empty)'}`;
      return { ok: false, statusCode: 400, error: runtime.lastError, status: buildStatusPayload(normalized) };
    }

    const stat = fs.statSync(resolvedModelsDir);
    if (!stat.isDirectory()) {
      runtime.lastError = `Models path is not a folder: ${resolvedModelsDir}`;
      return { ok: false, statusCode: 400, error: runtime.lastError, status: buildStatusPayload(normalized) };
    }

    if (isSensitiveSystemDirectory(resolvedModelsDir)) {
      runtime.lastError = 'Refusing to scan a protected system directory for models.';
      return { ok: false, statusCode: 400, error: runtime.lastError, status: buildStatusPayload(normalized) };
    }

    const binCheck = resolveRequestedBinary(normalized.binaryPath);
    if (!binCheck.binary) {
      runtime.lastError = binCheck.error || 'llama-server executable not found.';
      return { ok: false, statusCode: 400, error: runtime.lastError, status: buildStatusPayload(normalized) };
    }

    if (restart && runtime.child) {
      await stopManagedProcess();
    }

    const { presetPath } = writePresetFile(normalized, true);

    const args = buildLlamaServerArgs(
      normalized,
      resolvedModelsDir,
      presetPath,
      isUnifiedLlamaCliBinary(binCheck.binary)
    );

    runtime.recentLogs = [];
    runtime.lastError = null;
    runtime.lastExitCode = null;
    runtime.state = 'starting';
    runtime.binary = binCheck.binary;
    runtime.endpoint = formatLoopbackUrl(normalized.host, normalized.port, '/v1');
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
        runtime.state = 'stopped';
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
        runtime.state = 'stopped';
      }
    });

    // Poll /health for real readiness (up to 15s), exiting immediately on crash
    const deadline = Date.now() + 15_000;
    let ready = false;
    while (Date.now() < deadline) {
      if (earlyError || child.exitCode !== null) break;
      ready = await probeLlamaServerReady(normalized.host, normalized.port, 500);
      if (ready) break;
      await new Promise((r) => setTimeout(r, 300));
    }

    if (earlyError || child.exitCode !== null) {
      runtime.state = 'stopped';
      return {
        ok: false,
        statusCode: 500,
        error: earlyError || runtime.lastError || `llama-server exited immediately (code ${child.exitCode})`,
        status: buildStatusPayload(normalized),
      };
    }

    if (ready && runtime.child === child) {
      runtime.state = 'running';
    }

    return { ok: true, statusCode: 200, status: buildStatusPayload(normalized) };
  };

  const launchOrAdoptManagedServer = async (
    rawConfig: Partial<LlamaCppServerConfig> | undefined,
    restart: boolean
  ): Promise<LaunchResult> => {
    if (startInFlight) {
      if (!restart) {
        return startInFlight;
      }
      await startInFlight.catch(() => {});
    }
    const promise = launchOrAdoptManagedServerImpl(rawConfig, restart).finally(() => {
      if (startInFlight === promise) {
        startInFlight = null;
      }
    });
    startInFlight = promise;
    return promise;
  };

  const handleStartOrRestart = async (req: express.Request, res: express.Response, restart: boolean) => {
    try {
      const result = await launchOrAdoptManagedServer(req.body?.config, restart);
      res.status(result.statusCode).json({
        ok: result.ok,
        ...(result.adopted ? { adopted: true } : {}),
        ...(result.error ? { error: result.error } : {}),
        status: result.status,
      });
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
      runtime.state = 'stopped';
      res.status(200).json({ ok: true, status: buildStatusPayload() });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Failed to stop llama-server',
      });
    }
  });

  const maybeAutoStartSavedLlamaCpp = async (): Promise<void> => {
    const saved = loadSavedLlamaConfigFromDisk();
    if (!saved || !saved.autoStartOnLaunch) return;
    try {
      const result = await launchOrAdoptManagedServer(saved, false);
      if (result.ok) {
        console.log(
          result.adopted
            ? `[llama.cpp] Adopted running llama-server at ${result.status.endpoint}`
            : `[llama.cpp] Auto-started llama-server at ${result.status.endpoint} (state: ${result.status.state})`
        );
      } else {
        console.warn(`[llama.cpp] Auto-start skipped: ${result.error}`);
      }
    } catch (err) {
      console.warn(
        `[llama.cpp] Auto-start failed: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  };

  return { router, maybeAutoStartSavedLlamaCpp };
}

export function createLlamaCppRouter() {
  return createLlamaCppController().router;
}
