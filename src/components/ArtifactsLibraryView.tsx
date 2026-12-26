import React, { useEffect, useMemo, useState } from 'react';
import {
  Archive,
  Check,
  Download,
  Image as ImageIcon,
  Layers,
  MessageSquare,
  Pencil,
  Pin,
  PinOff,
  Search,
  Trash2,
  Wand2,
  X,
} from 'lucide-react';
import type { ArtifactType, StudioSession, UploadedAttachment } from '../types/harness';
import {
  ARTIFACT_FORMAT_OPTIONS,
  collectLibraryArtifacts,
  type LibraryArtifactItem,
} from '../utils/artifactVersions';
import { ArtifactPreviewThumbnail } from './ArtifactPreviewThumbnail';
import { collectLibraryImages, type LibraryImageItem } from '../utils/imageGen';
import { formatAttachmentSize, triggerAttachmentDownload } from '../utils/chatAttachments';
import {
  decodeBase64ToBytes,
  extensionForArtifact,
  triggerZipDownload,
  type ZipEntryInput,
} from '../utils/zipExport';

type LibraryTab = 'artifacts' | 'images';
type ImageOriginFilter = 'all' | 'generated' | 'uploaded';

interface ArtifactsLibraryViewProps {
  sessions: StudioSession[];
  activeSessionId: string;
  onOpenArtifact: (sessionId: string, artifactId: string) => void;
  onDeleteArtifact?: (sessionId: string, artifactId: string) => void;
  onPinArtifact?: (sessionId: string, artifactId: string) => void;
  onRenameArtifact?: (sessionId: string, artifactId: string, nextTitle: string) => void;
  onOpenImageMessage?: (sessionId: string, messageId: string) => void;
  onEditImage?: (attachment: UploadedAttachment) => void;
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

function toUploadedAttachment(item: LibraryImageItem): UploadedAttachment {
  return {
    id: item.attachmentId,
    name: item.name,
    mimeType: item.mimeType,
    size: item.size,
    kind: 'image',
    base64: item.base64,
    dataUrl: item.dataUrl,
    source: item.origin === 'generated' ? 'model' : 'user',
    caption: item.promptSnippet || undefined,
  };
}

export const ArtifactsLibraryView: React.FC<ArtifactsLibraryViewProps> = ({
  sessions,
  activeSessionId,
  onOpenArtifact,
  onDeleteArtifact,
  onPinArtifact,
  onRenameArtifact,
  onOpenImageMessage,
  onEditImage,
  onBackToChat,
}) => {
  const [activeTab, setActiveTab] = useState<LibraryTab>('artifacts');
  const [query, setQuery] = useState('');
  const [scope, setScope] = useState<'all' | 'current'>('all');
  const [typeFilter, setTypeFilter] = useState<'all' | ArtifactType>('all');
  const [pinnedOnly, setPinnedOnly] = useState(false);
  const [imageOriginFilter, setImageOriginFilter] = useState<ImageOriginFilter>('all');
  const [confirmDeleteKey, setConfirmDeleteKey] = useState<string | null>(null);
  const [renamingKey, setRenamingKey] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [zipExported, setZipExported] = useState(false);
  const [lightboxItem, setLightboxItem] = useState<LibraryImageItem | null>(null);
  const [brokenImageKeys, setBrokenImageKeys] = useState<Record<string, boolean>>({});

  useEffect(() => {
    if (!lightboxItem) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setLightboxItem(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [lightboxItem]);

  const allArtifacts = useMemo(() => collectLibraryArtifacts(sessions), [sessions]);
  const allImages = useMemo(() => collectLibraryImages(sessions), [sessions]);

  const pinnedCount = useMemo(
    () => allArtifacts.filter((item) => item.pinned).length,
    [allArtifacts]
  );

  const currentChatArtifactCount = useMemo(
    () => allArtifacts.filter((item) => item.sessionId === activeSessionId).length,
    [allArtifacts, activeSessionId]
  );

  const currentChatImageCount = useMemo(
    () => allImages.filter((item) => item.sessionId === activeSessionId).length,
    [allImages, activeSessionId]
  );

  const filteredArtifacts = useMemo(() => {
    const q = query.trim().toLowerCase();
    return allArtifacts.filter((item) => {
      if (scope === 'current' && item.sessionId !== activeSessionId) return false;
      if (typeFilter !== 'all' && item.type !== typeFilter) return false;
      if (pinnedOnly && !item.pinned) return false;
      if (!q) return true;
      return (
        item.title.toLowerCase().includes(q) ||
        item.id.toLowerCase().includes(q) ||
        item.sessionTitle.toLowerCase().includes(q) ||
        item.type.toLowerCase().includes(q) ||
        item.description.toLowerCase().includes(q)
      );
    });
  }, [allArtifacts, scope, activeSessionId, typeFilter, pinnedOnly, query]);

  const filteredImages = useMemo(() => {
    const q = query.trim().toLowerCase();
    return allImages.filter((item) => {
      if (scope === 'current' && item.sessionId !== activeSessionId) return false;
      if (imageOriginFilter === 'generated' && item.origin !== 'generated') return false;
      if (imageOriginFilter === 'uploaded' && item.origin !== 'uploaded') return false;
      if (!q) return true;
      return (
        item.name.toLowerCase().includes(q) ||
        item.promptSnippet.toLowerCase().includes(q) ||
        item.sessionTitle.toLowerCase().includes(q)
      );
    });
  }, [allImages, scope, activeSessionId, imageOriginFilter, query]);

  const visibleCount = activeTab === 'artifacts' ? filteredArtifacts.length : filteredImages.length;

  const handleBulkExportZip = () => {
    if (activeTab === 'artifacts') {
      if (filteredArtifacts.length === 0) return;
      const entries: ZipEntryInput[] = filteredArtifacts.map((item) => {
        const ext = extensionForArtifact(item.type, item.language);
        const base = (item.title || item.id || 'artifact').trim();
        const filename = base.toLowerCase().endsWith(`.${ext}`) ? base : `${base}.${ext}`;
        return {
          name: filename,
          data: item.artifact.content,
          modifiedAt: item.updatedAt || Date.now(),
        };
      });
      triggerZipDownload(entries, 'foundry-artifacts.zip');
    } else {
      if (filteredImages.length === 0) return;
      const entries: ZipEntryInput[] = [];
      for (const item of filteredImages) {
        if (!item.base64) continue;
        const bytes = decodeBase64ToBytes(item.base64);
        if (bytes.length === 0) continue;
        entries.push({
          name: item.name || 'image.png',
          data: bytes,
          modifiedAt: item.createdAt || Date.now(),
        });
      }
      if (entries.length === 0) return;
      triggerZipDownload(entries, 'foundry-images.zip');
    }
    setZipExported(true);
    window.setTimeout(() => setZipExported(false), 1800);
  };

  const handleStartRename = (item: LibraryArtifactItem) => {
    const key = `${item.sessionId}:${item.id}`;
    setConfirmDeleteKey(null);
    setRenamingKey(key);
    setRenameDraft(item.title);
  };

  const handleCommitRename = (item: LibraryArtifactItem) => {
    const cleaned = renameDraft.trim();
    if (cleaned && cleaned !== item.title && onRenameArtifact) {
      onRenameArtifact(item.sessionId, item.id, cleaned);
    }
    setRenamingKey(null);
    setRenameDraft('');
  };

  const handleCancelRename = () => {
    setRenamingKey(null);
    setRenameDraft('');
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
                  Library
                </h1>
                <span className="text-xs font-mono text-zinc-500 dark:text-zinc-400 tabular-nums">
                  {allArtifacts.length} {allArtifacts.length === 1 ? 'artifact' : 'artifacts'}
                  <span aria-hidden="true"> · </span>
                  {allImages.length} {allImages.length === 1 ? 'image' : 'images'}
                </span>
              </div>
              <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5">
                Artifacts, documents, diagrams, and generated or uploaded images across your chats.
              </p>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                data-testid="library-export-zip-btn"
                disabled={visibleCount === 0}
                onClick={handleBulkExportZip}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border border-zinc-200 dark:border-white/[0.1] bg-white dark:bg-[#18181B] text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-white/[0.06] disabled:opacity-40 disabled:pointer-events-none whitespace-nowrap shrink-0 cursor-pointer transition-colors"
              >
                {zipExported ? (
                  <>
                    <Check className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
                    <span>Exported ZIP</span>
                  </>
                ) : (
                  <>
                    <Archive className="w-3.5 h-3.5 shrink-0" />
                    <span>Export ZIP</span>
                  </>
                )}
              </button>
              <button
                type="button"
                onClick={onBackToChat}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border border-zinc-200 dark:border-white/[0.1] bg-white dark:bg-[#18181B] text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-white/[0.06] whitespace-nowrap shrink-0 cursor-pointer transition-colors"
              >
                <MessageSquare className="w-3.5 h-3.5 shrink-0" />
                <span>Back to Chat</span>
              </button>
            </div>
          </div>

          {/* Unified Library Tabs + Search & Filters */}
          <div className="flex flex-wrap items-center gap-2.5">
            <div
              role="tablist"
              aria-label="Library sections"
              className="inline-flex items-center p-0.5 rounded-lg bg-zinc-200/70 dark:bg-white/[0.06] shrink-0"
            >
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'artifacts'}
                data-testid="library-tab-artifacts"
                onClick={() => setActiveTab('artifacts')}
                className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-md text-xs font-medium whitespace-nowrap transition-colors cursor-pointer ${
                  activeTab === 'artifacts'
                    ? 'bg-white dark:bg-white/[0.14] text-zinc-950 dark:text-zinc-50 shadow-xs'
                    : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200'
                }`}
              >
                <Layers className="w-3.5 h-3.5 shrink-0" />
                <span>Artifacts</span>
                <span className="font-mono text-[11px] opacity-70 tabular-nums">
                  {allArtifacts.length}
                </span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'images'}
                data-testid="library-tab-images"
                onClick={() => setActiveTab('images')}
                className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-md text-xs font-medium whitespace-nowrap transition-colors cursor-pointer ${
                  activeTab === 'images'
                    ? 'bg-white dark:bg-white/[0.14] text-zinc-950 dark:text-zinc-50 shadow-xs'
                    : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200'
                }`}
              >
                <ImageIcon className="w-3.5 h-3.5 shrink-0" />
                <span>Images</span>
                <span className="font-mono text-[11px] opacity-70 tabular-nums">
                  {allImages.length}
                </span>
              </button>
            </div>

            <div className="relative flex-1 min-w-[200px]">
              <Search className="w-3.5 h-3.5 text-zinc-400 dark:text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                data-testid="artifacts-library-search"
                aria-label={activeTab === 'artifacts' ? 'Search artifacts' : 'Search images'}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={
                  activeTab === 'artifacts'
                    ? 'Search artifacts by title, chat, or format...'
                    : 'Search images by filename, prompt, or chat...'
                }
                className="w-full pl-8 pr-8 py-1.5 rounded-lg text-xs bg-white dark:bg-[#16161A] border border-zinc-200 dark:border-white/[0.09] text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 dark:placeholder:text-zinc-500 focus:outline-none focus:border-blue-500/50 transition-colors"
              />
              {query && (
                <button
                  type="button"
                  aria-label="Clear library search"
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
                All chats ({activeTab === 'artifacts' ? allArtifacts.length : allImages.length})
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
                Current chat (
                {activeTab === 'artifacts' ? currentChatArtifactCount : currentChatImageCount})
              </button>
            </div>

            {activeTab === 'artifacts' ? (
              <>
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
                {pinnedCount > 0 && (
                  <button
                    type="button"
                    data-testid="library-filter-pinned"
                    aria-pressed={pinnedOnly}
                    onClick={() => setPinnedOnly((v) => !v)}
                    className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium border whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                      pinnedOnly
                        ? 'border-blue-500/40 bg-blue-500/12 text-blue-700 dark:text-blue-300'
                        : 'border-zinc-200 dark:border-white/[0.09] bg-white dark:bg-[#16161A] text-zinc-600 dark:text-zinc-300 hover:text-zinc-900 dark:hover:text-zinc-100'
                    }`}
                  >
                    <Pin className="w-3 h-3 shrink-0" />
                    <span className="tabular-nums">Pinned ({pinnedCount})</span>
                  </button>
                )}
              </>
            ) : (
              <div className="inline-flex items-center p-0.5 rounded-lg bg-zinc-200/60 dark:bg-white/[0.05] shrink-0">
                {(['all', 'generated', 'uploaded'] as const).map((origin) => (
                  <button
                    key={origin}
                    type="button"
                    data-testid={`library-image-origin-${origin}`}
                    onClick={() => setImageOriginFilter(origin)}
                    className={`px-2.5 py-1 rounded-md text-xs font-medium capitalize whitespace-nowrap transition-colors cursor-pointer ${
                      imageOriginFilter === origin
                        ? 'bg-white dark:bg-white/[0.12] text-zinc-900 dark:text-zinc-50 shadow-xs'
                        : 'text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200'
                    }`}
                  >
                    {origin}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Grid Content */}
      <div className="flex-1 overflow-y-auto px-6 py-5">
        <div className="max-w-5xl mx-auto">
          {activeTab === 'artifacts' ? (
            filteredArtifacts.length === 0 ? (
              <div className="rounded-2xl border border-zinc-200/80 dark:border-white/[0.07] bg-white dark:bg-[#141418] px-6 py-12 text-center space-y-2">
                <Layers className="w-7 h-7 text-zinc-400 dark:text-zinc-500 mx-auto" />
                <div className="text-sm font-medium text-zinc-800 dark:text-zinc-200">
                  {allArtifacts.length === 0
                    ? 'No artifacts created yet'
                    : 'No artifacts match your filter'}
                </div>
                <p className="text-xs text-zinc-500 dark:text-zinc-400 max-w-md mx-auto">
                  {allArtifacts.length === 0
                    ? 'Ask Foundry to build a React app, SVG graphic, Mermaid diagram, LaTeX PDF, or report — every artifact you create will be collected here.'
                    : 'Try clearing the search query or switching back to All chats and All formats.'}
                </p>
                {(query || scope !== 'all' || typeFilter !== 'all' || pinnedOnly) && (
                  <button
                    type="button"
                    onClick={() => {
                      setQuery('');
                      setScope('all');
                      setTypeFilter('all');
                      setPinnedOnly(false);
                    }}
                    className="mt-2 inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-medium text-blue-600 dark:text-blue-400 hover:bg-blue-500/10 cursor-pointer transition-colors"
                  >
                    Clear filters
                  </button>
                )}
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                {filteredArtifacts.map((item) => {
                  const key = `${item.sessionId}:${item.id}`;
                  const isConfirming = confirmDeleteKey === key;
                  const isRenaming = renamingKey === key;
                  return (
                    <div
                      key={key}
                      data-testid={`library-artifact-card-${item.id}`}
                      data-pinned={item.pinned ? 'true' : 'false'}
                      className={`group rounded-2xl border bg-white dark:bg-[#141418] transition-colors flex flex-col overflow-hidden ${
                        item.pinned
                          ? 'border-blue-500/35 dark:border-blue-400/35 hover:border-blue-500/55'
                          : 'border-zinc-200/80 dark:border-white/[0.08] hover:border-zinc-300 dark:hover:border-white/[0.16]'
                      }`}
                    >
                      {/* Live Visual Preview Stage */}
                      <button
                        type="button"
                        onClick={() => onOpenArtifact(item.sessionId, item.id)}
                        aria-label={`Open ${item.title} in Studio`}
                        className="relative aspect-[16/10] w-full overflow-hidden border-b border-zinc-200/70 dark:border-white/[0.06] text-left cursor-pointer focus:outline-none focus-visible:ring-1 focus-visible:ring-blue-500/60"
                      >
                        <ArtifactPreviewThumbnail item={item} />
                        {item.pinned && (
                          <span
                            aria-hidden="true"
                            className="absolute top-2.5 right-2.5 w-6 h-6 rounded-lg bg-white/90 dark:bg-[#141418]/90 backdrop-blur-xs border border-blue-500/30 flex items-center justify-center text-blue-600 dark:text-blue-400 shadow-xs"
                          >
                            <Pin className="w-3 h-3" />
                          </span>
                        )}
                      </button>

                      {/* Clean Title + Unboxed Metadata + Actions */}
                      <div className="p-3.5 flex flex-col gap-2 flex-1 justify-between">
                        {isRenaming ? (
                          <form
                            onSubmit={(e) => {
                              e.preventDefault();
                              handleCommitRename(item);
                            }}
                            className="space-y-2"
                          >
                            <input
                              type="text"
                              autoFocus
                              data-testid="library-rename-input"
                              aria-label="Rename artifact"
                              value={renameDraft}
                              onChange={(e) => setRenameDraft(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === 'Escape') {
                                  e.preventDefault();
                                  handleCancelRename();
                                }
                              }}
                              className="w-full px-2.5 py-1 rounded-lg border border-blue-500 bg-white dark:bg-[#18181B] text-[13px] font-medium text-zinc-900 dark:text-zinc-100 focus:outline-none"
                            />
                            <div className="flex items-center justify-end gap-1.5">
                              <button
                                type="button"
                                onClick={handleCancelRename}
                                className="px-2 py-1 rounded-md text-xs text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-white/[0.06] cursor-pointer"
                              >
                                Cancel
                              </button>
                              <button
                                type="submit"
                                data-testid="library-rename-save"
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-medium bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-950 hover:opacity-90 cursor-pointer"
                              >
                                <Check className="w-3 h-3" />
                                Save
                              </button>
                            </div>
                          </form>
                        ) : (
                          <button
                            type="button"
                            onClick={() => onOpenArtifact(item.sessionId, item.id)}
                            className="w-full text-left space-y-1 cursor-pointer focus:outline-none"
                          >
                            <div className="text-[13.5px] font-semibold text-zinc-900 dark:text-zinc-100 truncate group-hover:text-zinc-950 dark:group-hover:text-white transition-colors">
                              {item.title}
                            </div>
                            <div className="text-[11px] font-mono text-zinc-500 dark:text-zinc-400 tabular-nums truncate">
                              {formatArtifactTypeLabel(item)}
                              <span aria-hidden="true"> · </span>v{item.version}
                              {item.updatedAt > 0 && (
                                <>
                                  <span aria-hidden="true"> · </span>
                                  {formatRelativeTime(item.updatedAt)}
                                </>
                              )}
                            </div>
                          </button>
                        )}

                        <div className="pt-2 border-t border-zinc-200/60 dark:border-white/[0.06] flex items-center justify-between gap-2 text-[11px] text-zinc-500 dark:text-zinc-400">
                          <span className="truncate min-w-0" title={item.sessionTitle}>
                            {item.sessionTitle}
                          </span>

                          <div className="flex items-center gap-0.5 shrink-0">
                            {isConfirming ? (
                              <div className="flex items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => {
                                    onDeleteArtifact?.(item.sessionId, item.id);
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
                              <>
                                {onPinArtifact && (
                                  <button
                                    type="button"
                                    data-testid={`library-pin-artifact-${item.id}`}
                                    aria-label={
                                      item.pinned ? `Unpin ${item.title}` : `Pin ${item.title}`
                                    }
                                    title={item.pinned ? 'Unpin artifact' : 'Pin artifact'}
                                    onClick={() => onPinArtifact(item.sessionId, item.id)}
                                    className={`p-1 rounded-md hover:bg-zinc-200/60 dark:hover:bg-white/[0.06] cursor-pointer transition-colors ${
                                      item.pinned
                                        ? 'text-blue-600 dark:text-blue-400'
                                        : 'text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200'
                                    }`}
                                  >
                                    {item.pinned ? (
                                      <PinOff className="w-3.5 h-3.5" />
                                    ) : (
                                      <Pin className="w-3.5 h-3.5" />
                                    )}
                                  </button>
                                )}
                                {onRenameArtifact && (
                                  <button
                                    type="button"
                                    data-testid={`library-rename-artifact-${item.id}`}
                                    aria-label={`Rename ${item.title}`}
                                    title="Rename artifact"
                                    onClick={() => handleStartRename(item)}
                                    className="p-1 rounded-md text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200 hover:bg-zinc-200/60 dark:hover:bg-white/[0.06] cursor-pointer transition-colors"
                                  >
                                    <Pencil className="w-3.5 h-3.5" />
                                  </button>
                                )}
                                {onDeleteArtifact && (
                                  <button
                                    type="button"
                                    aria-label={`Remove ${item.title} from library`}
                                    title="Remove artifact"
                                    onClick={() => {
                                      setRenamingKey(null);
                                      setConfirmDeleteKey(key);
                                    }}
                                    className="p-1 rounded-md text-zinc-400 hover:text-red-500 dark:hover:text-red-400 hover:bg-zinc-200/60 dark:hover:bg-white/[0.06] cursor-pointer transition-colors"
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                )}
                              </>
                            )}
                          </div>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )
          ) : filteredImages.length === 0 ? (
            <div className="rounded-2xl border border-zinc-200/80 dark:border-white/[0.07] bg-white dark:bg-[#141418] px-6 py-12 text-center space-y-2">
              <ImageIcon className="w-7 h-7 text-zinc-400 dark:text-zinc-500 mx-auto" />
              <div className="text-sm font-medium text-zinc-800 dark:text-zinc-200">
                {allImages.length === 0 ? 'No images in your library yet' : 'No images match your filter'}
              </div>
              <p className="text-xs text-zinc-500 dark:text-zinc-400 max-w-md mx-auto">
                {allImages.length === 0
                  ? 'Generate images with /image <prompt>, ask an agent to create visuals, or upload reference images in chat — they will appear here.'
                  : 'Try clearing the search query or switching back to All chats and All images.'}
              </p>
              {(query || scope !== 'all' || imageOriginFilter !== 'all') && (
                <button
                  type="button"
                  onClick={() => {
                    setQuery('');
                    setScope('all');
                    setImageOriginFilter('all');
                  }}
                  className="mt-2 inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-medium text-blue-600 dark:text-blue-400 hover:bg-blue-500/10 cursor-pointer transition-colors"
                >
                  Clear filters
                </button>
              )}
            </div>
          ) : (
            <div
              data-testid="library-images-grid"
              className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4"
            >
              {filteredImages.map((item) => {
                const isBroken = Boolean(brokenImageKeys[item.id]);
                const att = toUploadedAttachment(item);
                return (
                  <div
                    key={item.id}
                    data-testid={`library-image-card-${item.attachmentId}`}
                    className="group rounded-2xl border border-zinc-200/80 dark:border-white/[0.08] bg-white dark:bg-[#141418] hover:border-zinc-300 dark:hover:border-white/[0.16] transition-colors flex flex-col overflow-hidden"
                  >
                    <button
                      type="button"
                      onClick={() => setLightboxItem(item)}
                      aria-label={`Inspect image ${item.name}`}
                      className="relative aspect-[16/10] w-full bg-zinc-100 dark:bg-[#0C0C0F] overflow-hidden flex items-center justify-center cursor-zoom-in focus:outline-none"
                    >
                      {isBroken ? (
                        <div className="flex flex-col items-center gap-1.5 text-zinc-400 dark:text-zinc-500">
                          <ImageIcon className="w-6 h-6" />
                          <span className="text-[11px] font-mono">Preview unavailable</span>
                        </div>
                      ) : (
                        <img
                          src={item.dataUrl}
                          alt={item.promptSnippet || item.name}
                          referrerPolicy="no-referrer"
                          onError={() =>
                            setBrokenImageKeys((prev) => ({ ...prev, [item.id]: true }))
                          }
                          className="w-full h-full object-cover group-hover:scale-[1.02] transition-transform duration-200"
                        />
                      )}
                    </button>

                    <div className="p-3.5 space-y-2 flex-1 flex flex-col justify-between">
                      <div className="min-w-0 space-y-1">
                        <div
                          className="text-xs font-medium text-zinc-900 dark:text-zinc-100 truncate"
                          title={item.promptSnippet || item.name}
                        >
                          {item.promptSnippet || item.name}
                        </div>
                        <div className="text-[11px] font-mono text-zinc-500 dark:text-zinc-400 tabular-nums truncate">
                          {item.origin === 'generated' ? 'Generated' : 'Uploaded'}
                          <span aria-hidden="true"> · </span>
                          {formatAttachmentSize(item.size)}
                          {item.createdAt > 0 && (
                            <>
                              <span aria-hidden="true"> · </span>
                              {formatRelativeTime(item.createdAt)}
                            </>
                          )}
                        </div>
                        <div
                          className="text-[11px] text-zinc-500 dark:text-zinc-400 truncate"
                          title={item.sessionTitle}
                        >
                          {item.sessionTitle}
                        </div>
                      </div>

                      <div className="pt-2 border-t border-zinc-200/60 dark:border-white/[0.06] flex items-center justify-between gap-1.5">
                        <div className="flex items-center gap-1">
                          {onEditImage && (
                            <button
                              type="button"
                              data-testid="library-edit-image-btn"
                              onClick={() => onEditImage(att)}
                              className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-medium text-zinc-700 dark:text-zinc-200 hover:bg-zinc-200/70 dark:hover:bg-white/[0.07] whitespace-nowrap shrink-0 cursor-pointer transition-colors"
                            >
                              <Wand2 className="w-3 h-3 shrink-0" />
                              <span>Edit</span>
                            </button>
                          )}
                          {onOpenImageMessage && (
                            <button
                              type="button"
                              onClick={() => onOpenImageMessage(item.sessionId, item.messageId)}
                              className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-medium text-zinc-600 dark:text-zinc-300 hover:bg-zinc-200/70 dark:hover:bg-white/[0.07] whitespace-nowrap shrink-0 cursor-pointer transition-colors"
                            >
                              <MessageSquare className="w-3 h-3 shrink-0" />
                              <span>Chat</span>
                            </button>
                          )}
                        </div>
                        <button
                          type="button"
                          onClick={() => triggerAttachmentDownload(att)}
                          aria-label={`Download ${item.name}`}
                          className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-medium text-zinc-600 dark:text-zinc-300 hover:bg-zinc-200/70 dark:hover:bg-white/[0.07] whitespace-nowrap shrink-0 cursor-pointer transition-colors"
                        >
                          <Download className="w-3 h-3 shrink-0" />
                          <span>Save</span>
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Image Lightbox Modal */}
      {lightboxItem && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={lightboxItem.name}
          data-testid="library-image-lightbox"
          onClick={() => setLightboxItem(null)}
          className="fixed inset-0 z-50 bg-black/82 backdrop-blur-xs flex items-center justify-center p-6"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="relative max-w-4xl w-full max-h-[90vh] flex flex-col items-center gap-3"
          >
            <div className="w-full flex items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="text-xs font-mono text-zinc-200 truncate">{lightboxItem.name}</div>
                {lightboxItem.promptSnippet && (
                  <div className="text-xs text-zinc-400 truncate mt-0.5">
                    {lightboxItem.promptSnippet}
                  </div>
                )}
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                {onEditImage && (
                  <button
                    type="button"
                    onClick={() => {
                      const att = toUploadedAttachment(lightboxItem);
                      setLightboxItem(null);
                      onEditImage(att);
                    }}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-white text-zinc-950 text-xs font-medium hover:bg-zinc-200 whitespace-nowrap shrink-0 cursor-pointer transition-colors"
                  >
                    <Wand2 className="w-3.5 h-3.5" />
                    <span>Edit Image</span>
                  </button>
                )}
                {onOpenImageMessage && (
                  <button
                    type="button"
                    onClick={() => {
                      const { sessionId, messageId } = lightboxItem;
                      setLightboxItem(null);
                      onOpenImageMessage(sessionId, messageId);
                    }}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-zinc-900/90 text-zinc-100 border border-white/[0.12] text-xs font-medium hover:bg-zinc-800 whitespace-nowrap shrink-0 cursor-pointer transition-colors"
                  >
                    <MessageSquare className="w-3.5 h-3.5" />
                    <span>Open in Chat</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => triggerAttachmentDownload(toUploadedAttachment(lightboxItem))}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-zinc-900/90 text-zinc-100 border border-white/[0.12] text-xs font-medium hover:bg-zinc-800 whitespace-nowrap shrink-0 cursor-pointer transition-colors"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Download</span>
                </button>
                <button
                  type="button"
                  onClick={() => setLightboxItem(null)}
                  aria-label="Close image preview"
                  className="p-1.5 rounded-lg bg-zinc-900/90 text-white hover:bg-zinc-800 cursor-pointer transition-colors"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>
            <img
              src={lightboxItem.dataUrl}
              alt={lightboxItem.promptSnippet || lightboxItem.name}
              referrerPolicy="no-referrer"
              className="max-w-full max-h-[76vh] rounded-xl border border-white/[0.12] object-contain bg-black"
            />
          </div>
        </div>
      )}
    </div>
  );
};
