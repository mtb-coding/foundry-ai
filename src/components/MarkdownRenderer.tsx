import React, { useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Check,
  ChevronDown,
  ChevronUp,
  Code2,
  Copy,
  Download,
  Eye,
  ListOrdered,
  Loader2,
  PanelRightOpen,
  Play,
  WrapText,
  X,
} from 'lucide-react';
import { getRenderableKindFromLanguage, looksLikeCompleteSvg } from '../utils/renderableTypes';
import {
  CODE_BLOCK_PREVIEW_LINES,
  getCodeBlockFilename,
  shouldAutoCollapseCodeBlock,
} from '../utils/codeBlockUtils';
import { InlineRenderablePreview } from './InlineRenderablePreview';
import { AssistantAttachmentList } from './AssistantAttachmentList';
import {
  tableToCsv,
  tryParseMarkdownTable,
  type TableAlignment,
} from '../utils/markdownTables';
import {
  detectNumericTableColumns,
  nextTableSortState,
  sortMarkdownTableRows,
  stripInlineMarkdownForSort,
  type TableSortState,
} from '../utils/markdownTableHelpers';
import { runPythonCode, type PythonRunResponse } from '../utils/workspaceApi';
import {
  createModelBinaryAttachment,
  createModelTextAttachment,
  sanitizeAttachmentFilename,
} from '../utils/chatAttachments';
import type { UploadedAttachment } from '../types/harness';
import {
  parseMarkdownMath,
  renderMarkdownMathToHtml,
  splitDisplayMathBlocks,
} from '../utils/markdownMath';
import {
  extractHostname,
  parseMarkdownImagesAndLinks,
  parseStandaloneMarkdownImages,
  type ParsedMarkdownImage,
} from '../utils/markdownImages';
import {
  isMarkdownHorizontalRule,
  parseMarkdownBlockquote,
  parseMarkdownHeading,
  parseMarkdownListBlock,
  tokenizeInlineMarkdown,
  type MarkdownListNode,
} from '../utils/markdownBlocks';
import {
  highlightCodeLines,
  SYNTAX_TOKEN_CLASS,
  type SyntaxToken,
} from '../utils/syntaxHighlight';
import {
  extractIndexedSources,
  extractLinksAndCitationsPreservingCode,
  resolveBareNumericCitations,
  type InlineCitationToken,
  type RichMarkdownSegment,
} from '../utils/inlineCitations';
import type { MessageSource } from '../types/harness';
import { ProxiedWebImage } from './ProxiedWebImage';
import { SiteFavicon } from './SiteFavicon';

interface MarkdownRendererProps {
  text: string;
  theme?: 'dark' | 'light';
  sources?: readonly MessageSource[];
  compact?: boolean;
  isStreaming?: boolean;
  onRunPythonCode?: (code: string) => Promise<PythonRunResponse>;
  onPreviewImage?: (image: { src: string; name: string }) => void;
  onOpenCodeInStudio?: (snippet: { language: string; code: string; filename: string }) => void;
}

function MarkdownMath({
  tex,
  display,
  raw,
}: {
  tex: string;
  display: boolean;
  raw: string;
}) {
  const html = renderMarkdownMathToHtml(tex, display);
  if (!html) {
    return <span>{raw}</span>;
  }
  if (display) {
    return (
      <div
        className="my-3 overflow-x-auto"
        dangerouslySetInnerHTML={{ __html: html }}
      />
    );
  }
  return <span dangerouslySetInnerHTML={{ __html: html }} />;
}

function renderMathSegments(text: string, keyPrefix: string): React.ReactNode[] {
  return parseMarkdownMath(text).map((segment, i) => {
    const key = `${keyPrefix}-${i}`;
    if (segment.kind === 'text') return <React.Fragment key={key}>{segment.text}</React.Fragment>;
    return (
      <MarkdownMath
        key={key}
        tex={segment.tex}
        display={segment.kind === 'display'}
        raw={segment.raw}
      />
    );
  });
}

function CitationPill({ cit }: { cit: InlineCitationToken }) {
  const fullTitle =
    cit.title &&
    cit.title.toLowerCase() !== cit.domain.toLowerCase() &&
    cit.title !== cit.url
      ? `${cit.title} — ${cit.url}`
      : cit.url || cit.domain;

  if (cit.variant === 'inline') {
    return (
      <a
        href={cit.url}
        target="_blank"
        rel="noopener noreferrer"
        data-testid="inline-citation-pill"
        data-citation-pill="true"
        title={fullTitle}
        aria-label={`Citation: ${cit.title || cit.domain}`}
        className="group/cit inline text-zinc-900 dark:text-zinc-100 hover:text-cyan-700 dark:hover:text-cyan-300 no-underline transition-colors"
      >
        <SiteFavicon domain={cit.domain} title={cit.displayLabel} className="mr-1" />
        <span className="underline underline-offset-3 decoration-zinc-400/70 dark:decoration-zinc-500/80 group-hover/cit:decoration-cyan-500/80">
          {cit.displayLabel}
        </span>
      </a>
    );
  }

  return (
    <a
      href={cit.url}
      target="_blank"
      rel="noopener noreferrer"
      data-testid="inline-citation-pill"
      data-citation-pill="true"
      title={fullTitle}
      aria-label={`Citation: ${cit.title || cit.domain}`}
      className={`inline-flex items-center gap-1 align-[-2px] px-1.5 py-[1px] rounded-md border border-zinc-200/90 dark:border-white/[0.1] bg-zinc-100/90 dark:bg-white/[0.06] hover:bg-cyan-500/10 hover:border-cyan-500/35 text-[12px] leading-[1.35] font-medium text-zinc-700 dark:text-zinc-200 hover:text-cyan-700 dark:hover:text-cyan-300 no-underline transition-colors max-w-[260px] [&+a[data-citation-pill]]:ml-1 ${
        cit.gapLeft ? 'ml-1' : ''
      }`}
    >
      <SiteFavicon domain={cit.domain} title={cit.displayLabel} />
      <span className="truncate">{cit.displayLabel}</span>
    </a>
  );
}

interface InlineRenderContext {
  sources?: readonly MessageSource[];
  allowBareCitations?: boolean;
  showLinkFavicons?: boolean;
}

