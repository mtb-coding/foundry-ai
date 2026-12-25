export type LlamaCppFlashAttn = 'on' | 'off' | 'auto';
export type LlamaCppModelStatus = 'loaded' | 'loading' | 'unloaded' | 'unknown';

export interface LlamaCppModelPresetOverride {
  ctxSize?: number;
  gpuLayers?: number;
  flashAttn?: LlamaCppFlashAttn;
  temperature?: number;
}

export interface LlamaCppServerConfig {
  /** Optional explicit path or executable name (empty = auto-detect llama-server / llama on PATH). */
  binaryPath: string;
  /** Directory containing GGUF models for router mode (--models-dir). */
  modelsDir: string;
  /** Loopback bind host (always 127.0.0.1 / localhost / ::1). */
  host: string;
  /** TCP port for llama-server (default 8080). */
  port: number;
  /** Context window size (-c / ctx-size). Kept in sync with Foundry's numCtx setting. */
  ctxSize: number;
  /** Maximum models kept loaded simultaneously in router mode (--models-max). */
  modelsMax: number;
  /** Memory safety buffer in MiB per device (--models-memory-margin). */
  memoryMarginMb: number;
  /** Flash attention mode (-fa). */
  flashAttn: LlamaCppFlashAttn;
  /** GPU layer offload count (-ngl; 99 or -1 for full offload). */
  gpuLayers: number;
  /** Enable Jinja chat templates for native streaming tool calling (--jinja). */
  jinja: boolean;
  /** Automatically sync Foundry's Context Window (numCtx) from llama-server /props when connected. */
  autoSyncContext: boolean;
  /** Opt-in: automatically launch saved llama-server config when Foundry starts (default false). */
  autoStartOnLaunch: boolean;
  /** Optional per-model overrides written as [model-id] sections in models.ini. */
  modelPresets: Record<string, LlamaCppModelPresetOverride>;
}

export interface LlamaCppRouterModel {
  id: string;
  status: LlamaCppModelStatus;
  nCtx?: number;
  isVision?: boolean;
  supportsThinking?: boolean;
  args?: string[];
}

export interface LlamaCppPropsInfo {
  nCtx?: number;
  isVision?: boolean;
  modelAlias?: string;
  modelPath?: string;
  totalSlots?: number;
  chatTemplate?: string;
  chatTemplateCaps?: Record<string, boolean>;
  capabilities?: string[];
}

export interface LlamaCppScannedCapability {
  id: string;
  fileName: string;
  sizeBytes?: number;
  isVision?: boolean;
  hasMmproj?: boolean;
  chatTemplate?: string;
  nCtxTrain?: number;
  architecture?: string;
  parameterSize?: string;
}

