import React, { useCallback, useEffect, useState } from 'react';
import { Check, Cpu, Download, PowerOff, RefreshCw, Server, Trash2, X } from 'lucide-react';
import type {
  InferenceSettings,
  OllamaModelInfo,
  RunningOllamaModel,
  SystemPreset,
} from '../types/harness';
import {
  deleteOllamaModel,
  fetchRunningModels,
  pullOllamaModel,
  unloadOllamaModel,
} from '../utils/ollamaClient';
import { formatBytes } from '../utils/workspaceTree';

interface SettingsModalProps {
  open: boolean;
  onClose: () => void;
  settings: InferenceSettings;
  onChange: (next: InferenceSettings) => void;
  connectionStatus: {
    ok: boolean;
    version: string | null;
    error?: string;
    checking: boolean;
  };
  onTestConnection: () => void;
  models?: OllamaModelInfo[];
}

const PRESET_OPTIONS: Array<{ id: SystemPreset; label: string; desc: string }> = [
  { id: 'vibe_coder', label: 'Vibe Coder', desc: 'Fast full-stack React & HTML artifacts' },
  { id: 'architect', label: 'Systems Architect', desc: 'Modular multi-file TypeScript design' },
  { id: 'ui_designer', label: 'UI Designer', desc: 'Typography, spacing, and tactile layouts' },
  { id: 'reviewer', label: 'Code Reviewer', desc: 'Edge cases, refactors, and testability' },
  { id: 'custom', label: 'Custom Prompt', desc: 'Define your own system instructions' },
];

