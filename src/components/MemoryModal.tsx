import React, { useMemo, useRef, useState } from 'react';
import { useModalFocusTrap } from '../utils/useModalFocusTrap';
import {
  Brain,
  Check,
  Copy,
  Download,
  FolderKanban,
  Globe,
  Loader2,
  Pencil,
  Plus,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import type { MemoryEntry } from '../types/harness';
import {
  EXTERNAL_MEMORY_EXPORT_PROMPT,
  parseImportedMemories,
  type ParsedImportedMemory,
} from '../utils/memoryImport';
import type { ModelMemoryExtractionResult } from '../utils/ollamaClient';

interface MemoryModalProps {
  open: boolean;
  onClose: () => void;
  memories: MemoryEntry[];
  activeSessionId: string;
  activeSessionTitle: string;
  memoryEnabled: boolean;
  onToggleMemoryEnabled: (enabled: boolean) => void;
  onSaveMemory: (input: {
    id?: string;
    title: string;
    content: string;
    scope: 'global' | 'session';
  }) => void;
  onDeleteMemory: (id: string) => void;
  initialTab?: 'saved' | 'import';
  activeModel?: string;
  demoMode?: boolean;
  onExtractMemoriesWithModel?: (
    rawText: string,
    existingMemories: MemoryEntry[],
    signal?: AbortSignal
  ) => Promise<ModelMemoryExtractionResult>;
}

export const MemoryModal: React.FC<MemoryModalProps> = ({
  open,
  onClose,
  memories,
  activeSessionId,
  activeSessionTitle,
  memoryEnabled,
  onToggleMemoryEnabled,
  onSaveMemory,
  onDeleteMemory,
  initialTab = 'saved',
  activeModel = '',
  demoMode = false,
  onExtractMemoriesWithModel,
}) => {
  const [modalTab, setModalTab] = useState<'saved' | 'import'>(initialTab);
  const [filterScope, setFilterScope] = useState<'all' | 'global' | 'session'>('all');
  const [editingId, setEditingId] = useState<string | undefined>(undefined);
  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [scope, setScope] = useState<'global' | 'session'>('global');

  // Import from another AI provider state (model-driven atomic parsing)
  const [copiedPrompt, setCopiedPrompt] = useState(false);
  const [importText, setImportText] = useState('');
  const [importScope, setImportScope] = useState<'global' | 'session'>('global');
  const [extracting, setExtracting] = useState(false);
  const [extractedResult, setExtractedResult] = useState<ModelMemoryExtractionResult | null>(null);
  const [deselectedIds, setDeselectedIds] = useState<Record<string, boolean>>({});
  const [forceSelectedIds, setForceSelectedIds] = useState<Record<string, boolean>>({});
  const [importBanner, setImportBanner] = useState<string | null>(null);
  const [confirmDeleteMemoryId, setConfirmDeleteMemoryId] = useState<string | null>(null);
  const extractAbortRef = useRef<AbortController | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);

  useModalFocusTrap({ open, containerRef: dialogRef, onClose });

  React.useEffect(() => {
    if (open) {
      setModalTab(initialTab);
      setConfirmDeleteMemoryId(null);
    } else {
      extractAbortRef.current?.abort();
    }
  }, [open, initialTab]);

  const activeMemories = useMemo(
    () =>
      memories
        .filter((m) => m.scope === 'global' || (m.scope === 'session' && m.sessionId === activeSessionId))
        .sort((a, b) => b.updatedAt - a.updatedAt),
    [memories, activeSessionId]
  );

  const visibleMemories = useMemo(() => {
    if (filterScope === 'all') return activeMemories;
    return activeMemories.filter((m) => m.scope === filterScope);
  }, [activeMemories, filterScope]);

  const parsedCandidates: ParsedImportedMemory[] = extractedResult?.items || [];

  const isCandidateChecked = (id: string, defaultSelected: boolean) => {
    if (forceSelectedIds[id]) return true;
    if (deselectedIds[id]) return false;
    return defaultSelected;
  };

  const selectedCandidates = useMemo(
    () => parsedCandidates.filter((c) => isCandidateChecked(c.id, c.selected)),
    [parsedCandidates, deselectedIds, forceSelectedIds]
  );

  if (!open) return null;

  const resetForm = () => {
    setEditingId(undefined);
    setTitle('');
    setContent('');
    setScope('global');
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim() || !content.trim()) return;
    onSaveMemory({
      id: editingId,
      title: title.trim(),
      content: content.trim(),
      scope,
    });
    resetForm();
  };

  const startEdit = (entry: MemoryEntry) => {
    setModalTab('saved');
    setEditingId(entry.id);
    setTitle(entry.title);
    setContent(entry.content);
    setScope(entry.scope);
  };

  const handleCopyExportPrompt = async () => {
    try {
      await navigator.clipboard.writeText(EXTERNAL_MEMORY_EXPORT_PROMPT);
      setCopiedPrompt(true);
      window.setTimeout(() => setCopiedPrompt(false), 2000);
    } catch {
      setCopiedPrompt(true);
      window.setTimeout(() => setCopiedPrompt(false), 2000);
    }
  };

  const handleParseWithModel = async () => {
    const trimmed = importText.trim();
    if (!trimmed || extracting) return;

    extractAbortRef.current?.abort();
    const controller = new AbortController();
    extractAbortRef.current = controller;

    setExtracting(true);
    setExtractedResult(null);
    setDeselectedIds({});
    setForceSelectedIds({});

    try {
      if (onExtractMemoriesWithModel) {
        const res = await onExtractMemoriesWithModel(trimmed, activeMemories, controller.signal);
        if (!controller.signal.aborted) {
          setExtractedResult(res);
        }
      } else {
        setExtractedResult({
          items: parseImportedMemories(trimmed, activeMemories, { splitUnrelated: true }),
          source: 'local_fallback',
          modelUsed: 'Local atomic parser',
        });
      }
    } catch (err) {
      if ((err as Error)?.name !== 'AbortError') {
        setExtractedResult({
          items: parseImportedMemories(trimmed, activeMemories, { splitUnrelated: true }),
          source: 'local_fallback',
          modelUsed: 'Local atomic parser',
          note: 'Fell back to local atomic splitter.',
        });
      }
    } finally {
      if (!controller.signal.aborted) {
        setExtracting(false);
      }
    }
  };

  const toggleCandidate = (id: string, currentlyChecked: boolean) => {
    if (currentlyChecked) {
      setForceSelectedIds((prev) => {
        const next = { ...prev };
        delete next[id];
        return next;
      });
      setDeselectedIds((prev) => ({ ...prev, [id]: true }));
    } else {
      setDeselectedIds((prev) => {
        const next = { ...prev };
        delete next[id];
        return next;
      });
      setForceSelectedIds((prev) => ({ ...prev, [id]: true }));
    }
  };

  const handleImportSelected = () => {
    if (selectedCandidates.length === 0) return;
    if (!memoryEnabled) {
      onToggleMemoryEnabled(true);
    }
    for (const item of selectedCandidates) {
      onSaveMemory({
        title: item.title,
        content: item.content,
        scope: importScope,
      });
    }
    const count = selectedCandidates.length;
    setImportText('');
    setExtractedResult(null);
    setDeselectedIds({});
    setForceSelectedIds({});
    setImportBanner(`Imported ${count} atomic ${count === 1 ? 'memory' : 'memories'} into Foundry.`);
    setModalTab('saved');
    window.setTimeout(() => setImportBanner(null), 4000);
  };

  const fieldClass =
    'px-3 py-2 text-xs bg-white dark:bg-[#16161A] border border-zinc-200 dark:border-white/[0.1] rounded-xl text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 dark:placeholder:text-zinc-500 focus:outline-none focus:border-zinc-400 dark:focus:border-white/[0.24] transition-colors';

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/65 backdrop-blur-xs"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label="Persistent Model Memory"
        className="w-full max-w-2xl max-h-[88vh] flex flex-col rounded-2xl border border-zinc-200 dark:border-white/[0.09] bg-[var(--surface-elevated)] shadow-2xl overflow-hidden"
      >
        <div className="flex items-center justify-between px-6 py-4 border-b border-zinc-200/80 dark:border-white/[0.07] gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <Brain className="w-4 h-4 text-zinc-500 dark:text-zinc-400 shrink-0" />
            <div className="min-w-0">
              <h2 className="text-sm font-semibold tracking-tight text-zinc-900 dark:text-zinc-100 truncate">
                Memory
              </h2>
              <p className="text-xs text-zinc-500 dark:text-zinc-400 truncate">
                Shared across sessions via system context and autonomous model tools.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <div className="inline-flex p-0.5 rounded-lg bg-zinc-100 dark:bg-[#111113] border border-zinc-200/70 dark:border-white/[0.06]">
              <button
                type="button"
                data-testid="memory-tab-saved"
                onClick={() => setModalTab('saved')}
                className={`px-2.5 py-1 rounded-md text-xs font-medium transition-colors ${
                  modalTab === 'saved'
                    ? 'bg-white dark:bg-[#222229] text-zinc-950 dark:text-white shadow-2xs dark:shadow-none'
                    : 'text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200'
                }`}
              >
                Saved ({activeMemories.length})
              </button>
              <button
                type="button"
                data-testid="memory-tab-import"
                onClick={() => setModalTab('import')}
                className={`px-2.5 py-1 rounded-md text-xs font-medium transition-colors inline-flex items-center gap-1 ${
                  modalTab === 'import'
                    ? 'bg-white dark:bg-[#222229] text-zinc-950 dark:text-white shadow-2xs dark:shadow-none'
                    : 'text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200'
                }`}
              >
                <Download className="w-3 h-3" />
                Import from AI
              </button>
            </div>

            <button
              type="button"
              onClick={onClose}
              aria-label="Close memory manager"
              className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-white/[0.06] shrink-0 transition-colors"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto px-6 py-5 space-y-5">
          {importBanner && (
            <div className="flex items-center gap-2 px-4 py-2.5 rounded-xl border border-emerald-500/25 bg-emerald-500/[0.08] text-xs text-emerald-700 dark:text-emerald-300">
              <Check className="w-4 h-4 shrink-0" />
              <span>{importBanner}</span>
            </div>
          )}

          {!memoryEnabled && (
            <div className="flex items-center justify-between gap-3 px-4 py-3 rounded-xl border border-amber-500/25 bg-amber-500/[0.07] text-xs text-amber-800 dark:text-amber-300">
              <span>Persistent memory is currently disabled for model turns.</span>
              <button
                type="button"
                onClick={() => onToggleMemoryEnabled(true)}
                className="px-2.5 py-1 rounded-lg bg-amber-600 text-white font-medium hover:bg-amber-500 shrink-0 transition-colors"
              >
                Enable Memory
              </button>
            </div>
          )}

          {modalTab === 'import' ? (
            <div className="space-y-4">
              {/* Step 1: Copy Simple Natural Export Prompt */}
              <div className="p-4 rounded-xl border border-zinc-200/80 dark:border-white/[0.08] bg-zinc-50/70 dark:bg-[#111113] space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="w-5 h-5 rounded-full bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-950 text-[11px] font-bold flex items-center justify-center shrink-0">
                      1
                    </span>
                    <span className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                      Ask ChatGPT, Claude, Gemini, or Perplexity for your memories
                    </span>
                  </div>
                  <button
                    type="button"
                    data-testid="memory-copy-export-prompt"
                    onClick={() => void handleCopyExportPrompt()}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 dark:bg-zinc-100 dark:hover:bg-white text-white dark:text-zinc-950 text-xs font-medium shrink-0 transition-colors"
                  >
                    {copiedPrompt ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                    {copiedPrompt ? 'Copied!' : 'Copy Prompt'}
                  </button>
                </div>

                <pre className="p-3 rounded-lg bg-white dark:bg-[#18181c] border border-zinc-200/80 dark:border-white/[0.07] text-[11px] font-mono text-zinc-700 dark:text-zinc-300 whitespace-pre-wrap leading-relaxed select-all">
                  {EXTERNAL_MEMORY_EXPORT_PROMPT}
                </pre>
              </div>

              {/* Step 2: Paste Raw Export & Let Foundry's Model Sort Into Atomic Units */}
              <div className="p-4 rounded-xl border border-zinc-200/80 dark:border-white/[0.08] bg-zinc-50/70 dark:bg-[#111113] space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="w-5 h-5 rounded-full bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-950 text-[11px] font-bold flex items-center justify-center shrink-0">
                      2
                    </span>
                    <span className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                      Paste the raw reply — Foundry&apos;s model will sort it into atomic memories
                    </span>
                  </div>
                  <select
                    aria-label="Import target scope"
                    value={importScope}
                    onChange={(e) => setImportScope(e.target.value as 'global' | 'session')}
                    className={fieldClass}
                  >
                    <option value="global">Import as Global</option>
                    <option value="session">This session only</option>
                  </select>
                </div>

                <textarea
                  data-testid="memory-import-textarea"
                  aria-label="Paste memories from another AI"
                  rows={5}
                  value={importText}
                  onChange={(e) => {
                    setImportText(e.target.value);
                    if (extractedResult) {
                      setExtractedResult(null);
                      setDeselectedIds({});
                      setForceSelectedIds({});
                    }
                  }}
                  placeholder="Paste anything the other AI gave you — paragraphs, bullet dumps, notes, or JSON. Foundry's model will parse and separate unrelated facts into individual memory units for embedding search."
                  className={`w-full resize-y leading-relaxed font-mono text-[11px] ${fieldClass}`}
                />

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[11px] text-zinc-500 dark:text-zinc-400">
                    {demoMode
                      ? 'Demo Mode: uses local atomic splitter (connect a model to parse with AI)'
                      : activeModel
                      ? `Model parser: ${activeModel}`
                      : 'Select a model to parse semantically'}
                  </span>
                  <button
                    type="button"
                    data-testid="memory-parse-with-model-btn"
                    disabled={!importText.trim() || extracting}
                    onClick={() => void handleParseWithModel()}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 dark:bg-zinc-100 dark:hover:bg-white disabled:opacity-40 text-white dark:text-zinc-950 text-xs font-semibold transition-colors"
                  >
                    {extracting ? (
                      <>
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        Parsing with AI…
                      </>
                    ) : (
                      <>
                        <Sparkles className="w-3.5 h-3.5" />
                        Parse &amp; Split into Memories
                      </>
                    )}
                  </button>
                </div>

                {/* Step 3: Review Model-Sorted Atomic Units */}
                {extractedResult && (
                  <div className="space-y-2.5 pt-2 border-t border-zinc-200/70 dark:border-white/[0.07]">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <span className="font-medium text-zinc-700 dark:text-zinc-300 flex flex-wrap items-center gap-1.5">
                        <Sparkles className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                        <span>
                          {parsedCandidates.length} atomic{' '}
                          {parsedCandidates.length === 1 ? 'memory' : 'memories'} ({selectedCandidates.length} selected)
                        </span>
                        <span
                          data-testid="memory-parse-source-badge"
                          className={`text-[10px] font-normal px-1.5 py-0.5 rounded border ${
                            extractedResult.source === 'model'
                              ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/25'
                              : 'bg-zinc-200/70 dark:bg-white/[0.06] text-zinc-600 dark:text-zinc-400 border-zinc-300/60 dark:border-white/[0.08]'
                          }`}
                        >
                          {extractedResult.source === 'model'
                            ? `Parsed by ${extractedResult.modelUsed}`
                            : extractedResult.modelUsed}
                        </span>
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          setImportText('');
                          setExtractedResult(null);
                          setDeselectedIds({});
                          setForceSelectedIds({});
                        }}
                        className="text-[11px] text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-200"
                      >
                        Clear
                      </button>
                    </div>

                    {extractedResult.note && (
                      <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                        {extractedResult.note}
                      </p>
                    )}

                    {parsedCandidates.length === 0 ? (
                      <div className="py-4 text-center text-xs text-zinc-500 dark:text-zinc-400">
                        No durable memories were found in the pasted text.
                      </div>
                    ) : (
                      <>
                        <div className="max-h-56 overflow-y-auto space-y-1.5 pr-1">
                          {parsedCandidates.map((item) => {
                            const checked = isCandidateChecked(item.id, item.selected);
                            return (
                              <label
                                key={item.id}
                                className={`flex items-start gap-2.5 p-2.5 rounded-lg border cursor-pointer transition-colors ${
                                  checked
                                    ? 'border-zinc-300 dark:border-white/[0.14] bg-white dark:bg-[#19191e]'
                                    : 'border-zinc-200/60 dark:border-white/[0.05] bg-zinc-100/50 dark:bg-[#131316] opacity-70'
                                }`}
                              >
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  onChange={() => toggleCandidate(item.id, checked)}
                                  className="mt-0.5 rounded accent-zinc-900 dark:accent-zinc-100"
                                />
                                <div className="min-w-0 flex-1">
                                  <div className="flex flex-wrap items-center gap-1.5">
                                    <span className="text-xs font-medium text-zinc-900 dark:text-zinc-100">
                                      {item.title}
                                    </span>
                                    {item.isDuplicate && (
                                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/25">
                                        {item.duplicateReason || 'Duplicate'}
                                      </span>
                                    )}
                                  </div>
                                  <p className="text-[11px] text-zinc-600 dark:text-zinc-400 leading-relaxed mt-0.5">
                                    {item.content}
                                  </p>
                                </div>
                              </label>
                            );
                          })}
                        </div>

                        <div className="flex items-center justify-end pt-1">
                          <button
                            type="button"
                            data-testid="memory-import-confirm-btn"
                            disabled={selectedCandidates.length === 0}
                            onClick={handleImportSelected}
                            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-zinc-900 hover:bg-zinc-800 dark:bg-zinc-100 dark:hover:bg-white disabled:opacity-40 text-white dark:text-zinc-950 text-xs font-semibold transition-colors"
                          >
                            <Download className="w-3.5 h-3.5" />
                            Import {selectedCandidates.length}{' '}
                            {selectedCandidates.length === 1 ? 'Memory' : 'Memories'}
                          </button>
                        </div>
                      </>
                    )}
                  </div>
                )}
              </div>
            </div>
          ) : (
            <>
              {/* Add / Edit Memory Form */}
              <form
                onSubmit={handleSubmit}
                className="p-4 rounded-xl border border-zinc-200/80 dark:border-white/[0.07] bg-zinc-50/70 dark:bg-[#111113] space-y-3"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-zinc-800 dark:text-zinc-200">
                    {editingId ? 'Edit Memory' : 'Add Memory'}
                  </span>
                  {editingId && (
                    <button
                      type="button"
                      onClick={resetForm}
                      className="text-xs text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100 transition-colors"
                    >
                      Cancel edit
                    </button>
                  )}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  <input
                    aria-label="Memory title"
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    placeholder="e.g. Coding Conventions"
                    className={`sm:col-span-2 ${fieldClass}`}
                  />
                  <select
                    aria-label="Memory scope"
                    value={scope}
                    onChange={(e) => setScope(e.target.value as 'global' | 'session')}
                    className={fieldClass}
                  >
                    <option value="global">Global (All sessions)</option>
                    <option value="session">This session only</option>
                  </select>
                </div>

                <textarea
                  aria-label="Memory content"
                  rows={2}
                  value={content}
                  onChange={(e) => setContent(e.target.value)}
                  placeholder="e.g. Use TypeScript strict mode, Tailwind CSS v4, and node:test for unit tests."
                  className={`w-full resize-none leading-relaxed ${fieldClass}`}
                />

                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] text-zinc-500 dark:text-zinc-400 truncate">
                    {scope === 'global'
                      ? 'Available in every workspace & new session'
                      : `Scoped to "${activeSessionTitle}"`}
                  </span>
                  <button
                    type="submit"
                    disabled={!title.trim() || !content.trim()}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 dark:bg-zinc-100 dark:hover:bg-white disabled:opacity-40 text-white dark:text-zinc-950 text-xs font-medium shrink-0 transition-colors"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    {editingId ? 'Update' : 'Save Memory'}
                  </button>
                </div>
              </form>

              {/* Filter Bar */}
              <div className="flex items-center justify-between gap-2">
                <div className="inline-flex p-0.5 rounded-lg bg-zinc-100 dark:bg-[#111113] border border-zinc-200/70 dark:border-white/[0.06]">
                  {(['all', 'global', 'session'] as const).map((tab) => (
                    <button
                      key={tab}
                      type="button"
                      onClick={() => setFilterScope(tab)}
                      className={`px-3 py-1 rounded-md text-xs font-medium transition-colors ${
                        filterScope === tab
                          ? 'bg-white dark:bg-[#222229] text-zinc-950 dark:text-white shadow-2xs dark:shadow-none'
                          : 'text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200'
                      }`}
                    >
                      {tab === 'all' ? 'All Active' : tab === 'global' ? 'Global' : 'Session'}
                    </button>
                  ))}
                </div>
                <span className="text-[11px] font-mono text-zinc-400 dark:text-zinc-500 tabular-nums">
                  {visibleMemories.length} saved
                </span>
              </div>

              {/* Saved Memories List */}
              {visibleMemories.length === 0 ? (
                <div className="py-10 text-center rounded-xl border border-dashed border-zinc-200 dark:border-white/[0.08] space-y-2.5">
                  <p className="text-xs text-zinc-500 dark:text-zinc-400">
                    No saved memories yet. Add conventions above or bring your memories from ChatGPT, Claude, or Gemini.
                  </p>
                  <button
                    type="button"
                    onClick={() => setModalTab('import')}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-zinc-100 dark:bg-white/[0.06] hover:bg-zinc-200 dark:hover:bg-white/[0.1] text-xs font-medium text-zinc-800 dark:text-zinc-200 transition-colors"
                  >
                    <Download className="w-3.5 h-3.5" />
                    Import Memory from Another AI
                  </button>
                </div>
              ) : (
                <div className="space-y-2">
                  {visibleMemories.map((mem) => (
                    <div
                      key={mem.id}
                      className="px-4 py-3.5 rounded-xl border border-zinc-200/80 dark:border-white/[0.07] bg-zinc-50/50 dark:bg-[#111113] flex items-start justify-between gap-3"
                    >
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                          <span className="text-[13px] font-medium text-zinc-900 dark:text-zinc-100">
                            {mem.title}
                          </span>
                          <span className="inline-flex items-center gap-1 text-[11px] text-zinc-500 dark:text-zinc-400">
                            {mem.scope === 'global' ? (
                              <Globe className="w-3 h-3" />
                            ) : (
                              <FolderKanban className="w-3 h-3" />
                            )}
                            {mem.scope}
                          </span>
                          <span className="text-zinc-300 dark:text-zinc-700">·</span>
                          <span className="text-[11px] text-zinc-400 dark:text-zinc-500">
                            {mem.source}
                          </span>
                        </div>
                        <p className="text-xs text-zinc-600 dark:text-zinc-400 leading-relaxed whitespace-pre-wrap">
                          {mem.content}
                        </p>
                      </div>

                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => startEdit(mem)}
                          aria-label={`Edit ${mem.title}`}
                          className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-200/60 dark:hover:bg-white/[0.06] transition-colors"
                        >
                          <Pencil className="w-3.5 h-3.5" />
                        </button>
                        {confirmDeleteMemoryId === mem.id ? (
                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => {
                                setConfirmDeleteMemoryId(null);
                                onDeleteMemory(mem.id);
                              }}
                              className="px-2 py-1 rounded-lg text-[11px] font-medium bg-red-500/15 text-red-600 dark:text-red-400 hover:bg-red-500/25 transition-colors cursor-pointer"
                            >
                              Delete
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteMemoryId(null)}
                              className="px-1.5 py-1 rounded-lg text-[11px] text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100 transition-colors cursor-pointer"
                            >
                              Cancel
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteMemoryId(mem.id)}
                            aria-label={`Delete ${mem.title}`}
                            className="p-1.5 rounded-lg text-zinc-400 hover:text-red-500 hover:bg-red-500/[0.08] transition-colors cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </>
          )}
        </div>

        <div className="px-6 py-3.5 border-t border-zinc-200/80 dark:border-white/[0.07] bg-zinc-50/70 dark:bg-[#111113]/80 flex justify-end">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 dark:bg-zinc-100 dark:hover:bg-white text-white dark:text-zinc-950 text-xs font-medium transition-colors"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
};