function renderMathAndBareCitations(
  text: string,
  keyPrefix: string,
  ctx?: InlineRenderContext
): React.ReactNode[] {
  return parseMarkdownMath(text).map((segment, i) => {
    const key = `${keyPrefix}-${i}`;
    if (segment.kind !== 'text') {
      return (
        <MarkdownMath
          key={key}
          tex={segment.tex}
          display={segment.kind === 'display'}
          raw={segment.raw}
        />
      );
    }
    if (!ctx?.allowBareCitations || !ctx.sources || ctx.sources.length === 0) {
      return <React.Fragment key={key}>{segment.text}</React.Fragment>;
    }
    const bareParts = resolveBareNumericCitations(segment.text, ctx.sources);
    return (
      <React.Fragment key={key}>
        {bareParts.map((part, pIdx) =>
          part.kind === 'citation' ? (
            <CitationPill key={`${key}-c${pIdx}`} cit={part} />
          ) : (
            <React.Fragment key={`${key}-t${pIdx}`}>{part.text}</React.Fragment>
          )
        )}
      </React.Fragment>
    );
  });
}

function renderInline(
  text: string,
  depth = 0,
  keyPrefix = 'in',
  ctx?: InlineRenderContext
): React.ReactNode[] {
  // Extract code spans, links, images, and citation pills BEFORE running emphasis (`_` / `*`)
  // so URLs containing `_` or `*` never collide with italic/bold rules.
  const preSegments = extractLinksAndCitationsPreservingCode(text, ctx?.sources);
  const protectedSegs = new Map<string, RichMarkdownSegment>();
  let maskedText = '';
  let segCounter = 0;

  for (const seg of preSegments) {
    if (seg.kind === 'text') {
      maskedText += seg.text;
    } else {
      const marker = `\uE000SEG${segCounter}\uE001`;
      segCounter += 1;
      protectedSegs.set(marker, seg);
      maskedText += marker;
    }
  }

  const restoreSegment = (seg: RichMarkdownSegment, key: string): React.ReactNode => {
    if (seg.kind === 'code') {
      return (
        <code
          key={key}
          className="px-1.5 py-0.5 mx-0.5 rounded-md bg-zinc-100 dark:bg-white/[0.08] text-zinc-900 dark:text-zinc-100 font-mono text-[13px]"
        >
          {seg.text}
        </code>
      );
    }
    if (seg.kind === 'image') {
      return <ProxiedWebImage key={key} image={seg.image} compact />;
    }
    if (seg.kind === 'citation') {
      return <CitationPill key={key} cit={seg} />;
    }
    if (seg.kind === 'link') {
      const labelContent =
        depth < 3
          ? renderInline(seg.label, depth + 1, `${key}-l`, {
              ...ctx,
              allowBareCitations: false,
              showLinkFavicons: false,
            })
          : seg.label;
      if (ctx?.showLinkFavicons) {
        const domain = extractHostname(seg.url);
        return (
          <a
            key={key}
            href={seg.url}
            target="_blank"
            rel="noopener noreferrer"
            className="group/srclink inline text-zinc-800 dark:text-zinc-100 hover:text-blue-600 dark:hover:text-blue-400 no-underline break-words transition-colors"
          >
            {domain && (
              <SiteFavicon
                domain={domain}
                title={typeof seg.label === 'string' ? seg.label : undefined}
                className="mr-1.5"
              />
            )}
            <span className="underline underline-offset-3 decoration-zinc-400/70 dark:decoration-zinc-500/80 group-hover/srclink:decoration-blue-400">
              {labelContent}
            </span>
          </a>
        );
      }
      return (
        <a
          key={key}
          href={seg.url}
          target="_blank"
          rel="noopener noreferrer"
          className="text-blue-600 dark:text-blue-400 underline underline-offset-3 decoration-blue-500/40 hover:decoration-blue-400 break-words"
        >
          {labelContent}
        </a>
      );
    }
    return <React.Fragment key={key}>{seg.text}</React.Fragment>;
  };

  const renderTextWithPlaceholders = (fragment: string, prefix: string): React.ReactNode[] => {
    if (!fragment) return [];
    const markerRegex = /\uE000SEG\d+\uE001/g;
    const out: React.ReactNode[] = [];
    let last = 0;
    let m: RegExpExecArray | null;
    let idx = 0;
    while ((m = markerRegex.exec(fragment)) !== null) {
      if (m.index > last) {
        out.push(
          ...renderMathAndBareCitations(fragment.slice(last, m.index), `${prefix}-m${idx++}`, ctx)
        );
      }
      const seg = protectedSegs.get(m[0]);
      if (seg) {
        out.push(restoreSegment(seg, `${prefix}-s${idx++}`));
      }
      last = m.index + m[0].length;
    }
    if (last < fragment.length) {
      out.push(
        ...renderMathAndBareCitations(fragment.slice(last), `${prefix}-m${idx++}`, ctx)
      );
    }
    return out;
  };

  const renderMaskedTokens = (
    maskedSource: string,
    nestDepth: number,
    prefix: string
  ): React.ReactNode[] => {
    const tokens = tokenizeInlineMarkdown(maskedSource);
    const renderNested = (inner: string, childPrefix: string): React.ReactNode[] =>
      nestDepth < 3
        ? renderMaskedTokens(inner, nestDepth + 1, childPrefix)
        : renderTextWithPlaceholders(inner, childPrefix);

    return tokens.map((tok, i) => {
      const k = `${prefix}-${i}`;
      if (tok.kind === 'code') {
        return (
          <code
            key={k}
            className="px-1.5 py-0.5 mx-0.5 rounded-md bg-zinc-100 dark:bg-white/[0.08] text-zinc-900 dark:text-zinc-100 font-mono text-[13px]"
          >
            {tok.text}
          </code>
        );
      }
      if (tok.kind === 'bold_italic') {
        return (
          <strong key={k} className="font-semibold italic text-zinc-900 dark:text-zinc-50">
            {renderNested(tok.text, `${k}-bi`)}
          </strong>
        );
      }
      if (tok.kind === 'bold') {
        return (
          <strong key={k} className="font-semibold text-zinc-900 dark:text-zinc-50">
            {renderNested(tok.text, `${k}-b`)}
          </strong>
        );
      }
      if (tok.kind === 'italic') {
        return (
          <em key={k} className="italic">
            {renderNested(tok.text, `${k}-i`)}
          </em>
        );
      }
      if (tok.kind === 'strike') {
        return (
          <del key={k} className="line-through text-zinc-400 dark:text-zinc-500">
            {renderNested(tok.text, `${k}-s`)}
          </del>
        );
      }
      return <React.Fragment key={k}>{renderTextWithPlaceholders(tok.text, `${k}-t`)}</React.Fragment>;
    });
  };

  return renderMaskedTokens(maskedText, depth, keyPrefix);
}

