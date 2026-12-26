import React, { useMemo, useState } from 'react';
import {
  Check,
  Code2,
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
  Table2,
  Wand2,
} from 'lucide-react';
import type { UploadedAttachment } from '../types/harness';
import {
  buildAttachmentDownloadBlob,
  formatAttachmentSize,
  getAttachmentExtensionLabel,
  triggerAttachmentDownload,
} from '../utils/chatAttachments';
import { parseTabularPreview, type TabularPreviewData } from '../utils/pythonDataHelpers';
import { svgToDataUrl } from '../utils/renderableTypes';

interface AssistantAttachmentListProps {
  attachments: UploadedAttachment[];
  appliedFiles?: Record<string, { content: string; previousContent?: string }>;
  onOpenFilePath?: (path: string) => void;
  onPreviewImage?: (image: { src: string; name: string; attachment?: UploadedAttachment }) => void;
  onEditImage?: (attachment: UploadedAttachment) => void;
}

function isSpreadsheetFile(name: string, mimeType: string): boolean {
  return (
    /\.(?:csv|tsv|xlsx)$/i.test(name) ||
    mimeType === 'text/csv' ||
    mimeType === 'text/tab-separated-values'
  );
}

function isCodeFile(name: string, language?: string): boolean {
  if (language && !['text', 'plaintext', 'markdown', 'csv'].includes(language.toLowerCase())) {
    return true;
  }
  return /\.(?:tsx?|jsx?|mjs|cjs|py|json|jsonl|yaml|yml|toml|html|css|scss|sql|sh|bash|go|rs|java|c|cpp|h|rb|php|xml|svg)$/i.test(
    name
  );
}

async function rasterizeToPngBlob(src: string, fillWhiteBackground: boolean): Promise<Blob | null> {
  if (typeof document === 'undefined' || typeof Image === 'undefined') return null;
  return new Promise<Blob | null>((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      try {
        const naturalW = img.naturalWidth || 800;
        const naturalH = img.naturalHeight || 500;
        const scale = Math.min(2, 2400 / Math.max(naturalW, naturalH, 1));
        const width = Math.max(1, Math.round(naturalW * scale));
        const height = Math.max(1, Math.round(naturalH * scale));
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(null);
          return;
        }
        if (fillWhiteBackground) {
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, width, height);
        }
        ctx.drawImage(img, 0, 0, width, height);
        canvas.toBlob((blob) => resolve(blob), 'image/png');
      } catch {
        resolve(null);
      }
    };
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

async function copyVisualToClipboard(att: UploadedAttachment, visualSrc: string): Promise<boolean> {
  if (typeof navigator === 'undefined' || !navigator.clipboard) return false;
  const isSvg = att.mimeType === 'image/svg+xml';

  try {
    if (typeof ClipboardItem !== 'undefined' && typeof navigator.clipboard.write === 'function') {
      let pngBlob: Blob | null = null;
      if (att.mimeType === 'image/png') {
        const rawBlob = buildAttachmentDownloadBlob(att);
        if (rawBlob) {
          pngBlob = rawBlob.type === 'image/png' ? rawBlob : new Blob([rawBlob], { type: 'image/png' });
        }
      }
      if (!pngBlob) {
        pngBlob = await rasterizeToPngBlob(visualSrc, isSvg);
      }
      if (pngBlob) {
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': pngBlob })]);
        return true;
      }
    }
  } catch {
    // Fall through to SVG markup fallback if image clipboard write is restricted
  }

  if (isSvg && att.textContent && typeof navigator.clipboard.writeText === 'function') {
    try {
      await navigator.clipboard.writeText(att.textContent);
      return true;
    } catch {
      return false;
    }
  }
  return false;
}

