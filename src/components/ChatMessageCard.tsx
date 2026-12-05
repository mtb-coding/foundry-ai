import React, { useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Code2,
  FileCode2,
  FileText,
  Layers,
  AlertCircle,
  Check,
  ArrowUpRight,
  Brain,
} from 'lucide-react';
import type { ChatMessage, ParsedArtifact, ParsedFileOp } from '../types/harness';
import { parseAssistantResponse } from '../utils/harnessParser';
import { formatBytes } from '../utils/workspaceTree';
import { MarkdownRenderer } from './MarkdownRenderer';

interface ChatMessageCardProps {
  message: ChatMessage;
  isStreaming?: boolean;
  activeArtifactId: string | null;
  appliedFiles: Record<string, { content: string }>;
  onOpenArtifact: (artifact: ParsedArtifact) => void;
  onOpenFile: (fileOp: ParsedFileOp) => void;
  onApplyFile: (fileOp: ParsedFileOp) => void;
}

export const ChatMessageCard: React.FC<ChatMessageCardProps> = ({
  message,
  isStreaming = false,
  activeArtifactId,
  appliedFiles,
  onOpenArtifact,
  onOpenFile,
  onApplyFile,
}) => {
  const [thinkExpanded, setThinkExpanded] = useState(false);

  if (message.role === 'user') {
    return (
      <div className="flex justify-end">
        <div className="max-w-[85%] space-y-2">
          {message.attachments && message.attachments.length > 0 && (
            <div className="flex flex-wrap justify-end gap-2">
              {message.attachments.map((att) =>
                att.kind === 'image' && att.dataUrl ? (
                  <div
                    key={att.id}
                    className="rounded-lg overflow-hidden border border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-slate-900"
                  >
                    <img
                      src={att.dataUrl}
                      alt={att.name}
                      referrerPolicy="no-referrer"
                      className="w-28 h-20 object-cover"
                    />
                    <div className="px-2 py-1 text-[11px] font-mono text-slate-600 dark:text-slate-400 truncate max-w-[112px]">
                      {att.name}
                    </div>
                  </div>
                ) : (
                  <div
                    key={att.id}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-[#161922] text-xs text-slate-700 dark:text-slate-300"
                  >
                    <FileText className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                    <span className="font-mono truncate max-w-[180px]">{att.name}</span>
                    <span className="text-slate-400 tabular-nums">{formatBytes(att.size)}</span>
                  </div>
                )
              )}
            </div>
          )}
          <div className="rounded-2xl rounded-tr-sm px-4 py-2.5 bg-blue-600 text-white text-[14.5px] leading-relaxed shadow-sm whitespace-pre-wrap">
            {message.content}
          </div>
        </div>
      </div>
    );
  }

  const parsed = parseAssistantResponse(message.content);
  const showThinking = Boolean(parsed.thinking);

  return (
    <div className="space-y-3 group">
      <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
        <span className="font-medium text-slate-800 dark:text-slate-200">
          {message.model || 'Ollama Model'}
        </span>
        {isStreaming && (
          <>
            <span aria-hidden="true">·</span>
            <span className="text-blue-500 font-medium">Generating</span>
          </>
        )}
        {!isStreaming && message.stats && !message.stats.tokPerSec && (
          <>
            <span aria-hidden="true">·</span>
            <span className="text-amber-600 dark:text-amber-400">Simulated Demo</span>
          </>
        )}
        {!isStreaming && message.stats?.tokPerSec && (
          <>
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums">{message.stats.tokPerSec} tok/s</span>
          </>
        )}
        {!isStreaming && message.stats?.tokPerSec && message.stats?.evalCount && (
          <>
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums">{message.stats.evalCount} tokens</span>
          </>
        )}
        {!isStreaming && message.stats?.ttftMs !== undefined && (
          <>
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums">{message.stats.ttftMs}ms TTFT</span>
          </>
        )}
      </div>

      {showThinking && (
        <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#11141B]">
          <button
            type="button"
            onClick={() => setThinkExpanded((v) => !v)}
            aria-expanded={thinkExpanded || parsed.isThinking}
            className="w-full flex items-center justify-between px-3 py-2 text-xs text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200 transition-colors"
          >
            <span className="inline-flex items-center gap-2 font-medium">
              <Brain className="w-3.5 h-3.5 text-slate-500" />
              {parsed.isThinking ? 'Thinking...' : 'Reasoning Trace'}
            </span>
            {thinkExpanded || parsed.isThinking ? (
              <ChevronDown className="w-3.5 h-3.5" />
            ) : (
              <ChevronRight className="w-3.5 h-3.5" />
            )}
          </button>
          {(thinkExpanded || parsed.isThinking) && (
            <div className="px-3 pb-3 pt-1 border-t border-slate-200/70 dark:border-slate-800/70 text-xs font-mono leading-relaxed text-slate-600 dark:text-slate-400 whitespace-pre-wrap max-h-52 overflow-y-auto">
              {parsed.thinking}
            </div>
          )}
        </div>
      )}

      {message.error && (
        <div className="flex items-start gap-2.5 p-3 rounded-lg border border-red-500/30 bg-red-500/10 text-xs text-red-600 dark:text-red-300">
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
          <div className="space-y-1">
            <div className="font-medium">Generation failed</div>
            <div className="font-mono">{message.error}</div>
          </div>
        </div>
      )}

      <div className="space-y-3">
        {parsed.segments.map((seg, i) => {
          if (seg.kind === 'text') {
            return <MarkdownRenderer key={i} text={seg.text} />;
          }

          if (seg.kind === 'artifact') {
            const art = seg.artifact;
            const isActive = activeArtifactId === art.id;
            const lineCount = art.content.split('\n').length;
            return (
              <button
                key={`${art.id}-${i}`}
                type="button"
                onClick={() => onOpenArtifact(art)}
                className={`w-full text-left flex items-center justify-between gap-3 p-3.5 rounded-xl border transition-colors ${
                  isActive
                    ? 'border-blue-500/60 bg-blue-500/8 dark:bg-blue-500/10'
                    : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-[#13161E] hover:border-slate-300 dark:hover:border-slate-700'
                }`}
              >
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-9 h-9 rounded-lg bg-slate-100 dark:bg-[#1B202C] border border-slate-200 dark:border-slate-700/80 flex items-center justify-center shrink-0">
                    <Layers className="w-4 h-4 text-blue-500" />
                  </div>
                  <div className="min-w-0">
                    <div className="text-sm font-semibold text-slate-900 dark:text-white truncate">
                      {art.title}
                    </div>
                    <div className="text-xs text-slate-500 dark:text-slate-400 flex items-center gap-1.5 font-mono tabular-nums">
                      <span>{art.type === 'react' ? 'React Component' : art.type.toUpperCase()}</span>
                      <span aria-hidden="true">·</span>
                      <span>{art.isStreaming ? 'Streaming...' : `${lineCount} lines`}</span>
                    </div>
                  </div>
                </div>
                <span className="inline-flex items-center gap-1 text-xs font-medium text-blue-600 dark:text-blue-400 whitespace-nowrap shrink-0">
                  {isActive ? 'Viewing' : 'Open Studio'}
                  <ArrowUpRight className="w-3.5 h-3.5" />
                </span>
              </button>
            );
          }

          if (seg.kind === 'file') {
            const fileOp = seg.file;
            const existing = appliedFiles[fileOp.path];
            const isApplied = existing && existing.content === fileOp.content;
            const lineCount = fileOp.content.split('\n').length;

            return (
              <div
                key={`${fileOp.path}-${i}`}
                className="flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#11141B]"
              >
                <button
                  type="button"
                  onClick={() => onOpenFile(fileOp)}
                  className="flex items-center gap-2.5 min-w-0 text-left hover:opacity-80 transition-opacity"
                >
                  <FileCode2 className="w-4 h-4 text-slate-500 dark:text-slate-400 shrink-0" />
                  <div className="min-w-0">
                    <div className="text-xs font-mono font-medium text-slate-800 dark:text-slate-200 truncate">
                      {fileOp.path}
                    </div>
                    <div className="text-[11px] text-slate-500 font-mono tabular-nums">
                      {fileOp.isStreaming ? 'Writing...' : `${lineCount} lines · ${fileOp.language}`}
                    </div>
                  </div>
                </button>

                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => onOpenFile(fileOp)}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800 transition-colors"
                  >
                    <Code2 className="w-3.5 h-3.5" />
                    Inspect
                  </button>
                  {!fileOp.isStreaming && (
                    <button
                      type="button"
                      onClick={() => onApplyFile(fileOp)}
                      className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-medium transition-colors ${
                        isApplied
                          ? 'text-emerald-600 dark:text-emerald-400 bg-emerald-500/10'
                          : 'bg-blue-600 hover:bg-blue-500 text-white'
                      }`}
                    >
                      {isApplied && <Check className="w-3 h-3" />}
                      {isApplied ? 'Synced' : 'Apply'}
                    </button>
                  )}
                </div>
              </div>
            );
          }

          return null;
        })}

        {isStreaming && parsed.segments.length === 0 && !parsed.thinking && (
          <div className="text-xs text-slate-500 dark:text-slate-400 font-mono">
            Awaiting first tokens...
          </div>
        )}
      </div>
    </div>
  );
};
