import React, { useMemo, useRef, useState } from 'react';
import {
  Archive,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Database,
  Download,
  Eye,
  FileCode2,
  FileDiff,
  FilePlus,
  Folder,
  FolderOpen,
  FolderSync,
  HardDrive,
  Paperclip,
  RefreshCw,
  Search,
  Trash2,
  Unlink,
  Upload,
} from 'lucide-react';
import type { OllamaModelInfo, WorkspaceFile } from '../types/harness';
import {
  isLikelyEmbeddingModel,
  type SemanticSearchHit,
  type WorkspaceVectorIndex,
} from '../utils/embeddings';
import { buildFileTree, computeLineDiff, type FileTreeNode } from '../utils/workspaceTree';
import { inferLanguageFromPath } from '../utils/harnessParser';
import { getRenderableKindFromPath } from '../utils/renderableTypes';
import { CodeEditor } from './CodeEditor';
import { InlineRenderablePreview } from './InlineRenderablePreview';
import { MarkdownRenderer } from './MarkdownRenderer';

interface WorkspaceExplorerProps {
  files: Record<string, WorkspaceFile>;
  selectedPath: string | null;
  onSelectPath: (path: string) => void;
  onUpsertFile: (path: string, content: string, createdBy?: WorkspaceFile['createdBy']) => void;
  onDeleteFile: (path: string) => void;
  onAttachFileToChat: (file: WorkspaceFile) => void;
  onUploadFiles: (fileList: FileList) => void;
  theme?: 'dark' | 'light';
  diskRoot?: string;
  diskOmittedCount?: number;
  onBindDiskDirectory?: (
    directory: string
  ) => Promise<{ ok: boolean; error?: string; count?: number }>;
  onUnbindDisk?: () => void;
  models?: OllamaModelInfo[];
  configuredEmbeddingModel?: string;
  activeEmbeddingModel?: string;
  onSelectEmbeddingModel?: (model: string) => void;
  vectorIndex?: WorkspaceVectorIndex | null;
  indexFresh?: boolean;
  isIndexing?: boolean;
  indexProgress?: { done: number; total: number } | null;
  indexError?: string | null;
  onReindexWorkspace?: () => Promise<WorkspaceVectorIndex | null> | void;
  onSemanticSearch?: (query: string, topK?: number) => Promise<SemanticSearchHit[]>;
  workspaceToolsEnabled?: boolean;
  onEnableWorkspaceTools?: () => void;
}