export const AssistantAttachmentList: React.FC<AssistantAttachmentListProps> = ({
  attachments,
  appliedFiles,
  onOpenFilePath,
  onPreviewImage,
  onEditImage,
}) => {
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});
  const [viewModeById, setViewModeById] = useState<Record<string, 'table' | 'raw'>>({});
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const tabularById = useMemo(() => {
    const map: Record<string, TabularPreviewData | null> = {};
    for (const att of attachments || []) {
      if (att.kind === 'text' && att.textContent !== undefined) {
        map[att.id] = parseTabularPreview(att.name, att.mimeType, att.textContent);
      } else {
        map[att.id] = null;
      }
    }
    return map;
  }, [attachments]);

  if (!attachments || attachments.length === 0) return null;

  const markCopied = (id: string) => {
    setCopiedId(id);
    window.setTimeout(() => {
      setCopiedId((curr) => (curr === id ? null : curr));
    }, 1600);
  };

  const toggleExpanded = (id: string, defaultOpen: boolean) => {
    setExpandedIds((prev) => {
      const current = prev[id] !== undefined ? prev[id] : defaultOpen;
      return { ...prev, [id]: !current };
    });
  };

  const handleCopyText = async (att: UploadedAttachment) => {
    if (att.textContent === undefined) return;
    try {
      await navigator.clipboard.writeText(att.textContent);
      markCopied(att.id);
    } catch {
      // Clipboard may be unavailable in restricted contexts
    }
  };

  const handleCopyImage = async (att: UploadedAttachment, visualSrc: string) => {
    const ok = await copyVisualToClipboard(att, visualSrc);
    if (ok) {
      markCopied(att.id);
    }
  };

  return (
    <div data-testid="assistant-attachments" className="space-y-2">
      <div className="flex items-center gap-1.5 text-[11px] font-medium text-zinc-500 dark:text-zinc-400 px-0.5">
        <Paperclip className="w-3 h-3 shrink-0" />
        <span>
          {attachments.length === 1 ? 'Attachment' : `Attachments · ${attachments.length}`}
        </span>
      </div>

      <div className="space-y-2">
        {attachments.map((att) => {
          const extLabel = getAttachmentExtensionLabel(att.name, att.mimeType);
          const isSvgChart =
            att.mimeType === 'image/svg+xml' && Boolean(att.textContent && att.textContent.trim());
          const visualSrc =
            att.kind === 'image' && att.dataUrl
              ? att.dataUrl
              : isSvgChart && att.textContent
              ? svgToDataUrl(att.textContent)
              : null;
          const canPreviewText = att.kind === 'text' && att.textContent !== undefined;
          const tabularPreview = tabularById[att.id] ?? null;
          const defaultExpanded = Boolean(tabularPreview);
          const isExpanded =
            expandedIds[att.id] !== undefined ? expandedIds[att.id] : defaultExpanded;
          const activeViewMode = viewModeById[att.id] ?? 'table';
          const hasWorkspaceTarget = Boolean(
            att.workspacePath && onOpenFilePath && appliedFiles && appliedFiles[att.workspacePath]
          );
          const isCopied = copiedId === att.id;

          if (visualSrc) {
            return (
              <div
                key={att.id}
                data-testid="assistant-attachment-card"
                data-attachment-visual="true"
                className="rounded-2xl border border-zinc-200/80 dark:border-white/[0.08] bg-zinc-50/80 dark:bg-[#16161A] overflow-hidden"
              >
                <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 px-3.5 py-2 border-b border-zinc-200/70 dark:border-white/[0.06]">
                  <div className="flex items-center gap-1.5 min-w-[140px] flex-1 overflow-hidden text-xs">
                    <ImageIcon className="w-3.5 h-3.5 text-zinc-500 dark:text-zinc-400 shrink-0" />
                    <span className="font-mono font-medium text-zinc-800 dark:text-zinc-100 truncate">
                      {att.name}
                    </span>
                    <span className="text-[11px] font-mono text-zinc-400 dark:text-zinc-500 shrink-0 hidden xl:inline tabular-nums">
                      · {extLabel} · {formatAttachmentSize(att.size)}
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-1 shrink-0">
                    {onEditImage && att.kind === 'image' && att.mimeType !== 'image/svg+xml' && (
                      <button
                        type="button"
                        data-testid="attachment-edit-image-btn"
                        onClick={() => onEditImage(att)}
                        aria-label={`Edit image ${att.name}`}
                        className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-xs font-medium text-zinc-700 dark:text-zinc-200 hover:bg-zinc-200/70 dark:hover:bg-white/[0.07] whitespace-nowrap shrink-0 cursor-pointer transition-colors"
                      >
                        <Wand2 className="w-3.5 h-3.5 shrink-0" />
                        <span>Edit</span>
                      </button>
                    )}
                    <button
                      type="button"
                      data-testid="attachment-copy-image-btn"
                      onClick={() => void handleCopyImage(att, visualSrc)}
                      aria-label={`Copy image ${att.name}`}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-xs font-medium text-zinc-700 dark:text-zinc-200 hover:bg-zinc-200/70 dark:hover:bg-white/[0.07] whitespace-nowrap shrink-0 cursor-pointer transition-colors"
                    >
                      {isCopied ? (
                        <Check className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
                      ) : (
                        <Copy className="w-3.5 h-3.5 shrink-0" />
                      )}
                      <span>{isCopied ? 'Copied' : 'Copy'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => onPreviewImage?.({ src: visualSrc, name: att.name, attachment: att })}
                      aria-label={`Inspect ${att.name}`}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-xs font-medium text-zinc-700 dark:text-zinc-200 hover:bg-zinc-200/70 dark:hover:bg-white/[0.07] whitespace-nowrap shrink-0 cursor-pointer transition-colors"
                    >
                      <Eye className="w-3.5 h-3.5 shrink-0" />
                      <span>Zoom</span>
                    </button>
                    <button
                      type="button"
                      data-testid="attachment-download-btn"
                      onClick={() => triggerAttachmentDownload(att)}
                      aria-label={`Download ${att.name}`}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium bg-zinc-900 hover:bg-zinc-800 dark:bg-zinc-100 dark:hover:bg-white text-white dark:text-zinc-950 whitespace-nowrap shrink-0 cursor-pointer transition-colors"
                    >
                      <Download className="w-3.5 h-3.5 shrink-0" />
                      <span>Download</span>
                    </button>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => onPreviewImage?.({ src: visualSrc, name: att.name, attachment: att })}
                  aria-label={`Inspect image ${att.name}`}
                  className="group/img w-full flex items-center justify-center p-3 bg-white dark:bg-[#0E0E12] hover:opacity-95 cursor-zoom-in transition-opacity"
                >
                  <img
                    src={visualSrc}
                    alt={att.caption || att.name}
                    referrerPolicy="no-referrer"
                    className="max-w-full max-h-[420px] w-auto h-auto object-contain rounded-lg"
                  />
                </button>

                {att.caption && (
                  <div className="px-3.5 py-2 border-t border-zinc-200/70 dark:border-white/[0.06] text-xs text-zinc-600 dark:text-zinc-400 leading-snug">
                    {att.caption}
                  </div>
                )}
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

          const metaParts: string[] = [extLabel];
          if (tabularPreview) {
            metaParts.push(
              `${tabularPreview.totalRows.toLocaleString()} ${tabularPreview.totalRows === 1 ? 'row' : 'rows'}`
            );
            metaParts.push(
              `${tabularPreview.totalColumns} ${tabularPreview.totalColumns === 1 ? 'col' : 'cols'}`
            );
          } else if (typeof att.lineCount === 'number' && att.lineCount > 0) {
            metaParts.push(`${att.lineCount} ${att.lineCount === 1 ? 'line' : 'lines'}`);
          }
          metaParts.push(formatAttachmentSize(att.size));
          if (att.workspacePath && att.workspacePath !== att.name) {
            metaParts.push(att.workspacePath);
          }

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
                    <div className="text-xs font-mono font-medium text-zinc-900 dark:text-zinc-100 truncate">
                      {att.name}
                    </div>
                    {att.caption && (
                      <div className="text-[11.5px] text-zinc-600 dark:text-zinc-400 truncate mt-0.5">
                        {att.caption}
                      </div>
                    )}
                    <div className="text-[11px] font-mono text-zinc-500 dark:text-zinc-400 tabular-nums truncate mt-0.5">
                      {metaParts.join(' · ')}
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-1 shrink-0">
                  {hasWorkspaceTarget && att.workspacePath && (
                    <button
                      type="button"
                      onClick={() => onOpenFilePath?.(att.workspacePath!)}
                      aria-label={`Open ${att.name} in Studio`}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium text-zinc-700 dark:text-zinc-200 hover:bg-zinc-200/70 dark:hover:bg-white/[0.07] whitespace-nowrap shrink-0 cursor-pointer transition-colors"
                    >
                      <FolderOpen className="w-3.5 h-3.5 shrink-0" />
                      <span>Studio</span>
                    </button>
                  )}
                  {tabularPreview && isExpanded && (
                    <button
                      type="button"
                      data-testid="attachment-table-raw-toggle"
                      onClick={() =>
                        setViewModeById((prev) => ({
                          ...prev,
                          [att.id]: activeViewMode === 'table' ? 'raw' : 'table',
                        }))
                      }
                      aria-label={
                        activeViewMode === 'table'
                          ? `Show raw text for ${att.name}`
                          : `Show table view for ${att.name}`
                      }
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium text-zinc-700 dark:text-zinc-200 hover:bg-zinc-200/70 dark:hover:bg-white/[0.07] whitespace-nowrap shrink-0 cursor-pointer transition-colors"
                    >
                      {activeViewMode === 'table' ? (
                        <>
                          <Code2 className="w-3.5 h-3.5 shrink-0" />
                          <span>Raw</span>
                        </>
                      ) : (
                        <>
                          <Table2 className="w-3.5 h-3.5 shrink-0" />
                          <span>Table</span>
                        </>
                      )}
                    </button>
                  )}
                  {canPreviewText && (
                    <button
                      type="button"
                      data-testid="attachment-preview-btn"
                      onClick={() => toggleExpanded(att.id, defaultExpanded)}
                      aria-expanded={isExpanded}
                      aria-label={isExpanded ? `Hide preview of ${att.name}` : `Preview ${att.name}`}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium text-zinc-700 dark:text-zinc-200 hover:bg-zinc-200/70 dark:hover:bg-white/[0.07] whitespace-nowrap shrink-0 cursor-pointer transition-colors"
                    >
                      {isExpanded ? (
                        <EyeOff className="w-3.5 h-3.5 shrink-0" />
                      ) : (
                        <Eye className="w-3.5 h-3.5 shrink-0" />
                      )}
                      <span>{isExpanded ? 'Hide' : 'Preview'}</span>
                    </button>
                  )}
                  {canPreviewText && (
                    <button
                      type="button"
                      data-testid="attachment-copy-btn"
                      onClick={() => void handleCopyText(att)}
                      aria-label={`Copy contents of ${att.name}`}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium text-zinc-600 dark:text-zinc-300 hover:bg-zinc-200/70 dark:hover:bg-white/[0.07] whitespace-nowrap shrink-0 cursor-pointer transition-colors"
                    >
                      {isCopied ? (
                        <Check className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
                      ) : (
                        <Copy className="w-3.5 h-3.5 shrink-0" />
                      )}
                      <span>{isCopied ? 'Copied' : 'Copy'}</span>
                    </button>
                  )}
                  <button
                    type="button"
                    data-testid="attachment-download-btn"
                    onClick={() => triggerAttachmentDownload(att)}
                    aria-label={`Download ${att.name}`}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-zinc-900 hover:bg-zinc-800 dark:bg-zinc-100 dark:hover:bg-white text-white dark:text-zinc-950 whitespace-nowrap shrink-0 cursor-pointer transition-colors"
                  >
                    <Download className="w-3.5 h-3.5 shrink-0" />
                    <span>Download</span>
                  </button>
                </div>
              </div>

              {isExpanded && canPreviewText && (
                <div
                  data-testid="attachment-preview-body"
                  className="border-t border-zinc-200/70 dark:border-white/[0.06] bg-white dark:bg-[#111114]"
                >
                  {tabularPreview && activeViewMode === 'table' ? (
                    <div data-testid="attachment-table-preview">
                      <div className="overflow-auto max-h-64">
                        <table className="w-full border-collapse text-[12px] leading-snug">
                          <thead className="sticky top-0 z-10 bg-zinc-50 dark:bg-[#18181D] border-b border-zinc-200/80 dark:border-white/[0.08]">
                            <tr>
                              {tabularPreview.headers.map((header, colIdx) => (
                                <th
                                  key={`${header}-${colIdx}`}
                                  className={`px-3 py-2 font-medium text-zinc-600 dark:text-zinc-300 whitespace-nowrap ${
                                    tabularPreview.numericColumns[colIdx]
                                      ? 'text-right'
                                      : 'text-left'
                                  }`}
                                >
                                  {header}
                                </th>
                              ))}
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-zinc-200/60 dark:divide-white/[0.05]">
                            {tabularPreview.rows.map((row, rowIdx) => (
                              <tr
                                key={rowIdx}
                                className="hover:bg-zinc-50/80 dark:hover:bg-white/[0.025] transition-colors"
                              >
                                {row.map((cell, colIdx) => (
                                  <td
                                    key={colIdx}
                                    className={`px-3 py-1.5 max-w-[260px] truncate ${
                                      tabularPreview.numericColumns[colIdx]
                                        ? 'text-right font-mono tabular-nums text-zinc-800 dark:text-zinc-200'
                                        : 'text-left text-zinc-700 dark:text-zinc-300'
                                    }`}
                                    title={cell.length > 36 ? cell : undefined}
                                  >
                                    {cell}
                                  </td>
                                ))}
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                      {(tabularPreview.truncatedRows || tabularPreview.truncatedColumns) && (
                        <div className="px-3.5 py-1.5 border-t border-zinc-200/60 dark:border-white/[0.05] text-[11px] font-mono text-zinc-500 dark:text-zinc-400 tabular-nums">
                          Showing {tabularPreview.rows.length} of{' '}
                          {tabularPreview.totalRows.toLocaleString()} rows
                          {tabularPreview.truncatedColumns
                            ? ` · ${tabularPreview.headers.length} of ${tabularPreview.totalColumns} columns`
                            : ''}{' '}
                          — download for full dataset.
                        </div>
                      )}
                    </div>
                  ) : (
                    <>
                      <pre className="p-3.5 text-[11.5px] leading-relaxed font-mono text-zinc-700 dark:text-zinc-300 overflow-auto max-h-72 whitespace-pre">
                        <code>{previewLines.join('\n')}</code>
                      </pre>
                      {previewTruncated && (
                        <div className="px-3.5 py-1.5 border-t border-zinc-200/60 dark:border-white/[0.05] text-[11px] font-mono text-zinc-500 dark:text-zinc-400">
                          Showing first 120 lines — download to view the full file.
                        </div>
                      )}
                    </>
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
