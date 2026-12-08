import React, { useMemo, useState } from 'react';
import { Brain, Globe, FolderKanban, Pencil, Plus, Trash2, X } from 'lucide-react';
import type { MemoryEntry } from '../types/harness';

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
}) => {
  const [filterScope, setFilterScope] = useState<'all' | 'global' | 'session'>('all');
  const [editingId, setEditingId] = useState<string | undefined>(undefined);
  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [scope, setScope] = useState<'global' | 'session'>('global');

  const visibleMemories = useMemo(() => {
    const active = memories
      .filter((m) => m.scope === 'global' || (m.scope === 'session' && m.sessionId === activeSessionId))
      .sort((a, b) => b.updatedAt - a.updatedAt);

    if (filterScope === 'all') return active;
    return active.filter((m) => m.scope === filterScope);
  }, [memories, activeSessionId, filterScope]);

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
    setEditingId(entry.id);
    setTitle(entry.title);
    setContent(entry.content);
    setScope(entry.scope);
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
        role="dialog"
        aria-modal="true"
        aria-label="Persistent Model Memory"
        className="w-full max-w-2xl max-h-[86vh] flex flex-col rounded-2xl border border-zinc-200 dark:border-white/[0.09] bg-white dark:bg-[#16161A] shadow-2xl overflow-hidden"
      >
        <div className="flex items-center justify-between px-6 py-4 border-b border-zinc-200/80 dark:border-white/[0.07]">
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
          <button
            type="button"
            onClick={onClose}
            aria-label="Close memory manager"
            className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-white/[0.06] shrink-0 transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-6 py-5 space-y-5">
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
            <div className="py-12 text-center rounded-xl border border-dashed border-zinc-200 dark:border-white/[0.08] text-xs text-zinc-500 dark:text-zinc-400">
              No saved memories yet. Add project rules above, or ask the model in Agent Mode to
              remember conventions.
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
                    <button
                      type="button"
                      onClick={() => onDeleteMemory(mem.id)}
                      aria-label={`Delete ${mem.title}`}
                      className="p-1.5 rounded-lg text-zinc-400 hover:text-red-500 hover:bg-red-500/[0.08] transition-colors"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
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
