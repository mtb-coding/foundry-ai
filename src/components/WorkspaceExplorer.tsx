import React, { useMemo, useRef, useState } from 'react';
import {
  Archive,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  FileCode2,
  FileDiff,
  FilePlus,
  Folder,
  FolderOpen,
  Paperclip,
  Trash2,
  Upload,
} from 'lucide-react';
import JSZip from 'jszip';
import type { WorkspaceFile } from '../types/harness';
import { buildFileTree, computeLineDiff, type FileTreeNode } from '../utils/workspaceTree';
import { inferLanguageFromPath } from '../utils/harnessParser';

interface WorkspaceExplorerProps {
  files: Record<string, WorkspaceFile>;
  selectedPath: string | null;
  onSelectPath: (path: string) => void;
  onUpsertFile: (path: string, content: string, createdBy?: WorkspaceFile['createdBy']) => void;
  onDeleteFile: (path: string) => void;
  onAttachFileToChat: (file: WorkspaceFile) => void;
  onUploadFiles: (fileList: FileList) => void;
}

export const WorkspaceExplorer: React.FC<WorkspaceExplorerProps> = ({
  files,
  selectedPath,
  onSelectPath,
  onUpsertFile,
  onDeleteFile,
  onAttachFileToChat,
  onUploadFiles,
}) => {
  const [expandedFolders, setExpandedFolders] = useState<Record<string, boolean>>({ src: true });
  const [creatingFile, setCreatingFile] = useState(false);
  const [newFilePath, setNewFilePath] = useState('');
  const [editorMode, setEditorMode] = useState<'edit' | 'diff'>('edit');
  const [copied, setCopied] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const tree = useMemo(() => buildFileTree(files), [files]);
  const fileCount = Object.keys(files).length;
  const activeFile = selectedPath ? files[selectedPath] || null : null;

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

  const handleExportZip = async () => {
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

  const renderNode = (node: FileTreeNode, depth = 0): React.ReactNode => {
    if (node.kind === 'folder') {
      const isOpen = expandedFolders[node.path] ?? true;
      return (
        <div key={node.path}>
          <button
            type="button"
            onClick={() => toggleFolder(node.path)}
            style={{ paddingLeft: `${depth * 12 + 10}px` }}
            className="w-full flex items-center gap-1.5 py-1.5 pr-2 text-xs text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800/60 transition-colors text-left"
          >
            {isOpen ? (
              <ChevronDown className="w-3.5 h-3.5 text-slate-400 shrink-0" />
            ) : (
              <ChevronRight className="w-3.5 h-3.5 text-slate-400 shrink-0" />
            )}
            {isOpen ? (
              <FolderOpen className="w-3.5 h-3.5 text-blue-500 shrink-0" />
            ) : (
              <Folder className="w-3.5 h-3.5 text-slate-400 shrink-0" />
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
            ? 'bg-blue-500/12 text-blue-600 dark:text-blue-400'
            : 'text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800/60'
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
          className="opacity-0 group-hover:opacity-100 p-1 text-slate-400 hover:text-red-500 transition-opacity"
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
    <div className="h-full flex flex-col bg-white dark:bg-[#0D1016]">
      {/* Workspace Action Bar */}
      <div className="flex items-center justify-between gap-2 px-4 py-2.5 border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#11141C]">
        <div className="text-xs font-semibold text-slate-900 dark:text-white flex items-center gap-2">
          <span>Workspace Files</span>
          <span className="font-mono text-slate-500 dark:text-slate-400 tabular-nums">
            {fileCount}
          </span>
        </div>

        <div className="flex items-center gap-1.5">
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
          <button
            type="button"
            onClick={() => setCreatingFile((v) => !v)}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-medium text-slate-700 dark:text-slate-200 bg-white dark:bg-[#171B24] border border-slate-200 dark:border-slate-700 hover:border-slate-300 dark:hover:border-slate-600 whitespace-nowrap shrink-0"
          >
            <FilePlus className="w-3.5 h-3.5" />
            New File
          </button>
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-medium text-slate-700 dark:text-slate-200 bg-white dark:bg-[#171B24] border border-slate-200 dark:border-slate-700 hover:border-slate-300 dark:hover:border-slate-600 whitespace-nowrap shrink-0"
          >
            <Upload className="w-3.5 h-3.5" />
            Upload
          </button>
          {fileCount > 0 && (
            <button
              type="button"
              onClick={handleExportZip}
              aria-label="Export workspace ZIP"
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-medium text-slate-700 dark:text-slate-200 bg-white dark:bg-[#171B24] border border-slate-200 dark:border-slate-700 hover:border-slate-300 dark:hover:border-slate-600 whitespace-nowrap shrink-0"
            >
              <Archive className="w-3.5 h-3.5" />
              Export ZIP
            </button>
          )}
        </div>
      </div>

      {/* Split Tree + Editor */}
      <div className="flex-1 min-h-0 flex">
        {/* Left Tree */}
        <div className="w-56 shrink-0 border-r border-slate-200 dark:border-slate-800 bg-slate-50/40 dark:bg-[#0F1219] flex flex-col overflow-y-auto">
          {creatingFile && (
            <form onSubmit={handleCreateFile} className="p-2 border-b border-slate-200 dark:border-slate-800">
              <input
                autoFocus
                value={newFilePath}
                onChange={(e) => setNewFilePath(e.target.value)}
                placeholder="src/utils/helper.ts"
                className="w-full px-2.5 py-1.5 text-xs font-mono bg-white dark:bg-[#161A23] border border-blue-500 rounded text-slate-900 dark:text-white focus:outline-none"
              />
            </form>
          )}

          {tree.length === 0 ? (
            <div className="p-4 text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
              No files in workspace yet. Ask the model to create files or upload code from your machine.
            </div>
          ) : (
            <div className="py-1.5">{tree.map((node) => renderNode(node, 0))}</div>
          )}
        </div>

        {/* Right File Editor */}
        <div className="flex-1 min-w-0 flex flex-col">
          {activeFile ? (
            <>
              <div className="flex items-center justify-between gap-2 px-4 py-2 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0D1016]">
                <div className="flex items-center gap-2 min-w-0">
                  <span className="text-xs font-mono font-medium text-slate-800 dark:text-slate-200 truncate">
                    {activeFile.path}
                  </span>
                  <span className="text-[11px] font-mono text-slate-400">
                    {activeFile.language || inferLanguageFromPath(activeFile.path)}
                  </span>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  {activeFile.previousContent !== undefined && (
                    <div className="inline-flex p-0.5 rounded-md bg-slate-100 dark:bg-[#171B24] mr-1">
                      <button
                        type="button"
                        onClick={() => setEditorMode('edit')}
                        className={`px-2 py-0.5 text-[11px] font-medium rounded ${
                          editorMode === 'edit'
                            ? 'bg-white dark:bg-[#242A38] text-slate-900 dark:text-white'
                            : 'text-slate-500'
                        }`}
                      >
                        Editor
                      </button>
                      <button
                        type="button"
                        onClick={() => setEditorMode('diff')}
                        className={`inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-medium rounded ${
                          editorMode === 'diff'
                            ? 'bg-white dark:bg-[#242A38] text-slate-900 dark:text-white'
                            : 'text-slate-500'
                        }`}
                      >
                        <FileDiff className="w-3 h-3" />
                        Diff
                      </button>
                    </div>
                  )}

                  <button
                    type="button"
                    onClick={() => onAttachFileToChat(activeFile)}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-medium text-blue-600 dark:text-blue-400 hover:bg-blue-500/10 transition-colors whitespace-nowrap shrink-0"
                  >
                    <Paperclip className="w-3 h-3" />
                    Attach to Chat
                  </button>
                  <button
                    type="button"
                    onClick={handleCopy}
                    aria-label="Copy file content"
                    className="p-1.5 rounded-md text-slate-500 hover:text-slate-900 dark:hover:text-white"
                  >
                    {copied ? <Check className="w-3.5 h-3.5 text-emerald-500" /> : <Copy className="w-3.5 h-3.5" />}
                  </button>
                  <button
                    type="button"
                    onClick={handleDownloadSingle}
                    aria-label="Download file"
                    className="p-1.5 rounded-md text-slate-500 hover:text-slate-900 dark:hover:text-white"
                  >
                    <Download className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              {editorMode === 'diff' && activeFile.previousContent !== undefined ? (
                <div className="flex-1 overflow-auto p-4 font-mono text-[12.5px] leading-6">
                  {diffLines.map((line, idx) => (
                    <div
                      key={idx}
                      className={`flex px-2.5 rounded-xs ${
                        line.type === 'add'
                          ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'
                          : line.type === 'remove'
                          ? 'bg-red-500/12 text-red-700 dark:text-red-300'
                          : 'text-slate-600 dark:text-slate-400'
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
                <textarea
                  aria-label={`Edit ${activeFile.path}`}
                  value={activeFile.content}
                  onChange={(e) => onUpsertFile(activeFile.path, e.target.value, 'user')}
                  spellCheck={false}
                  className="flex-1 w-full p-4 bg-white dark:bg-[#0B0D12] text-slate-800 dark:text-slate-200 font-mono text-[13px] leading-6 resize-none focus:outline-none"
                />
              )}
            </>
          ) : (
            <div className="flex-1 flex flex-col items-center justify-center p-6 text-center text-slate-500 dark:text-slate-400">
              <FileCode2 className="w-8 h-8 mb-2 opacity-40" />
              <p className="text-sm">Select a file to inspect, edit, or attach to your prompt.</p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