export const WorkspaceExplorer: React.FC<WorkspaceExplorerProps> = ({
  files,
  selectedPath,
  onSelectPath,
  onUpsertFile,
  onDeleteFile,
  onAttachFileToChat,
  onUploadFiles,
  theme = 'dark',
  diskRoot,
  diskOmittedCount = 0,
  onBindDiskDirectory,
  onUnbindDisk,
  models = [],
  configuredEmbeddingModel = 'auto',
  activeEmbeddingModel = '',
  onSelectEmbeddingModel,
  vectorIndex = null,
  indexFresh = false,
  isIndexing = false,
  indexProgress = null,
  indexError = null,
  onReindexWorkspace,
  onSemanticSearch,
  workspaceToolsEnabled = true,
  onEnableWorkspaceTools,
}) => {
  const [expandedFolders, setExpandedFolders] = useState<Record<string, boolean>>({ src: true });
  const [creatingFile, setCreatingFile] = useState(false);
  const [newFilePath, setNewFilePath] = useState('');
  const [editorMode, setEditorMode] = useState<'edit' | 'preview' | 'diff'>('edit');
  const [copied, setCopied] = useState(false);
  const [bindPanelOpen, setBindPanelOpen] = useState(false);
  const [bindInput, setBindInput] = useState(diskRoot || '');
  const [bindBusy, setBindBusy] = useState(false);
  const [bindStatus, setBindStatus] = useState<string | null>(null);
  const [semanticOpen, setSemanticOpen] = useState(false);
  const [semanticQuery, setSemanticQuery] = useState('');
  const [semanticSearching, setSemanticSearching] = useState(false);
  const [semanticHits, setSemanticHits] = useState<SemanticSearchHit[] | null>(null);
  const [semanticSearchError, setSemanticSearchError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const tree = useMemo(() => buildFileTree(files), [files]);
  const fileCount = Object.keys(files).length;
  const activeFile = selectedPath ? files[selectedPath] || null : null;
  const activeRenderableKind = activeFile ? getRenderableKindFromPath(activeFile.path) : null;

  const toggleFolder = (folderPath: string) => {
    setExpandedFolders((prev) => ({ ...prev, [folderPath]: !(prev[folderPath] ?? true) }));
  };

  const handleCreateFile = (e: React.FormEvent) => {
    e.preventDefault();
    const clean = newFilePath.trim().replace(/^\/+/, '');
    if (!clean) return;
    onUpsertFile(clean, '', 'user');
    onSelectPath(clean);
    setNewFilePath('');
    setCreatingFile(false);
  };

  const handleBindSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!onBindDiskDirectory || !bindInput.trim() || bindBusy) return;
    setBindBusy(true);
    setBindStatus(null);
    const res = await onBindDiskDirectory(bindInput.trim());
    setBindBusy(false);
    if (res.ok) {
      setBindStatus(`Synced ${res.count ?? 0} files from local folder`);
      setBindPanelOpen(false);
    } else {
      setBindStatus(res.error || 'Failed to bind directory');
    }
  };

  const handleResync = async () => {
    if (!onBindDiskDirectory || !diskRoot || bindBusy) return;
    setBindBusy(true);
    const res = await onBindDiskDirectory(diskRoot);
    setBindBusy(false);
    if (res.ok) {
      setBindStatus(`Re-synced ${res.count ?? 0} files`);
    } else {
      setBindStatus(res.error || 'Re-sync failed');
    }
  };

  const handleExportZip = async () => {
    const { default: JSZip } = await import('jszip');
    const zip = new JSZip();
    for (const [filePath, file] of Object.entries(files)) {
      zip.file(filePath, file.content);
    }
    const blob = await zip.generateAsync({ type: 'blob' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'foundry-workspace.zip';
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleDownloadSingle = () => {
    if (!activeFile) return;
    const blob = new Blob([activeFile.content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = activeFile.path.split('/').pop() || 'file.txt';
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleCopy = () => {
    if (!activeFile) return;
    navigator.clipboard.writeText(activeFile.content).catch(() => {});
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  };

  const handleSemanticSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!onSemanticSearch || !semanticQuery.trim() || semanticSearching) return;
    setSemanticSearching(true);
    setSemanticSearchError(null);
    try {
      const hits = await onSemanticSearch(semanticQuery.trim(), 6);
      setSemanticHits(hits);
    } catch (err) {
      setSemanticSearchError(err instanceof Error ? err.message : 'Semantic search failed');
    } finally {
      setSemanticSearching(false);
    }
  };

  const embeddingModels = useMemo(
    () => models.filter((m) => m.isEmbedding || isLikelyEmbeddingModel(m.name, m.family)),
    [models]
  );
  const nonEmbeddingModels = useMemo(
    () => models.filter((m) => !(m.isEmbedding || isLikelyEmbeddingModel(m.name, m.family))),
    [models]
  );

  const renderNode = (node: FileTreeNode, depth = 0): React.ReactNode => {
    if (node.kind === 'folder') {
      const isOpen = expandedFolders[node.path] ?? true;
      return (
        <div key={node.path}>
          <button
            type="button"
            onClick={() => toggleFolder(node.path)}
            style={{ paddingLeft: `${depth * 12 + 10}px` }}
            className="w-full flex items-center gap-1.5 py-1.5 pr-2 text-xs text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-white/[0.04] transition-colors text-left"
          >
            {isOpen ? (
              <ChevronDown className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
            ) : (
              <ChevronRight className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
            )}
            {isOpen ? (
              <FolderOpen className="w-3.5 h-3.5 text-zinc-500 dark:text-zinc-300 shrink-0" />
            ) : (
              <Folder className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
            )}
            <span className="truncate font-medium">{node.name}</span>
          </button>
          {isOpen && node.children?.map((child) => renderNode(child, depth + 1))}
        </div>
      );
    }

    const isSelected = selectedPath === node.path;
    return (
      <div
        key={node.path}
        className={`group flex items-center justify-between pr-2 ${
          isSelected
            ? 'bg-zinc-200/70 dark:bg-white/[0.08] text-zinc-900 dark:text-zinc-100'
            : 'text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-white/[0.04]'
        }`}
      >
        <button
          type="button"
          onClick={() => {
            onSelectPath(node.path);
            setEditorMode('edit');
          }}
          style={{ paddingLeft: `${depth * 12 + 24}px` }}
          className="flex-1 flex items-center gap-2 py-1.5 text-xs font-mono text-left min-w-0"
        >
          <FileCode2 className="w-3.5 h-3.5 shrink-0 opacity-75" />
          <span className="truncate">{node.name}</span>
        </button>
        <button
          type="button"
          onClick={() => onDeleteFile(node.path)}
          aria-label={`Delete ${node.path}`}
          className="[@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100 focus:opacity-100 p-1 text-zinc-400 hover:text-red-500 transition-opacity"
        >
          <Trash2 className="w-3 h-3" />
        </button>
      </div>
    );
  };

  const diffLines =
    activeFile && activeFile.previousContent !== undefined
      ? computeLineDiff(activeFile.previousContent, activeFile.content)
      : [];

  return (
    <div className="h-full flex flex-col bg-white dark:bg-[#0E0E11]">
      {/* Workspace Action Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 border-b border-zinc-200/80 dark:border-white/[0.07] bg-zinc-50/70 dark:bg-[#0E0E11]">
        <div className="text-xs font-semibold text-zinc-900 dark:text-zinc-100 flex items-center gap-2">
          <span>Workspace Files</span>
          <span className="font-mono text-zinc-500 dark:text-zinc-400 tabular-nums">
            {fileCount}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <input
            ref={fileInputRef}
            type="file"
            multiple
            className="hidden"
            onChange={(e) => {
              if (e.target.files && e.target.files.length > 0) {
                onUploadFiles(e.target.files);
                e.target.value = '';
              }
            }}
          />
          {onSemanticSearch && (
            <button
              type="button"
              onClick={() => setSemanticOpen((v) => !v)}
              aria-expanded={semanticOpen}
              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium border whitespace-nowrap shrink-0 transition-colors ${
                semanticOpen
                  ? 'border-zinc-400 dark:border-white/25 bg-zinc-100 dark:bg-white/[0.1] text-zinc-900 dark:text-zinc-100'
                  : 'text-zinc-700 dark:text-zinc-300 bg-white dark:bg-white/[0.04] border-zinc-200 dark:border-white/[0.08] hover:bg-zinc-100 dark:hover:bg-white/[0.08]'
              }`}
            >
              <Database className="w-3.5 h-3.5" />
              Semantic
            </button>
          )}
          {onBindDiskDirectory && (
            <button
              type="button"
              onClick={() => setBindPanelOpen((v) => !v)}
              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium border whitespace-nowrap shrink-0 transition-colors ${
                diskRoot
                  ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                  : 'text-zinc-700 dark:text-zinc-300 bg-white dark:bg-white/[0.04] border-zinc-200 dark:border-white/[0.08] hover:bg-zinc-100 dark:hover:bg-white/[0.08]'
              }`}
            >
              <HardDrive className="w-3.5 h-3.5" />
              {diskRoot ? 'Disk Linked' : 'Link Folder'}
            </button>
          )}
          <button
            type="button"
            onClick={() => setCreatingFile((v) => !v)}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium text-zinc-700 dark:text-zinc-300 bg-white dark:bg-white/[0.04] border border-zinc-200 dark:border-white/[0.08] hover:bg-zinc-100 dark:hover:bg-white/[0.08] whitespace-nowrap shrink-0 transition-colors"
          >
            <FilePlus className="w-3.5 h-3.5" />
            New File
          </button>
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium text-zinc-700 dark:text-zinc-300 bg-white dark:bg-white/[0.04] border border-zinc-200 dark:border-white/[0.08] hover:bg-zinc-100 dark:hover:bg-white/[0.08] whitespace-nowrap shrink-0 transition-colors"
          >
            <Upload className="w-3.5 h-3.5" />
            Upload
          </button>
          {fileCount > 0 && (
            <button
              type="button"
              onClick={handleExportZip}
              aria-label="Export workspace ZIP"
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium text-zinc-700 dark:text-zinc-300 bg-white dark:bg-white/[0.04] border border-zinc-200 dark:border-white/[0.08] hover:bg-zinc-100 dark:hover:bg-white/[0.08] whitespace-nowrap shrink-0 transition-colors"
            >
              <Archive className="w-3.5 h-3.5" />
              Export ZIP
            </button>
          )}
        </div>
      </div>

      {/* Semantic Search & Embedding Index Drawer */}
      {semanticOpen && onSemanticSearch && (
        <div className="px-4 py-3 border-b border-zinc-200/80 dark:border-white/[0.07] bg-zinc-50/90 dark:bg-[#131317] space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2 min-w-0">
              {onSelectEmbeddingModel && (
                <select
                  aria-label="Workspace embedding model"
                  value={configuredEmbeddingModel}
                  onChange={(e) => onSelectEmbeddingModel(e.target.value)}
                  className="px-2.5 py-1.5 text-xs font-mono rounded-lg border border-zinc-200 dark:border-white/[0.09] bg-white dark:bg-[#18181B] text-zinc-800 dark:text-zinc-200 max-w-[240px] truncate"
                >
                  <option value="auto">
                    Auto ({activeEmbeddingModel || 'no embedding model'})
                  </option>
                  <option value="disabled">Disabled</option>
                  {embeddingModels.length > 0 && (
                    <optgroup label="Embedding Models">
                      {embeddingModels.map((m) => (
                        <option key={m.name} value={m.name}>
                          {m.name}
                        </option>
                      ))}
                    </optgroup>
                  )}
                  {nonEmbeddingModels.length > 0 && (
                    <optgroup label="Other Installed Models">
                      {nonEmbeddingModels.map((m) => (
                        <option key={m.name} value={m.name}>
                          {m.name}
                        </option>
                      ))}
                    </optgroup>
                  )}
                </select>
              )}

              {onReindexWorkspace && (
                <button
                  type="button"
                  disabled={isIndexing || !activeEmbeddingModel || fileCount === 0}
                  onClick={() => onReindexWorkspace()}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-white dark:bg-white/[0.05] border border-zinc-200 dark:border-white/[0.09] text-zinc-800 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-white/[0.09] disabled:opacity-40 whitespace-nowrap transition-colors"
                >
                  <RefreshCw className={`w-3 h-3 ${isIndexing ? 'animate-spin' : ''}`} />
                  {isIndexing
                    ? `Indexing ${indexProgress ? `${indexProgress.done}/${indexProgress.total}` : '...'}`
                    : indexFresh && vectorIndex
                    ? 'Re-index'
                    : 'Index Workspace'}
                </button>
              )}
            </div>

            <div className="text-[11px] font-mono text-zinc-500 dark:text-zinc-400 tabular-nums">
              {!activeEmbeddingModel
                ? 'Select an embedding model'
                : vectorIndex
                ? `${vectorIndex.entries.length} ${vectorIndex.entries.length === 1 ? 'chunk' : 'chunks'} · ${vectorIndex.dimensions}d${indexFresh ? ' · Ready' : ' · Needs re-index'}`
                : fileCount === 0
                ? 'No files to index'
                : 'Not indexed yet'}
            </div>
          </div>

          <form onSubmit={handleSemanticSubmit} className="flex items-center gap-2">
            <div className="relative flex-1">
              <Search className="w-3.5 h-3.5 text-zinc-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                aria-label="Semantic workspace search"
                value={semanticQuery}
                onChange={(e) => setSemanticQuery(e.target.value)}
                placeholder="Search workspace by meaning (e.g. task priority types, oscillator frequency)..."
                disabled={!activeEmbeddingModel || fileCount === 0}
                className="w-full pl-8 pr-3 py-1.5 text-xs rounded-lg border border-zinc-200 dark:border-white/[0.09] bg-white dark:bg-[#18181B] text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 dark:placeholder:text-zinc-500 focus:outline-none focus:border-zinc-400 dark:focus:border-white/25 disabled:opacity-50"
              />
            </div>
            <button
              type="submit"
              disabled={!activeEmbeddingModel || !semanticQuery.trim() || semanticSearching || fileCount === 0}
              className="px-3 py-1.5 rounded-lg text-xs font-medium bg-zinc-900 hover:bg-zinc-800 dark:bg-zinc-100 dark:hover:bg-white disabled:opacity-40 text-white dark:text-zinc-950 whitespace-nowrap transition-colors"
            >
              {semanticSearching ? 'Searching...' : 'Search'}
            </button>
          </form>

          {(indexError || semanticSearchError) && (
            <div className="text-xs font-mono text-red-500">
              {indexError || semanticSearchError}
            </div>
          )}

          {semanticHits !== null && (
            <div className="max-h-40 overflow-y-auto space-y-1 pt-0.5">
              {semanticHits.length === 0 ? (
                <div className="text-xs text-zinc-500 py-1">
                  No matching semantic chunks found.
                </div>
              ) : (
                semanticHits.map((hit, idx) => (
                  <button
                    key={`${hit.path}-${hit.startLine}-${idx}`}
                    type="button"
                    onClick={() => {
                      onSelectPath(hit.path);
                      setEditorMode('edit');
                    }}
                    className="w-full text-left px-2.5 py-1.5 rounded-lg border border-zinc-200 dark:border-white/[0.08] bg-white dark:bg-[#18181B] hover:border-zinc-300 dark:hover:border-white/[0.16] transition-colors flex items-center justify-between gap-2"
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-mono font-medium text-zinc-800 dark:text-zinc-200 truncate">
                        {hit.path}:{hit.startLine}-{hit.endLine}
                      </div>
                      <div className="text-[11px] font-mono text-zinc-500 dark:text-zinc-400 truncate">
                        {hit.snippet}
                      </div>
                    </div>
                    <span className="text-[11px] font-mono font-semibold text-emerald-600 dark:text-emerald-400 shrink-0 tabular-nums">
                      {Math.round(hit.score * 100)}%
                    </span>
                  </button>
                ))
              )}
            </div>
          )}
        </div>
      )}

      {/* Local Disk Sync Panel / Active Link Banner */}
      {(bindPanelOpen || diskRoot || bindStatus) && onBindDiskDirectory && (
        <div className="px-4 py-2.5 border-b border-zinc-200/80 dark:border-white/[0.07] bg-zinc-50 dark:bg-[#131317] space-y-2">
          {diskRoot && (
            <div className="flex items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-2 min-w-0">
                <FolderSync className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
                <span className="font-mono text-zinc-700 dark:text-zinc-200 truncate">
                  {diskRoot}
                </span>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={handleResync}
                  disabled={bindBusy}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium border border-zinc-200 dark:border-white/[0.08] bg-white dark:bg-white/[0.04] text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-white/[0.08]"
                >
                  <RefreshCw className={`w-3 h-3 ${bindBusy ? 'animate-spin' : ''}`} />
                  Re-sync
                </button>
                {onUnbindDisk && (
                  <button
                    type="button"
                    onClick={() => {
                      onUnbindDisk();
                      setBindStatus(null);
                    }}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded text-[11px] font-medium text-zinc-500 hover:text-red-500"
                  >
                    <Unlink className="w-3 h-3" />
                    Unlink
                  </button>
                )}
              </div>
            </div>
          )}

          {diskRoot && diskOmittedCount > 0 && (
            <div
              data-testid="disk-omitted-notice"
              className="text-[11px] text-amber-700 dark:text-amber-400"
            >
              {diskOmittedCount.toLocaleString()} {diskOmittedCount === 1 ? 'file is' : 'files are'} not
              loaded, because Foundry loads up to 2,000 files, 16 MB in total and 512 KB per file. The
              agent can still open {diskOmittedCount === 1 ? 'it' : 'them'} by path.
            </div>
          )}

          {bindPanelOpen && (
            <form onSubmit={handleBindSubmit} className="flex flex-wrap items-center gap-2">
              <input
                value={bindInput}
                onChange={(e) => setBindInput(e.target.value)}
                placeholder="Absolute local folder path (e.g. D:\Projects\my-app or /tmp/demo)"
                className="flex-1 min-w-[200px] px-3 py-1.5 text-xs font-mono rounded-lg border border-zinc-200 dark:border-white/[0.1] bg-white dark:bg-[#18181B] text-zinc-900 dark:text-zinc-100 focus:outline-none focus:border-zinc-400 dark:focus:border-white/25"
              />
              <button
                type="submit"
                disabled={bindBusy || !bindInput.trim()}
                className="px-3 py-1.5 rounded-lg text-xs font-medium bg-zinc-900 hover:bg-zinc-800 dark:bg-zinc-100 dark:hover:bg-white disabled:opacity-40 text-white dark:text-zinc-950 whitespace-nowrap"
              >
                {bindBusy ? 'Syncing...' : 'Sync Local Folder'}
              </button>
            </form>
          )}

          {bindStatus && (
            <div className="text-[11px] font-mono text-zinc-500 dark:text-zinc-400">
              {bindStatus}
            </div>
          )}
        </div>
      )}

      {/* Split Tree + Editor */}
      <div className="flex-1 min-h-0 flex">
        {/* Left Tree */}
        <div className="w-56 shrink-0 border-r border-zinc-200/80 dark:border-white/[0.07] bg-zinc-50/40 dark:bg-[#0B0B0D] flex flex-col overflow-y-auto">
          {creatingFile && (
            <form onSubmit={handleCreateFile} className="p-2 border-b border-zinc-200/80 dark:border-white/[0.07]">
              <input
                autoFocus
                value={newFilePath}
                onChange={(e) => setNewFilePath(e.target.value)}
                placeholder="src/utils/helper.ts"
                className="w-full px-2.5 py-1.5 text-xs font-mono bg-white dark:bg-[#18181B] border border-zinc-400 dark:border-white/25 rounded-lg text-zinc-900 dark:text-zinc-100 focus:outline-none"
              />
            </form>
          )}

          {tree.length === 0 ? (
            <div className="p-4 space-y-3 text-xs text-zinc-500 dark:text-zinc-400 leading-relaxed">
              <p>
                No files in workspace yet. Upload code, link a local project folder, or create a file to start coding.
              </p>
              {!workspaceToolsEnabled && onEnableWorkspaceTools && (
                <div className="pt-1 space-y-2 border-t border-zinc-200/70 dark:border-white/[0.06]">
                  <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                    Lean Everyday Mode is active for this chat to keep prompts fast.
                  </p>
                  <button
                    type="button"
                    data-testid="enable-workspace-tools-btn"
                    onClick={onEnableWorkspaceTools}
                    className="w-full px-2.5 py-1.5 rounded-lg text-xs font-medium bg-zinc-900 hover:bg-zinc-800 dark:bg-zinc-100 dark:hover:bg-white text-white dark:text-zinc-950 transition-colors cursor-pointer whitespace-nowrap"
                  >
                    Enable Workspace Tools
                  </button>
                </div>
              )}
            </div>
          ) : (
            <div className="py-1.5">{tree.map((node) => renderNode(node, 0))}</div>
          )}
        </div>

        {/* Right File Editor */}
        <div className="flex-1 min-w-0 flex flex-col">
          {activeFile ? (
            <>
              <div className="flex items-center justify-between gap-2 px-4 py-2 border-b border-zinc-200/80 dark:border-white/[0.07] bg-white dark:bg-[#0E0E11]">
                <div className="flex items-center gap-2 min-w-0 flex-1">
                  <span className="text-xs font-mono font-medium text-zinc-800 dark:text-zinc-200 truncate">
                    {activeFile.path}
                  </span>
                  <span className="hidden xl:inline text-[11px] font-mono text-zinc-400 shrink-0">
                    {activeFile.language || inferLanguageFromPath(activeFile.path)}
                  </span>
                </div>

                <div className="flex items-center gap-1 shrink-0">
                  {(activeRenderableKind || activeFile.previousContent !== undefined) && (
                    <div className="inline-flex p-0.5 rounded-lg bg-zinc-100 dark:bg-white/[0.05] mr-1">
                      <button
                        type="button"
                        onClick={() => setEditorMode('edit')}
                        className={`px-2 py-0.5 text-[11px] font-medium rounded-md ${
                          editorMode === 'edit'
                            ? 'bg-white dark:bg-white/[0.12] text-zinc-900 dark:text-zinc-100'
                            : 'text-zinc-500 dark:text-zinc-400'
                        }`}
                      >
                        Editor
                      </button>
                      {activeRenderableKind && (
                        <button
                          type="button"
                          onClick={() => setEditorMode('preview')}
                          className={`inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-medium rounded-md ${
                            editorMode === 'preview'
                              ? 'bg-white dark:bg-white/[0.12] text-zinc-900 dark:text-zinc-100'
                              : 'text-zinc-500 dark:text-zinc-400'
                          }`}
                        >
                          <Eye className="w-3 h-3" />
                          Preview
                        </button>
                      )}
                      {activeFile.previousContent !== undefined && (
                        <button
                          type="button"
                          onClick={() => setEditorMode('diff')}
                          className={`inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-medium rounded-md ${
                            editorMode === 'diff'
                              ? 'bg-white dark:bg-white/[0.12] text-zinc-900 dark:text-zinc-100'
                              : 'text-zinc-500 dark:text-zinc-400'
                          }`}
                        >
                          <FileDiff className="w-3 h-3" />
                          Diff
                        </button>
                      )}
                    </div>
                  )}

                  <button
                    type="button"
                    onClick={() => onAttachFileToChat(activeFile)}
                    title="Attach file to prompt"
                    className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-xs font-medium text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-white/[0.06] transition-colors whitespace-nowrap shrink-0"
                  >
                    <Paperclip className="w-3 h-3" />
                    Attach
                  </button>
                  <button
                    type="button"
                    onClick={handleCopy}
                    aria-label="Copy file content"
                    className="p-1.5 rounded-md text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100"
                  >
                    {copied ? <Check className="w-3.5 h-3.5 text-emerald-500" /> : <Copy className="w-3.5 h-3.5" />}
                  </button>
                  <button
                    type="button"
                    onClick={handleDownloadSingle}
                    aria-label="Download file"
                    className="p-1.5 rounded-md text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100"
                  >
                    <Download className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              {editorMode === 'preview' && activeRenderableKind ? (
                activeRenderableKind === 'markdown' ? (
                  <div className="flex-1 overflow-auto p-6 bg-white dark:bg-[#0E0E11]">
                    <div className="max-w-2xl mx-auto">
                      <MarkdownRenderer text={activeFile.content} theme={theme} />
                    </div>
                  </div>
                ) : (
                  <div className="flex-1 min-h-0 overflow-auto">
                    <InlineRenderablePreview
                      kind={activeRenderableKind}
                      content={activeFile.content}
                      title={activeFile.path}
                      theme={theme}
                    />
                  </div>
                )
              ) : editorMode === 'diff' && activeFile.previousContent !== undefined ? (
                <div className="flex-1 overflow-auto p-4 font-mono text-[12.5px] leading-6">
                  {diffLines.map((line, idx) => (
                    <div
                      key={idx}
                      className={`flex px-2.5 rounded-xs ${
                        line.type === 'add'
                          ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'
                          : line.type === 'remove'
                          ? 'bg-red-500/12 text-red-700 dark:text-red-300'
                          : 'text-zinc-600 dark:text-zinc-400'
                      }`}
                    >
                      <span className="w-5 shrink-0 select-none opacity-60">
                        {line.type === 'add' ? '+' : line.type === 'remove' ? '-' : ' '}
                      </span>
                      <span className="whitespace-pre-wrap break-all">{line.text || ' '}</span>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="flex-1 min-h-0 overflow-hidden">
                  <CodeEditor
                    ariaLabel={`Edit ${activeFile.path}`}
                    value={activeFile.content}
                    language={activeFile.language || inferLanguageFromPath(activeFile.path)}
                    filePath={activeFile.path}
                    theme={theme}
                    onChange={(nextVal) => onUpsertFile(activeFile.path, nextVal, 'user')}
                  />
                </div>
              )}
            </>
          ) : (
            <div className="flex-1 flex flex-col items-center justify-center p-6 text-center text-zinc-500 dark:text-zinc-400">
              <FileCode2 className="w-8 h-8 mb-2 opacity-40" />
              <p className="text-sm">Select a file to inspect, edit, or attach to your prompt.</p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
