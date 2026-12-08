import React, { useCallback, useEffect, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronRight,
  Cpu,
  Database,
  Download,
  Pencil,
  Plus,
  PowerOff,
  RefreshCw,
  Server,
  Trash2,
  X,
} from 'lucide-react';
import type {
  InferenceSettings,
  MemoryEntry,
  ModelProfile,
  OllamaModelInfo,
  RunningOllamaModel,
  WorkspaceFile,
} from '../types/harness';
import {
  deleteOllamaModel,
  fetchRunningModels,
  pullOllamaModel,
  unloadOllamaModel,
} from '../utils/ollamaClient';
import {
  isLikelyEmbeddingModel,
  RECOMMENDED_EMBEDDING_MODELS,
  resolveActiveEmbeddingModel,
} from '../utils/embeddings';
import { buildHarnessSystemPrompt } from '../utils/harnessParser';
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
  memories?: MemoryEntry[];
  sessionId?: string;
  workspaceFiles?: Record<string, WorkspaceFile>;
  compactedSummary?: string;
  profiles?: ModelProfile[];
  activeProfileId?: string;
  onSelectProfile?: (profileId: string) => void;
  onSaveCustomProfile?: (draft: Partial<ModelProfile>) => void;
  onDeleteCustomProfile?: (profileId: string) => void;
}

