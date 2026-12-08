import React, { useEffect, useMemo, useState } from 'react';
import {
  Columns2,
  FileCode2,
  FileDiff,
  FileMinus,
  FilePlus,
  List,
  RotateCcw,
  X,
} from 'lucide-react';
import {
  buildSideBySideDiff,
  summarizeWorkspaceDiff,
  type WorkspaceFileDiffEntry,
} from '../utils/workspaceCheckpoints';
import { computeLineDiff } from '../utils/workspaceTree';

interface DiffViewerModalProps {
  open: boolean;
  title: string;
  subtitle?: string;
  entries: WorkspaceFileDiffEntry[];
  onClose: () => void;
  onRevert?: () => void;
  revertLabel?: string;
}

export const DiffViewerModal: React.FC<DiffViewerModalProps> = ({
  open,
  title,
  subtitle,
  entries,
  onClose,
  onRevert,
  revertLabel = 'Revert Workspace to Before This Turn',
}) => {
  const [selectedPath, setSelectedPath] = useState<string>('');
  const [layout, setLayout] = useState<'split' | 'unified'>('split');

  useEffect(() => {
    if (!open) return;
    setSelectedPath((prev) =>
      prev && entries.some((e) => e.path === prev) ? prev : entries[0]?.path || ''
    );
  }, [open, entries]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  const activeEntry = useMemo(
    () => entries.find((e) => e.path === selectedPath) || entries[0] || null,
    [entries, selectedPath]
  );

  const summary = useMemo(() => summarizeWorkspaceDiff(entries), [entries]);

  const sideBySideRows = useMemo(
    () =>
      activeEntry
        ? buildSideBySideDiff(activeEntry.beforeContent, activeEntry.afterContent)
        : [],
    [activeEntry]
  );

  const unifiedRows = useMemo(
    () =>
      activeEntry
        ? computeLineDiff(activeEntry.beforeContent, activeEntry.afterContent)
        : [],
    [activeEntry]
  );

  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={title}
      data-testid="diff-viewer-modal"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/65 backdrop-blur-[2px]"
      onClick={onClose}
    >
      <div
        className="w-full max-w-6xl h-[82vh] rounded-2xl border border-zinc-200 dark:border-white/[0.1] bg-white dark:bg-[#141418] shadow-2xl flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="shrink-0 px-5 py-3.5 border-b border-zinc-200/80 dark:border-white/[0.07] flex flex-wrap items-center justify-between gap-3 bg-zinc-50/70 dark:bg-[#16161A]">
          <div className="flex items-center gap-2.5 min-w-0">
            <FileDiff className="w-4 h-4 text-zinc-600 dark:text-zinc-300 shrink-0" />
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100 truncate">
                  {title}
                </h2>
                <span className="text-[11px] font-mono text-zinc-500 dark:text-zinc-400 tabular-nums">
                  {summary.fileCount} {summary.fileCount === 1 ? 'file' : 'files'}
                </span>
                <span className="text-[11px] font-mono text-emerald-600 dark:text-emerald-400 tabular-nums">
                  +{summary.addedLines}
                </span>
                <span className="text-[11px] font-mono text-red-500 dark:text-red-400 tabular-nums">
                  -{summary.removedLines}
                </span>
              </div>
              {subtitle && (
                <p className="text-[11px] text-zinc-500 dark:text-zinc-400 truncate">{subtitle}</p>
              )}
            </div>
          </div>

          <div className="flex items-center gap-2">
            <div className="inline-flex p-0.5 rounded-lg bg-zinc-200/70 dark:bg-white/[0.05]">
              <button
                type="button"
                data-testid="diff-layout-split"
                onClick={() => setLayout('split')}
                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-medium ${
                  layout === 'split'
                    ? 'bg-white dark:bg-white/[0.12] text-zinc-900 dark:text-zinc-50 shadow-xs'
                    : 'text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-200'
                }`}
              >
                <Columns2 className="w-3.5 h-3.5" />
                Side-by-Side
              </button>
              <button
                type="button"
                data-testid="diff-layout-unified"
                onClick={() => setLayout('unified')}
                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-medium ${
                  layout === 'unified'
                    ? 'bg-white dark:bg-white/[0.12] text-zinc-900 dark:text-zinc-50 shadow-xs'
                    : 'text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-200'
                }`}
              >
                <List className="w-3.5 h-3.5" />
                Unified
              </button>
            </div>

            {onRevert && (
              <button
                type="button"
                data-testid="diff-modal-revert-btn"
                onClick={() => {
                  onRevert();
                  onClose();
                }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-500 text-white text-xs font-medium transition-colors"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                {revertLabel}
              </button>
            )}

            <button
              type="button"
              onClick={onClose}
              aria-label="Close diff viewer"
              className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-200/70 dark:hover:bg-white/[0.06]"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        {entries.length === 0 ? (
          <div className="flex-1 flex items-center justify-center text-xs text-zinc-500 dark:text-zinc-400">
            No file differences to display.
          </div>
        ) : (
          <div className="flex-1 min-h-0 flex overflow-hidden">
            {/* Changed Files Sidebar */}
            {entries.length > 1 && (
              <aside className="w-64 shrink-0 border-r border-zinc-200/80 dark:border-white/[0.07] bg-zinc-50/50 dark:bg-[#0B0B0D] overflow-y-auto p-2 space-y-1">
                <div className="px-2 py-1 text-[11px] font-medium text-zinc-400">
                  Changed Files
                </div>
                {entries.map((entry) => {
                  const isActive = activeEntry?.path === entry.path;
                  const StatusIcon =
                    entry.status === 'added'
                      ? FilePlus
                      : entry.status === 'deleted'
                      ? FileMinus
                      : FileCode2;
                  return (
                    <button
                      key={entry.path}
                      type="button"
                      onClick={() => setSelectedPath(entry.path)}
                      className={`w-full text-left px-2.5 py-2 rounded-lg transition-colors space-y-0.5 ${
                        isActive
                          ? 'bg-zinc-200/70 dark:bg-white/[0.08] text-zinc-900 dark:text-zinc-100 border border-zinc-300 dark:border-white/[0.12]'
                          : 'text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-white/[0.04] border border-transparent'
                      }`}
                    >
                      <div className="flex items-center gap-1.5 text-xs font-mono truncate">
                        <StatusIcon
                          className={`w-3.5 h-3.5 shrink-0 ${
                            entry.status === 'added'
                              ? 'text-emerald-500'
                              : entry.status === 'deleted'
                              ? 'text-red-500'
                              : 'text-zinc-400'
                          }`}
                        />
                        <span className="truncate">{entry.path}</span>
                      </div>
                      <div className="flex items-center justify-between text-[10.5px] font-mono pl-5">
                        <span className="capitalize text-zinc-400">{entry.status}</span>
                        <span className="tabular-nums space-x-1.5">
                          <span className="text-emerald-600 dark:text-emerald-400">
                            +{entry.addedLines}
                          </span>
                          <span className="text-red-500 dark:text-red-400">
                            -{entry.removedLines}
                          </span>
                        </span>
                      </div>
                    </button>
                  );
                })}
              </aside>
            )}

            {/* Diff Pane */}
            {activeEntry && (
              <div className="flex-1 min-w-0 flex flex-col overflow-hidden bg-white dark:bg-[#0E0E11]">
                <div className="shrink-0 px-4 py-2 border-b border-zinc-200/80 dark:border-white/[0.07] bg-zinc-50/60 dark:bg-[#131317] flex items-center justify-between text-xs font-mono">
                  <span className="text-zinc-800 dark:text-zinc-200 truncate">
                    {activeEntry.path}
                  </span>
                  <div className="flex items-center gap-2 shrink-0 text-[11px]">
                    <span
                      className={`px-1.5 py-0.5 rounded capitalize ${
                        activeEntry.status === 'added'
                          ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'
                          : activeEntry.status === 'deleted'
                          ? 'bg-red-500/12 text-red-600 dark:text-red-300'
                          : 'bg-zinc-200/70 dark:bg-white/[0.08] text-zinc-700 dark:text-zinc-300'
                      }`}
                    >
                      {activeEntry.status}
                    </span>
                    <span className="text-emerald-600 dark:text-emerald-400 tabular-nums">
                      +{activeEntry.addedLines}
                    </span>
                    <span className="text-red-500 dark:text-red-400 tabular-nums">
                      -{activeEntry.removedLines}
                    </span>
                  </div>
                </div>

                <div className="flex-1 overflow-auto font-mono text-[12px] leading-6">
                  {layout === 'split' ? (
                    <div
                      data-testid="diff-side-by-side-grid"
                      className="min-w-[680px] divide-y divide-zinc-100 dark:divide-white/[0.04]"
                    >
                      <div className="grid grid-cols-2 sticky top-0 z-10 border-b border-zinc-200/80 dark:border-white/[0.07] bg-zinc-100/95 dark:bg-[#16161A] text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
                        <div className="px-3 py-1 border-r border-zinc-200/80 dark:border-white/[0.07]">
                          Before
                        </div>
                        <div className="px-3 py-1">After</div>
                      </div>
                      {sideBySideRows.map((row, idx) => (
                        <div key={idx} className="grid grid-cols-2">
                          <div
                            className={`flex border-r border-zinc-200/80 dark:border-white/[0.07] px-2 ${
                              row.leftType === 'remove'
                                ? 'bg-red-500/12 text-red-700 dark:text-red-300'
                                : row.leftType === 'empty'
                                ? 'bg-zinc-50 dark:bg-[#131317] text-zinc-400'
                                : 'text-zinc-700 dark:text-zinc-300'
                            }`}
                          >
                            <span className="w-9 shrink-0 select-none text-right pr-2.5 text-[11px] text-zinc-400 dark:text-zinc-500 tabular-nums">
                              {row.leftLineNum ?? ''}
                            </span>
                            <span className="w-4 shrink-0 select-none opacity-65">
                              {row.leftType === 'remove' ? '-' : ''}
                            </span>
                            <span className="whitespace-pre-wrap break-all flex-1">
                              {row.leftText || ' '}
                            </span>
                          </div>
                          <div
                            className={`flex px-2 ${
                              row.rightType === 'add'
                                ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'
                                : row.rightType === 'empty'
                                ? 'bg-zinc-50 dark:bg-[#131317] text-zinc-400'
                                : 'text-zinc-700 dark:text-zinc-300'
                            }`}
                          >
                            <span className="w-9 shrink-0 select-none text-right pr-2.5 text-[11px] text-zinc-400 dark:text-zinc-500 tabular-nums">
                              {row.rightLineNum ?? ''}
                            </span>
                            <span className="w-4 shrink-0 select-none opacity-65">
                              {row.rightType === 'add' ? '+' : ''}
                            </span>
                            <span className="whitespace-pre-wrap break-all flex-1">
                              {row.rightText || ' '}
                            </span>
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div data-testid="diff-unified-list">
                      {unifiedRows.map((line, i) => (
                        <div
                          key={i}
                          className={`flex px-3 ${
                            line.type === 'add'
                              ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'
                              : line.type === 'remove'
                              ? 'bg-red-500/12 text-red-700 dark:text-red-300'
                              : 'text-zinc-600 dark:text-zinc-400'
                          }`}
                        >
                          <span className="w-6 shrink-0 select-none opacity-60">
                            {line.type === 'add' ? '+' : line.type === 'remove' ? '-' : ' '}
                          </span>
                          <span className="whitespace-pre-wrap break-all">
                            {line.text || ' '}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
