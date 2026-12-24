import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  FileCode2,
  Loader2,
  Play,
  PowerOff,
  RefreshCw,
  RotateCw,
  Save,
  Square,
  Terminal,
} from 'lucide-react';
import type { InferenceSettings } from '../types/harness';
import {
  DEFAULT_LLAMACPP_CONFIG,
  buildLlamaServerArgs,
  formatLlamaServerCommandPreview,
  isUnifiedLlamaCliBinary,
  normalizeLlamaCppConfig,
  serializeLlamaPresetIni,
  type LlamaCppFlashAttn,
  type LlamaCppManagedStatus,
  type LlamaCppPropsInfo,
  type LlamaCppRouterModel,
  type LlamaCppServerConfig,
} from '../utils/llamaCppManager';
import {
  fetchLlamaCppProps,
  fetchLlamaCppRouterModels,
  fetchLlamaCppServerStatus,
  loadLlamaCppModel,
  saveLlamaCppPresetFile,
  startLlamaCppServer,
  stopLlamaCppServer,
  unloadLlamaCppModel,
} from '../utils/llamaCppApi';

interface LlamaCppControlPanelProps {
  settings: InferenceSettings;
  activeModel?: string;
  connectionOk: boolean;
  onChange: (next: InferenceSettings) => void;
  onTestConnection: () => void;
}

const CTX_PRESET_OPTIONS = [4096, 8192, 16384, 32768, 65536, 131072];