function renderMarkdownListTree(
  node: MarkdownListNode,
  keyPrefix: string,
  depth = 0,
  ctx?: InlineRenderContext
): React.ReactNode {
  const allTasks = node.items.length > 0 && node.items.every((item) => item.checked !== undefined);
  const ListTag = node.kind === 'ol' ? 'ol' : 'ul';
  const listClass =
    node.kind === 'ol'
      ? `list-decimal pl-5 space-y-1 ${depth > 0 ? 'mt-1' : ''}`
      : allTasks
      ? `list-none ${depth > 0 ? 'pl-5 mt-1' : 'pl-1'} space-y-1.5`
      : `list-disc pl-5 space-y-1 ${depth > 0 ? 'mt-1' : ''}`;

  return (
    <ListTag
      key={keyPrefix}
      start={node.kind === 'ol' && node.start && node.start !== 1 ? node.start : undefined}
      className={listClass}
    >
      {node.items.map((item, idx) => (
        <li
          key={idx}
          className={
            item.checked !== undefined ? (allTasks ? 'list-none' : 'list-none -ml-4') : undefined
          }
        >
          {item.checked !== undefined ? (
            <div className="flex items-start gap-2">
              <span
                aria-label={item.checked ? 'Completed task' : 'Incomplete task'}
                className={`mt-1 inline-flex items-center justify-center w-3.5 h-3.5 rounded-[4px] border shrink-0 ${
                  item.checked
                    ? 'bg-emerald-500/15 border-emerald-500/50 text-emerald-600 dark:text-emerald-400'
                    : 'border-zinc-300 dark:border-white/[0.2] bg-transparent'
                }`}
              >
                {item.checked && <Check className="w-2.5 h-2.5 stroke-[2.75]" />}
              </span>
              <span
                className={
                  item.checked ? 'line-through text-zinc-400 dark:text-zinc-500' : undefined
                }
              >
                {renderInline(item.text, 0, `${keyPrefix}-${idx}-t`, ctx)}
              </span>
            </div>
          ) : (
            renderInline(item.text, 0, `${keyPrefix}-${idx}`, ctx)
          )}
          {item.children.length > 0 &&
            item.children.map((child, cIdx) =>
              renderMarkdownListTree(child, `${keyPrefix}-${idx}-c${cIdx}`, depth + 1, ctx)
            )}
        </li>
      ))}
    </ListTag>
  );
}

function renderSyntaxTokens(tokens: readonly SyntaxToken[]): React.ReactNode {
  if (tokens.length === 0) return '\u00A0';
  return tokens.map((tok, i) => {
    const cls = SYNTAX_TOKEN_CLASS[tok.kind];
    if (!cls) return <React.Fragment key={i}>{tok.text}</React.Fragment>;
    return (
      <span key={i} className={cls}>
        {tok.text}
      </span>
    );
  });
}

function isPythonFenceLanguage(language: string): boolean {
  const norm = language.trim().toLowerCase();
  return norm === 'python' || norm === 'py' || norm === 'python3';
}

interface InlinePythonRunState {
  status: 'running' | 'done';
  response?: PythonRunResponse;
  attachments: UploadedAttachment[];
}

