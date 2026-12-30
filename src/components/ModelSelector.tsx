import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Brain, Check, ChevronDown, Eye, Loader2, Play, PowerOff, Search, X } from 'lucide-react';
import type { OllamaModelInfo } from '../types/harness';
import {
  buildModelMetadataParts,
  filterModelsByQuery,
  formatModelSize,
  getModelThinkingCapability,
  splitModelName,
} from '../utils/modelSelector';
import { getModelFamilyMeta } from '../utils/studioTheme';

export interface LoadedModelEntry {
  status: 'loaded' | 'loading';
  sizeBytes?: number;
}

interface ModelSelectorProps {
  models: OllamaModelInfo[];
  selectedModel: string;
  onSelectModel: (model: string) => void;
  menuPlacement?: 'top' | 'bottom';
  testId?: string;
  compact?: boolean;
  loadedModels?: Record<string, LoadedModelEntry>;
  onRefreshLoadedModels?: () => void;
  onUnloadModel?: (model: string) => Promise<void>;
  isStreaming?: boolean;
  isLlamaOffline?: boolean;
  onStartLlamaCpp?: () => Promise<void>;
  startingLlamaCpp?: boolean;
}

export const ModelSelector: React.FC<ModelSelectorProps> = ({
  models,
  selectedModel,
  onSelectModel,
  menuPlacement = 'top',
  testId = 'composer-model-select-btn',
  compact = false,
  loadedModels,
  onRefreshLoadedModels,
  onUnloadModel,
  isStreaming = false,
  isLlamaOffline = false,
  onStartLlamaCpp,
  startingLlamaCpp = false,
}) => {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const [unloadingModel, setUnloadingModel] = useState<string | null>(null);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const onRefreshRef = useRef(onRefreshLoadedModels);
  onRefreshRef.current = onRefreshLoadedModels;

  const filteredModels = useMemo(
    () => filterModelsByQuery(models, query),
    [models, query]
  );

  const selectedParts = useMemo(() => splitModelName(selectedModel), [selectedModel]);
  const selectedFamily = useMemo(() => getModelFamilyMeta(selectedModel), [selectedModel]);

  useEffect(() => {
    if (!open) return;
    onRefreshRef.current?.();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const selectedIdx = filteredModels.findIndex((m) => m.name === selectedModel);
    setActiveIndex(selectedIdx >= 0 ? selectedIdx : 0);
  }, [open, filteredModels, selectedModel]);

  useEffect(() => {
    if (!open) return;
    const raf = requestAnimationFrame(() => {
      searchInputRef.current?.focus();
    });
    const handlePointerDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
        setQuery('');
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setOpen(false);
        setQuery('');
        triggerRef.current?.focus();
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      cancelAnimationFrame(raf);
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const el = optionRefs.current[activeIndex];
    el?.scrollIntoView({ block: 'nearest' });
  }, [open, activeIndex]);

  const handleSelect = (name: string) => {
    onSelectModel(name);
    setOpen(false);
    setQuery('');
    triggerRef.current?.focus();
  };

  const handleUnload = async (modelName: string) => {
    if (!onUnloadModel || unloadingModel) return;
    setUnloadingModel(modelName);
    try {
      await onUnloadModel(modelName);
    } finally {
      setUnloadingModel(null);
    }
  };

  const handleListKeyDown = (e: React.KeyboardEvent) => {
    if (filteredModels.length === 0) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIndex((idx) => (idx + 1) % filteredModels.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIndex((idx) => (idx - 1 + filteredModels.length) % filteredModels.length);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const target = filteredModels[activeIndex] || filteredModels[0];
      if (target) handleSelect(target.name);
    }
  };

  const loadedCount = useMemo(() => {
    if (!loadedModels) return 0;
    return Object.values(loadedModels).filter((m) => m.status === 'loaded').length;
  }, [loadedModels]);

  return (
    <div
      ref={containerRef}
      className={
        compact
          ? 'relative inline-flex max-w-[210px]'
          : 'relative min-w-0 flex-1 max-w-[164px] @[720px]:max-w-[196px]'
      }
    >
      <button
        ref={triggerRef}
        type="button"
        data-testid={testId}
        aria-label="Active model"
        aria-haspopup="listbox"
        aria-expanded={open}
        title={selectedModel}
        onClick={() => setOpen((v) => !v)}
        className={`w-full min-w-0 overflow-hidden inline-flex items-center justify-between gap-1 rounded-lg px-2 py-1 text-xs font-mono transition-colors cursor-pointer focus:outline-none focus-visible:ring-1 focus-visible:ring-blue-500/60 ${
          open
            ? 'bg-zinc-100 dark:bg-white/[0.08] text-zinc-950 dark:text-zinc-100'
            : 'text-zinc-700 dark:text-zinc-300 hover:text-zinc-950 dark:hover:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-white/[0.06]'
        }`}
      >
        <span className="inline-flex items-center gap-1.5 min-w-0 flex-1">
          <span
            aria-hidden="true"
            className={`w-[18px] h-[18px] rounded-[5px] border text-[9px] font-semibold font-sans tracking-tight inline-flex items-center justify-center shrink-0 ${selectedFamily.badgeClass}`}
          >
            {selectedFamily.monogram}
          </span>
          <span className="truncate min-w-0 text-left">
            <span className="text-zinc-800 dark:text-zinc-200">{selectedParts.base || selectedModel}</span>
            {selectedParts.tag && (
              <span className="text-zinc-400 dark:text-zinc-500">:{selectedParts.tag}</span>
            )}
          </span>
        </span>
        <ChevronDown
          className={`w-3 h-3 text-zinc-400 dark:text-zinc-500 shrink-0 transition-transform ${
            open ? 'rotate-180' : ''
          }`}
        />
      </button>

      {open && (
        <div
          role="listbox"
          aria-label="Available models"
          data-testid="composer-model-menu"
          onKeyDown={handleListKeyDown}
          className={`absolute ${
            menuPlacement === 'bottom' ? 'top-full mt-2' : 'bottom-full mb-2'
          } left-0 w-[332px] sm:w-[368px] max-w-[min(92vw,380px)] rounded-2xl border border-zinc-200 dark:border-white/[0.1] bg-[var(--surface-panel)] shadow-2xl shadow-black/25 dark:shadow-black/60 overflow-hidden z-40`}
        >
          {/* Search & count header */}
          <div className="px-3 py-2 border-b border-zinc-200/75 dark:border-white/[0.07] flex items-center gap-2">
            <Search className="w-3.5 h-3.5 text-zinc-400 dark:text-zinc-500 shrink-0" />
            <input
              ref={searchInputRef}
              type="text"
              aria-label="Filter models"
              data-testid="composer-model-search"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setActiveIndex(0);
              }}
              placeholder="Filter models, size, or vision..."
              className="flex-1 min-w-0 bg-transparent text-xs text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 dark:placeholder:text-zinc-500 focus:outline-none"
            />
            {query ? (
              <button
                type="button"
                aria-label="Clear model filter"
                onClick={() => {
                  setQuery('');
                  searchInputRef.current?.focus();
                }}
                className="p-0.5 rounded text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200"
              >
                <X className="w-3 h-3" />
              </button>
            ) : (
              <span className="text-[10.5px] font-mono tabular-nums text-zinc-400 dark:text-zinc-500 shrink-0">
                {loadedCount > 0 ? `${loadedCount} loaded · ${models.length}` : models.length}
              </span>
            )}
          </div>

          {/* Model list */}
          <div className="max-h-72 overflow-y-auto p-1.5 space-y-0.5">
            {filteredModels.length === 0 ? (
              <div className="px-3 py-6 text-center space-y-2">
                <div className="text-xs text-zinc-500 dark:text-zinc-400">
                  {query
                    ? `No models matching “${query}”`
                    : isLlamaOffline
                    ? 'llama-server is currently offline'
                    : 'No models available'}
                </div>
                {query ? (
                  <button
                    type="button"
                    onClick={() => {
                      setQuery('');
                      searchInputRef.current?.focus();
                    }}
                    className="text-[11px] font-medium text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
                  >
                    Clear filter
                  </button>
                ) : isLlamaOffline && onStartLlamaCpp ? (
                  <button
                    type="button"
                    data-testid="model-selector-start-llamacpp-btn"
                    disabled={startingLlamaCpp}
                    onClick={() => void onStartLlamaCpp()}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-zinc-900 hover:bg-zinc-800 dark:bg-zinc-100 dark:hover:bg-white text-white dark:text-zinc-950 disabled:opacity-50 cursor-pointer transition-colors"
                  >
                    {startingLlamaCpp ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Play className="w-3.5 h-3.5" />
                    )}
                    <span>{startingLlamaCpp ? 'Starting llama.cpp…' : 'Start llama.cpp'}</span>
                  </button>
                ) : null}
              </div>
            ) : (
              filteredModels.map((model, idx) => {
                const isSelected = model.name === selectedModel;
                const isHighlighted = idx === activeIndex;
                const parts = splitModelName(model.name);
                const metaParts = buildModelMetadataParts(model);
                const sizeLabel = formatModelSize(model.sizeBytes);
                const cap = getModelThinkingCapability(model);
                const loadedEntry = loadedModels?.[model.name];
                const isLoaded = loadedEntry?.status === 'loaded';
                const isLoadingModel = loadedEntry?.status === 'loading';
                const isUnloading = unloadingModel === model.name;
                const unloadDisabled = isUnloading || (isStreaming && isSelected);
                const vramLabel =
                  loadedEntry?.sizeBytes && loadedEntry.sizeBytes > 0
                    ? formatModelSize(loadedEntry.sizeBytes)
                    : null;

                return (
                  <div
                    key={model.name}
                    onMouseEnter={() => setActiveIndex(idx)}
                    className={`flex items-center gap-1 rounded-xl transition-colors ${
                      isSelected
                        ? 'bg-blue-500/[0.09] dark:bg-blue-500/[0.14]'
                        : isHighlighted
                        ? 'bg-zinc-100/90 dark:bg-white/[0.06]'
                        : 'hover:bg-zinc-100/80 dark:hover:bg-white/[0.05]'
                    }`}
                  >
                    <button
                      ref={(el) => {
                        optionRefs.current[idx] = el;
                      }}
                      type="button"
                      role="option"
                      aria-selected={isSelected}
                      data-testid={`model-option-${model.name}`}
                      onClick={() => handleSelect(model.name)}
                      className="flex-1 min-w-0 text-left px-2.5 py-2 space-y-1 cursor-pointer focus:outline-none"
                    >
                      {/* Top row: family monogram + model name + capability glyphs + active check */}
                      <div className="flex items-center justify-between gap-2 min-w-0">
                        <span className="inline-flex items-center gap-2 min-w-0">
                          <span
                            aria-hidden="true"
                            className={`w-5 h-5 rounded-md border text-[9.5px] font-semibold font-sans tracking-tight inline-flex items-center justify-center shrink-0 ${
                              getModelFamilyMeta(model.name).badgeClass
                            }`}
                          >
                            {getModelFamilyMeta(model.name).monogram}
                          </span>
                          <span className="truncate font-mono text-[12px] leading-tight min-w-0">
                            {parts.prefix && (
                              <span className="text-zinc-400 dark:text-zinc-500">
                                {parts.prefix}/
                              </span>
                            )}
                            <span
                              className={`font-medium ${
                                isSelected
                                  ? 'text-blue-700 dark:text-blue-300'
                                  : 'text-zinc-900 dark:text-zinc-100'
                              }`}
                            >
                              {parts.base}
                            </span>
                            {parts.tag && (
                              <span
                                className={
                                  isSelected
                                    ? 'text-blue-600/75 dark:text-blue-300/70'
                                    : 'text-zinc-400 dark:text-zinc-500'
                                }
                              >
                                :{parts.tag}
                              </span>
                            )}
                          </span>
                        </span>

                        <div className="flex items-center gap-1.5 shrink-0">
                          {cap.mode !== 'none' && (
                            <span
                              title={
                                cap.mode === 'levels'
                                  ? `Multi-level thinking (${cap.levels.length} levels)`
                                  : 'Extended thinking'
                              }
                              className={
                                cap.mode === 'levels'
                                  ? 'text-blue-500 dark:text-blue-400'
                                  : 'text-zinc-400 dark:text-zinc-500'
                              }
                            >
                              <Brain className="w-3.5 h-3.5" />
                            </span>
                          )}
                          {model.isVision && (
                            <span
                              title="Vision / image inputs supported"
                              className="text-zinc-400 dark:text-zinc-500"
                            >
                              <Eye className="w-3.5 h-3.5" />
                            </span>
                          )}
                          {isSelected && (
                            <Check className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400 shrink-0" />
                          )}
                        </div>
                      </div>

                      {/* Bottom row: unboxed spec + loaded status on left, aligned size on right */}
                      {(metaParts.length > 0 || sizeLabel || isLoaded || isLoadingModel) && (
                        <div className="flex items-center justify-between gap-2 text-[11px] leading-tight tabular-nums">
                          <span className="truncate text-zinc-500 dark:text-zinc-400 min-w-0">
                            {isLoaded && (
                              <span
                                data-testid={`model-loaded-status-${model.name}`}
                                className="text-emerald-600 dark:text-emerald-400 font-medium"
                              >
                                Loaded{vramLabel ? ` (${vramLabel})` : ''}
                              </span>
                            )}
                            {isLoadingModel && (
                              <span className="text-amber-600 dark:text-amber-400 font-medium">
                                Loading
                              </span>
                            )}
                            {(isLoaded || isLoadingModel) && metaParts.length > 0 && (
                              <span aria-hidden="true"> · </span>
                            )}
                            {metaParts.join(' · ')}
                          </span>
                          {sizeLabel && (
                            <span className="text-[10.5px] font-mono text-zinc-400 dark:text-zinc-500 shrink-0">
                              {sizeLabel}
                            </span>
                          )}
                        </div>
                      )}
                    </button>

                    {isLoaded && onUnloadModel && (
                      <button
                        type="button"
                        data-testid={`model-unload-btn-${model.name}`}
                        aria-label={`Unload ${model.name}`}
                        disabled={unloadDisabled}
                        title={
                          isStreaming && isSelected
                            ? 'Wait for the current response to finish before unloading'
                            : `Unload ${model.name} from memory`
                        }
                        onClick={() => void handleUnload(model.name)}
                        className="mr-1.5 inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-medium text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-200/70 dark:hover:bg-white/[0.08] disabled:opacity-40 disabled:cursor-not-allowed whitespace-nowrap shrink-0 cursor-pointer transition-colors"
                      >
                        {isUnloading ? (
                          <Loader2 className="w-3 h-3 animate-spin" />
                        ) : (
                          <PowerOff className="w-3 h-3" />
                        )}
                        <span>Unload</span>
                      </button>
                    )}
                  </div>
                );
              })
            )}
          </div>

          {isLlamaOffline && filteredModels.length > 0 && onStartLlamaCpp && (
            <div className="px-3 py-2 border-t border-zinc-200/75 dark:border-white/[0.07] flex items-center justify-between gap-2 bg-zinc-50/80 dark:bg-white/[0.02]">
              <span className="text-[11px] text-zinc-500 dark:text-zinc-400 truncate">
                llama-server is offline
              </span>
              <button
                type="button"
                data-testid="model-selector-start-llamacpp-btn"
                disabled={startingLlamaCpp}
                onClick={() => void onStartLlamaCpp()}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium bg-zinc-900 hover:bg-zinc-800 dark:bg-zinc-100 dark:hover:bg-white text-white dark:text-zinc-950 disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer transition-colors"
              >
                {startingLlamaCpp ? (
                  <Loader2 className="w-3 h-3 animate-spin" />
                ) : (
                  <Play className="w-3 h-3" />
                )}
                <span>{startingLlamaCpp ? 'Starting…' : 'Start llama.cpp'}</span>
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