export const LlamaCppControlPanel: React.FC<LlamaCppControlPanelProps> = ({
  settings,
  activeModel,
  connectionOk,
  onChange,
  onTestConnection,
}) => {
  const config = useMemo(
    () =>
      normalizeLlamaCppConfig(
        {
          ...DEFAULT_LLAMACPP_CONFIG,
          ...(settings.llamaCpp || {}),
          ctxSize: settings.numCtx,
        },
        settings.numCtx
      ),
    [settings.llamaCpp, settings.numCtx]
  );

  const [routerModels, setRouterModels] = useState<LlamaCppRouterModel[]>([]);
  const [routerLoading, setRouterLoading] = useState(false);
  const [routerError, setRouterError] = useState<string | null>(null);
  const [liveProps, setLiveProps] = useState<LlamaCppPropsInfo | null>(null);
  const [busyModelId, setBusyModelId] = useState<string | null>(null);

  const [managedStatus, setManagedStatus] = useState<LlamaCppManagedStatus | null>(null);
  const [serverBusy, setServerBusy] = useState<'start' | 'restart' | 'stop' | 'save' | null>(null);
  const [actionNotice, setActionNotice] = useState<{ kind: 'ok' | 'error'; text: string } | null>(
    null
  );
  const [showPresetPreview, setShowPresetPreview] = useState(false);
  const [showServerLogs, setShowServerLogs] = useState(false);
  const [copiedCmd, setCopiedCmd] = useState(false);
  const [needsRestart, setNeedsRestart] = useState(false);
  const [ctxDrafts, setCtxDrafts] = useState<Record<string, string>>({});
  const [portDraft, setPortDraft] = useState<string>(String(config.port));
  const mountedRef = useRef(true);
  const refreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    setPortDraft(String(config.port));
  }, [config.port]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (refreshTimerRef.current) clearTimeout(refreshTimerRef.current);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  const inputClass =
    'w-full px-3 py-1.5 rounded-lg text-xs bg-white dark:bg-[#111114] border border-zinc-200 dark:border-white/[0.1] text-zinc-900 dark:text-zinc-100 placeholder-zinc-400 dark:placeholder-zinc-500 focus:outline-none focus:border-indigo-500/60 transition-colors';

  const updateLlamaConfig = useCallback(
    (patch: Partial<LlamaCppServerConfig>, syncNumCtx?: number) => {
      const nextCfg = normalizeLlamaCppConfig(
        {
          ...config,
          ...patch,
          ...(syncNumCtx !== undefined ? { ctxSize: syncNumCtx } : {}),
        },
        syncNumCtx ?? settings.numCtx
      );
      onChange({
        ...settings,
        ...(syncNumCtx !== undefined ? { numCtx: syncNumCtx } : {}),
        llamaCpp: nextCfg,
      });
      if (managedStatus?.running) {
        setNeedsRestart(true);
      }
    },
    [config, managedStatus?.running, onChange, settings]
  );

  const commitModelCtxOverride = useCallback(
    (modelId: string, rawVal: string) => {
      const nextPresets = { ...config.modelPresets };
      const trimmed = rawVal.trim();
      if (!trimmed) {
        const existing = nextPresets[modelId];
        if (existing) {
          const rest = { ...existing };
          delete rest.ctxSize;
          if (Object.keys(rest).length === 0) {
            delete nextPresets[modelId];
          } else {
            nextPresets[modelId] = rest;
          }
        }
        updateLlamaConfig({ modelPresets: nextPresets });
        return;
      }
      const parsed = Number(trimmed);
      if (Number.isFinite(parsed) && parsed >= 512) {
        nextPresets[modelId] = {
          ...(nextPresets[modelId] || {}),
          ctxSize: Math.min(1_048_576, Math.round(parsed)),
        };
        updateLlamaConfig({ modelPresets: nextPresets });
      }
    },
    [config.modelPresets, updateLlamaConfig]
  );

  const handleModelCtxDraftChange = useCallback(
    (modelId: string, rawVal: string) => {
      setCtxDrafts((prev) => ({ ...prev, [modelId]: rawVal }));
      const trimmed = rawVal.trim();
      if (!trimmed) {
        commitModelCtxOverride(modelId, '');
      } else {
        const parsed = Number(trimmed);
        if (Number.isFinite(parsed) && parsed >= 512 && parsed <= 1_048_576) {
          commitModelCtxOverride(modelId, trimmed);
        }
      }
    },
    [commitModelCtxOverride]
  );

  const handleModelCtxDraftBlur = useCallback(
    (modelId: string) => {
      const draft = ctxDrafts[modelId];
      if (draft === undefined) return;
      const trimmed = draft.trim();
      if (trimmed) {
        const parsed = Number(trimmed);
        if (Number.isFinite(parsed) && parsed >= 512) {
          commitModelCtxOverride(modelId, String(Math.min(1_048_576, Math.round(parsed))));
        }
      } else {
        commitModelCtxOverride(modelId, '');
      }
      setCtxDrafts((prev) => {
        const next = { ...prev };
        delete next[modelId];
        return next;
      });
    },
    [commitModelCtxOverride, ctxDrafts]
  );

  const refreshRouterAndProps = useCallback(
    async (applySync = false) => {
      setRouterLoading(true);
      setRouterError(null);
      try {
        const [modelsRes, propsRes] = await Promise.all([
          fetchLlamaCppRouterModels(settings),
          fetchLlamaCppProps(settings, activeModel),
        ]);
        if (modelsRes.ok) {
          setRouterModels(modelsRes.models);
        } else if (connectionOk) {
          setRouterError(modelsRes.error || null);
        }
        if (propsRes.ok) {
          setLiveProps(propsRes.props);
          if (
            propsRes.props.nCtx &&
            (applySync || config.autoSyncContext) &&
            propsRes.props.nCtx !== settings.numCtx
          ) {
            const syncedCtx = propsRes.props.nCtx;
            onChange({
              ...settings,
              numCtx: syncedCtx,
              llamaCpp: normalizeLlamaCppConfig({ ...config, ctxSize: syncedCtx }, syncedCtx),
            });
            if (applySync) {
              setActionNotice({
                kind: 'ok',
                text: `Synced Context Window to ${syncedCtx.toLocaleString()} tokens from llama-server.`,
              });
            }
          } else if (applySync && propsRes.props.nCtx) {
            setActionNotice({
              kind: 'ok',
              text: `Context Window already matches llama-server (${propsRes.props.nCtx.toLocaleString()} tokens).`,
            });
          }
        } else if (applySync) {
          setActionNotice({
            kind: 'error',
            text: propsRes.error || 'Could not read /props from llama-server.',
          });
        }
      } finally {
        setRouterLoading(false);
      }
    },
    [activeModel, config, connectionOk, onChange, settings]
  );

  const refreshManagedStatus = useCallback(async () => {
    const res = await fetchLlamaCppServerStatus(config);
    if (res.ok && res.status) {
      setManagedStatus(res.status);
    }
  }, [config]);

  useEffect(() => {
    void refreshManagedStatus();
    // Refresh managed status when panel mounts
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (connectionOk) {
      void refreshRouterAndProps(false);
    } else {
      setRouterModels([]);
      setLiveProps(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connectionOk, settings.openaiEndpoint]);

  const handleLoadModel = async (modelId: string) => {
    setBusyModelId(modelId);
    setActionNotice(null);
    try {
      const res = await loadLlamaCppModel(settings, modelId);
      if (!res.ok) {
        setActionNotice({ kind: 'error', text: res.error || `Failed to load ${modelId}.` });
      } else {
        setActionNotice({ kind: 'ok', text: `Loaded ${modelId}.` });
        await refreshRouterAndProps(config.autoSyncContext);
        onTestConnection();
      }
    } finally {
      setBusyModelId(null);
    }
  };

  const handleUnloadModel = async (modelId: string) => {
    setBusyModelId(modelId);
    setActionNotice(null);
    try {
      const res = await unloadLlamaCppModel(settings, modelId);
      if (!res.ok) {
        setActionNotice({ kind: 'error', text: res.error || `Failed to unload ${modelId}.` });
      } else {
        setActionNotice({ kind: 'ok', text: `Unloaded ${modelId}.` });
        await refreshRouterAndProps(false);
      }
    } finally {
      setBusyModelId(null);
    }
  };

  const handleSavePreset = async () => {
    setServerBusy('save');
    setActionNotice(null);
    try {
      const res = await saveLlamaCppPresetFile(config);
      if (!res.ok) {
        setActionNotice({ kind: 'error', text: res.error || 'Could not write models.ini.' });
      } else {
        setActionNotice({
          kind: 'ok',
          text: `Saved preset file to ${res.presetPath || 'llama-models.ini'}.`,
        });
        await refreshManagedStatus();
      }
    } finally {
      setServerBusy(null);
    }
  };

  const handleStartOrRestart = async (restart: boolean) => {
    setServerBusy(restart ? 'restart' : 'start');
    setActionNotice(null);
    try {
      const res = await startLlamaCppServer(config, restart);
      if (res.status) setManagedStatus(res.status);
      if (!res.ok) {
        setActionNotice({
          kind: 'error',
          text: res.error || 'Failed to launch llama-server.',
        });
        return;
      }
      setNeedsRestart(false);
      const nextEndpoint = `http://${config.host}:${config.port}/v1`;
      if (settings.openaiEndpoint !== nextEndpoint) {
        onChange({
          ...settings,
          openaiEndpoint: nextEndpoint,
          llamaCpp: config,
        });
      }
      setActionNotice({
        kind: 'ok',
        text: restart
          ? `Restarted llama-server on ${nextEndpoint} with ${config.ctxSize.toLocaleString()} token context.`
          : `Started llama-server on ${nextEndpoint}.`,
      });
      if (refreshTimerRef.current) clearTimeout(refreshTimerRef.current);
      refreshTimerRef.current = setTimeout(() => {
        if (!mountedRef.current) return;
        onTestConnection();
        void refreshRouterAndProps(false);
      }, 900);
    } finally {
      if (mountedRef.current) setServerBusy(null);
    }
  };

  const handleStopServer = async () => {
    setServerBusy('stop');
    setActionNotice(null);
    try {
      const res = await stopLlamaCppServer();
      if (res.status) setManagedStatus(res.status);
      if (!res.ok) {
        setActionNotice({ kind: 'error', text: res.error || 'Failed to stop llama-server.' });
      } else {
        setNeedsRestart(false);
        setActionNotice({ kind: 'ok', text: 'Stopped managed llama-server.' });
        if (refreshTimerRef.current) clearTimeout(refreshTimerRef.current);
        refreshTimerRef.current = setTimeout(() => {
          if (mountedRef.current) onTestConnection();
        }, 300);
      }
    } finally {
      if (mountedRef.current) setServerBusy(null);
    }
  };

  const iniPreview = useMemo(() => serializeLlamaPresetIni(config), [config]);
  const liveCommandPreview = useMemo(() => {
    const bin = config.binaryPath || managedStatus?.detectedBinary || 'llama-server';
    const presetPath = managedStatus?.presetPath || '~/.foundry/llama-models.ini';
    const args = buildLlamaServerArgs(
      config,
      config.modelsDir,
      presetPath,
      isUnifiedLlamaCliBinary(bin)
    );
    return formatLlamaServerCommandPreview(bin, args);
  }, [config, managedStatus?.detectedBinary, managedStatus?.presetPath]);

  const handleCopyCommand = () => {
    navigator.clipboard.writeText(liveCommandPreview).catch(() => {});
    setCopiedCmd(true);
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    copyTimerRef.current = setTimeout(() => {
      if (mountedRef.current) setCopiedCmd(false);
    }, 1600);
  };

  const ctxSelectValues = useMemo(() => {
    const set = new Set<number>(CTX_PRESET_OPTIONS);
    set.add(config.ctxSize);
    return Array.from(set).sort((a, b) => a - b);
  }, [config.ctxSize]);

  return (
    <div
      data-testid="llamacpp-control-panel"
      className="pt-3 border-t border-zinc-200/80 dark:border-white/[0.07] space-y-4"
    >
      {/* Part 1: Live Router Status, /props Auto-Sync & Model Load/Unload */}
      <div className="space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="text-xs font-semibold text-zinc-800 dark:text-zinc-100">
              llama.cpp Router Sync &amp; Model Control
            </div>
            <div className="text-[11.5px] text-zinc-500 dark:text-zinc-400 tabular-nums">
              {liveProps?.nCtx ? (
                <>
                  Live server context: <span className="font-mono text-zinc-700 dark:text-zinc-200">{liveProps.nCtx.toLocaleString()}</span> tokens
                  {liveProps.isVision !== undefined && (
                    <>
                      <span aria-hidden="true"> · </span>
                      <span>{liveProps.isVision ? 'Vision enabled' : 'Text only'}</span>
                    </>
                  )}
                </>
              ) : connectionOk ? (
                'Connected — load a model or click Sync Context to read /props'
              ) : (
                'Connect to llama-server to sync context and load or unload models'
              )}
            </div>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              data-testid="llamacpp-sync-props-btn"
              disabled={!connectionOk || routerLoading}
              onClick={() => void refreshRouterAndProps(true)}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium border border-zinc-200 dark:border-white/[0.09] bg-white dark:bg-[#16161A] text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-white/[0.06] disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer transition-colors"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${routerLoading ? 'animate-spin' : ''}`} />
              <span>Sync Context</span>
            </button>
          </div>
        </div>

        <label className="flex items-center justify-between gap-3 py-1 cursor-pointer select-none">
          <span className="text-xs text-zinc-700 dark:text-zinc-300">
            Auto-sync Foundry Context Window from <code className="font-mono text-[11px]">/props</code>
          </span>
          <input
            type="checkbox"
            data-testid="llamacpp-autosync-toggle"
            checked={config.autoSyncContext}
            onChange={(e) => updateLlamaConfig({ autoSyncContext: e.target.checked })}
            className="w-4 h-4 rounded accent-indigo-500 cursor-pointer"
          />
        </label>

        {routerError && (
          <div className="text-[11.5px] text-amber-700 dark:text-amber-300">
            Router API notice: {routerError}
          </div>
        )}

        {routerModels.length > 0 && (
          <div
            data-testid="llamacpp-router-models-list"
            className="rounded-xl border border-zinc-200/80 dark:border-white/[0.07] bg-white dark:bg-[#141418] divide-y divide-zinc-200/70 dark:divide-white/[0.06] overflow-hidden"
          >
            {routerModels.map((rm) => {
              const isLoaded = rm.status === 'loaded';
              const isLoading = rm.status === 'loading' || busyModelId === rm.id;
              const overrideCtx = config.modelPresets[rm.id]?.ctxSize;
              return (
                <div
                  key={rm.id}
                  data-testid={`llamacpp-router-model-${rm.id}`}
                  className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs"
                >
                  <div className="min-w-0 flex-1">
                    <div className="font-mono text-zinc-800 dark:text-zinc-100 truncate">
                      {rm.id}
                    </div>
                    <div className="text-[11px] text-zinc-500 dark:text-zinc-400 tabular-nums">
                      <span
                        className={
                          isLoaded
                            ? 'text-emerald-600 dark:text-emerald-400 font-medium'
                            : rm.status === 'loading'
                            ? 'text-amber-600 dark:text-amber-400 font-medium'
                            : ''
                        }
                      >
                        {rm.status === 'loaded'
                          ? 'Loaded'
                          : rm.status === 'loading'
                          ? 'Loading'
                          : rm.status === 'unloaded'
                          ? 'Unloaded'
                          : 'Available'}
                      </span>
                      {rm.nCtx && (
                        <>
                          <span aria-hidden="true"> · </span>
                          <span>{rm.nCtx.toLocaleString()} ctx</span>
                        </>
                      )}
                      {rm.isVision && (
                        <>
                          <span aria-hidden="true"> · </span>
                          <span>Vision</span>
                        </>
                      )}
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <input
                      type="number"
                      min={512}
                      max={1048576}
                      step={1024}
                      aria-label={`Context size override for ${rm.id}`}
                      placeholder={`${config.ctxSize}`}
                      value={ctxDrafts[rm.id] ?? (overrideCtx !== undefined ? String(overrideCtx) : '')}
                      onChange={(e) => handleModelCtxDraftChange(rm.id, e.target.value)}
                      onBlur={() => handleModelCtxDraftBlur(rm.id)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') handleModelCtxDraftBlur(rm.id);
                      }}
                      title="Optional per-model ctx-size override in models.ini"
                      className="w-24 px-2 py-1 rounded-md text-[11px] font-mono tabular-nums bg-zinc-50 dark:bg-[#111114] border border-zinc-200 dark:border-white/[0.08] text-zinc-800 dark:text-zinc-200 placeholder-zinc-400"
                    />
                    {isLoaded ? (
                      <button
                        type="button"
                        data-testid={`llamacpp-unload-${rm.id}`}
                        disabled={isLoading}
                        onClick={() => void handleUnloadModel(rm.id)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11.5px] font-medium border border-zinc-200 dark:border-white/[0.1] text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-white/[0.07] disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer transition-colors"
                      >
                        {busyModelId === rm.id ? (
                          <Loader2 className="w-3 h-3 animate-spin" />
                        ) : (
                          <PowerOff className="w-3 h-3" />
                        )}
                        <span>Unload</span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        data-testid={`llamacpp-load-${rm.id}`}
                        disabled={isLoading}
                        onClick={() => void handleLoadModel(rm.id)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11.5px] font-medium border border-zinc-200 dark:border-white/[0.1] text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-white/[0.07] disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer transition-colors"
                      >
                        {isLoading ? (
                          <Loader2 className="w-3 h-3 animate-spin" />
                        ) : (
                          <Download className="w-3 h-3" />
                        )}
                        <span>{isLoading ? 'Loading' : 'Load'}</span>
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Part 2: Managed llama-server Launcher & models.ini Preset Editor */}
      <div className="pt-3 border-t border-zinc-200/80 dark:border-white/[0.07] space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="text-xs font-semibold text-zinc-800 dark:text-zinc-100">
              Managed llama-server &amp; <code className="font-mono text-[11.5px]">models.ini</code> Preset
            </div>
            <div className="text-[11.5px] text-zinc-500 dark:text-zinc-400 tabular-nums">
              {managedStatus?.running ? (
                <span className="text-emerald-600 dark:text-emerald-400 font-medium">
                  Running (PID {managedStatus.pid})
                </span>
              ) : (
                <span>Stopped</span>
              )}
              <span aria-hidden="true"> · </span>
              <span>
                {managedStatus?.detectedBinary
                  ? `Detected ${managedStatus.detectedBinary.split(/[\\/]/).pop()}`
                  : 'Binary not found on PATH (manual path or copy command)'}
              </span>
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div className="sm:col-span-2">
            <label
              htmlFor="llamacpp-models-dir"
              className="block text-xs font-medium text-zinc-700 dark:text-zinc-300 mb-1"
            >
              Models Folder (<code className="font-mono text-[11px]">--models-dir</code>)
            </label>
            <input
              id="llamacpp-models-dir"
              data-testid="llamacpp-models-dir-input"
              value={config.modelsDir}
              onChange={(e) => updateLlamaConfig({ modelsDir: e.target.value })}
              placeholder="$env:USERPROFILE\\llama-models or ~/llama-models"
              className={`${inputClass} font-mono`}
            />
          </div>

          <div>
            <label
              htmlFor="llamacpp-ctx-size"
              className="block text-xs font-medium text-zinc-700 dark:text-zinc-300 mb-1"
            >
              Default Context Window (<code className="font-mono text-[11px]">ctx-size</code>)
            </label>
            <select
              id="llamacpp-ctx-size"
              data-testid="llamacpp-ctx-select"
              value={String(config.ctxSize)}
              onChange={(e) => updateLlamaConfig({}, Number(e.target.value))}
              className={`${inputClass} font-mono tabular-nums`}
            >
              {ctxSelectValues.map((v) => (
                <option key={v} value={String(v)}>
                  {v.toLocaleString()} tokens
                </option>
              ))}
            </select>
          </div>

          <div>
            <label
              htmlFor="llamacpp-flash-attn"
              className="block text-xs font-medium text-zinc-700 dark:text-zinc-300 mb-1"
            >
              Flash Attention (<code className="font-mono text-[11px]">flash-attn</code>)
            </label>
            <select
              id="llamacpp-flash-attn"
              data-testid="llamacpp-flash-attn-select"
              value={config.flashAttn}
              onChange={(e) =>
                updateLlamaConfig({ flashAttn: e.target.value as LlamaCppFlashAttn })
              }
              className={inputClass}
            >
              <option value="on">On (Recommended)</option>
              <option value="auto">Auto</option>
              <option value="off">Off</option>
            </select>
          </div>

          <div>
            <label
              htmlFor="llamacpp-models-max"
              className="block text-xs font-medium text-zinc-700 dark:text-zinc-300 mb-1"
            >
              Max Loaded Models (<code className="font-mono text-[11px]">--models-max</code>)
            </label>
            <input
              id="llamacpp-models-max"
              data-testid="llamacpp-models-max-input"
              type="number"
              min={0}
              max={64}
              value={config.modelsMax}
              onChange={(e) => updateLlamaConfig({ modelsMax: Number(e.target.value) })}
              className={`${inputClass} font-mono tabular-nums`}
            />
          </div>

          <div>
            <label
              htmlFor="llamacpp-memory-margin"
              className="block text-xs font-medium text-zinc-700 dark:text-zinc-300 mb-1"
            >
              Memory Margin MiB (<code className="font-mono text-[11px]">--models-memory-margin</code>)
            </label>
            <input
              id="llamacpp-memory-margin"
              data-testid="llamacpp-memory-margin-input"
              type="number"
              min={0}
              max={131072}
              step={256}
              value={config.memoryMarginMb}
              onChange={(e) => updateLlamaConfig({ memoryMarginMb: Number(e.target.value) })}
              className={`${inputClass} font-mono tabular-nums`}
            />
          </div>

          <div>
            <label
              htmlFor="llamacpp-port"
              className="block text-xs font-medium text-zinc-700 dark:text-zinc-300 mb-1"
            >
              Local Port (127.0.0.1)
            </label>
            <input
              id="llamacpp-port"
              data-testid="llamacpp-port-input"
              type="number"
              min={1024}
              max={65535}
              value={portDraft}
              onChange={(e) => {
                const raw = e.target.value;
                setPortDraft(raw);
                const parsed = Number(raw);
                if (Number.isFinite(parsed) && parsed >= 1024 && parsed <= 65535) {
                  updateLlamaConfig({ port: Math.round(parsed) });
                }
              }}
              onBlur={() => {
                const parsed = Number(portDraft);
                if (Number.isFinite(parsed) && parsed >= 1024 && parsed <= 65535) {
                  const clean = Math.round(parsed);
                  setPortDraft(String(clean));
                  updateLlamaConfig({ port: clean });
                } else {
                  setPortDraft(String(config.port));
                }
              }}
              className={`${inputClass} font-mono tabular-nums`}
            />
          </div>

          <div>
            <label
              htmlFor="llamacpp-gpu-layers"
              className="block text-xs font-medium text-zinc-700 dark:text-zinc-300 mb-1"
            >
              GPU Layers (<code className="font-mono text-[11px]">n-gpu-layers</code>)
            </label>
            <input
              id="llamacpp-gpu-layers"
              type="number"
              min={-1}
              max={999}
              value={config.gpuLayers}
              onChange={(e) => updateLlamaConfig({ gpuLayers: Number(e.target.value) })}
              className={`${inputClass} font-mono tabular-nums`}
            />
          </div>

          <div className="sm:col-span-2">
            <label
              htmlFor="llamacpp-binary-path"
              className="block text-xs font-medium text-zinc-700 dark:text-zinc-300 mb-1"
            >
              Executable Override (optional — leave blank to auto-detect{' '}
              <code className="font-mono text-[11px]">llama-server</code> or{' '}
              <code className="font-mono text-[11px]">llama</code>)
            </label>
            <input
              id="llamacpp-binary-path"
              value={config.binaryPath}
              onChange={(e) => updateLlamaConfig({ binaryPath: e.target.value })}
              placeholder="Auto-detect on PATH (or e.g. C:\tools\llama-server.exe)"
              className={`${inputClass} font-mono`}
            />
          </div>
        </div>

        <label
          htmlFor="llamacpp-jinja"
          className="flex items-center justify-between gap-3 py-0.5 cursor-pointer select-none"
        >
          <span className="text-xs text-zinc-700 dark:text-zinc-300">
            Enable <code className="font-mono text-[11px]">--jinja</code> templates (required for streaming tool calls)
          </span>
          <input
            id="llamacpp-jinja"
            type="checkbox"
            checked={config.jinja}
            onChange={(e) => updateLlamaConfig({ jinja: e.target.checked })}
            className="w-4 h-4 rounded accent-indigo-500 cursor-pointer"
          />
        </label>

        {needsRestart && managedStatus?.running && (
          <div className="flex items-center gap-2 text-xs text-amber-700 dark:text-amber-300">
            <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
            <span>Preset settings changed — click Apply &amp; Restart to reload models with the new context window.</span>
          </div>
        )}

        {actionNotice && (
          <div
            data-testid="llamacpp-action-notice"
            className={`text-xs leading-relaxed ${
              actionNotice.kind === 'ok'
                ? 'text-emerald-700 dark:text-emerald-400'
                : 'text-red-600 dark:text-red-400'
            }`}
          >
            {actionNotice.text}
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2 pt-1">
          {managedStatus?.running ? (
            <>
              <button
                type="button"
                data-testid="llamacpp-restart-btn"
                disabled={serverBusy !== null}
                onClick={() => void handleStartOrRestart(true)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-zinc-900 hover:bg-zinc-800 dark:bg-zinc-100 dark:hover:bg-white text-white dark:text-zinc-950 disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer transition-colors"
              >
                {serverBusy === 'restart' ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <RotateCw className="w-3.5 h-3.5" />
                )}
                <span>Apply &amp; Restart</span>
              </button>
              <button
                type="button"
                data-testid="llamacpp-stop-btn"
                disabled={serverBusy !== null}
                onClick={() => void handleStopServer()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border border-zinc-200 dark:border-white/[0.1] bg-white dark:bg-[#16161A] text-zinc-800 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-white/[0.06] disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer transition-colors"
              >
                {serverBusy === 'stop' ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Square className="w-3.5 h-3.5" />
                )}
                <span>Stop Server</span>
              </button>
            </>
          ) : (
            <button
              type="button"
              data-testid="llamacpp-start-btn"
              disabled={serverBusy !== null}
              onClick={() => void handleStartOrRestart(false)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-zinc-900 hover:bg-zinc-800 dark:bg-zinc-100 dark:hover:bg-white text-white dark:text-zinc-950 disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer transition-colors"
            >
              {serverBusy === 'start' ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Play className="w-3.5 h-3.5" />
              )}
              <span>Start llama-server</span>
            </button>
          )}

          <button
            type="button"
            data-testid="llamacpp-save-preset-btn"
            disabled={serverBusy !== null}
            onClick={() => void handleSavePreset()}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium border border-zinc-200 dark:border-white/[0.1] bg-white dark:bg-[#16161A] text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-white/[0.06] disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer transition-colors"
          >
            {serverBusy === 'save' ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Save className="w-3.5 h-3.5" />
            )}
            <span>Save models.ini</span>
          </button>

          <button
            type="button"
            data-testid="llamacpp-copy-cmd-btn"
            onClick={handleCopyCommand}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium border border-zinc-200 dark:border-white/[0.1] bg-white dark:bg-[#16161A] text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-white/[0.06] whitespace-nowrap shrink-0 cursor-pointer transition-colors"
          >
            {copiedCmd ? (
              <Check className="w-3.5 h-3.5 text-emerald-500" />
            ) : (
              <Copy className="w-3.5 h-3.5" />
            )}
            <span>{copiedCmd ? 'Copied' : 'Copy Command'}</span>
          </button>
        </div>

        {/* Collapsible models.ini & launch command preview */}
        <div className="pt-1 space-y-2">
          <div className="flex flex-wrap items-center gap-4">
            <button
              type="button"
              data-testid="llamacpp-toggle-preview-btn"
              aria-expanded={showPresetPreview}
              onClick={() => setShowPresetPreview((v) => !v)}
              className="inline-flex items-center gap-1 text-[11.5px] font-medium text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 cursor-pointer transition-colors"
            >
              {showPresetPreview ? (
                <ChevronDown className="w-3.5 h-3.5" />
              ) : (
                <ChevronRight className="w-3.5 h-3.5" />
              )}
              <FileCode2 className="w-3.5 h-3.5" />
              <span>Preview models.ini &amp; command</span>
            </button>

            {managedStatus && managedStatus.recentLogs.length > 0 && (
              <button
                type="button"
                aria-expanded={showServerLogs}
                onClick={() => setShowServerLogs((v) => !v)}
                className="inline-flex items-center gap-1 text-[11.5px] font-medium text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 cursor-pointer transition-colors"
              >
                {showServerLogs ? (
                  <ChevronDown className="w-3.5 h-3.5" />
                ) : (
                  <ChevronRight className="w-3.5 h-3.5" />
                )}
                <Terminal className="w-3.5 h-3.5" />
                <span>Server logs ({managedStatus.recentLogs.length})</span>
              </button>
            )}
          </div>

          {showPresetPreview && (
            <div
              data-testid="llamacpp-preset-preview"
              className="space-y-2 rounded-xl border border-zinc-200/80 dark:border-white/[0.07] bg-zinc-50 dark:bg-[#111114] p-3 text-[11px] font-mono text-zinc-700 dark:text-zinc-300"
            >
              <div>
                <div className="text-zinc-500 dark:text-zinc-400 mb-1">
                  Launch command
                </div>
                <pre className="whitespace-pre-wrap break-all">{liveCommandPreview}</pre>
              </div>
              <div className="pt-2 border-t border-zinc-200/70 dark:border-white/[0.06]">
                <div className="text-zinc-500 dark:text-zinc-400 mb-1">
                  {managedStatus?.presetPath || '~/.foundry/llama-models.ini'}
                </div>
                <pre className="whitespace-pre-wrap break-words">{iniPreview}</pre>
              </div>
            </div>
          )}

          {showServerLogs && managedStatus && managedStatus.recentLogs.length > 0 && (
            <pre className="rounded-xl border border-zinc-200/80 dark:border-white/[0.07] bg-zinc-50 dark:bg-[#111114] p-3 text-[11px] font-mono text-zinc-700 dark:text-zinc-300 whitespace-pre-wrap break-words max-h-48 overflow-auto">
              {managedStatus.recentLogs.join('\n')}
            </pre>
          )}
        </div>
      </div>
    </div>
  );
};
