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

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs">
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Persistent Model Memory"
        className="w-full max-w-2xl max-h-[88vh] flex flex-col rounded-2xl border border-zinc-200 dark:border-white/[0.1] bg-white dark:bg-[#16161A] shadow-2xl overflow-hidden"
      >
        <div className="flex items-center justify-between px-6 py-4 border-b border-zinc-200/80 dark:border-white/[0.07]">
          <div className="flex items-center gap-2.5 min-w-0">
            <Brain className="w-4 h-4 text-zinc-600 dark:text-zinc-300 shrink-0" />
            <div className="min-w-0">
              <h2 className="text-base font-semibold text-zinc-900 dark:text-zinc-100 truncate">
                Persistent Model Memory
              </h2>
              <p className="text-xs text-zinc-500 dark:text-zinc-400 truncate">
                Shared across sessions via system context and autonomous model tools (memory_read / memory_write).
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

        <div className="flex-1 overflow-y-auto p-6 space-y-5">
          {!memoryEnabled && (
            <div className="flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-xl border border-amber-500/30 bg-amber-500/8 text-xs text-amber-700 dark:text-amber-300">
              <span>Persistent memory is currently disabled for model turns.</span>
              <button
                type="button"
                onClick={() => onToggleMemoryEnabled(true)}
                className="px-2.5 py-1 rounded-md bg-amber-600 text-white font-medium hover:bg-amber-500 shrink-0"
              >
                Enable Memory
              </button>
            </div>
          )}

          {/* Add / Edit Memory Form */}
          <form
            onSubmit={handleSubmit}
            className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#0C0F15] space-y-3"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                {editingId ? 'Edit Memory Entry' : 'Add Memory Entry'}
              </span>
              {editingId && (
                <button
                  type="button"
                  onClick={resetForm}
                  className="text-xs text-slate-500 hover:text-slate-800 dark:hover:text-slate-200"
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
                className="sm:col-span-2 px-3 py-2 text-xs bg-white dark:bg-[#141821] border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-white focus:outline-none focus:border-blue-500"
              />
              <select
                aria-label="Memory scope"
                value={scope}
                onChange={(e) => setScope(e.target.value as 'global' | 'session')}
                className="px-3 py-2 text-xs bg-white dark:bg-[#141821] border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-white"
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
              className="w-full px-3 py-2 text-xs bg-white dark:bg-[#141821] border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-white focus:outline-none focus:border-blue-500 resize-none"
            />

            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                {scope === 'global'
                  ? 'Available in every workspace & new session'
                  : `Scoped to "${activeSessionTitle}"`}
              </span>
              <button
                type="submit"
                disabled={!title.trim() || !content.trim()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-40 text-white text-xs font-medium shrink-0"
              >
                <Plus className="w-3.5 h-3.5" />
                {editingId ? 'Update Memory' : 'Save Memory'}
              </button>
            </div>
          </form>

          {/* Filter Bar */}
          <div className="flex items-center justify-between gap-2">
            <div className="inline-flex p-0.5 rounded-lg bg-slate-100 dark:bg-[#181C26]">
              {(['all', 'global', 'session'] as const).map((tab) => (
                <button
                  key={tab}
                  type="button"
                  onClick={() => setFilterScope(tab)}
                  className={`px-3 py-1 rounded-md text-xs font-medium transition-colors ${
                    filterScope === tab
                      ? 'bg-white dark:bg-[#242A38] text-slate-900 dark:text-white shadow-xs'
                      : 'text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
                  }`}
                >
                  {tab === 'all' ? 'All Active' : tab === 'global' ? 'Global' : 'Session'}
                </button>
              ))}
            </div>
            <span className="text-[11px] font-mono text-slate-400 tabular-nums">
              {visibleMemories.length} saved
            </span>
          </div>

          {/* Saved Memories List */}
          {visibleMemories.length === 0 ? (
            <div className="py-10 text-center rounded-xl border border-dashed border-slate-200 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400">
              No saved memories yet. Add project rules above, or ask the model in Agent Mode to remember conventions.
            </div>
          ) : (
            <div className="space-y-2">
              {visibleMemories.map((mem) => (
                <div
                  key={mem.id}
                  className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#141821] flex items-start justify-between gap-3"
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-semibold text-slate-900 dark:text-white">
                        {mem.title}
                      </span>
                      <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-slate-100 dark:bg-[#1C222E] text-[10px] font-mono text-slate-600 dark:text-slate-300">
                        {mem.scope === 'global' ? (
                          <Globe className="w-2.5 h-2.5 text-blue-500" />
                        ) : (
                          <FolderKanban className="w-2.5 h-2.5 text-emerald-500" />
                        )}
                        {mem.scope}
                      </span>
                      <span className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-[#1C222E] text-[10px] font-mono text-slate-500 dark:text-slate-400">
                        {mem.source}
                      </span>
                    </div>
                    <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed whitespace-pre-wrap">
                      {mem.content}
                    </p>
                  </div>

                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={() => startEdit(mem)}
                      aria-label={`Edit ${mem.title}`}
                      className="p-1.5 rounded-md text-slate-400 hover:text-blue-500 hover:bg-slate-100 dark:hover:bg-slate-800"
                    >
                      <Pencil className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => onDeleteMemory(mem.id)}
                      aria-label={`Delete ${mem.title}`}
                      className="p-1.5 rounded-md text-slate-400 hover:text-red-500 hover:bg-slate-100 dark:hover:bg-slate-800"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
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