function CodeFenceBlock({
  language,
  code,
  theme,
  isStreaming = false,
  onRunPythonCode,
  onPreviewImage,
  onOpenCodeInStudio,
}: {
  language: string;
  code: string;
  theme: 'dark' | 'light';
  isStreaming?: boolean;
  onRunPythonCode?: (code: string) => Promise<PythonRunResponse>;
  onPreviewImage?: (image: { src: string; name: string }) => void;
  onOpenCodeInStudio?: (snippet: { language: string; code: string; filename: string }) => void;
}) {
  const [copied, setCopied] = useState(false);
  const [downloaded, setDownloaded] = useState(false);
  const [openedInStudio, setOpenedInStudio] = useState(false);
  const [wordWrap, setWordWrap] = useState(false);
  const [showLineNumbers, setShowLineNumbers] = useState(false);
  const [pythonRun, setPythonRun] = useState<InlinePythonRunState | null>(null);
  const startedStreamingRef = useRef(Boolean(isStreaming));
  if (isStreaming) {
    startedStreamingRef.current = true;
  }
  const [userExpandedOverride, setUserExpandedOverride] = useState<boolean | null>(null);
  const normalizedLang = language.trim().toLowerCase();
  const canSniffStandaloneSvg =
    normalizedLang === '' ||
    normalizedLang === 'text' ||
    normalizedLang === 'plaintext' ||
    normalizedLang === 'xml' ||
    normalizedLang === 'code';
  const detectedKind =
    getRenderableKindFromLanguage(language) ||
    (canSniffStandaloneSvg &&
    /^(?:<\?xml[\s\S]*?\?>\s*)?<svg[\s>]/i.test(code.trim()) &&
    looksLikeCompleteSvg(code)
      ? 'svg'
      : null);
  const autoPreviewable =
    detectedKind === 'svg' || detectedKind === 'mermaid' || detectedKind === 'csv';
  const [mode, setMode] = useState<'preview' | 'code'>(autoPreviewable ? 'preview' : 'code');
  const isShowingCode = !(mode === 'preview' && detectedKind && detectedKind !== 'markdown');
  const downloadFilename = getCodeBlockFilename(language || detectedKind || undefined);
  const canRunPython = isPythonFenceLanguage(language) && code.trim().length > 0;
  const { lineCount, collapsible } = shouldAutoCollapseCodeBlock(code, { isStreaming });
  const isCollapsed =
    isShowingCode &&
    collapsible &&
    (userExpandedOverride !== null
      ? !userExpandedOverride
      : !startedStreamingRef.current && !isStreaming);
  const hiddenLineCount = Math.max(0, lineCount - CODE_BLOCK_PREVIEW_LINES);

  const handleCopy = () => {
    navigator.clipboard.writeText(code).catch(() => {});
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  };

  const handleDownload = () => {
    const blob = new Blob([code], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = downloadFilename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    setDownloaded(true);
    setTimeout(() => setDownloaded(false), 1600);
  };

  const handleOpenInStudio = () => {
    if (!onOpenCodeInStudio) return;
    onOpenCodeInStudio({
      language: language || detectedKind || 'text',
      code,
      filename: downloadFilename,
    });
    setOpenedInStudio(true);
    setTimeout(() => setOpenedInStudio(false), 1600);
  };

  const handleRunPython = async () => {
    if (!canRunPython || pythonRun?.status === 'running') return;
    setPythonRun({ status: 'running', attachments: [] });
    try {
      const executor = onRunPythonCode ?? ((src: string) => runPythonCode(src, { timeoutSec: 15 }));
      const response = await executor(code);
      const attachments: UploadedAttachment[] = [];
      if (Array.isArray(response.files)) {
        for (const outFile of response.files) {
          const safeName = sanitizeAttachmentFilename(outFile.name);
          const attachment =
            outFile.kind === 'image' && outFile.base64
              ? createModelBinaryAttachment({
                  name: safeName,
                  base64: outFile.base64,
                  mimeType: outFile.mimeType,
                  size: outFile.size,
                })
              : createModelTextAttachment({
                  name: safeName,
                  content: outFile.textContent || '',
                  mimeType: outFile.mimeType,
                });
          attachments.push(attachment);
        }
      }
      setPythonRun({ status: 'done', response, attachments });
    } catch (err) {
      setPythonRun({
        status: 'done',
        attachments: [],
        response: {
          ok: false,
          exitCode: 1,
          stdout: '',
          stderr: err instanceof Error ? err.message : 'Python execution failed.',
          files: [],
        },
      });
    }
  };

  const highlightedLines = useMemo(
    () => (isShowingCode ? highlightCodeLines(code, language || detectedKind || undefined) : null),
    [code, language, detectedKind, isShowingCode]
  );

  const visibleHighlightedLines = useMemo(() => {
    if (!highlightedLines) return null;
    return isCollapsed ? highlightedLines.slice(0, CODE_BLOCK_PREVIEW_LINES) : highlightedLines;
  }, [highlightedLines, isCollapsed]);

  const visiblePlainCode = useMemo(() => {
    if (!isCollapsed) return code;
    return code.split('\n').slice(0, CODE_BLOCK_PREVIEW_LINES).join('\n');
  }, [code, isCollapsed]);

  return (
    <div
      data-testid="code-fence-block"
      className="@container my-3.5 rounded-2xl border border-zinc-200/80 dark:border-white/[0.08] bg-[var(--surface-card)] overflow-hidden"
    >
      <div className="flex items-center justify-between gap-2 px-3 py-1.5 border-b border-zinc-200/80 dark:border-white/[0.06] bg-[var(--surface-subtle)]">
        <div className="flex items-center gap-2 min-w-0">
          <span className="text-[11px] font-mono text-zinc-500 dark:text-zinc-400 shrink-0 max-w-[10rem] truncate">
            {language || (detectedKind ?? 'code')}
          </span>
          {lineCount > 1 && (
            <span className="hidden @[420px]:inline text-[10.5px] font-mono tabular-nums text-zinc-400 dark:text-zinc-500 shrink-0">
              {lineCount} lines
            </span>
          )}
          {detectedKind && detectedKind !== 'markdown' && (
            <div className="inline-flex p-0.5 rounded-md bg-zinc-200/70 dark:bg-white/[0.06]">
              <button
                type="button"
                onClick={() => setMode('preview')}
                className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10.5px] font-medium ${
                  mode === 'preview'
                    ? 'bg-[var(--surface-elevated)] text-zinc-900 dark:text-zinc-100'
                    : 'text-zinc-500 dark:text-zinc-400'
                }`}
              >
                <Eye className="w-2.5 h-2.5" />
                Preview
              </button>
              <button
                type="button"
                onClick={() => setMode('code')}
                className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10.5px] font-medium ${
                  mode === 'code'
                    ? 'bg-[var(--surface-elevated)] text-zinc-900 dark:text-zinc-100'
                    : 'text-zinc-500 dark:text-zinc-400'
                }`}
              >
                <Code2 className="w-2.5 h-2.5" />
                Code
              </button>
            </div>
          )}
        </div>
        <div className="flex items-center gap-0.5 shrink-0">
          {canRunPython && (
            <>
              <button
                type="button"
                data-testid="codeblock-run-python-btn"
                disabled={pythonRun?.status === 'running'}
                onClick={() => void handleRunPython()}
                aria-label="Run in Python"
                title="Execute this Python snippet in Foundry's sandbox"
                className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/10 disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer transition-colors"
              >
                {pythonRun?.status === 'running' ? (
                  <Loader2 className="w-3 h-3 animate-spin shrink-0" />
                ) : (
                  <Play className="w-3 h-3 fill-current shrink-0" />
                )}
                <span>{pythonRun?.status === 'running' ? 'Running…' : 'Run in Python'}</span>
              </button>
              <span className="h-3.5 w-px bg-zinc-200 dark:bg-white/[0.08] mx-0.5" aria-hidden="true" />
            </>
          )}
          {onOpenCodeInStudio && code.trim().length > 0 && (
            <button
              type="button"
              data-testid="code-open-studio-btn"
              onClick={handleOpenInStudio}
              aria-label={`Open ${downloadFilename} in Studio`}
              title="Open snippet as a file in Studio"
              className="inline-flex items-center gap-1 px-1.5 py-1 rounded-md text-[11px] text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100 hover:bg-zinc-200/60 dark:hover:bg-white/[0.06] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              {openedInStudio ? (
                <Check className="w-3 h-3 text-emerald-500" />
              ) : (
                <PanelRightOpen className="w-3 h-3" />
              )}
              <span className="hidden @[380px]:inline">{openedInStudio ? 'Opened' : 'Studio'}</span>
            </button>
          )}
          {isShowingCode && collapsible && (
            <button
              type="button"
              data-testid="code-collapse-toggle"
              aria-expanded={!isCollapsed}
              aria-label={isCollapsed ? 'Expand code block' : 'Collapse code block'}
              onClick={() => setUserExpandedOverride(isCollapsed)}
              title={isCollapsed ? `Expand all ${lineCount} lines` : 'Collapse code block'}
              className="inline-flex items-center gap-1 px-1.5 py-1 rounded-md text-[11px] text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100 hover:bg-zinc-200/60 dark:hover:bg-white/[0.06] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              {isCollapsed ? (
                <ChevronDown className="w-3 h-3" />
              ) : (
                <ChevronUp className="w-3 h-3" />
              )}
              <span className="hidden @[540px]:inline">{isCollapsed ? 'Expand' : 'Collapse'}</span>
            </button>
          )}
          {isShowingCode && (
            <>
              <button
                type="button"
                data-testid="code-lines-toggle"
                aria-label="Toggle line numbers"
                aria-pressed={showLineNumbers}
                title={showLineNumbers ? 'Hide line numbers' : 'Show line numbers'}
                onClick={() => setShowLineNumbers((v) => !v)}
                className={`inline-flex items-center justify-center p-1.5 rounded-md transition-colors ${
                  showLineNumbers
                    ? 'bg-zinc-200/80 dark:bg-white/[0.12] text-zinc-900 dark:text-zinc-100'
                    : 'text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100 hover:bg-zinc-200/60 dark:hover:bg-white/[0.06]'
                }`}
              >
                <ListOrdered className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                data-testid="code-wrap-toggle"
                aria-label="Toggle word wrap"
                aria-pressed={wordWrap}
                title={wordWrap ? 'Disable word wrap' : 'Enable word wrap'}
                onClick={() => setWordWrap((v) => !v)}
                className={`inline-flex items-center justify-center p-1.5 rounded-md transition-colors ${
                  wordWrap
                    ? 'bg-zinc-200/80 dark:bg-white/[0.12] text-zinc-900 dark:text-zinc-100'
                    : 'text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100 hover:bg-zinc-200/60 dark:hover:bg-white/[0.06]'
                }`}
              >
                <WrapText className="w-3.5 h-3.5" />
              </button>
            </>
          )}
          <button
            type="button"
            data-testid="code-download-btn"
            aria-label={`Download ${downloadFilename}`}
            title={`Download ${downloadFilename}`}
            onClick={handleDownload}
            className="inline-flex items-center justify-center p-1.5 rounded-md text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100 hover:bg-zinc-200/60 dark:hover:bg-white/[0.06] transition-colors"
          >
            {downloaded ? (
              <Check className="w-3.5 h-3.5 text-emerald-500" />
            ) : (
              <Download className="w-3.5 h-3.5" />
            )}
          </button>
          <span className="h-3.5 w-px bg-zinc-200 dark:bg-white/[0.08] mx-0.5" aria-hidden="true" />
          <button
            type="button"
            onClick={handleCopy}
            className="inline-flex items-center gap-1 px-1.5 py-1 rounded-md text-[11px] text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100 hover:bg-zinc-200/60 dark:hover:bg-white/[0.06] transition-colors whitespace-nowrap shrink-0"
          >
            {copied ? <Check className="w-3 h-3 text-emerald-500" /> : <Copy className="w-3 h-3" />}
            {copied ? 'Copied' : 'Copy'}
          </button>
        </div>
      </div>

      {!isShowingCode && detectedKind ? (
        <InlineRenderablePreview
          kind={detectedKind}
          content={code}
          theme={theme}
          compact
        />
      ) : (
        <div className="relative">
          {showLineNumbers && visibleHighlightedLines ? (
            <pre
              data-testid="code-fence-pre"
              data-wrapped={wordWrap ? 'true' : 'false'}
              data-numbered="true"
              data-collapsed={isCollapsed ? 'true' : 'false'}
              className={`py-3.5 px-3 text-[13px] leading-[1.6] font-mono text-zinc-800 dark:text-zinc-200 ${
                wordWrap ? 'overflow-x-hidden' : 'overflow-x-auto'
              }`}
            >
              <code className="block min-w-full">
                {visibleHighlightedLines.map((lineTokens, lineIdx) => (
                  <span key={lineIdx} className="flex items-start">
                    <span
                      aria-hidden="true"
                      className="select-none shrink-0 w-9 pr-3.5 text-right text-[11.5px] tabular-nums text-zinc-400/75 dark:text-zinc-600"
                    >
                      {lineIdx + 1}
                    </span>
                    <span
                      className={`flex-1 min-w-0 ${
                        wordWrap ? 'whitespace-pre-wrap break-words' : 'whitespace-pre'
                      }`}
                    >
                      {renderSyntaxTokens(lineTokens)}
                    </span>
                  </span>
                ))}
              </code>
            </pre>
          ) : (
            <pre
              data-testid="code-fence-pre"
              data-wrapped={wordWrap ? 'true' : 'false'}
              data-numbered="false"
              data-collapsed={isCollapsed ? 'true' : 'false'}
              className={`p-3.5 text-[13px] leading-[1.6] font-mono text-zinc-800 dark:text-zinc-200 ${
                wordWrap ? 'whitespace-pre-wrap break-words overflow-x-hidden' : 'overflow-x-auto'
              }`}
            >
              <code>
                {visibleHighlightedLines
                  ? visibleHighlightedLines.map((lineTokens, lineIdx) => (
                      <React.Fragment key={lineIdx}>
                        {lineIdx > 0 ? '\n' : null}
                        {lineTokens.length > 0 ? renderSyntaxTokens(lineTokens) : null}
                      </React.Fragment>
                    ))
                  : visiblePlainCode}
              </code>
            </pre>
          )}
          {isCollapsed && (
            <>
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-x-0 bottom-0 h-16 bg-gradient-to-t from-[var(--surface-card)] via-[var(--surface-card)]/80 to-transparent"
              />
            </>
          )}
        </div>
      )}

      {isCollapsed && (
        <button
          type="button"
          data-testid="code-expand-footer-btn"
          onClick={() => setUserExpandedOverride(true)}
          className="w-full py-2 px-3 border-t border-zinc-200/75 dark:border-white/[0.06] bg-[var(--surface-subtle)] hover:bg-zinc-200/60 dark:hover:bg-white/[0.06] text-[11.5px] font-medium text-zinc-600 dark:text-zinc-300 flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
        >
          <ChevronDown className="w-3.5 h-3.5" />
          <span>
            Show all {lineCount} lines ({hiddenLineCount} more)
          </span>
        </button>
      )}

      {pythonRun && (
        <div
          data-testid="codeblock-python-result"
          className="border-t border-zinc-200/80 dark:border-white/[0.07] bg-[var(--surface-canvas)]"
        >
          <div className="flex items-center justify-between gap-2 px-3.5 py-2 border-b border-zinc-200/60 dark:border-white/[0.05] text-[11.5px]">
            <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 min-w-0 text-zinc-600 dark:text-zinc-300">
              {pythonRun.status === 'running' ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 text-blue-500 animate-spin shrink-0" />
                  <span className="font-medium">Running in Python sandbox…</span>
                </>
              ) : pythonRun.response?.ok && pythonRun.response.exitCode === 0 ? (
                <>
                  <Check className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
                  <span className="font-medium text-zinc-800 dark:text-zinc-100">Python output</span>
                </>
              ) : (
                <>
                  <AlertCircle className="w-3.5 h-3.5 text-red-500 shrink-0" />
                  <span className="font-medium text-red-600 dark:text-red-400">
                    Python exited with code {pythonRun.response?.exitCode ?? 1}
                  </span>
                </>
              )}
              {pythonRun.response?.durationMs !== undefined && (
                <>
                  <span aria-hidden="true" className="text-zinc-400">·</span>
                  <span className="font-mono tabular-nums text-zinc-500 dark:text-zinc-400">
                    {pythonRun.response.durationMs}ms
                  </span>
                </>
              )}
              {pythonRun.response?.stagedFiles && pythonRun.response.stagedFiles.length > 0 && (
                <>
                  <span aria-hidden="true" className="text-zinc-400">·</span>
                  <span className="font-mono text-zinc-500 dark:text-zinc-400 truncate">
                    files: {pythonRun.response.stagedFiles.join(', ')}
                  </span>
                </>
              )}
            </div>
            {pythonRun.status === 'done' && (
              <button
                type="button"
                data-testid="codeblock-python-dismiss-btn"
                onClick={() => setPythonRun(null)}
                aria-label="Dismiss Python output"
                className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[11px] text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-white/[0.06] shrink-0 cursor-pointer transition-colors"
              >
                <X className="w-3 h-3" />
                <span>Dismiss</span>
              </button>
            )}
          </div>

          {pythonRun.status === 'done' && pythonRun.response && (
            <div className="p-3.5 space-y-3">
              {pythonRun.response.stdout.trim() && (
                <div className="space-y-1">
                  <div className="text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
                    Output
                  </div>
                  <pre
                    data-testid="codeblock-python-stdout"
                    className="rounded-xl border border-zinc-200/70 dark:border-white/[0.06] bg-[var(--surface-card)] px-3 py-2.5 text-[12px] leading-relaxed font-mono text-zinc-800 dark:text-zinc-200 overflow-auto max-h-60 whitespace-pre-wrap break-words"
                  >
                    {pythonRun.response.stdout.trimEnd()}
                  </pre>
                </div>
              )}

              {pythonRun.response.stderr.trim() && (
                <div className="space-y-1">
                  <div className="text-[11px] font-medium text-red-600 dark:text-red-400">
                    Errors
                  </div>
                  <pre
                    data-testid="codeblock-python-stderr"
                    className="rounded-xl border border-red-500/25 bg-red-500/[0.05] px-3 py-2.5 text-[12px] leading-relaxed font-mono text-red-700 dark:text-red-300 overflow-auto max-h-60 whitespace-pre-wrap break-words"
                  >
                    {pythonRun.response.stderr.trimEnd()}
                  </pre>
                </div>
              )}

              {pythonRun.attachments.length > 0 && (
                <AssistantAttachmentList
                  attachments={pythonRun.attachments}
                  onPreviewImage={onPreviewImage}
                />
              )}

              {!pythonRun.response.stdout.trim() &&
                !pythonRun.response.stderr.trim() &&
                pythonRun.attachments.length === 0 && (
                  <div className="text-xs text-zinc-500 dark:text-zinc-400">
                    Completed with no output.
                  </div>
                )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}


const ALIGN_CLASS: Record<TableAlignment, string> = {
  left: 'text-left',
  center: 'text-center',
  right: 'text-right',
};

function MarkdownTable({
  headers,
  alignments,
  rows,
  inlineCtx,
}: {
  headers: string[];
  alignments: TableAlignment[];
  rows: string[][];
  inlineCtx?: InlineRenderContext;
}) {
  const [copied, setCopied] = useState(false);
  const [sortState, setSortState] = useState<TableSortState | null>(null);
  const activeSortState =
    sortState && sortState.columnIndex < headers.length ? sortState : null;
  const numericColumns = useMemo(
    () => detectNumericTableColumns(rows, headers.length),
    [rows, headers.length]
  );
  const displayRows = useMemo(
    () => sortMarkdownTableRows(rows, activeSortState),
    [rows, activeSortState]
  );
  const csv = useMemo(() => tableToCsv(headers, displayRows), [headers, displayRows]);
  const canSort = rows.length > 1;

  const handleCopy = () => {
    navigator.clipboard.writeText(csv).catch(() => {});
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  };

  const handleDownload = () => {
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'table.csv';
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  };

  const resolveAlignment = (index: number): TableAlignment => {
    const explicit = alignments[index];
    if (explicit && explicit !== 'left') return explicit;
    return numericColumns[index] ? 'right' : 'left';
  };

  return (
    <div
      data-testid="markdown-table-card"
      className="my-3.5 rounded-2xl border border-zinc-200/80 dark:border-white/[0.08] bg-[var(--surface-card)] overflow-hidden"
    >
      <div className="flex items-center justify-between gap-2 px-3 py-1.5 border-b border-zinc-200/80 dark:border-white/[0.06] bg-[var(--surface-elevated)]">
        <div className="flex items-center gap-1.5 min-w-0 text-[11px] text-zinc-500 dark:text-zinc-400 tabular-nums">
          <span className="shrink-0">
            {rows.length} {rows.length === 1 ? 'row' : 'rows'}
          </span>
          {activeSortState && (
            <>
              <span aria-hidden="true">·</span>
              <span className="truncate">
                Sorted by {stripInlineMarkdownForSort(headers[activeSortState.columnIndex] || '')} (
                {activeSortState.direction === 'asc' ? 'asc' : 'desc'})
              </span>
              <button
                type="button"
                onClick={() => setSortState(null)}
                className="text-zinc-600 dark:text-zinc-300 hover:text-zinc-950 dark:hover:text-white underline underline-offset-2 shrink-0 cursor-pointer"
              >
                Reset
              </button>
            </>
          )}
        </div>
        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={handleCopy}
            aria-label="Copy CSV"
            title={copied ? 'Copied CSV' : 'Copy CSV'}
            className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[11px] text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100 hover:bg-zinc-200/60 dark:hover:bg-white/[0.06] whitespace-nowrap shrink-0 cursor-pointer transition-colors"
          >
            {copied ? <Check className="w-3 h-3 text-emerald-500" /> : <Copy className="w-3 h-3" />}
            <span>{copied ? 'Copied' : 'Copy'}</span>
          </button>
          <button
            type="button"
            data-testid="markdown-table-csv-btn"
            onClick={handleDownload}
            aria-label="Download CSV"
            title="Download CSV"
            className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[11px] text-zinc-600 hover:text-zinc-950 dark:text-zinc-300 dark:hover:text-white hover:bg-zinc-200/60 dark:hover:bg-white/[0.06] whitespace-nowrap shrink-0 cursor-pointer transition-colors"
          >
            <Download className="w-3 h-3" />
            <span>CSV</span>
          </button>
        </div>
      </div>
      <div className="overflow-x-auto">
        <table className="min-w-full border-collapse text-[13.5px] leading-relaxed text-zinc-700 dark:text-zinc-300">
          <thead>
            <tr className="border-b border-zinc-200/80 dark:border-white/[0.07] bg-[var(--surface-elevated)]/80">
              {headers.map((cell, i) => {
                const colAlign = resolveAlignment(i);
                const isSorted = activeSortState?.columnIndex === i;
                const ariaSort = isSorted
                  ? activeSortState.direction === 'asc'
                    ? 'ascending'
                    : 'descending'
                  : 'none';
                const headerLabel = stripInlineMarkdownForSort(cell) || `Column ${i + 1}`;
                return (
                  <th
                    key={i}
                    aria-sort={canSort ? ariaSort : undefined}
                    className={`px-3.5 py-2 font-semibold whitespace-nowrap text-zinc-900 dark:text-zinc-100 ${ALIGN_CLASS[colAlign]}`}
                  >
                    {canSort ? (
                      <button
                        type="button"
                        data-testid={`markdown-table-sort-${i}`}
                        onClick={() => setSortState((prev) => nextTableSortState(prev, i))}
                        aria-label={`Sort by ${headerLabel}`}
                        className={`group/sort inline-flex items-center gap-1.5 hover:text-zinc-950 dark:hover:text-white cursor-pointer transition-colors ${
                          colAlign === 'right'
                            ? 'flex-row-reverse'
                            : colAlign === 'center'
                            ? 'justify-center'
                            : ''
                        }`}
                      >
                        <span>
                          {renderInline(cell, 0, `th-${i}`, {
                            ...inlineCtx,
                            allowBareCitations: false,
                          })}
                        </span>
                        {isSorted ? (
                          activeSortState.direction === 'asc' ? (
                            <ArrowUp className="w-3 h-3 text-blue-500 shrink-0" />
                          ) : (
                            <ArrowDown className="w-3 h-3 text-blue-500 shrink-0" />
                          )
                        ) : (
                          <ArrowUpDown className="w-3 h-3 text-zinc-400/70 opacity-60 group-hover/sort:opacity-100 shrink-0 transition-opacity" />
                        )}
                      </button>
                    ) : (
                      renderInline(cell, 0, `th-${i}`, { ...inlineCtx, allowBareCitations: false })
                    )}
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {displayRows.map((row, r) => (
              <tr
                key={r}
                className="border-b border-zinc-200/70 last:border-b-0 dark:border-white/[0.05] hover:bg-zinc-50/70 dark:hover:bg-white/[0.02] transition-colors"
              >
                {row.map((cell, c) => {
                  const colAlign = resolveAlignment(c);
                  const isNum = numericColumns[c];
                  return (
                    <td
                      key={c}
                      className={`px-3.5 py-2 whitespace-nowrap ${ALIGN_CLASS[colAlign]} ${
                        isNum ? 'font-mono tabular-nums' : ''
                      }`}
                    >
                      {renderInline(cell, 0, `td-${r}-${c}`, inlineCtx)}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export const MarkdownRenderer: React.FC<MarkdownRendererProps> = React.memo(({
  text,
  theme = 'dark',
  sources,
  compact = false,
  isStreaming = false,
  onRunPythonCode,
  onPreviewImage,
  onOpenCodeInStudio,
}) => {
  const resolvedSources = useMemo(
    () => extractIndexedSources(text, sources),
    [text, sources]
  );
  const inlineCtx: InlineRenderContext = useMemo(
    () => ({ sources: resolvedSources, allowBareCitations: true }),
    [resolvedSources]
  );

  // Split out fenced code blocks or raw inline <svg>...</svg> blocks
  const blocks: Array<{ kind: 'text' | 'code' | 'raw_svg'; content: string; lang?: string }> = [];
  const blockRegex = /```([a-zA-Z0-9_+-]*)\n([\s\S]*?)(?:```|$)|(<svg\b[\s\S]*?<\/svg>)/gi;
  let lastIdx = 0;
  let m: RegExpExecArray | null;

  while ((m = blockRegex.exec(text)) !== null) {
    if (m.index > lastIdx) {
      blocks.push({ kind: 'text', content: text.slice(lastIdx, m.index) });
    }
    if (m[3]) {
      blocks.push({ kind: 'raw_svg', content: m[3] });
    } else {
      blocks.push({ kind: 'code', lang: m[1] || 'text', content: (m[2] || '').replace(/\n$/, '') });
    }
    lastIdx = m.index + m[0].length;
  }
  if (lastIdx < text.length) {
    blocks.push({ kind: 'text', content: text.slice(lastIdx) });
  }

  return (
    <div
      className={
        compact
          ? 'space-y-1.5 text-[12.5px] leading-[1.6] text-zinc-600 dark:text-zinc-400'
          : 'space-y-3 text-[15px] leading-[1.72] text-zinc-700 dark:text-zinc-200'
      }
    >
      {blocks.map((block, idx) => {
        if (block.kind === 'raw_svg') {
          return (
            <div
              key={idx}
              className="my-3.5 rounded-2xl border border-zinc-200/80 dark:border-white/[0.08] overflow-hidden"
            >
              <InlineRenderablePreview kind="svg" content={block.content} theme={theme} compact />
            </div>
          );
        }

        if (block.kind === 'code') {
          return (
            <CodeFenceBlock
              key={idx}
              language={block.lang || 'code'}
              code={block.content}
              theme={theme}
              isStreaming={isStreaming}
              onRunPythonCode={onRunPythonCode}
              onPreviewImage={onPreviewImage}
              onOpenCodeInStudio={onOpenCodeInStudio}
            />
          );
        }

        return (
          <React.Fragment key={idx}>
            {splitDisplayMathBlocks(block.content).map((region, rIdx) => {
              if (region.kind === 'display') {
                return (
                  <MarkdownMath
                    key={`d-${rIdx}`}
                    tex={region.tex}
                    display
                    raw={region.raw}
                  />
                );
              }

              const renderMarkdownLines = (
                lines: readonly string[],
                prefix: string,
                quoteDepth = 0
              ): React.ReactNode[] => {
                const elements: React.ReactNode[] = [];
                let imageBuffer: ParsedMarkdownImage[] = [];
                let lIdx = 0;

                const flushImages = (keyPrefix: string) => {
                  if (imageBuffer.length === 0) return;
                  if (imageBuffer.length === 1) {
                    elements.push(
                      <ProxiedWebImage key={`${keyPrefix}-img-0`} image={imageBuffer[0]} />
                    );
                  } else {
                    elements.push(
                      <div
                        key={`${keyPrefix}-gallery`}
                        data-testid="web-image-gallery"
                        className="my-2.5 grid grid-cols-1 sm:grid-cols-2 gap-3"
                      >
                        {imageBuffer.map((img, imgIdx) => (
                          <ProxiedWebImage key={`${keyPrefix}-img-${imgIdx}`} image={img} compact />
                        ))}
                      </div>
                    );
                  }
                  imageBuffer = [];
                };

                let inSourcesSection = false;
                while (lIdx < lines.length) {
                  const rawLine = lines[lIdx];
                  const trimmed = rawLine.trim();
                  if (!trimmed) {
                    flushImages(`${prefix}-${lIdx}`);
                    lIdx += 1;
                    continue;
                  }

                  const standaloneImgs = parseStandaloneMarkdownImages(trimmed);
                  if (standaloneImgs) {
                    imageBuffer.push(...standaloneImgs);
                    lIdx += 1;
                    continue;
                  }

                  flushImages(`${prefix}-${lIdx}`);

                  const heading = parseMarkdownHeading(trimmed);
                  if (!heading) {
                    const table = tryParseMarkdownTable(lines as string[], lIdx);
                    if (table) {
                      elements.push(
                        <MarkdownTable
                          key={`${prefix}-table-${lIdx}`}
                          headers={table.headers}
                          alignments={table.alignments}
                          rows={table.rows}
                          inlineCtx={inlineCtx}
                        />
                      );
                      lIdx = table.endIndex;
                      continue;
                    }
                  }

                  if (heading) {
                    inSourcesSection = /^(?:Sources|References|Citations|Bibliography)\b/i.test(
                      heading.text
                    );
                    const headingContent = renderInline(heading.text, 0, `${prefix}-h-${lIdx}`, {
                      ...inlineCtx,
                      allowBareCitations: false,
                    });
                    if (heading.level === 1) {
                      elements.push(
                        <h1
                          key={`${prefix}-h-${lIdx}`}
                          className={
                            compact
                              ? 'text-[13.5px] font-semibold tracking-tight text-zinc-800 dark:text-zinc-200 pt-1'
                              : 'text-[19px] font-semibold tracking-tight text-zinc-900 dark:text-zinc-50 pt-2'
                          }
                        >
                          {headingContent}
                        </h1>
                      );
                    } else if (heading.level === 2) {
                      elements.push(
                        <h2
                          key={`${prefix}-h-${lIdx}`}
                          className={
                            compact
                              ? 'text-[13px] font-semibold tracking-tight text-zinc-800 dark:text-zinc-200 pt-1'
                              : 'text-[17px] font-semibold tracking-tight text-zinc-900 dark:text-zinc-50 pt-2'
                          }
                        >
                          {headingContent}
                        </h2>
                      );
                    } else if (heading.level === 3) {
                      elements.push(
                        <h3
                          key={`${prefix}-h-${lIdx}`}
                          className={
                            compact
                              ? 'text-[12.5px] font-semibold tracking-tight text-zinc-800 dark:text-zinc-200 pt-0.5'
                              : 'text-[15.5px] font-semibold tracking-tight text-zinc-900 dark:text-zinc-50 pt-1.5'
                          }
                        >
                          {headingContent}
                        </h3>
                      );
                    } else if (heading.level === 4) {
                      elements.push(
                        <h4
                          key={`${prefix}-h-${lIdx}`}
                          className={
                            compact
                              ? 'text-[12.5px] font-medium text-zinc-700 dark:text-zinc-300 pt-0.5'
                              : 'text-[14.5px] font-semibold tracking-tight text-zinc-900 dark:text-zinc-100 pt-1.5'
                          }
                        >
                          {headingContent}
                        </h4>
                      );
                    } else if (heading.level === 5) {
                      elements.push(
                        <h5
                          key={`${prefix}-h-${lIdx}`}
                          className={
                            compact
                              ? 'text-[12px] font-medium text-zinc-700 dark:text-zinc-300 pt-0.5'
                              : 'text-[13.5px] font-semibold tracking-tight text-zinc-800 dark:text-zinc-200 pt-1'
                          }
                        >
                          {headingContent}
                        </h5>
                      );
                    } else {
                      elements.push(
                        <h6
                          key={`${prefix}-h-${lIdx}`}
                          className={
                            compact
                              ? 'text-[11.5px] font-semibold uppercase tracking-wide text-zinc-500 dark:text-zinc-400 pt-0.5'
                              : 'text-[13px] font-semibold uppercase tracking-wide text-zinc-600 dark:text-zinc-400 pt-1'
                          }
                        >
                          {headingContent}
                        </h6>
                      );
                    }
                    lIdx += 1;
                    continue;
                  }

                  const activeLineCtx: InlineRenderContext = inSourcesSection
                    ? { ...inlineCtx, allowBareCitations: false, showLinkFavicons: true }
                    : inlineCtx;

                  if (isMarkdownHorizontalRule(trimmed)) {
                    inSourcesSection = false;
                    elements.push(
                      <hr
                        key={`${prefix}-hr-${lIdx}`}
                        className="my-3 border-t border-zinc-200/80 dark:border-white/[0.08]"
                      />
                    );
                    lIdx += 1;
                    continue;
                  }

                  const blockquote = parseMarkdownBlockquote(lines, lIdx);
                  if (blockquote) {
                    const bqChildren =
                      quoteDepth < 4
                        ? renderMarkdownLines(
                            blockquote.lines,
                            `${prefix}-bq-${lIdx}`,
                            quoteDepth + 1
                          )
                        : blockquote.lines.map((qLine, qi) =>
                            qLine.trim() ? (
                              <p key={qi}>{renderInline(qLine.trim(), 0, `${prefix}-bq-${lIdx}-${qi}`, activeLineCtx)}</p>
                            ) : (
                              <div key={qi} className="h-1.5" />
                            )
                          );
                    elements.push(
                      <blockquote
                        key={`${prefix}-bq-${lIdx}`}
                        className="my-2 border-l-2 border-zinc-300 dark:border-white/[0.18] pl-3.5 py-0.5 text-zinc-600 dark:text-zinc-300 space-y-1.5"
                      >
                        {bqChildren}
                      </blockquote>
                    );
                    lIdx = blockquote.endIndex;
                    continue;
                  }

                  const listBlock = parseMarkdownListBlock(lines, lIdx);
                  if (listBlock) {
                    listBlock.lists.forEach((node, nIdx) => {
                      elements.push(
                        renderMarkdownListTree(node, `${prefix}-list-${lIdx}-${nIdx}`, 0, activeLineCtx)
                      );
                    });
                    lIdx = listBlock.endIndex;
                    continue;
                  }

                  const isStandaloneSourcesLabel =
                    /^(?:\*\*|__)(?:Sources|References|Citations|Bibliography)(?:\*\*|__)\s*:?$/i.test(
                      trimmed
                    ) || /^(?:Sources|References|Citations|Bibliography)\s*:$/i.test(trimmed);
                  if (isStandaloneSourcesLabel) {
                    inSourcesSection = true;
                  }

                  const isInlineSourcesLine = /^\*{0,2}(?:Sources|References|Citations)\*{0,2}\s*:/i.test(
                    trimmed
                  );
                  const paragraphCtx: InlineRenderContext =
                    isInlineSourcesLine || isStandaloneSourcesLabel
                      ? { ...activeLineCtx, showLinkFavicons: true }
                      : activeLineCtx;

                  elements.push(
                    <p key={`${prefix}-p-${lIdx}`}>
                      {renderInline(trimmed, 0, `${prefix}-p-${lIdx}`, paragraphCtx)}
                    </p>
                  );
                  lIdx += 1;
                }
                flushImages(`${prefix}-end`);
                return elements;
              };

              return (
                <React.Fragment key={`t-${rIdx}`}>
                  {renderMarkdownLines(region.text.split('\n'), `${idx}-${rIdx}`)}
                </React.Fragment>
              );
            })}
          </React.Fragment>
        );
      })}
    </div>
  );
});
MarkdownRenderer.displayName = 'MarkdownRenderer';