export const SettingsModal: React.FC<SettingsModalProps> = ({
  open,
  onClose,
  settings,
  onChange,
  connectionStatus,
  onTestConnection,
  models = [],
}) => {
  const [pullName, setPullName] = useState('');
  const [pulling, setPulling] = useState(false);
  const [pullStatus, setPullStatus] = useState<string | null>(null);
  const [pullPercent, setPullPercent] = useState<number | null>(null);
  const [runningModels, setRunningModels] = useState<RunningOllamaModel[]>([]);
  const [loadingPs, setLoadingPs] = useState(false);
  const [confirmDeleteModel, setConfirmDeleteModel] = useState<string | null>(null);

  const refreshRunning = useCallback(async () => {
    if (settings.demoMode) {
      setRunningModels([]);
      return;
    }
    setLoadingPs(true);
    const list = await fetchRunningModels(settings.endpoint, settings.transport);
    setRunningModels(list);
    setLoadingPs(false);
  }, [settings.demoMode, settings.endpoint, settings.transport]);

  useEffect(() => {
    if (open && !settings.demoMode) {
      refreshRunning();
    }
  }, [open, settings.demoMode, refreshRunning]);

  if (!open) return null;

  const update = <K extends keyof InferenceSettings>(key: K, val: InferenceSettings[K]) => {
    onChange({ ...settings, [key]: val });
  };

  const handlePullModel = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pullName.trim() || pulling) return;
    setPulling(true);
    setPullStatus('Connecting to Ollama...');
    setPullPercent(null);
    try {
      await pullOllamaModel({
        modelName: pullName.trim(),
        endpoint: settings.endpoint,
        transport: settings.transport,
        onProgress: (status, pct) => {
          setPullStatus(status);
          setPullPercent(pct);
        },
      });
      setPullStatus(`Pulled ${pullName.trim()} successfully`);
      setPullName('');
      onTestConnection();
    } catch (err) {
      setPullStatus(err instanceof Error ? err.message : 'Model pull failed');
    } finally {
      setPulling(false);
    }
  };

  const handleUnload = async (name: string) => {
    await unloadOllamaModel(name, settings.endpoint, settings.transport);
    await refreshRunning();
  };

  const handleDelete = async (name: string) => {
    const ok = await deleteOllamaModel(name, settings.endpoint, settings.transport);
    setConfirmDeleteModel(null);
    if (ok) {
      onTestConnection();
      await refreshRunning();
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs">
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Ollama & Harness Settings"
        className="w-full max-w-2xl max-h-[88vh] flex flex-col rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#11141C] shadow-2xl overflow-hidden"
      >
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200 dark:border-slate-800">
          <div className="flex items-center gap-2.5">
            <Server className="w-4 h-4 text-blue-500" />
            <h2 className="text-base font-semibold text-slate-900 dark:text-white">
              Ollama Engine & Harness Settings
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close settings"
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-6 space-y-6">
          {/* Runtime Mode Switch */}
          <section className="space-y-3">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                  Runtime Backend
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Connect to your local Ollama daemon or use Demo Mode to explore the harness offline.
                </p>
              </div>
              <div className="inline-flex p-0.5 rounded-lg bg-slate-100 dark:bg-[#181C26]">
                <button
                  type="button"
                  onClick={() => update('demoMode', false)}
                  className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors ${
                    !settings.demoMode
                      ? 'bg-white dark:bg-[#242A38] text-slate-900 dark:text-white shadow-xs'
                      : 'text-slate-500'
                  }`}
                >
                  Local Ollama
                </button>
                <button
                  type="button"
                  onClick={() => update('demoMode', true)}
                  className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors ${
                    settings.demoMode
                      ? 'bg-white dark:bg-[#242A38] text-slate-900 dark:text-white shadow-xs'
                      : 'text-slate-500'
                  }`}
                >
                  Demo Mode
                </button>
              </div>
            </div>

            {!settings.demoMode && (
              <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#0C0F15] space-y-4">
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div className="sm:col-span-2">
                    <label
                      htmlFor="ollama-endpoint"
                      className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                    >
                      Ollama Endpoint URL
                    </label>
                    <input
                      id="ollama-endpoint"
                      value={settings.endpoint}
                      onChange={(e) => update('endpoint', e.target.value)}
                      placeholder="http://127.0.0.1:11434"
                      className="w-full px-3 py-2 text-xs font-mono bg-white dark:bg-[#141821] border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-white focus:outline-none focus:border-blue-500"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="ollama-transport"
                      className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                    >
                      Transport
                    </label>
                    <select
                      id="ollama-transport"
                      value={settings.transport}
                      onChange={(e) => update('transport', e.target.value as 'proxy' | 'direct')}
                      className="w-full px-3 py-2 text-xs bg-white dark:bg-[#141821] border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-white"
                    >
                      <option value="proxy">Server Proxy (/api/ollama)</option>
                      <option value="direct">Direct Browser Fetch</option>
                    </select>
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  <div className="text-xs">
                    {connectionStatus.checking ? (
                      <span className="text-slate-500">Checking Ollama daemon...</span>
                    ) : connectionStatus.ok ? (
                      <span className="inline-flex items-center gap-1.5 text-emerald-600 dark:text-emerald-400 font-medium">
                        <Check className="w-3.5 h-3.5" />
                        Connected {connectionStatus.version ? `(v${connectionStatus.version})` : ''}
                      </span>
                    ) : (
                      <span className="text-amber-600 dark:text-amber-400">
                        Unreachable: {connectionStatus.error || 'Start ollama serve locally'}
                      </span>
                    )}
                  </div>

                  <button
                    type="button"
                    onClick={() => {
                      onTestConnection();
                      refreshRunning();
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#171B24] text-slate-800 dark:text-slate-200 hover:border-slate-300 dark:hover:border-slate-600"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${connectionStatus.checking ? 'animate-spin' : ''}`} />
                    Test & Refresh Models
                  </button>
                </div>

                {!connectionStatus.ok && (
                  <div className="text-[11.5px] text-slate-500 dark:text-slate-400 bg-white dark:bg-[#141821] border border-slate-200 dark:border-slate-800 rounded-lg p-3 space-y-1">
                    <div>
                      Run Ollama locally with CORS enabled when connecting directly from a browser:
                    </div>
                    <code className="block font-mono text-slate-800 dark:text-slate-200">
                      OLLAMA_ORIGINS=&quot;*&quot; ollama serve
                    </code>
                  </div>
                )}

                {/* VRAM & Loaded Models (/api/ps) */}
                <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-700 dark:text-slate-300">
                      <Cpu className="w-3.5 h-3.5 text-blue-500" />
                      Active VRAM & Loaded Models (/api/ps)
                    </span>
                    <button
                      type="button"
                      onClick={refreshRunning}
                      className="text-[11px] font-mono text-blue-500 hover:underline"
                    >
                      {loadingPs ? 'Checking...' : 'Refresh VRAM'}
                    </button>
                  </div>

                  {runningModels.length === 0 ? (
                    <div className="text-xs text-slate-500 dark:text-slate-400">
                      No models currently resident in VRAM.
                    </div>
                  ) : (
                    <div className="space-y-1.5">
                      {runningModels.map((rm) => (
                        <div
                          key={rm.name}
                          className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#141821] text-xs"
                        >
                          <div className="min-w-0">
                            <div className="font-mono font-medium text-slate-900 dark:text-white truncate">
                              {rm.name}
                            </div>
                            <div className="text-[11px] font-mono text-slate-500 tabular-nums">
                              VRAM {formatBytes(rm.sizeVramBytes)} · Total {formatBytes(rm.sizeBytes)}
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => handleUnload(rm.name)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-medium text-amber-600 dark:text-amber-400 hover:bg-amber-500/10 shrink-0"
                          >
                            <PowerOff className="w-3 h-3" />
                            Unload
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Installed Models Delete Manager */}
                {connectionStatus.ok && models.length > 0 && (
                  <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-2">
                    <div className="text-xs font-medium text-slate-700 dark:text-slate-300">
                      Installed Local Models ({models.length})
                    </div>
                    <div className="max-h-32 overflow-y-auto space-y-1">
                      {models.map((m) => (
                        <div
                          key={m.name}
                          className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-md bg-white dark:bg-[#141821] border border-slate-200/80 dark:border-slate-800 text-xs"
                        >
                          <span className="font-mono text-slate-800 dark:text-slate-200 truncate">
                            {m.name} · {m.parameterSize} · {formatBytes(m.sizeBytes)}
                          </span>
                          {confirmDeleteModel === m.name ? (
                            <div className="flex items-center gap-1 shrink-0">
                              <button
                                type="button"
                                onClick={() => handleDelete(m.name)}
                                className="px-2 py-0.5 rounded bg-red-600 text-white text-[11px] font-medium"
                              >
                                Confirm
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteModel(null)}
                                className="px-1.5 py-0.5 text-[11px] text-slate-400"
                              >
                                Cancel
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteModel(m.name)}
                              aria-label={`Delete model ${m.name}`}
                              className="p-1 text-slate-400 hover:text-red-500 shrink-0"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Model Pull */}
                <form onSubmit={handlePullModel} className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-2">
                  <label
                    htmlFor="pull-model-name"
                    className="block text-xs font-medium text-slate-700 dark:text-slate-300"
                  >
                    Pull Model from Ollama Library
                  </label>
                  <div className="flex gap-2">
                    <input
                      id="pull-model-name"
                      value={pullName}
                      onChange={(e) => setPullName(e.target.value)}
                      placeholder="e.g. qwen2.5-coder:7b or deepseek-r1:8b"
                      className="flex-1 px-3 py-1.5 text-xs font-mono bg-white dark:bg-[#141821] border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-white focus:outline-none focus:border-blue-500"
                    />
                    <button
                      type="submit"
                      disabled={pulling || !pullName.trim()}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-blue-600 hover:bg-blue-500 disabled:opacity-40 text-white"
                    >
                      <Download className="w-3.5 h-3.5" />
                      {pulling ? 'Pulling...' : 'Pull'}
                    </button>
                  </div>
                  {pullStatus && (
                    <div className="text-xs font-mono text-slate-500 dark:text-slate-400">
                      {pullStatus} {pullPercent !== null ? `(${pullPercent}%)` : ''}
                    </div>
                  )}
                </form>
              </div>
            )}
          </section>

          {/* Agent & Surgical Patching */}
          <section className="space-y-3 pt-2 border-t border-slate-200 dark:border-slate-800">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                  Agentic Tools & Surgical Patching
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Allow models to inspect files, search code, run commands, and apply surgical diffs.
                </p>
              </div>
              <select
                aria-label="Max agent steps"
                value={settings.maxAgentSteps}
                onChange={(e) => update('maxAgentSteps', Number(e.target.value))}
                className="px-2.5 py-1.5 text-xs font-mono bg-white dark:bg-[#141821] border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-white"
              >
                <option value={3}>Max 3 steps</option>
                <option value={6}>Max 6 steps</option>
                <option value={10}>Max 10 steps</option>
              </select>
            </div>

            <div className="space-y-2.5">
              <label className="flex items-center justify-between cursor-pointer">
                <span className="text-xs text-slate-700 dark:text-slate-300">
                  Enable Autonomous Agent Mode (list, read, search, patch, run_command)
                </span>
                <input
                  type="checkbox"
                  checked={settings.agentMode}
                  onChange={(e) => update('agentMode', e.target.checked)}
                  className="w-4 h-4 accent-blue-600 rounded"
                />
              </label>

              <label className="flex items-center justify-between cursor-pointer">
                <span className="text-xs text-slate-700 dark:text-slate-300">
                  Require approval before executing shell commands
                </span>
                <input
                  type="checkbox"
                  checked={settings.requireCommandApproval}
                  onChange={(e) => update('requireCommandApproval', e.target.checked)}
                  className="w-4 h-4 accent-blue-600 rounded"
                />
              </label>

              <label className="flex items-center justify-between cursor-pointer">
                <span className="text-xs text-slate-700 dark:text-slate-300">
                  Require approval before applying &lt;foundry_patch&gt; diffs
                </span>
                <input
                  type="checkbox"
                  checked={settings.requirePatchApproval}
                  onChange={(e) => update('requirePatchApproval', e.target.checked)}
                  className="w-4 h-4 accent-blue-600 rounded"
                />
              </label>
            </div>
          </section>

          {/* Sampling & Context Parameters */}
          <section className="space-y-3 pt-2 border-t border-slate-200 dark:border-slate-800">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
              Inference Parameters
            </h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <div className="flex justify-between text-xs mb-1">
                  <label htmlFor="param-temp" className="text-slate-600 dark:text-slate-300">
                    Temperature
                  </label>
                  <span className="font-mono text-slate-500 tabular-nums">{settings.temperature}</span>
                </div>
                <input
                  id="param-temp"
                  type="range"
                  min={0}
                  max={1.5}
                  step={0.05}
                  value={settings.temperature}
                  onChange={(e) => update('temperature', Number(e.target.value))}
                  className="w-full accent-blue-600"
                />
              </div>

              <div>
                <div className="flex justify-between text-xs mb-1">
                  <label htmlFor="param-top-p" className="text-slate-600 dark:text-slate-300">
                    Top P
                  </label>
                  <span className="font-mono text-slate-500 tabular-nums">{settings.topP}</span>
                </div>
                <input
                  id="param-top-p"
                  type="range"
                  min={0.1}
                  max={1}
                  step={0.05}
                  value={settings.topP}
                  onChange={(e) => update('topP', Number(e.target.value))}
                  className="w-full accent-blue-600"
                />
              </div>

              <div>
                <label
                  htmlFor="param-ctx"
                  className="block text-xs text-slate-600 dark:text-slate-300 mb-1"
                >
                  Context Window (num_ctx)
                </label>
                <select
                  id="param-ctx"
                  value={settings.numCtx}
                  onChange={(e) => update('numCtx', Number(e.target.value))}
                  className="w-full px-3 py-1.5 text-xs font-mono bg-white dark:bg-[#141821] border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-white"
                >
                  <option value={4096}>4,096 tokens</option>
                  <option value={8192}>8,192 tokens</option>
                  <option value={16384}>16,384 tokens</option>
                  <option value={32768}>32,768 tokens</option>
                  <option value={65536}>65,536 tokens</option>
                  <option value={131072}>131,072 tokens</option>
                </select>
              </div>

              <div>
                <label
                  htmlFor="param-max-tokens"
                  className="block text-xs text-slate-600 dark:text-slate-300 mb-1"
                >
                  Max Output Tokens
                </label>
                <select
                  id="param-max-tokens"
                  value={settings.maxTokens}
                  onChange={(e) => update('maxTokens', Number(e.target.value))}
                  className="w-full px-3 py-1.5 text-xs font-mono bg-white dark:bg-[#141821] border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-white"
                >
                  <option value={2048}>2,048 tokens</option>
                  <option value={4096}>4,096 tokens</option>
                  <option value={8192}>8,192 tokens</option>
                  <option value={16384}>16,384 tokens</option>
                </select>
              </div>
            </div>
          </section>

          {/* System Prompt Preset */}
          <section className="space-y-3">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
              System Harness Persona
            </h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {PRESET_OPTIONS.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => update('systemPreset', p.id)}
                  className={`text-left p-3 rounded-xl border transition-colors ${
                    settings.systemPreset === p.id
                      ? 'border-blue-500 bg-blue-500/8'
                      : 'border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700'
                  }`}
                >
                  <div className="text-xs font-semibold text-slate-900 dark:text-white">{p.label}</div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">{p.desc}</div>
                </button>
              ))}
            </div>

            {settings.systemPreset === 'custom' && (
              <textarea
                aria-label="Custom system prompt"
                rows={4}
                value={settings.customSystemPrompt}
                onChange={(e) => update('customSystemPrompt', e.target.value)}
                placeholder="Write custom system instructions..."
                className="w-full p-3 text-xs font-mono rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#141821] text-slate-900 dark:text-white focus:outline-none focus:border-blue-500"
              />
            )}
          </section>

          {/* Vibe Automation */}
          <section className="space-y-2.5 pt-2 border-t border-slate-200 dark:border-slate-800">
            <label className="flex items-center justify-between cursor-pointer">
              <span className="text-xs text-slate-700 dark:text-slate-300">
                Auto-apply generated files into workspace tree
              </span>
              <input
                type="checkbox"
                checked={settings.autoApplyFiles}
                onChange={(e) => update('autoApplyFiles', e.target.checked)}
                className="w-4 h-4 accent-blue-600 rounded"
              />
            </label>
            <label className="flex items-center justify-between cursor-pointer">
              <span className="text-xs text-slate-700 dark:text-slate-300">
                Auto-open streaming artifacts in Studio pane
              </span>
              <input
                type="checkbox"
                checked={settings.autoOpenArtifact}
                onChange={(e) => update('autoOpenArtifact', e.target.checked)}
                className="w-4 h-4 accent-blue-600 rounded"
              />
            </label>
          </section>
        </div>

        <div className="px-6 py-3.5 border-t border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#0D1016] flex justify-end">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
};
