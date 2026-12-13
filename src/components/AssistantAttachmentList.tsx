import React, { useState } from 'react';
import {
  Check,
  Copy,
  Download,
  Eye,
  EyeOff,
  FileCode2,
  FileSpreadsheet,
  FileText,
  FolderOpen,
  Image as ImageIcon,
  Paperclip,
} from 'lucide-react';
import type { UploadedAttachment } from '../types/harness';
import {
  formatAttachmentSize,
  getAttachmentExtensionLabel,
  triggerAttachmentDownload,
} from '../utils/chatAttachments';

interface AssistantAttachmentListProps {
  attachments: UploadedAttachment[];
  appliedFiles?: Record<string, { content: string; previousContent?: string }>;
  onOpenFilePath?: (path: string) => void;
  onPreviewImage?: (image: { src: string; name: string }) => void;
}

function isSpreadsheetFile(name: string, mimeType: string): boolean {
  return /\.(?:csv|tsv|xlsx)$/i.test(name) || mimeType === 'text/csv' || mimeType === 'text/tab-separated-values';
}

function isCodeFile(name: string, language?: string): boolean {
  if (language && !['text', 'plaintext', 'markdown', 'csv'].includes(language.toLowerCase())) {
    return true;
  }
  return /\.(?:tsx?|jsx?|mjs|cjs|py|json|jsonl|yaml|yml|toml|html|css|scss|sql|sh|bash|go|rs|java|c|cpp|h|rb|php|xml|svg)$/i.test(
    name
  );
}

