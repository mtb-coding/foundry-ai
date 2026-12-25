import React, { useMemo, useState } from 'react';
import {
  ArrowUpRight,
  Code2,
  FileCode2,
  FileText,
  Layers,
  MessageSquare,
  Search,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import type { ArtifactType, StudioSession } from '../types/harness';
import {
  ARTIFACT_FORMAT_OPTIONS,
  collectLibraryArtifacts,
  type LibraryArtifactItem,
} from '../utils/artifactVersions';

interface ArtifactsLibraryViewProps {
  sessions: StudioSession[];
  activeSessionId: string;
  onOpenArtifact: (sessionId: string, artifactId: string) => void;
  onDeleteArtifact?: (sessionId: string, artifactId: string) => void;
  onBackToChat: () => void;
}

function formatArtifactTypeLabel(item: LibraryArtifactItem): string {
  switch (item.type) {
    case 'react':
      return 'React';
    case 'html':
      return 'HTML';
    case 'svg':
      return 'SVG';
    case 'mermaid':
      return 'Mermaid';
    case 'latex':
      return 'LaTeX';
    case 'document':
      return 'Document';
    case 'markdown':
      return 'Markdown';
    case 'code':
      return item.language ? item.language.toUpperCase() : 'Code';
    default:
      return String(item.type).toUpperCase();
  }
}

function formatRelativeTime(ts: number): string {
  if (!ts) return '';
  const diffMs = Date.now() - ts;
  if (diffMs < 60_000) return 'Just now';
  const mins = Math.floor(diffMs / 60_000);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  if (days < 7) return `${days}d ago`;
  return new Date(ts).toLocaleDateString([], { month: 'short', day: 'numeric' });
}

export const ArtifactsLibraryView: React.FC<ArtifactsLibraryViewProps> = ({
  sessions,
  activeSessionId,
  onOpenArtifact,
  onDeleteArtifact,
  onBackToChat,
}) => {
  const [query, setQuery] = useState('');
  const [scope, setScope] = useState<'all' | 'current'>('all');
  const [typeFilter, setTypeFilter] = useState<'all' | ArtifactType>('all');
  const [confirmDeleteKey, setConfirmDeleteKey] = useState<string | null>(null);

  const allItems = useMemo(() => collectLibraryArtifacts(sessions), [sessions]);

  const currentChatCount = useMemo(
    () => allItems.filter((item) => item.sessionId === activeSessionId).length,
    [allItems, activeSessionId]
  );

  const filteredItems = useMemo(() => {
    const q = query.trim().toLowerCase();
    return allItems.filter((item) => {
      if (scope === 'current' && item.sessionId !== activeSessionId) return false;
      if (typeFilter !== 'all' && item.type !== typeFilter) return false;
      if (!q) return true;
      return (
        item.title.toLowerCase().includes(q) ||
        item.id.toLowerCase().includes(q) ||
        item.sessionTitle.toLowerCase().includes(q) ||
        item.type.toLowerCase().includes(q) ||
        item.description.toLowerCase().includes(q)
      );
    });
  }, [allItems, scope, activeSessionId, typeFilter, query]);

  const renderIcon = (type: ArtifactType) => {
    if (type === 'latex' || type === 'document' || type === 'markdown') {
      return <FileText className="w-4 h-4 text-zinc-600 dark:text-zinc-300" />;
    }
    if (type === 'code') {
      return <Code2 className="w-4 h-4 text-zinc-600 dark:text-zinc-300" />;
    }
    if (type === 'html' || type === 'react') {
      return <FileCode2 className="w-4 h-4 text-zinc-600 dark:text-zinc-300" />;
    }
    if (type === 'svg' || type === 'mermaid') {
      return <Sparkles className="w-4 h-4 text-zinc-600 dark:text-zinc-300" />;
    }
    return <Layers className="w-4 h-4 text-zinc-600 dark:text-zinc-300" />;
  };

  return (
    <div
      data-testid="artifacts-library-view"
      className="h-full flex flex-col bg-zinc-50/40 dark:bg-[#0D0D10] overflow-hidden"
    >
      {/* Header */}
      <div className="shrink-0 px-6 py-5 border-b border-zinc-200/80 dark:border-white/[0.07] bg-white/80 dark:bg-[#111114]/90 backdrop-blur-sm">
        <div className="max-w-5xl mx-auto space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="flex items-center gap-2.5">
                <h1 className="text-lg font-semibold tracking-tight text-zinc-950 dark:text-zinc-50">
                  Artifacts Library
                </h1>
                <span className="text-xs font-mono text-zinc-500 dark:text-zinc-400 tabular-nums">
                  {allItems.length} {allItems.length === 1 ? 'artifact' : 'artifacts'}
                </span>
              </div>
              <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5">
                Every interactive app, document, diagram, and code artifact created across your chats.
              </p>
            </div>
            <button
              type="button"
              onClick={onBackToChat}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border border-zinc-200 dark:border-white/[0.1] bg-white dark:bg-[#18181B] text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-white/[0.06] whitespace-nowrap shrink-0 cursor-pointer transition-colors"
            >
              <MessageSquare className="w-3.5 h-3.5" />
              <span>Back to Chat</span>
            </button>
          </div>

          {/* Search & Filters */}
          <div className="flex flex-wrap items-center gap-2.5">
            <div className="relative flex-1 min-w-[200px]">
              <Search className="w-3.5 h-3.5 text-zinc-400 dark:text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                data-testid="artifacts-library-search"
                aria-label="Search artifacts"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search artifacts by title, chat, or format..."
                className="w-full pl-8 pr-8 py-1.5 rounded-lg text-xs bg-white dark:bg-[#16161A] border border-zinc-200 dark:border-white/[0.09] text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 dark:placeholder:text-zinc-500 focus:outline-none focus:border-blue-500/50 transition-colors"
              />
              {query && (
                <button
                  type="button"
                  aria-label="Clear artifact search"
                  onClick={() => setQuery('')}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            <div className="inline-flex items-center p-0.5 rounded-lg bg-zinc-200/60 dark:bg-white/[0.05] shrink-0">
              <button
                type="button"
                data-testid="artifacts-scope-all"
                onClick={() => setScope('all')}
                className={`px-2.5 py-1 rounded-md text-xs font-medium whitespace-nowrap transition-colors cursor-pointer ${
                  scope === 'all'
                    ? 'bg-white dark:bg-white/[0.12] text-zinc-900 dark:text-zinc-50 shadow-xs'
                    : 'text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200'
                }`}
              >
                All chats ({allItems.length})
              </button>
              <button
                type="button"
                data-testid="artifacts-scope-current"
                onClick={() => setScope('current')}
                className={`px-2.5 py-1 rounded-md text-xs font-medium whitespace-nowrap transition-colors cursor-pointer ${
                  scope === 'current'
                    ? 'bg-white dark:bg-white/[0.12] text-zinc-900 dark:text-zinc-50 shadow-xs'
                    : 'text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200'
                }`}
              >
                Current chat ({currentChatCount})
              </button>
            </div>

            <select
              aria-label="Filter artifacts by format"
              data-testid="artifacts-type-filter"
              value={typeFilter}
              onChange={(e) => setTypeFilter(e.target.value as 'all' | ArtifactType)}
              className="px-2.5 py-1.5 rounded-lg text-xs bg-white dark:bg-[#16161A] border border-zinc-200 dark:border-white/[0.09] text-zinc-700 dark:text-zinc-200 focus:outline-none focus:border-blue-500/50 cursor-pointer"
            >
              <option value="all">All formats</option>
              {ARTIFACT_FORMAT_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>
        </div>
      </div>

      {/* Grid Content */}
      <div className="flex-1 overflow-y-auto px-6 py-5">
        <div className="max-w-5xl mx-auto">
          {filteredItems.length === 0 ? (
            <div className="rounded-2xl border border-zinc-200/80 dark:border-white/[0.07] bg-white dark:bg-[#141418] px-6 py-12 text-center space-y-2">
              <Layers className="w-7 h-7 text-zinc-400 dark:text-zinc-500 mx-auto" />
              <div className="text-sm font-medium text-zinc-800 dark:text-zinc-200">
                {allItems.length === 0
                  ? 'No artifacts created yet'
                  : 'No artifacts match your filter'}
              </div>
              <p className="text-xs text-zinc-500 dark:text-zinc-400 max-w-md mx-auto">
                {allItems.length === 0
                  ? 'Ask Foundry to build a React app, SVG graphic, Mermaid diagram, LaTeX PDF, or report — every artifact you create will be collected here.'
                  : 'Try clearing the search query or switching back to All chats and All formats.'}
              </p>
              {(query || scope !== 'all' || typeFilter !== 'all') && (
                <button
                  type="button"
                  onClick={() => {
                    setQuery('');
                    setScope('all');
                    setTypeFilter('all');
                  }}
                  className="mt-2 inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-medium text-blue-600 dark:text-blue-400 hover:bg-blue-500/10 cursor-pointer transition-colors"
                >
                  Clear filters
                </button>
              )}
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
              {filteredItems.map((item) => {
                const key = `${item.sessionId}:${item.id}`;
                const isConfirming = confirmDeleteKey === key;
                return (
                  <div
                    key={key}
                    data-testid={`library-artifact-card-${item.id}`}
                    className="group rounded-2xl border border-zinc-200/80 dark:border-white/[0.08] bg-white dark:bg-[#151519] hover:border-zinc-300 dark:hover:border-white/[0.16] transition-colors flex flex-col justify-between overflow-hidden"
                  >
                    <button
                      type="button"
                      onClick={() => onOpenArtifact(item.sessionId, item.id)}
                      className="w-full text-left p-4 space-y-2.5 flex-1 cursor-pointer focus:outline-none focus-visible:ring-1 focus-visible:ring-blue-500/60"
                    >
                      <div className="flex items-start justify-between gap-2.5">
                        <div className="flex items-center gap-2.5 min-w-0">
                          <div className="w-8 h-8 rounded-xl border border-zinc-200/80 dark:border-white/[0.08] bg-zinc-50 dark:bg-white/[0.04] flex items-center justify-center shrink-0">
                            {renderIcon(item.type)}
                          </div>
                          <div className="min-w-0">
                            <div className="text-sm font-semibold text-zinc-900 dark:text-zinc-100 truncate">
                              {item.title}
                            </div>
                            <div className="text-[11px] font-mono text-zinc-500 dark:text-zinc-400 tabular-nums truncate">
                              {formatArtifactTypeLabel(item)}
                              <span aria-hidden="true"> · </span>v{item.version}
                              <span aria-hidden="true"> · </span>
                              {item.lineCount}L
                            </div>
                          </div>
                        </div>
                        <ArrowUpRight className="w-3.5 h-3.5 text-zinc-400 group-hover:text-zinc-700 dark:group-hover:text-zinc-200 shrink-0 mt-0.5 transition-colors" />
                      </div>

                      {item.description && (
                        <p className="text-xs text-zinc-600 dark:text-zinc-400 line-clamp-2 leading-relaxed">
                          {item.description}
                        </p>
                      )}
                    </button>

                    <div className="px-4 py-2.5 border-t border-zinc-200/60 dark:border-white/[0.05] bg-zinc-50/50 dark:bg-white/[0.015] flex items-center justify-between gap-2 text-[11px] text-zinc-500 dark:text-zinc-400">
                      <span className="truncate min-w-0" title={item.sessionTitle}>
                        {item.sessionTitle}
                        {item.updatedAt > 0 && (
                          <>
                            <span aria-hidden="true"> · </span>
                            <span className="tabular-nums">{formatRelativeTime(item.updatedAt)}</span>
                          </>
                        )}
                      </span>

                      {onDeleteArtifact && (
                        isConfirming ? (
                          <div className="flex items-center gap-1.5 shrink-0">
                            <button
                              type="button"
                              onClick={() => {
                                onDeleteArtifact(item.sessionId, item.id);
                                setConfirmDeleteKey(null);
                              }}
                              className="text-[11px] font-medium text-red-600 dark:text-red-400 hover:underline cursor-pointer"
                            >
                              Remove
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteKey(null)}
                              className="text-[11px] text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200 cursor-pointer"
                            >
                              Cancel
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            aria-label={`Remove ${item.title} from library`}
                            onClick={() => setConfirmDeleteKey(key)}
                            className="p-1 rounded-md text-zinc-400 hover:text-red-500 dark:hover:text-red-400 hover:bg-zinc-200/60 dark:hover:bg-white/[0.06] shrink-0 cursor-pointer transition-colors"
                          >
                            <Trash2 className="w-3 h-3" />
                          </button>
                        )
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