export const SettingsModal: React.FC<SettingsModalProps> = ({
  open,
  onClose,
  settings,
  onChange,
  connectionStatus,
  onTestConnection,
  models = [],
  memories = [],
  sessionId = '',
  workspaceFiles = {},
  compactedSummary,
  profiles = [],
  activeProfileId = 'standard',
  onSelectProfile,
  onSaveCustomProfile,
  onDeleteCustomProfile,
}) => {
  const [pullName, setPullName] = useState('');
  const [pulling, setPulling] = useState(false);
  const [pullStatus, setPullStatus] = useState<string | null>(null);
  const [pullPercent, setPullPercent] = useState<number | null>(null);
  const [runningModels, setRunningModels] = useState<RunningOllamaModel[]>([]);
  const [loadingPs, setLoadingPs] = useState(false);
  const [confirmDeleteModel, setConfirmDeleteModel] = useState<string | null>(null);
  const [showPromptPreview, setShowPromptPreview] = useState(false);
  const [profileFormOpen, setProfileFormOpen] = useState(false);
  const [editingProfileId, setEditingProfileId] = useState<string | undefined>(undefined);
  const [profileName, setProfileName] = useState('');
  const [profileDesc, setProfileDesc] = useState('');
  const [profileInstructions, setProfileInstructions] = useState('');
  const [profileModel, setProfileModel] = useState('');
  const [profileTemp, setProfileTemp] = useState(0.25);
  const [profileAgent, setProfileAgent] = useState(true);
  const [profileThink, setProfileThink] = useState(true);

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

  const runPullModel = async (targetName: string) => {
    const clean = targetName.trim();
    if (!clean || pulling) return;
    setPulling(true);
    setPullStatus(`Pulling ${clean}...`);
    setPullPercent(null);
    try {
      await pullOllamaModel({
        modelName: clean,
        endpoint: settings.endpoint,
        transport: settings.transport,
        onProgress: (status, pct) => {
          setPullStatus(status);
          setPullPercent(pct);
        },
      });
      setPullStatus(`Pulled ${clean} successfully`);
      setPullName('');
      onTestConnection();
    } catch (err) {
      setPullStatus(err instanceof Error ? err.message : 'Model pull failed');
    } finally {
      setPulling(false);
    }
  };

  const handlePullModel = async (e: React.FormEvent) => {
    e.preventDefault();
    await runPullModel(pullName);
  };

  const embeddingModels = models.filter(
    (m) => m.isEmbedding || isLikelyEmbeddingModel(m.name, m.family)
  );
  const nonEmbeddingModels = models.filter(
    (m) => !(m.isEmbedding || isLikelyEmbeddingModel(m.name, m.family))
  );
  const resolvedEmbedding = resolveActiveEmbeddingModel(settings.embeddingModel, models);
  const activeProfile = profiles.find((p) => p.id === activeProfileId);
  const isCustomPromptMode = settings.systemPreset === 'custom';
  const effectivePromptPreview = buildHarnessSystemPrompt(
    settings.systemPreset,
    settings.customSystemPrompt,
    workspaceFiles,
    settings.agentMode,
    {
      activeEmbeddingModel: resolvedEmbedding || undefined,
      memoryEnabled: settings.memoryEnabled,
      webToolsEnabled: settings.webToolsEnabled,
      compactionToolEnabled: true,
      memories,
      sessionId,
      compactedSummary,
      profileName: activeProfile?.name,
      profileInstructions: activeProfile?.instructions,
    }
  );

  const openNewProfileForm = () => {
    setEditingProfileId(undefined);
    setProfileName('');
    setProfileDesc('');
    setProfileInstructions('');
    setProfileModel('');
    setProfileTemp(settings.temperature);
    setProfileAgent(settings.agentMode);
    setProfileThink(settings.thinkEnabled);
    setProfileFormOpen(true);
  };

  const openEditProfileForm = (p: ModelProfile) => {
    setEditingProfileId(p.id);
    setProfileName(p.name);
    setProfileDesc(p.description);
    setProfileInstructions(p.instructions);
    setProfileModel(p.defaultModel || '');
    setProfileTemp(p.temperature);
    setProfileAgent(p.agentMode);
    setProfileThink(p.thinkEnabled);
    setProfileFormOpen(true);
  };

  const handleSaveProfileForm = (e: React.FormEvent) => {
    e.preventDefault();
    if (!profileName.trim() || !onSaveCustomProfile) return;
    onSaveCustomProfile({
      id: editingProfileId,
      name: profileName.trim(),
      description: profileDesc.trim(),
      instructions: profileInstructions.trim(),
      defaultModel: profileModel.trim() || undefined,
      temperature: profileTemp,
      agentMode: profileAgent,
      thinkEnabled: profileThink,
    });
    setProfileFormOpen(false);
    setEditingProfileId(undefined);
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
        className="w-full max-w-2xl max-h-[88vh] flex flex-col rounded-2xl border border-zinc-200 dark:border-white/[0.1] bg-white dark:bg-[#16161A] shadow-2xl overflow-hidden"
      >
        <div className="flex items-center justify-between px-6 py-4 border-b border-zinc-200/80 dark:border-white/[0.07]">
          <div className="flex items-center gap-2.5">
            <Server className="w-4 h-4 text-zinc-600 dark:text-zinc-300" />
            <h2 className="text-base font-semibold text-zinc-900 dark:text-zinc-100">
              Ollama Engine & Harness Settings
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close settings"
            className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-white/[0.06] transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-6 space-y-6">
          {/* Runtime Mode Switch */}
          <section className="space-y-3">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                  Runtime Backend
                </h3>
                <p className="text-xs text-zinc-500 dark:text-zinc-400">
                  Connect to your local Ollama daemon or use Demo Mode to explore the harness offline.
                </p>
              </div>
              <div className="inline-flex p-0.5 rounded-lg bg-zinc-100 dark:bg-white/[0.05] shrink-0">
                <button
                  type="button"
                  onClick={() => update('demoMode', false)}
                  className={`px-3 py-1.5 rounded-md text-xs font-medium whitespace-nowrap transition-colors ${
                    !settings.demoMode
                      ? 'bg-white dark:bg-white/[0.12] text-zinc-900 dark:text-zinc-50 shadow-xs'
                      : 'text-zinc-500 dark:text-zinc-400'
                  }`}
                >
                  Local Ollama
                </button>
                <button
                  type="button"
                  onClick={() => update('demoMode', true)}
                  className={`px-3 py-1.5 rounded-md text-xs font-medium whitespace-nowrap transition-colors ${
                    settings.demoMode
                      ? 'bg-white dark:bg-white/[0.12] text-zinc-900 dark:text-zinc-50 shadow-xs'
                      : 'text-zinc-500 dark:text-zinc-400'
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

          {/* Embedding Model & Semantic Search (RAG) */}
          <section className="space-y-3 pt-2 border-t border-slate-200 dark:border-slate-800">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold text-slate-900 dark:text-white flex items-center gap-1.5">
                  <Database className="w-4 h-4 text-blue-500" />
                  Embedding Model &amp; Semantic Search (RAG)
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Index workspace files with an installed embedding model. It auto-injects relevant chunks (RAG) and powers the coding model&apos;s semantic_search tool.
                </p>
              </div>
            </div>

            <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#0C0F15] space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="sm:col-span-2">
                  <label
                    htmlFor="embedding-model-select"
                    className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                  >
                    Embedding Model
                  </label>
                  <select
                    id="embedding-model-select"
                    aria-label="Embedding model"
                    value={settings.embeddingModel}
                    onChange={(e) => update('embeddingModel', e.target.value)}
                    className="w-full px-3 py-2 text-xs font-mono bg-white dark:bg-[#141821] border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-white focus:outline-none focus:border-blue-500"
                  >
                    <option value="auto">
                      Auto ({resolvedEmbedding ? `using ${resolvedEmbedding}` : 'no embedding model installed'})
                    </option>
                    <option value="disabled">Disabled (Keyword search only)</option>
                    {embeddingModels.length > 0 && (
                      <optgroup label="Installed Embedding Models">
                        {embeddingModels.map((m) => (
                          <option key={m.name} value={m.name}>
                            {m.name} ({m.parameterSize})
                          </option>
                        ))}
                      </optgroup>
                    )}
                    {nonEmbeddingModels.length > 0 && (
                      <optgroup label="Other Installed Models">
                        {nonEmbeddingModels.map((m) => (
                          <option key={m.name} value={m.name}>
                            {m.name} ({m.parameterSize})
                          </option>
                        ))}
                      </optgroup>
                    )}
                  </select>
                </div>

                <div>
                  <label
                    htmlFor="rag-topk-select"
                    className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                  >
                    Retrieved Chunks
                  </label>
                  <select
                    id="rag-topk-select"
                    value={settings.ragTopK}
                    onChange={(e) => update('ragTopK', Number(e.target.value))}
                    className="w-full px-3 py-2 text-xs font-mono bg-white dark:bg-[#141821] border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-white"
                  >
                    <option value={3}>Top 3 chunks</option>
                    <option value={4}>Top 4 chunks</option>
                    <option value={6}>Top 6 chunks</option>
                    <option value={8}>Top 8 chunks</option>
                  </select>
                </div>
              </div>

              <label className="flex items-center justify-between cursor-pointer pt-1">
                <span className="text-xs text-slate-700 dark:text-slate-300">
                  Auto-inject relevant semantic workspace chunks (RAG) into chat turns
                </span>
                <input
                  type="checkbox"
                  checked={settings.ragEnabled}
                  onChange={(e) => update('ragEnabled', e.target.checked)}
                  className="w-4 h-4 accent-blue-600 rounded"
                />
              </label>

              {!settings.demoMode && connectionStatus.ok && (
                <div className="pt-2 border-t border-slate-200/80 dark:border-slate-800/80 space-y-2">
                  <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                    {embeddingModels.length === 0
                      ? 'No dedicated embedding model detected locally. One-click pull:'
                      : 'Install additional Ollama embedding models:'}
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {RECOMMENDED_EMBEDDING_MODELS.map((rec) => {
                      const alreadyInstalled = models.some((m) =>
                        m.name.toLowerCase().startsWith(rec.name)
                      );
                      return (
                        <button
                          key={rec.name}
                          type="button"
                          disabled={pulling || alreadyInstalled}
                          onClick={() => runPullModel(rec.name)}
                          title={rec.note}
                          className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[11px] font-mono border transition-colors ${
                            alreadyInstalled
                              ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
                              : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-[#141821] text-slate-700 dark:text-slate-200 hover:border-blue-500'
                          } disabled:opacity-70`}
                        >
                          {alreadyInstalled ? (
                            <Check className="w-3 h-3" />
                          ) : (
                            <Download className="w-3 h-3" />
                          )}
                          {rec.name}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          </section>

          {/* Context Compaction & Persistent Memory */}
          <section className="space-y-3 pt-2 border-t border-slate-200 dark:border-slate-800">
            <div>
              <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                Context Compaction &amp; Persistent Memory
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Keep long coding sessions within num_ctx and allow models to recall project conventions across sessions.
              </p>
            </div>

            <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#0C0F15] space-y-3">
              <label className="flex items-center justify-between cursor-pointer">
                <span className="text-xs text-slate-700 dark:text-slate-300">
                  Auto-compact older conversation turns when approaching context limit
                </span>
                <input
                  type="checkbox"
                  checked={settings.autoCompact}
                  onChange={(e) => update('autoCompact', e.target.checked)}
                  className="w-4 h-4 accent-blue-600 rounded"
                />
              </label>

              {settings.autoCompact && (
                <div className="flex items-center justify-between gap-3">
                  <label
                    htmlFor="compact-threshold-select"
                    className="text-xs text-slate-600 dark:text-slate-300"
                  >
                    Auto-compaction threshold
                  </label>
                  <select
                    id="compact-threshold-select"
                    value={settings.compactThresholdRatio}
                    onChange={(e) => update('compactThresholdRatio', Number(e.target.value))}
                    className="px-2.5 py-1.5 text-xs font-mono bg-white dark:bg-[#141821] border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-white"
                  >
                    <option value={0.6}>60% of num_ctx</option>
                    <option value={0.72}>72% of num_ctx (Recommended)</option>
                    <option value={0.85}>85% of num_ctx</option>
                  </select>
                </div>
              )}

              <label className="flex items-center justify-between cursor-pointer pt-1 border-t border-slate-200/80 dark:border-slate-800/80">
                <span className="text-xs text-slate-700 dark:text-slate-300">
                  Enable Persistent Model Memory (inject saved memories + memory_read / memory_write tools)
                </span>
                <input
                  type="checkbox"
                  checked={settings.memoryEnabled}
                  onChange={(e) => update('memoryEnabled', e.target.checked)}
                  className="w-4 h-4 accent-blue-600 rounded"
                />
              </label>
            </div>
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
                  Enable Autonomous Agent Mode (files, artifacts, search, semantic_search, patch, run_command, delete_file, compact_context)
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
                  Enable Free Web Search &amp; Docs URL Fetch (web_search, fetch_url)
                </span>
                <input
                  type="checkbox"
                  checked={settings.webToolsEnabled}
                  onChange={(e) => update('webToolsEnabled', e.target.checked)}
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
                  Require approval before deleting workspace files
                </span>
                <input
                  type="checkbox"
                  checked={settings.requireDeleteApproval}
                  onChange={(e) => update('requireDeleteApproval', e.target.checked)}
                  className="w-4 h-4 accent-blue-600 rounded"
                />
              </label>

              <label className="flex items-start justify-between gap-3 cursor-pointer">
                <div>
                  <span className="text-xs text-slate-700 dark:text-slate-300">
                    Auto-approve surgical patches (files &amp; artifacts)
                  </span>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                    Apply <code className="font-mono">&lt;foundry_patch&gt;</code>, <code className="font-mono">patch_file</code>, and <code className="font-mono">patch_artifact</code> diffs automatically without prompting. Uncheck to require approval first.
                  </p>
                </div>
                <input
                  type="checkbox"
                  data-testid="settings-auto-approve-patches"
                  checked={!settings.requirePatchApproval}
                  onChange={(e) => {
                    const autoApprove = e.target.checked;
                    onChange({
                      ...settings,
                      autoApprovePatches: autoApprove,
                      requirePatchApproval: !autoApprove,
                    });
                  }}
                  className="w-4 h-4 accent-blue-600 rounded mt-0.5 shrink-0"
                />
              </label>

              {/* Auto-Verify & Auto-Fix Loop */}
              <div className="mt-3 p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#0C0F15] space-y-3">
                <label className="flex items-start justify-between gap-3 cursor-pointer">
                  <div>
                    <div className="text-xs font-semibold text-slate-900 dark:text-white">
                      Auto-Verify &amp; Auto-Fix After Edits
                    </div>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                      Automatically verify changes after the model finishes writing code (using <code className="font-mono">auto</code> project/syntax detection or your custom command) and feed any errors back to auto-fix.
                    </p>
                  </div>
                  <input
                    type="checkbox"
                    data-testid="settings-autoverify-toggle"
                    checked={settings.autoVerifyEnabled}
                    onChange={(e) => update('autoVerifyEnabled', e.target.checked)}
                    className="w-4 h-4 accent-blue-600 rounded mt-0.5 shrink-0"
                  />
                </label>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  <div className="sm:col-span-2">
                    <label
                      htmlFor="auto-verify-command"
                      className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1"
                    >
                      Verification Command
                    </label>
                    <input
                      id="auto-verify-command"
                      data-testid="settings-autoverify-command"
                      value={settings.autoVerifyCommand}
                      onChange={(e) => update('autoVerifyCommand', e.target.value)}
                      placeholder="auto, npm test, npx tsc --noEmit, pytest"
                      className="w-full px-3 py-1.5 text-xs font-mono bg-white dark:bg-[#141821] border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-white focus:outline-none focus:border-blue-500"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="auto-verify-retries"
                      className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1"
                    >
                      Max Auto-Fix Retries
                    </label>
                    <select
                      id="auto-verify-retries"
                      data-testid="settings-autoverify-retries"
                      value={settings.autoVerifyMaxRetries}
                      onChange={(e) => update('autoVerifyMaxRetries', Number(e.target.value))}
                      className="w-full px-2.5 py-1.5 text-xs font-mono bg-white dark:bg-[#141821] border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-white"
                    >
                      <option value={1}>1 retry</option>
                      <option value={2}>2 retries</option>
                      <option value={3}>3 retries</option>
                    </select>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[11px] text-slate-500 dark:text-slate-400 mr-1">
                    Presets:
                  </span>
                  {(
                    [
                      { label: 'auto', command: 'auto' },
                      { label: 'npm test', command: 'npm test' },
                      { label: 'npx tsc --noEmit', command: 'npx tsc --noEmit' },
                      { label: 'npm run build', command: 'npm run build' },
                      { label: 'pytest', command: 'pytest' },
                    ] as const
                  ).map((preset) => (
                    <button
                      key={preset.command}
                      type="button"
                      onClick={() => update('autoVerifyCommand', preset.command)}
                      className={`px-2 py-0.5 rounded-md border text-[11px] font-mono transition-colors ${
                        settings.autoVerifyCommand.trim().toLowerCase() === preset.command
                          ? 'border-blue-500/60 bg-blue-500/12 text-blue-600 dark:text-blue-300'
                          : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-[#141821] text-slate-600 dark:text-slate-300 hover:border-slate-300 dark:hover:border-slate-600'
                      }`}
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>
              </div>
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

              <div>
                <label
                  htmlFor="param-max-thinking"
                  className="block text-xs text-slate-600 dark:text-slate-300 mb-1"
                >
                  Max Thinking Tokens
                </label>
                <select
                  id="param-max-thinking"
                  value={settings.maxThinkingTokens}
                  onChange={(e) => update('maxThinkingTokens', Number(e.target.value))}
                  className="w-full px-3 py-1.5 text-xs font-mono bg-white dark:bg-[#141821] border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-white"
                >
                  <option value={0}>Unlimited</option>
                  <option value={256}>256 tokens</option>
                  <option value={512}>512 tokens</option>
                  <option value={1024}>1,024 tokens</option>
                  <option value={2048}>2,048 tokens</option>
                </select>
              </div>
            </div>
          </section>

          {/* Model Profiles & System Instructions */}
          <section className="space-y-3 pt-2 border-t border-slate-200 dark:border-slate-800">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                  Model Profiles &amp; Prompt Presets
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Switch reusable setups combining instructions, temperature, agent tools, and preferred model.
                </p>
              </div>
              <div className="flex items-center gap-2">
                {onSaveCustomProfile && (
                  <button
                    type="button"
                    data-testid="settings-new-profile-btn"
                    onClick={openNewProfileForm}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-medium transition-colors"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    New Profile
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setShowPromptPreview((v) => !v)}
                  className="inline-flex items-center gap-1 text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline"
                >
                  {showPromptPreview ? (
                    <ChevronDown className="w-3.5 h-3.5" />
                  ) : (
                    <ChevronRight className="w-3.5 h-3.5" />
                  )}
                  Prompt Preview
                </button>
              </div>
            </div>

            {profiles.length > 0 && onSelectProfile && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {profiles.map((prof) => {
                  const isActive = prof.id === activeProfileId;
                  return (
                    <div
                      key={prof.id}
                      data-testid={`settings-profile-card-${prof.id}`}
                      className={`p-3 rounded-xl border transition-colors flex flex-col justify-between gap-2 ${
                        isActive
                          ? 'border-blue-500 bg-blue-500/8'
                          : 'border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => onSelectProfile(prof.id)}
                        className="text-left w-full"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-semibold text-slate-900 dark:text-white truncate">
                            {prof.name}
                          </span>
                          <span className="text-[10px] font-mono text-slate-400 shrink-0">
                            T={prof.temperature}
                          </span>
                        </div>
                        {prof.description && (
                          <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 line-clamp-2">
                            {prof.description}
                          </div>
                        )}
                      </button>

                      <div className="flex items-center justify-between gap-2 pt-1 border-t border-slate-200/60 dark:border-slate-800/60 text-[10.5px] font-mono text-slate-400">
                        <span className="truncate">
                          {prof.defaultModel ? prof.defaultModel : prof.agentMode ? 'Agent On' : 'Chat Only'}
                        </span>
                        {!prof.builtIn && (
                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              type="button"
                              aria-label={`Edit profile ${prof.name}`}
                              onClick={() => openEditProfileForm(prof)}
                              className="p-1 rounded text-slate-400 hover:text-slate-800 dark:hover:text-white"
                            >
                              <Pencil className="w-3 h-3" />
                            </button>
                            {onDeleteCustomProfile && (
                              <button
                                type="button"
                                aria-label={`Delete profile ${prof.name}`}
                                onClick={() => onDeleteCustomProfile(prof.id)}
                                className="p-1 rounded text-slate-400 hover:text-red-500"
                              >
                                <Trash2 className="w-3 h-3" />
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {profileFormOpen && onSaveCustomProfile && (
              <form
                onSubmit={handleSaveProfileForm}
                data-testid="settings-profile-form"
                className="p-4 rounded-xl border border-blue-500/40 bg-slate-50/90 dark:bg-[#0D1119] space-y-3"
              >
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-slate-900 dark:text-white">
                    {editingProfileId ? 'Edit Custom Profile' : 'Create Custom Profile'}
                  </span>
                  <button
                    type="button"
                    onClick={() => setProfileFormOpen(false)}
                    aria-label="Cancel profile editor"
                    className="p-1 text-slate-400 hover:text-slate-900 dark:hover:text-white"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <div>
                    <label
                      htmlFor="profile-name-input"
                      className="block text-[11px] font-medium text-slate-600 dark:text-slate-300 mb-1"
                    >
                      Profile Name
                    </label>
                    <input
                      id="profile-name-input"
                      data-testid="profile-name-input"
                      type="text"
                      required
                      value={profileName}
                      onChange={(e) => setProfileName(e.target.value)}
                      placeholder="e.g. Grant Proposal Writer"
                      className="w-full px-2.5 py-1.5 text-xs bg-white dark:bg-[#141821] border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-white focus:outline-none focus:border-blue-500"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="profile-model-select"
                      className="block text-[11px] font-medium text-slate-600 dark:text-slate-300 mb-1"
                    >
                      Default Model (Optional)
                    </label>
                    <select
                      id="profile-model-select"
                      value={profileModel}
                      onChange={(e) => setProfileModel(e.target.value)}
                      className="w-full px-2.5 py-1.5 text-xs font-mono bg-white dark:bg-[#141821] border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-white"
                    >
                      <option value="">Keep current session model</option>
                      {nonEmbeddingModels.map((m) => (
                        <option key={m.name} value={m.name}>
                          {m.name}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div>
                  <label
                    htmlFor="profile-desc-input"
                    className="block text-[11px] font-medium text-slate-600 dark:text-slate-300 mb-1"
                  >
                    Short Description
                  </label>
                  <input
                    id="profile-desc-input"
                    type="text"
                    value={profileDesc}
                    onChange={(e) => setProfileDesc(e.target.value)}
                    placeholder="What this profile specializes in..."
                    className="w-full px-2.5 py-1.5 text-xs bg-white dark:bg-[#141821] border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-white focus:outline-none focus:border-blue-500"
                  />
                </div>

                <div>
                  <label
                    htmlFor="profile-instructions-input"
                    className="block text-[11px] font-medium text-slate-600 dark:text-slate-300 mb-1"
                  >
                    System Instructions
                  </label>
                  <textarea
                    id="profile-instructions-input"
                    data-testid="profile-instructions-input"
                    rows={3}
                    value={profileInstructions}
                    onChange={(e) => setProfileInstructions(e.target.value)}
                    placeholder="Instructions layered on top of Foundry's workspace tools and formats..."
                    className="w-full p-2.5 text-xs font-mono bg-white dark:bg-[#141821] border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-white focus:outline-none focus:border-blue-500"
                  />
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-4 text-xs text-slate-700 dark:text-slate-300">
                    <label className="inline-flex items-center gap-1.5">
                      <span>Temp:</span>
                      <input
                        type="number"
                        min={0}
                        max={1.5}
                        step={0.05}
                        value={profileTemp}
                        onChange={(e) => setProfileTemp(Number(e.target.value))}
                        className="w-16 px-2 py-1 text-xs font-mono bg-white dark:bg-[#141821] border border-slate-200 dark:border-slate-700 rounded"
                      />
                    </label>
                    <label className="inline-flex items-center gap-1.5 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={profileAgent}
                        onChange={(e) => setProfileAgent(e.target.checked)}
                        className="w-3.5 h-3.5 accent-blue-600 rounded"
                      />
                      <span>Agent Tools</span>
                    </label>
                    <label className="inline-flex items-center gap-1.5 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={profileThink}
                        onChange={(e) => setProfileThink(e.target.checked)}
                        className="w-3.5 h-3.5 accent-blue-600 rounded"
                      />
                      <span>Thinking</span>
                    </label>
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setProfileFormOpen(false)}
                      className="px-2.5 py-1 rounded-md text-xs text-slate-500 hover:text-slate-900 dark:hover:text-white"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      data-testid="save-profile-submit"
                      className="px-3 py-1 rounded-md bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold"
                    >
                      Save Profile
                    </button>
                  </div>
                </div>
              </form>
            )}

            <label className="flex items-center justify-between cursor-pointer pt-1">
              <span className="text-xs text-slate-700 dark:text-slate-300">
                Append extra custom instructions on top of active profile
              </span>
              <input
                type="checkbox"
                checked={isCustomPromptMode}
                onChange={(e) => update('systemPreset', e.target.checked ? 'custom' : 'standard')}
                className="w-4 h-4 accent-blue-600 rounded"
              />
            </label>

            {isCustomPromptMode && (
              <textarea
                aria-label="Custom system prompt"
                rows={3}
                value={settings.customSystemPrompt}
                onChange={(e) => update('customSystemPrompt', e.target.value)}
                placeholder="Add custom instructions layered on top of Foundry's active profile and workspace context..."
                className="w-full p-3 text-xs font-mono rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#141821] text-slate-900 dark:text-white focus:outline-none focus:border-blue-500"
              />
            )}

            {showPromptPreview && (
              <pre className="max-h-52 overflow-y-auto p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B0E14] text-[11px] font-mono text-slate-700 dark:text-slate-300 whitespace-pre-wrap leading-relaxed">
                {effectivePromptPreview}
              </pre>
            )}
          </section>

          {/* Workspace Automation */}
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