export const AssistantAttachmentList: React.FC<AssistantAttachmentListProps> = ({
  attachments,
  appliedFiles,
  onOpenFilePath,
  onPreviewImage,
}) => {
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});
  const [copiedId, setCopiedId] = useState<string | null>(null);

  if (!attachments || attachments.length === 0) return null;

  const toggleExpanded = (id: string) => {
    setExpandedIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const handleCopy = async (att: UploadedAttachment) => {
    if (att.textContent === undefined) return;
    try {
      await navigator.clipboard.writeText(att.textContent);
      setCopiedId(att.id);
      window.setTimeout(() => {
        setCopiedId((curr) => (curr === att.id ? null : curr));
      }, 1600);
    } catch {
      // Clipboard may be unavailable in restricted contexts
    }
  };

  return (
    <div data-testid="assistant-attachments" className="space-y-2">
      <div className="flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wider text-zinc-500 dark:text-zinc-400 px-0.5">
        <Paperclip className="w-3 h-3" />
        <span>
          {attachments.length === 1 ? 'Attached File' : `Attached Files (${attachments.length})`}
        </span>
      </div>

      <div className="space-y-2">
        {attachments.map((att) => {
          const extLabel = getAttachmentExtensionLabel(att.name, att.mimeType);
          const isImage = att.kind === 'image' && Boolean(att.dataUrl);
          const canPreviewText = att.kind === 'text' && att.textContent !== undefined;
          const isExpanded = Boolean(expandedIds[att.id]);
          const hasWorkspaceTarget = Boolean(
            att.workspacePath && onOpenFilePath && appliedFiles && appliedFiles[att.workspacePath]
          );
          const isCopied = copiedId === att.id;

          if (isImage && att.dataUrl) {
            return (
              <div
                key={att.id}
                data-testid="assistant-attachment-card"
                className="rounded-2xl border border-zinc-200/80 dark:border-white/[0.08] bg-zinc-50/80 dark:bg-[#16161A] overflow-hidden"
              >
                <div className="flex flex-col sm:flex-row sm:items-center gap-3 p-3">
                  <button
                    type="button"
                    onClick={() => onPreviewImage?.({ src: att.dataUrl!, name: att.name })}
                    aria-label={`Inspect image ${att.name}`}
                    className="group/img relative shrink-0 rounded-xl overflow-hidden border border-zinc-200/80 dark:border-white/[0.1] bg-zinc-950/90 hover:border-zinc-400 dark:hover:border-white/[0.25] transition-colors self-start"
                  >
                    <img
                      src={att.dataUrl}
                      alt={att.name}
                      referrerPolicy="no-referrer"
                      className="w-36 h-24 object-cover"
                    />
                  </button>

                  <div className="flex-1 min-w-0 space-y-1">
                    <div className="flex items-center gap-2 min-w-0">
                      <ImageIcon className="w-3.5 h-3.5 text-zinc-500 dark:text-zinc-400 shrink-0" />
                      <span className="text-xs font-mono font-medium text-zinc-800 dark:text-zinc-100 truncate">
                        {att.name}
                      </span>
                      <span className="text-[10px] font-mono font-semibold uppercase px-1.5 py-0.5 rounded bg-zinc-200/80 dark:bg-white/[0.08] text-zinc-600 dark:text-zinc-300 shrink-0">
                        {extLabel}
                      </span>
                    </div>
                    {att.caption && (
                      <p className="text-xs text-zinc-600 dark:text-zinc-400 leading-snug">
                        {att.caption}
                      </p>
                    )}
                    <div className="text-[11px] font-mono text-zinc-500 dark:text-zinc-400 tabular-nums">
                      {formatAttachmentSize(att.size)}
                      {att.workspacePath && att.workspacePath !== att.name
                        ? ` · ${att.workspacePath}`
                        : ''}
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => onPreviewImage?.({ src: att.dataUrl!, name: att.name })}
                      aria-label={`Inspect ${att.name}`}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium text-zinc-700 dark:text-zinc-200 hover:bg-zinc-200/70 dark:hover:bg-white/[0.07] transition-colors"
                    >
                      <Eye className="w-3.5 h-3.5" />
                      View
                    </button>
                    <button
                      type="button"
                      data-testid="attachment-download-btn"
                      onClick={() => triggerAttachmentDownload(att)}
                      aria-label={`Download ${att.name}`}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-zinc-900 hover:bg-zinc-800 dark:bg-zinc-100 dark:hover:bg-white text-white dark:text-zinc-950 transition-colors"
                    >
                      <Download className="w-3.5 h-3.5" />
                      Download
                    </button>
                  </div>
                </div>
              </div>
            );
          }

          const Icon = isSpreadsheetFile(att.name, att.mimeType)
            ? FileSpreadsheet
            : isCodeFile(att.name, att.language)
            ? FileCode2
            : att.kind === 'text'
            ? FileText
            : Paperclip;

          const previewLines = canPreviewText
            ? (att.textContent || '').split('\n').slice(0, 120)
            : [];
          const previewTruncated =
            canPreviewText && (att.textContent || '').split('\n').length > 120;

          return (
            <div
              key={att.id}
              data-testid="assistant-attachment-card"
              className="rounded-2xl border border-zinc-200/80 dark:border-white/[0.08] bg-zinc-50/80 dark:bg-[#16161A] overflow-hidden"
            >
              <div className="flex flex-wrap items-center justify-between gap-3 px-3.5 py-2.5">
                <div className="flex items-center gap-2.5 min-w-0 flex-1">
                  <div className="w-8 h-8 rounded-xl border border-zinc-200/80 dark:border-white/[0.08] bg-white dark:bg-white/[0.04] flex items-center justify-center shrink-0">
                    <Icon className="w-4 h-4 text-zinc-600 dark:text-zinc-300" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="text-xs font-mono font-medium text-zinc-900 dark:text-zinc-100 truncate">
                        {att.name}
                      </span>
                      <span className="text-[10px] font-mono font-semibold uppercase px-1.5 py-0.5 rounded bg-zinc-200/80 dark:bg-white/[0.08] text-zinc-600 dark:text-zinc-300 shrink-0">
                        {extLabel}
                      </span>
                    </div>
                    {att.caption && (
                      <div className="text-[11.5px] text-zinc-600 dark:text-zinc-400 truncate mt-0.5">
                        {att.caption}
                      </div>
                    )}
                    <div className="text-[11px] font-mono text-zinc-500 dark:text-zinc-400 tabular-nums flex items-center gap-1.5 mt-0.5">
                      {typeof att.lineCount === 'number' && att.lineCount > 0 && (
                        <>
                          <span>
                            {att.lineCount} {att.lineCount === 1 ? 'line' : 'lines'}
                          </span>
                          <span aria-hidden="true">·</span>
                        </>
                      )}
                      <span>{formatAttachmentSize(att.size)}</span>
                      {att.workspacePath && att.workspacePath !== att.name && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="truncate">{att.workspacePath}</span>
                        </>
                      )}
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  {hasWorkspaceTarget && att.workspacePath && (
                    <button
                      type="button"
                      onClick={() => onOpenFilePath?.(att.workspacePath!)}
                      aria-label={`Open ${att.name} in Studio`}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium text-zinc-700 dark:text-zinc-200 hover:bg-zinc-200/70 dark:hover:bg-white/[0.07] transition-colors"
                    >
                      <FolderOpen className="w-3.5 h-3.5" />
                      Studio
                    </button>
                  )}
                  {canPreviewText && (
                    <button
                      type="button"
                      data-testid="attachment-preview-btn"
                      onClick={() => toggleExpanded(att.id)}
                      aria-expanded={isExpanded}
                      aria-label={isExpanded ? `Hide preview of ${att.name}` : `Preview ${att.name}`}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium text-zinc-700 dark:text-zinc-200 hover:bg-zinc-200/70 dark:hover:bg-white/[0.07] transition-colors"
                    >
                      {isExpanded ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                      {isExpanded ? 'Hide' : 'Preview'}
                    </button>
                  )}
                  {canPreviewText && (
                    <button
                      type="button"
                      data-testid="attachment-copy-btn"
                      onClick={() => void handleCopy(att)}
                      aria-label={`Copy contents of ${att.name}`}
                      className="inline-flex items-center gap-1 px-2 py-1.5 rounded-lg text-xs font-medium text-zinc-600 dark:text-zinc-300 hover:bg-zinc-200/70 dark:hover:bg-white/[0.07] transition-colors"
                    >
                      {isCopied ? (
                        <Check className="w-3.5 h-3.5 text-emerald-500" />
                      ) : (
                        <Copy className="w-3.5 h-3.5" />
                      )}
                      <span>{isCopied ? 'Copied' : 'Copy'}</span>
                    </button>
                  )}
                  <button
                    type="button"
                    data-testid="attachment-download-btn"
                    onClick={() => triggerAttachmentDownload(att)}
                    aria-label={`Download ${att.name}`}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-zinc-900 hover:bg-zinc-800 dark:bg-zinc-100 dark:hover:bg-white text-white dark:text-zinc-950 transition-colors"
                  >
                    <Download className="w-3.5 h-3.5" />
                    Download
                  </button>
                </div>
              </div>

              {isExpanded && canPreviewText && (
                <div
                  data-testid="attachment-preview-body"
                  className="border-t border-zinc-200/70 dark:border-white/[0.06] bg-white/80 dark:bg-[#111114]"
                >
                  <pre className="p-3.5 text-[11.5px] leading-relaxed font-mono text-zinc-700 dark:text-zinc-300 overflow-auto max-h-72 whitespace-pre">
                    <code>{previewLines.join('\n')}</code>
                  </pre>
                  {previewTruncated && (
                    <div className="px-3.5 py-1.5 border-t border-zinc-200/60 dark:border-white/[0.05] text-[11px] font-mono text-zinc-500 dark:text-zinc-400">
                      Showing first 120 lines — download to view the full file.
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
};