function normalizeLlamaModelMatchKey(raw: string): string {
  const base = (raw || '').split(/[\\/]/).pop() || '';
  return base
    .toLowerCase()
    .replace(/\.gguf$/i, '')
    .replace(/-\d{5}-of-\d{5}$/i, '')
    .replace(/(?:^|[-_.])(?:model|f16|f32|bf16|q[2-8]_[a-z0-9_]+|iq[1-4]_[a-z0-9_]+|ud[-_]q[0-9a-z_]+)(?=$|[-_.])/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/**
 * Matches a llama-server model ID (e.g. `ornith-1.5-9b`, `ornith-1.5-9b.gguf`,
 * or `Author/Repo:Q4_K_M`) against entries returned by `/api/llamacpp/capabilities`.
 */
export function matchLlamaScannedCapability(
  modelId: string,
  entries: LlamaCppScannedCapability[]
): LlamaCppScannedCapability | undefined {
  const cleanId = (modelId || '').trim().toLowerCase();
  if (!cleanId || entries.length === 0) return undefined;
  const noExt = cleanId.replace(/\.gguf$/i, '');
  const baseId = (noExt.split(/[\\/]/).pop() || noExt).replace(/:\S+$/, '');

  for (const entry of entries) {
    const idLower = entry.id.toLowerCase();
    const idNoExt = idLower.replace(/\.gguf$/i, '');
    const fLower = entry.fileName.toLowerCase();
    const fNoExt = fLower.replace(/\.gguf$/i, '');
    if (
      idLower === cleanId ||
      idNoExt === noExt ||
      fLower === cleanId ||
      fNoExt === noExt ||
      fNoExt === baseId
    ) {
      return entry;
    }
  }

  const normId = normalizeLlamaModelMatchKey(cleanId);
  if (!normId) return undefined;
  for (const entry of entries) {
    if (normalizeLlamaModelMatchKey(entry.fileName) === normId) {
      return entry;
    }
  }
  return undefined;
}

export type DetectedLlamaThinkingEffort = 'off' | 'minimal' | 'low' | 'medium' | 'high';

export interface LlamaCppThinkingDetection {
  supportsThinking?: boolean;
  hasMultiLevelTemplate?: boolean;
  effortLevels?: DetectedLlamaThinkingEffort[];
}

export type LlamaCppServerState = 'stopped' | 'starting' | 'running' | 'external';

export interface LlamaCppManagedStatus {
  running: boolean;
  state?: LlamaCppServerState;
  hasSavedConfig?: boolean;
  pid: number | null;
  binary: string | null;
  detectedBinary: string | null;
  endpoint: string;
  presetPath: string;
  startedAt: number | null;
  lastExitCode: number | null;
  lastError: string | null;
  recentLogs: string[];
  commandPreview: string;
}

export const DEFAULT_LLAMACPP_CONFIG: LlamaCppServerConfig = {
  binaryPath: '',
  modelsDir: '~/llama-models',
  host: '127.0.0.1',
  port: 8080,
  ctxSize: 32768,
  modelsMax: 3,
  memoryMarginMb: 1024,
  flashAttn: 'on',
  gpuLayers: 99,
  jinja: true,
  autoSyncContext: true,
  autoStartOnLaunch: false,
  modelPresets: {},
};

const ALLOWED_LLAMA_BINARY_RE = /^llama(?:-server)?(?:\.exe)?$/i;
const ALLOWED_LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1']);

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

export function normalizeLlamaCppConfig(
  raw: Partial<LlamaCppServerConfig> | undefined,
  fallbackCtxSize?: number
): LlamaCppServerConfig {
  const base = raw || {};
  const defaultCtx = clampInt(fallbackCtxSize ?? DEFAULT_LLAMACPP_CONFIG.ctxSize, 32768, 512, 1_048_576);
  const rawHost = typeof base.host === 'string' ? base.host.trim().toLowerCase() : '';
  const host = ALLOWED_LOOPBACK_HOSTS.has(rawHost) ? rawHost : DEFAULT_LLAMACPP_CONFIG.host;
  const flashAttn: LlamaCppFlashAttn =
    base.flashAttn === 'off' || base.flashAttn === 'auto' || base.flashAttn === 'on'
      ? base.flashAttn
      : DEFAULT_LLAMACPP_CONFIG.flashAttn;

  const modelPresets: Record<string, LlamaCppModelPresetOverride> = {};
  if (base.modelPresets && typeof base.modelPresets === 'object' && !Array.isArray(base.modelPresets)) {
    for (const [rawModelId, rawOverride] of Object.entries(base.modelPresets)) {
      const cleanId = sanitizeIniSectionName(rawModelId);
      if (!cleanId || !rawOverride || typeof rawOverride !== 'object') continue;
      const entry: LlamaCppModelPresetOverride = {};
      if (rawOverride.ctxSize !== undefined && rawOverride.ctxSize !== null && String(rawOverride.ctxSize) !== '') {
        entry.ctxSize = clampInt(rawOverride.ctxSize, defaultCtx, 512, 1_048_576);
      }
      if (rawOverride.gpuLayers !== undefined && rawOverride.gpuLayers !== null && String(rawOverride.gpuLayers) !== '') {
        entry.gpuLayers = clampInt(rawOverride.gpuLayers, 99, -1, 999);
      }
      if (
        rawOverride.flashAttn === 'on' ||
        rawOverride.flashAttn === 'off' ||
        rawOverride.flashAttn === 'auto'
      ) {
        entry.flashAttn = rawOverride.flashAttn;
      }
      if (typeof rawOverride.temperature === 'number' && Number.isFinite(rawOverride.temperature)) {
        entry.temperature = Math.min(2, Math.max(0, Number(rawOverride.temperature.toFixed(2))));
      }
      if (Object.keys(entry).length > 0) {
        modelPresets[cleanId] = entry;
      }
    }
  }

  return {
    binaryPath: typeof base.binaryPath === 'string' ? base.binaryPath.trim() : '',
    modelsDir:
      typeof base.modelsDir === 'string' && base.modelsDir.trim()
        ? base.modelsDir.trim()
        : DEFAULT_LLAMACPP_CONFIG.modelsDir,
    host,
    port: clampInt(base.port, DEFAULT_LLAMACPP_CONFIG.port, 1024, 65535),
    ctxSize: clampInt(base.ctxSize ?? defaultCtx, defaultCtx, 512, 1_048_576),
    modelsMax: clampInt(base.modelsMax, DEFAULT_LLAMACPP_CONFIG.modelsMax, 0, 64),
    memoryMarginMb: clampInt(base.memoryMarginMb, DEFAULT_LLAMACPP_CONFIG.memoryMarginMb, 0, 131_072),
    flashAttn,
    gpuLayers: clampInt(base.gpuLayers, DEFAULT_LLAMACPP_CONFIG.gpuLayers, -1, 999),
    jinja: base.jinja !== false,
    autoSyncContext: base.autoSyncContext !== false,
    autoStartOnLaunch: base.autoStartOnLaunch === true,
    modelPresets,
  };
}

/**
 * Strips `/v1` (or `/v1/...`) from an OpenAI-compatible base URL so llama-server root
 * management endpoints (`/props`, `/models`, `/models/load`, `/models/unload`) can be queried.
 */
export function deriveLlamaServerOrigin(endpoint: string | undefined): string | null {
  const raw = (endpoint || '').trim().replace(/\/+$/, '');
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    if (parsed.username || parsed.password) return null;
    const strippedPath = parsed.pathname.replace(/\/v\d+(?:\/.*)?$/i, '').replace(/\/+$/, '');
    return `${parsed.origin}${strippedPath}`;
  } catch {
    return null;
  }
}

/**
 * Validates that a configured executable name or path refers strictly to `llama-server`
 * or `llama` (optional `.exe` on Windows), preventing arbitrary binary execution.
 */
export function isAllowedLlamaBinaryName(binary: string): boolean {
  const trimmed = (binary || '').trim();
  if (!trimmed || /[\r\n\0]/.test(trimmed)) return false;
  const parts = trimmed.split(/[\\/]/);
  const baseName = parts[parts.length - 1] || '';
  return ALLOWED_LLAMA_BINARY_RE.test(baseName);
}

/**
 * Returns true if the resolved executable is the unified `llama` CLI (which expects `serve` subcommand)
 * rather than the standalone `llama-server` binary.
 */
export function isUnifiedLlamaCliBinary(binary: string): boolean {
  const parts = (binary || '').trim().split(/[\\/]/);
  const baseName = (parts[parts.length - 1] || '').toLowerCase();
  return baseName === 'llama' || baseName === 'llama.exe';
}

export function sanitizeIniSectionName(raw: string): string {
  return String(raw || '')
    .replace(/[\r\n\0[\]]+/g, '')
    .trim();
}

export function sanitizeIniValue(raw: string | number | boolean): string {
  return String(raw)
    .replace(/[\r\n\0]+/g, ' ')
    .trim();
}

/**
 * Serializes Foundry's llama.cpp configuration into a valid llama-server `--models-preset` INI file.
 */
export function serializeLlamaPresetIni(config: LlamaCppServerConfig): string {
  const normalized = normalizeLlamaCppConfig(config);
  const lines: string[] = [
    '; Managed by Foundry — llama-server router presets',
    'version = 1',
    '',
    '[*]',
    `ctx-size = ${normalized.ctxSize}`,
    `flash-attn = ${normalized.flashAttn}`,
    `n-gpu-layers = ${normalized.gpuLayers}`,
    `jinja = ${normalized.jinja ? 'true' : 'false'}`,
  ];

  const modelIds = Object.keys(normalized.modelPresets).sort((a, b) => a.localeCompare(b));
  for (const modelId of modelIds) {
    const preset = normalized.modelPresets[modelId];
    if (!preset) continue;
    const sectionLines: string[] = [];
    if (typeof preset.ctxSize === 'number') {
      sectionLines.push(`ctx-size = ${preset.ctxSize}`);
    }
    if (typeof preset.gpuLayers === 'number') {
      sectionLines.push(`n-gpu-layers = ${preset.gpuLayers}`);
    }
    if (preset.flashAttn) {
      sectionLines.push(`flash-attn = ${preset.flashAttn}`);
    }
    if (typeof preset.temperature === 'number') {
      sectionLines.push(`temp = ${preset.temperature}`);
    }
    if (sectionLines.length > 0) {
      lines.push('', `[${sanitizeIniSectionName(modelId)}]`, ...sectionLines);
    }
  }

  return `${lines.join('\n')}\n`;
}

/**
 * Builds the exact safe argv array for spawning `llama-server` (or `llama serve`) in router mode.
 */
export function buildLlamaServerArgs(
  config: LlamaCppServerConfig,
  resolvedModelsDir: string,
  presetPath: string,
  useSubcommandServe = false
): string[] {
  const normalized = normalizeLlamaCppConfig(config);
  const args: string[] = [];
  if (useSubcommandServe) {
    args.push('serve');
  }
  if (resolvedModelsDir.trim()) {
    args.push('--models-dir', resolvedModelsDir.trim());
  }
  if (presetPath.trim()) {
    args.push('--models-preset', presetPath.trim());
  }
  args.push('--host', normalized.host);
  args.push('--port', String(normalized.port));
  args.push('-c', String(normalized.ctxSize));
  args.push('-fa', normalized.flashAttn);
  args.push('-ngl', String(normalized.gpuLayers));
  if (normalized.modelsMax > 0) {
    args.push('--models-max', String(normalized.modelsMax));
  }
  if (normalized.memoryMarginMb > 0) {
    args.push('--models-memory-margin', String(normalized.memoryMarginMb));
  }
  if (normalized.jinja) {
    args.push('--jinja');
  }
  return args;
}

function quoteArgForPreview(arg: string): string {
  if (!/[\s"'$`]/.test(arg)) return arg;
  return `"${arg.replace(/"/g, '\\"')}"`;
}

export function formatLlamaServerCommandPreview(binary: string, args: string[]): string {
  const safeBin = (binary || 'llama-server').trim() || 'llama-server';
  return [quoteArgForPreview(safeBin), ...args.map(quoteArgForPreview)].join(' ');
}

function stripControlChars(value: string): string {
  return String(value || '').replace(/[\r\n\0]+/g, ' ').trim();
}

/**
 * POSIX single-quote escaping: neutralizes `$()`, backticks, `;`, `&`, `|`, globs, and newlines.
 */
export function quotePosixArg(raw: string): string {
  const clean = stripControlChars(raw);
  return `'${clean.replace(/'/g, `'\\''`)}'`;
}

/**
 * Windows batch double-quote escaping: strips control chars and double quotes, escapes `%` as `%%`,
 * and removes cmd redirection/chaining chars if ever used outside a clean path.
 */
export function quoteWindowsBatchArg(raw: string): string {
  const clean = stripControlChars(raw)
    .replace(/"/g, '')
    .replace(/[%]/g, '%%')
    .replace(/[&|<>^!]/g, '');
  return `"${clean}"`;
}

export function formatLoopbackUrl(host: string, port: number, pathSuffix = '/v1'): string {
  const cleanHost = (host || '127.0.0.1').trim();
  const formattedHost = cleanHost.includes(':') && !cleanHost.startsWith('[') ? `[${cleanHost}]` : cleanHost;
  return `http://${formattedHost}:${port}${pathSuffix}`;
}

export function generateLlamaLaunchScript(
  config: LlamaCppServerConfig,
  options: {
    platform: 'win' | 'unix';
    binary?: string;
    modelsDir?: string;
    presetPath?: string;
  }
): { filename: string; content: string; platform: 'win' | 'unix' } {
  const normalized = normalizeLlamaCppConfig(config);
  const rawBinary = stripControlChars(options.binary || normalized.binaryPath || 'llama-server') || 'llama-server';
  const binary = isAllowedLlamaBinaryName(rawBinary) ? rawBinary : 'llama-server';
  const modelsDir = stripControlChars(options.modelsDir ?? normalized.modelsDir);
  const presetPath = stripControlChars(options.presetPath || '~/.foundry/llama-models.ini');
  const args = buildLlamaServerArgs(
    normalized,
    modelsDir,
    presetPath,
    isUnifiedLlamaCliBinary(binary)
  );
  const endpointUrl = formatLoopbackUrl(normalized.host, normalized.port, '/v1');

  if (options.platform === 'win') {
    const cmdLine = [quoteWindowsBatchArg(binary), ...args.map(quoteWindowsBatchArg)].join(' ');
    const content = [
      '@echo off',
      'setlocal',
      'REM Generated by Foundry — start llama-server with saved settings',
      `echo Starting llama-server on ${endpointUrl} ...`,
      cmdLine,
      'endlocal',
      '',
    ].join('\r\n');
    return { filename: 'start-llama-server.bat', content, platform: 'win' };
  }

  const cmdLine = [quotePosixArg(binary), ...args.map(quotePosixArg)].join(' ');
  const content = [
    '#!/usr/bin/env bash',
    'set -euo pipefail',
    '# Generated by Foundry — start llama-server with saved settings',
    `echo "Starting llama-server on ${endpointUrl} ..."`,
    `exec ${cmdLine}`,
    '',
  ].join('\n');
  return { filename: 'start-llama-server.sh', content, platform: 'unix' };
}

function extractCtxFromArgs(args: unknown): number | undefined {
  if (!Array.isArray(args)) return undefined;
  for (let i = 0; i < args.length; i++) {
    const token = String(args[i] ?? '').trim();
    if (token === '-c' || token === '--ctx-size') {
      const next = Number(args[i + 1]);
      if (Number.isFinite(next) && next >= 512) return Math.round(next);
    }
    const eqMatch = token.match(/^--ctx-size=(\d+)$/);
    if (eqMatch) {
      const val = Number(eqMatch[1]);
      if (Number.isFinite(val) && val >= 512) return Math.round(val);
    }
  }
  return undefined;
}

function extractVisionFromArgs(args: unknown): boolean | undefined {
  if (!Array.isArray(args)) return undefined;
  for (let i = 0; i < args.length; i++) {
    const token = String(args[i] ?? '').trim();
    if (token === '--mmproj' || token === '-mm' || token === '--mmproj-url') {
      const next = String(args[i + 1] ?? '').trim();
      if (next && !next.startsWith('-')) return true;
    }
    if (/^(?:--mmproj|--mmproj-url|-mm)=.+/.test(token)) {
      return true;
    }
  }
  return undefined;
}

function normalizeCapabilitiesList(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const list = raw
    .map((item) => String(item ?? '').trim().toLowerCase())
    .filter(Boolean);
  return list.length > 0 ? list : undefined;
}

/**
 * Parses `llama-server`'s `GET /props` payload (both single-model and router `?model=...` responses).
 */
export function parseLlamaPropsResponse(raw: unknown): LlamaCppPropsInfo {
  if (!raw || typeof raw !== 'object') return {};
  const obj = raw as Record<string, unknown>;
  const genSettings =
    obj.default_generation_settings && typeof obj.default_generation_settings === 'object'
      ? (obj.default_generation_settings as Record<string, unknown>)
      : null;

  const rawNCtx =
    (genSettings && typeof genSettings.n_ctx === 'number' ? genSettings.n_ctx : undefined) ??
    (typeof obj.n_ctx === 'number' ? obj.n_ctx : undefined) ??
    (typeof obj.ctx_size === 'number' ? obj.ctx_size : undefined);

  const modalities =
    obj.modalities && typeof obj.modalities === 'object'
      ? (obj.modalities as Record<string, unknown>)
      : null;

  const capabilities = normalizeCapabilitiesList(obj.capabilities);
  const hasMmprojField =
    (typeof obj.mmproj === 'string' && obj.mmproj.trim().length > 0) ||
    (typeof obj.mmproj_path === 'string' && obj.mmproj_path.trim().length > 0) ||
    Boolean(obj.projector_info && typeof obj.projector_info === 'object' && Object.keys(obj.projector_info as Record<string, unknown>).length > 0);

  const isVision =
    modalities && typeof modalities.vision === 'boolean'
      ? modalities.vision
      : modalities && typeof modalities.image === 'boolean'
      ? modalities.image
      : capabilities?.some((c) => c === 'vision' || c === 'multimodal')
      ? true
      : hasMmprojField
      ? true
      : undefined;

  const caps =
    obj.chat_template_caps && typeof obj.chat_template_caps === 'object'
      ? (obj.chat_template_caps as Record<string, boolean>)
      : undefined;

  return {
    ...(typeof rawNCtx === 'number' && Number.isFinite(rawNCtx) && rawNCtx >= 512
      ? { nCtx: Math.round(rawNCtx) }
      : {}),
    ...(isVision !== undefined ? { isVision } : {}),
    ...(typeof obj.model_alias === 'string' && obj.model_alias.trim()
      ? { modelAlias: obj.model_alias.trim() }
      : {}),
    ...(typeof obj.model_path === 'string' && obj.model_path.trim()
      ? { modelPath: obj.model_path.trim() }
      : {}),
    ...(typeof obj.total_slots === 'number' && Number.isFinite(obj.total_slots)
      ? { totalSlots: Math.round(obj.total_slots) }
      : {}),
    ...(typeof obj.chat_template === 'string' && obj.chat_template.trim()
      ? { chatTemplate: obj.chat_template }
      : {}),
    ...(caps ? { chatTemplateCaps: caps } : {}),
    ...(capabilities ? { capabilities } : {}),
  };
}

/**
 * Inspects `llama-server /props` (`chat_template_caps` + raw Jinja `chat_template`) to detect
 * whether the loaded model supports binary thinking toggles (e.g. Qwen3 `enable_thinking`) or
 * discrete multi-level reasoning effort (e.g. gpt-oss `reasoning_effort`).
 */
export function detectThinkingFromLlamaProps(props: LlamaCppPropsInfo): LlamaCppThinkingDetection {
  const caps = props.chatTemplateCaps;
  const capsEffort = Boolean(caps && caps.supports_reasoning_effort === true);
  const explicitCap =
    caps && typeof caps.supports_preserve_reasoning === 'boolean' && caps.supports_preserve_reasoning
      ? true
      : caps && typeof caps.supports_reasoning_effort === 'boolean' && caps.supports_reasoning_effort
      ? true
      : caps && typeof caps.supports_thinking === 'boolean'
      ? caps.supports_thinking
      : caps && typeof caps.supports_reasoning === 'boolean'
      ? caps.supports_reasoning
      : caps && typeof caps.thinking === 'boolean'
      ? caps.thinking
      : undefined;

  const tpl = typeof props.chatTemplate === 'string' ? props.chatTemplate : '';
  if (!tpl) {
    if (capsEffort) {
      return {
        supportsThinking: true,
        hasMultiLevelTemplate: true,
        effortLevels: ['low', 'medium', 'high'],
      };
    }
    return explicitCap !== undefined ? { supportsThinking: explicitCap } : {};
  }

  // 1) Multi-level reasoning effort templates (model-name agnostic: matches gpt-oss & any custom effort template)
  const hasEffortVar =
    capsEffort ||
    /\b(?:reasoning_effort|thinking_effort|reasoning_level|thinking_level|effort_level)\b/i.test(tpl);
  if (hasEffortVar) {
    const levels: DetectedLlamaThinkingEffort[] = [];
    if (/['"](?:none|off)['"]/i.test(tpl)) levels.push('off');
    if (/['"]minimal['"]/i.test(tpl)) levels.push('minimal');
    if (/['"]low['"]/i.test(tpl)) levels.push('low');
    if (/['"]medium['"]/i.test(tpl)) levels.push('medium');
    if (/['"](?:high|xhigh|max)['"]/i.test(tpl)) levels.push('high');
    return {
      supportsThinking: true,
      hasMultiLevelTemplate: true,
      effortLevels: levels.length >= 2 ? levels : ['low', 'medium', 'high'],
    };
  }

  // 2) Explicit llama.cpp template capability or reasoning/thinking variables (works for unknown models like ornith-1.5)
  const hasThinkingVar =
    /\b(?:enable_thinking|thinking_enabled|add_thinking|supports_thinking|reasoning_content|reasoning_budget|preserve_reasoning|include_thoughts|thinking_mode|is_thinking)\b/i.test(
      tpl
    ) || /\|\s*thinking\b/i.test(tpl);
  if (hasThinkingVar) {
    return { supportsThinking: true };
  }

  // 3) Standard reasoning delimiter tags inside the Jinja chat template
  const hasThinkingDelimiter =
    /<\/?(?:think|thinking|thought)>|<\|(?:channel\|>thought|thought\|>|begin_of_thought\|>|start_thought\|>)|\[THINK\]/i.test(
      tpl
    );
  if (hasThinkingDelimiter) {
    return { supportsThinking: true };
  }

  return explicitCap !== undefined ? { supportsThinking: explicitCap } : {};
}

/**
 * Parses `llama-server` router `GET /models` or `/v1/models` responses into normalized model entries
 * including loaded/loading/unloaded state and any detected context length.
 */
export function parseLlamaRouterModelsResponse(raw: unknown): LlamaCppRouterModel[] {
  if (!raw || typeof raw !== 'object') return [];
  const obj = raw as Record<string, unknown>;
  const list = Array.isArray(obj.data)
    ? obj.data
    : Array.isArray(obj.models)
    ? obj.models
    : [];

  const out: LlamaCppRouterModel[] = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const id = String(rec.id || rec.name || rec.model || '').trim();
    if (!id) continue;

    let status: LlamaCppModelStatus = 'unknown';
    let workerArgs: string[] | undefined;
    if (rec.status && typeof rec.status === 'object') {
      const st = rec.status as Record<string, unknown>;
      const val = String(st.value || '').toLowerCase();
      if (val === 'loaded' || val === 'loading' || val === 'unloaded') {
        status = val;
      }
      if (Array.isArray(st.args)) {
        workerArgs = st.args.map((a) => String(a));
      }
    } else if (typeof rec.status === 'string') {
      const val = rec.status.toLowerCase();
      if (val === 'loaded' || val === 'loading' || val === 'unloaded') {
        status = val;
      }
    }

    const meta =
      rec.meta && typeof rec.meta === 'object' ? (rec.meta as Record<string, unknown>) : null;
    const nCtx =
      extractCtxFromArgs(workerArgs) ??
      (typeof rec.n_ctx === 'number' && rec.n_ctx >= 512 ? Math.round(rec.n_ctx) : undefined) ??
      (typeof rec.context_length === 'number' && rec.context_length >= 512
        ? Math.round(rec.context_length)
        : undefined) ??
      (meta && typeof meta.n_ctx_train === 'number' && meta.n_ctx_train >= 512
        ? Math.round(meta.n_ctx_train)
        : undefined);

    const modalities =
      rec.modalities && typeof rec.modalities === 'object'
        ? (rec.modalities as Record<string, unknown>)
        : null;
    const capabilities = normalizeCapabilitiesList(rec.capabilities);
    const argsVision = extractVisionFromArgs(workerArgs);
    const isVision =
      argsVision === true
        ? true
        : modalities && typeof modalities.vision === 'boolean'
        ? modalities.vision
        : modalities && typeof modalities.image === 'boolean'
        ? modalities.image
        : capabilities?.some((c) => c === 'vision' || c === 'multimodal')
        ? true
        : (typeof rec.mmproj === 'string' && rec.mmproj.trim().length > 0)
        ? true
        : undefined;
    const supportsThinking = capabilities?.some((c) => c === 'thinking' || c === 'reasoning')
      ? true
      : undefined;

    out.push({
      id,
      status,
      ...(nCtx ? { nCtx } : {}),
      ...(isVision !== undefined ? { isVision } : {}),
      ...(supportsThinking ? { supportsThinking } : {}),
      ...(workerArgs ? { args: workerArgs } : {}),
    });
  }

  return out.sort((a, b) => a.id.localeCompare(b.id));
}
