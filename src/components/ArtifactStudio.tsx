import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeftRight,
  Check,
  ChevronLeft,
  ChevronRight,
  Code2,
  Columns2,
  Copy,
  Download,
  Eye,
  FileDiff,
  FileDown,
  FileText,
  FolderPlus,
  History,
  Layers,
  List,
  Monitor,
  Printer,
  RefreshCw,
  RotateCcw,
  Save,
  Smartphone,
  Tablet,
  Terminal,
  Wrench,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { renderMermaidSafe } from '../utils/mermaidRenderer';
import type { ArtifactType, ArtifactVersion, ParsedArtifact, WorkspaceFile } from '../types/harness';
import { computeLineDiff } from '../utils/workspaceTree';
import { buildSideBySideDiff } from '../utils/workspaceCheckpoints';
import { ARTIFACT_FORMAT_OPTIONS, summarizeVersionDiff } from '../utils/artifactVersions';
import { getExtensionForArtifact } from '../utils/harnessParser';
import { normalizeSvgMarkup } from '../utils/renderableTypes';
import {
  buildPrintableHtmlDocument,
  downloadDocxDocument,
  downloadSmartPdfDocument,
  isHtmlDocumentContent,
  parseInlineRuns,
  parseMarkdownToBlocks,
  printDocument,
  type DocumentPageSize,
} from '../utils/documentExport';
import {
  isLatexDocumentContent,
  parseLatexDocument,
  parseLatexInline,
  renderLatexMathToHtml,
  validateLatexSyntax,
  type LatexInlineNode,
} from '../utils/latexDocument';
import { MarkdownRenderer } from './MarkdownRenderer';
import { CodeEditor, type CodeEditorSelection } from './CodeEditor';
import { InlineRenderablePreview } from './InlineRenderablePreview';
import {
  PaginatedDocumentView,
  type DocumentZoomMode,
  type PaginatedBlockItem,
} from './PaginatedDocumentView';
import { StudioInlineEditBar } from './StudioInlineEditBar';
import { ArtifactVisualCompare, supportsVisualComparison } from './ArtifactVisualCompare';
import {
  resolvePreviewSelectionToSource,
  type StudioInlineEditResult,
  type StudioSelectionRange,
} from '../utils/studioInlineEdit';

interface ArtifactStudioProps {
  artifact: ParsedArtifact | null;
  versions: ArtifactVersion[];
  selectedVersionIndex: number;
  onSelectVersion: (index: number) => void;
  onRestoreVersion?: (index: number) => void;
  onSaveArtifactEdit?: (nextContent: string) => void;
  onChangeArtifactType?: (artifactId: string, nextType: ArtifactType) => void;
  onRunInlineEdit?: (params: {
    fullContent: string;
    selection: StudioSelectionRange;
    instruction: string;
    artifact: ParsedArtifact;
    signal?: AbortSignal;
  }) => Promise<StudioInlineEditResult>;
  allArtifacts: ParsedArtifact[];
  onSelectArtifact: (artifactId: string) => void;
  onSaveToWorkspace: (artifact: ParsedArtifact) => void;
  onFixErrorInChat: (artifact: ParsedArtifact, errorMessage: string) => void;
  activeModel: string;
  workspaceFiles?: Record<string, WorkspaceFile>;
  theme?: 'dark' | 'light';
  isStreamActive?: boolean;
}

type ViewTab = 'preview' | 'split' | 'code' | 'diff';
type ViewportSize = 'desktop' | 'tablet' | 'mobile';

interface ConsoleEntry {
  id: number;
  level: 'log' | 'warn' | 'error';
  message: string;
}

const MermaidDiagramView: React.FC<{
  code: string;
  isStreaming: boolean;
  theme: 'dark' | 'light';
  onSvgReady?: (svg: string | null) => void;
  onFixError?: (errorMessage: string) => void;
  modelLabel?: string;
}> = ({ code, isStreaming, theme, onSvgReady, onFixError, modelLabel }) => {
  const [svg, setSvg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (isStreaming || !code.trim()) {
      setSvg(null);
      setError(null);
      onSvgReady?.(null);
      return;
    }

    let cancelled = false;
    const renderDiagram = async () => {
      const outcome = await renderMermaidSafe({
        code,
        theme,
        idPrefix: 'foundry-mmd',
      });
      if (cancelled) return;
      if (outcome.ok) {
        setSvg(outcome.svg);
        setError(null);
        onSvgReady?.(outcome.svg);
      } else {
        setSvg(null);
        setError(outcome.error);
        onSvgReady?.(null);
      }
    };

    void renderDiagram();
    return () => {
      cancelled = true;
    };
  }, [code, isStreaming, theme, onSvgReady]);

  if (isStreaming) {
    return (
      <div className="w-full h-full flex flex-col bg-white dark:bg-[#0E0E11]">
        <div className="px-4 py-2 border-b border-zinc-200/80 dark:border-white/[0.07] text-xs font-mono text-zinc-500 dark:text-zinc-400">
          Streaming Mermaid diagram... SVG renders automatically on completion
        </div>
        <pre className="flex-1 overflow-auto p-4 text-[12.5px] leading-6 font-mono text-zinc-700 dark:text-zinc-300 whitespace-pre-wrap">
          {code}
        </pre>
      </div>
    );
  }

  if (error) {
    return (
      <div className="w-full h-full overflow-auto p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 p-3 rounded-lg border border-amber-500/30 bg-amber-500/10 text-xs text-amber-700 dark:text-amber-300">
          <span className="font-mono break-words flex-1 min-w-0">
            Mermaid syntax error: {error}
          </span>
          {onFixError && (
            <button
              type="button"
              data-testid="mermaid-fix-btn"
              onClick={() => onFixError(`Mermaid syntax error:\n${error}`)}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium bg-blue-600 hover:bg-blue-500 text-white transition-colors shrink-0"
            >
              <Wrench className="w-3 h-3" />
              Fix with {modelLabel || 'model'}
            </button>
          )}
        </div>
        <pre className="p-4 rounded-xl border border-zinc-200 dark:border-white/[0.08] bg-white dark:bg-[#16161A] text-[12.5px] font-mono text-zinc-700 dark:text-zinc-300 whitespace-pre-wrap">
          {code}
        </pre>
      </div>
    );
  }

  if (!svg) {
    return (
      <div className="w-full h-full flex items-center justify-center text-xs font-mono text-zinc-400">
        Rendering Mermaid diagram...
      </div>
    );
  }

  return (
    <div className="w-full h-full flex items-center justify-center p-6 overflow-auto">
      <div
        data-testid="mermaid-svg-container"
        className="w-full max-w-4xl p-6 rounded-2xl border border-zinc-200 dark:border-white/[0.08] bg-white dark:bg-[#16161A] overflow-auto flex items-center justify-center [&_svg]:w-full [&_svg]:max-w-3xl [&_svg]:h-auto"
        dangerouslySetInnerHTML={{ __html: svg }}
      />
    </div>
  );
};

const renderDocumentInline = (text: string) =>
  parseInlineRuns(text).map((run, idx) => {
    if (run.code) {
      return (
        <code
          key={idx}
          className="px-1 py-0.5 rounded bg-slate-100 text-slate-900 font-mono text-[12.5px]"
        >
          {run.text}
        </code>
      );
    }
    if (run.bold) {
      return (
        <strong key={idx} className="font-semibold text-slate-950">
          {run.text}
        </strong>
      );
    }
    if (run.italic) {
      return (
        <em key={idx} className="italic">
          {run.text}
        </em>
      );
    }
    return <React.Fragment key={idx}>{run.text}</React.Fragment>;
  });

const MarkdownDocumentSheet: React.FC<{
  title: string;
  content: string;
  pageSize: DocumentPageSize;
  isStreaming: boolean;
  zoom?: DocumentZoomMode;
  jumpRequest?: { page: number; nonce: number } | null;
  onPaginationChange?: (info: { currentPage: number; totalPages: number }) => void;
}> = ({ title, content, pageSize, isStreaming, zoom, jumpRequest, onPaginationChange }) => {
  const blocks = useMemo(() => parseMarkdownToBlocks(content), [content]);

  const items = useMemo<PaginatedBlockItem[]>(() => {
    const out: PaginatedBlockItem[] = [];
    const firstIsH1 = blocks[0]?.kind === 'heading' && blocks[0].level === 1;

    if (!firstIsH1 && title.trim()) {
      out.push({
        key: 'md-title',
        keepWithNext: true,
        node: (
          <header className="pb-3 border-b-2 border-slate-200">
            <h1 className="text-2xl font-bold tracking-tight text-slate-950">{title.trim()}</h1>
          </header>
        ),
      });
    }

    blocks.forEach((block, idx) => {
      if (block.kind === 'hr') {
        out.push({
          key: `hr-${idx}`,
          node: <hr className="border-0 border-t border-slate-300 my-1" />,
        });
        return;
      }
      if (block.kind === 'heading') {
        const headingNode =
          block.level === 1 ? (
            <h1 className="text-2xl font-bold tracking-tight text-slate-950 pt-1 pb-1.5">
              {renderDocumentInline(block.text)}
            </h1>
          ) : block.level === 2 ? (
            <h2 className="text-[17px] font-bold text-slate-950 pt-2 pb-1 border-b border-slate-200">
              {renderDocumentInline(block.text)}
            </h2>
          ) : (
            <h3 className="text-[15px] font-semibold text-slate-900 pt-1">
              {renderDocumentInline(block.text)}
            </h3>
          );
        out.push({ key: `h-${idx}`, keepWithNext: true, node: headingNode });
        return;
      }
      if (block.kind === 'paragraph') {
        out.push({
          key: `p-${idx}`,
          node: <p className="text-slate-800">{renderDocumentInline(block.text)}</p>,
        });
        return;
      }
      if (block.kind === 'blockquote') {
        out.push({
          key: `bq-${idx}`,
          node: (
            <blockquote className="pl-3.5 pr-4 py-2.5 border-l-[3px] border-blue-600 bg-slate-50 text-slate-700 rounded-r space-y-1">
              {block.text.split('\n').map((line, lIdx) => (
                <p key={lIdx}>{renderDocumentInline(line)}</p>
              ))}
            </blockquote>
          ),
        });
        return;
      }
      if (block.kind === 'list') {
        const Tag = block.ordered ? 'ol' : 'ul';
        out.push({
          key: `list-${idx}`,
          node: (
            <Tag
              className={`${
                block.ordered ? 'list-decimal' : 'list-disc'
              } pl-6 space-y-1 text-slate-800`}
            >
              {block.items.map((item, itemIdx) => (
                <li key={itemIdx}>{renderDocumentInline(item)}</li>
              ))}
            </Tag>
          ),
        });
        return;
      }
      if (block.kind === 'code') {
        out.push({
          key: `code-${idx}`,
          node: (
            <pre className="p-3 rounded-md bg-slate-50 border border-slate-200 overflow-x-auto text-[12.5px] leading-relaxed font-mono text-slate-800">
              <code>{block.code}</code>
            </pre>
          ),
        });
        return;
      }
      if (block.kind === 'table') {
        out.push({
          key: `tbl-${idx}`,
          node: (
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-[13.5px] text-slate-800">
                <thead>
                  <tr className="bg-slate-100">
                    {block.headers.map((header, hIdx) => (
                      <th
                        key={hIdx}
                        style={{ textAlign: block.alignments[hIdx] || 'left' }}
                        className="border border-slate-300 px-3 py-2 font-semibold text-slate-950"
                      >
                        {renderDocumentInline(header)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {block.rows.map((row, rIdx) => (
                    <tr key={rIdx}>
                      {row.map((cell, cIdx) => (
                        <td
                          key={cIdx}
                          style={{ textAlign: block.alignments[cIdx] || 'left' }}
                          className="border border-slate-300 px-3 py-2 align-top"
                        >
                          {renderDocumentInline(cell)}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ),
        });
      }
    });

    return out;
  }, [blocks, title]);

  return (
    <PaginatedDocumentView
      items={items}
      pageSize={pageSize}
      variant="markdown"
      title={title}
      isStreaming={isStreaming}
      streamingLabel="Writing document..."
      testId="markdown-document-sheet"
      zoom={zoom}
      jumpRequest={jumpRequest}
      onPaginationChange={onPaginationChange}
    />
  );
};

const renderLatexNodes = (nodes: LatexInlineNode[]): React.ReactNode =>
  nodes.map((node, idx) => {
    switch (node.kind) {
      case 'text':
        return <React.Fragment key={idx}>{node.text}</React.Fragment>;
      case 'bold':
        return (
          <strong key={idx} className="font-bold text-slate-950">
            {renderLatexNodes(node.children)}
          </strong>
        );
      case 'italic':
        return (
          <em key={idx} className="italic">
            {renderLatexNodes(node.children)}
          </em>
        );
      case 'underline':
        return (
          <span key={idx} className="underline underline-offset-2">
            {renderLatexNodes(node.children)}
          </span>
        );
      case 'smallcaps':
        return (
          <span key={idx} className="uppercase tracking-wider text-[0.88em]">
            {renderLatexNodes(node.children)}
          </span>
        );
      case 'code':
        return (
          <code
            key={idx}
            className="px-1 py-0.5 rounded bg-slate-100 text-slate-900 font-mono text-[12.5px]"
          >
            {node.text}
          </code>
        );
      case 'math':
        return (
          <span
            key={idx}
            className="inline-block align-baseline"
            dangerouslySetInnerHTML={{ __html: renderLatexMathToHtml(node.tex, false) }}
          />
        );
      case 'link':
        return (
          <a
            key={idx}
            href={node.url}
            target="_blank"
            rel="noopener noreferrer"
            className="text-blue-700 hover:underline"
          >
            {renderLatexNodes(node.children)}
          </a>
        );
      case 'linebreak':
        return <br key={idx} />;
    }
  });

const renderLatexInline = (text: string) => renderLatexNodes(parseLatexInline(text));

const LatexDocumentSheet: React.FC<{
  title: string;
  content: string;
  pageSize: DocumentPageSize;
  isStreaming: boolean;
  zoom?: DocumentZoomMode;
  jumpRequest?: { page: number; nonce: number } | null;
  onPaginationChange?: (info: { currentPage: number; totalPages: number }) => void;
}> = ({ title, content, pageSize, isStreaming, zoom, jumpRequest, onPaginationChange }) => {
  const parsed = useMemo(() => parseLatexDocument(content), [content]);
  const displayTitle = parsed.title || title || 'LaTeX Document';

  const items = useMemo<PaginatedBlockItem[]>(() => {
    const out: PaginatedBlockItem[] = [];

    if (parsed.hasMaketitle) {
      out.push({
        key: 'tex-titleblock',
        keepWithNext: true,
        node: (
          <header className="text-center pb-4 border-b border-slate-200 space-y-1.5">
            <h1 className="text-[24px] font-bold tracking-tight text-slate-950 leading-snug">
              {displayTitle}
            </h1>
            {parsed.author && <div className="text-[14.5px] text-slate-700">{parsed.author}</div>}
            {parsed.date && <div className="text-[13px] text-slate-500">{parsed.date}</div>}
          </header>
        ),
      });
    }

    parsed.blocks.forEach((block, idx) => {
      if (block.kind === 'pagebreak') {
        out.push({
          key: `pb-${idx}`,
          isBreakMarkerOnly: true,
          node: null,
        });
        return;
      }
      if (block.kind === 'hr') {
        out.push({
          key: `hr-${idx}`,
          node: <hr className="border-0 border-t border-slate-300 my-1" />,
        });
        return;
      }
      if (block.kind === 'abstract') {
        out.push({
          key: `abs-${idx}`,
          node: (
            <section className="mx-3 sm:mx-6 px-5 py-3.5 bg-slate-50 border-l-2 border-slate-400 text-[13.5px] leading-relaxed">
              <div className="text-center font-bold text-[11.5px] uppercase tracking-widest text-slate-700 mb-1.5">
                Abstract
              </div>
              <p className="text-slate-800 text-justify">{renderLatexInline(block.text)}</p>
            </section>
          ),
        });
        return;
      }
      if (block.kind === 'toc') {
        if (block.entries.length === 0) return;
        out.push({
          key: `toc-${idx}`,
          node: (
            <nav className="p-4 rounded border border-slate-200 bg-slate-50/70 space-y-1.5">
              <div className="font-bold text-[14px] text-slate-900">Contents</div>
              <ul className="space-y-1 text-[13.5px] text-slate-700">
                {block.entries.map((e, eIdx) => (
                  <li
                    key={eIdx}
                    className={
                      e.level === 2
                        ? 'pl-4'
                        : e.level === 3
                        ? 'pl-8'
                        : 'font-semibold text-slate-900'
                    }
                  >
                    {e.number && <span className="mr-2 text-slate-500">{e.number}</span>}
                    {renderLatexInline(e.title)}
                  </li>
                ))}
              </ul>
            </nav>
          ),
        });
        return;
      }
      if (block.kind === 'section') {
        const Tag = block.level === 1 ? 'h2' : block.level === 2 ? 'h3' : 'h4';
        const cls =
          block.level === 1
            ? 'text-[18px] font-bold text-slate-950 pt-2'
            : block.level === 2
            ? 'text-[15.5px] font-bold text-slate-900 pt-1.5'
            : 'text-[14.5px] font-bold text-slate-900 pt-1';
        out.push({
          key: `sec-${idx}`,
          keepWithNext: true,
          node: (
            <Tag className={cls}>
              {block.number && <span className="mr-2.5 text-slate-600">{block.number}</span>}
              {renderLatexInline(block.title)}
            </Tag>
          ),
        });
        return;
      }
      if (block.kind === 'paragraph') {
        out.push({
          key: `p-${idx}`,
          node: (
            <p className={`text-slate-800 ${block.centered ? 'text-center' : 'text-justify'}`}>
              {renderLatexInline(block.text)}
            </p>
          ),
        });
        return;
      }
      if (block.kind === 'math') {
        out.push({
          key: `math-${idx}`,
          node: (
            <div
              data-testid="latex-display-math"
              className="py-1 flex items-center justify-center gap-3 overflow-x-auto"
            >
              <div
                className="flex-1 text-center overflow-x-auto"
                dangerouslySetInnerHTML={{ __html: renderLatexMathToHtml(block.tex, true) }}
              />
              {block.number !== undefined && (
                <span className="text-[13.5px] text-slate-600 shrink-0 tabular-nums">
                  ({block.number})
                </span>
              )}
            </div>
          ),
        });
        return;
      }
      if (block.kind === 'list') {
        const Tag = block.ordered ? 'ol' : 'ul';
        out.push({
          key: `list-${idx}`,
          node: (
            <Tag
              className={`${
                block.ordered ? 'list-decimal' : 'list-disc'
              } pl-6 space-y-1 text-slate-800`}
            >
              {block.items.map((item, itemIdx) => (
                <li key={itemIdx}>
                  {item.label && (
                    <strong className="font-bold text-slate-950 mr-1.5">
                      {renderLatexInline(item.label)}
                    </strong>
                  )}
                  {renderLatexInline(item.text)}
                </li>
              ))}
            </Tag>
          ),
        });
        return;
      }
      if (block.kind === 'quote') {
        out.push({
          key: `quote-${idx}`,
          node: (
            <blockquote className="mx-4 pl-4 py-1.5 border-l-2 border-slate-400 text-slate-700 italic">
              {renderLatexInline(block.text)}
            </blockquote>
          ),
        });
        return;
      }
      if (block.kind === 'callout') {
        out.push({
          key: `callout-${idx}`,
          node: (
            <div
              className={`px-4 py-2.5 border-l-[2.5px] ${
                block.isProof
                  ? 'border-slate-300 bg-transparent'
                  : 'border-slate-800 bg-slate-50/90'
              }`}
            >
              <span className="font-bold text-slate-950">
                {block.label}
                {block.title && <> ({renderLatexInline(block.title)})</>}.{' '}
              </span>
              <span className={block.isProof ? 'text-slate-800' : 'italic text-slate-800'}>
                {renderLatexInline(block.body)}
              </span>
              {block.isProof && (
                <span className="float-right text-slate-600 not-italic" aria-hidden="true">
                  &#9633;
                </span>
              )}
            </div>
          ),
        });
        return;
      }
      if (block.kind === 'code') {
        out.push({
          key: `code-${idx}`,
          node: (
            <pre className="p-3 rounded bg-slate-50 border border-slate-200 overflow-x-auto text-[12.5px] leading-relaxed font-mono text-slate-800">
              <code>{block.code}</code>
            </pre>
          ),
        });
        return;
      }
      if (block.kind === 'table') {
        out.push({
          key: `tbl-${idx}`,
          node: (
            <figure className="space-y-2 overflow-x-auto">
              {block.caption && (
                <figcaption className="text-center text-[13px] italic text-slate-600">
                  {renderLatexInline(block.caption)}
                </figcaption>
              )}
              <table className="w-full border-collapse text-[13.5px] text-slate-800 border-y-[1.5px] border-slate-900">
                <thead>
                  <tr className="border-b border-slate-700">
                    {block.headers.map((header, hIdx) => (
                      <th
                        key={hIdx}
                        style={{ textAlign: block.alignments[hIdx] || 'left' }}
                        className="px-3 py-2 font-bold text-slate-950"
                      >
                        {renderLatexInline(header)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {block.rows.map((row, rIdx) => (
                    <tr key={rIdx} className="border-b border-slate-200/80 last:border-b-0">
                      {row.map((cell, cIdx) => (
                        <td
                          key={cIdx}
                          style={{ textAlign: block.alignments[cIdx] || 'left' }}
                          className="px-3 py-2 align-top"
                        >
                          {renderLatexInline(cell)}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </figure>
          ),
        });
      }
    });

    return out;
  }, [parsed, displayTitle]);

  return (
    <PaginatedDocumentView
      items={items}
      pageSize={pageSize}
      variant="latex"
      title={displayTitle}
      isStreaming={isStreaming}
      streamingLabel="Typesetting LaTeX..."
      testId="latex-document-sheet"
      zoom={zoom}
      jumpRequest={jumpRequest}
      onPaginationChange={onPaginationChange}
    />
  );
};

const ZOOM_STEPS: DocumentZoomMode[] = [0.75, 1, 1.25, 1.5];

export const ArtifactStudio: React.FC<ArtifactStudioProps> = ({
  artifact,
  versions,
  selectedVersionIndex,
  onSelectVersion,
  onRestoreVersion,
  onSaveArtifactEdit,
  onChangeArtifactType,
  onRunInlineEdit,
  allArtifacts,
  onSelectArtifact,
  onSaveToWorkspace,
  onFixErrorInChat,
  activeModel,
  workspaceFiles = {},
  theme = 'dark',
  isStreamActive = false,
}) => {
  const [viewTab, setViewTab] = useState<ViewTab>('preview');
  const [viewport, setViewport] = useState<ViewportSize>('desktop');
  const [copied, setCopied] = useState(false);
  const [savedToast, setSavedToast] = useState(false);
  const [pageSize, setPageSize] = useState<DocumentPageSize>('letter');
  const [zoom, setZoom] = useState<DocumentZoomMode>('fit');
  const [pageInfo, setPageInfo] = useState<{ currentPage: number; totalPages: number }>({
    currentPage: 1,
    totalPages: 1,
  });
  const [jumpRequest, setJumpRequest] = useState<{ page: number; nonce: number } | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [diffBaseIdx, setDiffBaseIdx] = useState<number>(0);
  const [diffTargetIdx, setDiffTargetIdx] = useState<number>(0);
  const [diffLayout, setDiffLayout] = useState<'split' | 'unified' | 'visual'>('split');
  const [diffChangesOnly, setDiffChangesOnly] = useState(false);
  const [editDraft, setEditDraft] = useState<string | null>(null);
  const [exportToast, setExportToast] = useState<'pdf' | 'docx' | null>(null);
  const [pdfExporting, setPdfExporting] = useState(false);
  const [latexCompileError, setLatexCompileError] = useState<string | null>(null);
  const [dismissedLatexError, setDismissedLatexError] = useState(false);
  const [sandboxReady, setSandboxReady] = useState(false);
  const [runtimeError, setRuntimeError] = useState<string | null>(null);
  const [consoleLogs, setConsoleLogs] = useState<ConsoleEntry[]>([]);
  const [consoleOpen, setConsoleOpen] = useState(false);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [renderedMermaidSvg, setRenderedMermaidSvg] = useState<string | null>(null);
  const [inlineSelection, setInlineSelection] = useState<StudioSelectionRange | null>(null);
  const [inlineInstruction, setInlineInstruction] = useState('');
  const [inlineApplying, setInlineApplying] = useState(false);
  const [inlineError, setInlineError] = useState<string | null>(null);
  const [inlineProposal, setInlineProposal] = useState<StudioInlineEditResult | null>(null);
  const [inlineFocusNonce, setInlineFocusNonce] = useState(0);

  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const historyMenuRef = useRef<HTMLDivElement | null>(null);
  const inlineAbortRef = useRef<AbortController | null>(null);

  // Reset edit draft, inline edit state, & compile error when switching artifact or version
  useEffect(() => {
    inlineAbortRef.current?.abort();
    setEditDraft(null);
    setLatexCompileError(null);
    setDismissedLatexError(false);
    setInlineSelection(null);
    setInlineInstruction('');
    setInlineApplying(false);
    setInlineError(null);
    setInlineProposal(null);
  }, [artifact?.id, selectedVersionIndex, versions.length]);

  // Keep Diff base/target indices in bounds and sensible when version changes
  useEffect(() => {
    if (versions.length < 2) {
      setDiffBaseIdx(0);
      setDiffTargetIdx(0);
      return;
    }
    const target = Math.min(Math.max(1, selectedVersionIndex), versions.length - 1);
    const base = Math.max(0, target - 1);
    setDiffTargetIdx(target);
    setDiffBaseIdx(base);
  }, [artifact?.id, selectedVersionIndex, versions.length]);

  // Close history popover on outside click
  useEffect(() => {
    if (!historyOpen) return;
    const onMouseDown = (e: MouseEvent) => {
      if (historyMenuRef.current && !historyMenuRef.current.contains(e.target as Node)) {
        setHistoryOpen(false);
      }
    };
    document.addEventListener('mousedown', onMouseDown);
    return () => document.removeEventListener('mousedown', onMouseDown);
  }, [historyOpen]);

  const handlePaginationChange = useCallback(
    (info: { currentPage: number; totalPages: number }) => {
      setPageInfo((prev) =>
        prev.currentPage === info.currentPage && prev.totalPages === info.totalPages ? prev : info
      );
    },
    []
  );

  const flatWorkspaceFiles = useMemo(() => {
    const out: Record<string, string> = {};
    for (const [path, file] of Object.entries(workspaceFiles)) {
      out[path] = file.content;
    }
    return out;
  }, [workspaceFiles]);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (!iframeRef.current?.contentWindow || event.source !== iframeRef.current.contentWindow) {
        return;
      }
      const data = event.data;
      if (!data || data.source !== 'foundry-sandbox') return;
      if (data.type === 'PREVIEW_READY') {
        setSandboxReady(true);
      } else if (data.type === 'PREVIEW_OK') {
        setRuntimeError(null);
      } else if (data.type === 'PREVIEW_ERROR') {
        setRuntimeError(String(data.message || 'Unknown preview error'));
        setConsoleLogs((prev) => [
          ...prev.slice(-49),
          { id: Date.now() + Math.random(), level: 'error', message: String(data.message || 'Error') },
        ]);
      } else if (data.type === 'PREVIEW_CONSOLE') {
        setConsoleLogs((prev) => [
          ...prev.slice(-49),
          {
            id: Date.now() + Math.random(),
            level: data.level || 'log',
            message: String(data.message || ''),
          },
        ]);
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, []);

  // Reset sandboxReady whenever a React artifact enters streaming state (iframe unmounts)
  useEffect(() => {
    if (!artifact || artifact.type !== 'react' || artifact.isStreaming || viewTab !== 'preview') {
      setSandboxReady(false);
    }
  }, [artifact?.id, artifact?.isStreaming, artifact?.type, viewTab]);

  const sendArtifactToIframe = useCallback(() => {
    if (!artifact || artifact.type !== 'react' || artifact.isStreaming || viewTab !== 'preview') return;
    if (!iframeRef.current?.contentWindow) return;
    iframeRef.current.contentWindow.postMessage(
      {
        type: 'RENDER_ARTIFACT',
        artifactType: 'react',
        content: artifact.content,
        workspaceFiles: flatWorkspaceFiles,
      },
      '*'
    );
  }, [artifact, viewTab, flatWorkspaceFiles]);

  // Push code & workspace modules to sandbox iframe once React artifact finishes streaming or changes
  useEffect(() => {
    if (!sandboxReady) return;
    const timer = setTimeout(sendArtifactToIframe, 15);
    return () => clearTimeout(timer);
  }, [sandboxReady, sendArtifactToIframe, reloadNonce]);

  if (!artifact) {
    return (
      <div className="h-full flex flex-col items-center justify-center p-8 text-center bg-white dark:bg-[#0E0E11]">
        <div className="w-11 h-11 rounded-2xl border border-zinc-200/80 dark:border-white/[0.08] bg-zinc-50 dark:bg-[#16161A] flex items-center justify-center mb-4">
          <Layers className="w-5 h-5 text-zinc-500 dark:text-zinc-400" />
        </div>
        <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100 mb-1.5">
          Artifact Studio
        </h2>
        <p className="text-xs text-zinc-500 dark:text-zinc-400 max-w-xs leading-relaxed">
          Interactive React apps, HTML pages, Mermaid diagrams, SVG graphics, and documents render live right here.
        </p>
      </div>
    );
  }

  const effectiveContent = editDraft ?? artifact.content;
  const hasUnsavedEdit = editDraft !== null && editDraft !== artifact.content;
  const effectiveArtifact: ParsedArtifact = hasUnsavedEdit
    ? { ...artifact, content: effectiveContent }
    : artifact;

  const isLatexArtifact =
    artifact.type === 'latex' ||
    (artifact.type === 'document' && isLatexDocumentContent(effectiveContent));

  const isHtmlDocArtifact =
    artifact.type === 'document' && !isLatexArtifact && isHtmlDocumentContent(effectiveContent);

  const isPaginatedDocument =
    isLatexArtifact || (artifact.type === 'document' && !isHtmlDocArtifact);

  const supportsSplitEditor =
    isLatexArtifact || artifact.type === 'document' || artifact.type === 'markdown';

  const isDocumentExportable =
    artifact.type === 'latex' ||
    artifact.type === 'document' ||
    artifact.type === 'markdown' ||
    artifact.type === 'html';

  const hasMultipleVersions = versions.length > 1;
  const safeBaseIdx = Math.min(Math.max(0, diffBaseIdx), Math.max(0, versions.length - 1));
  const safeTargetIdx = Math.min(Math.max(0, diffTargetIdx), Math.max(0, versions.length - 1));
  const diffBaseVersion = versions[safeBaseIdx] || null;
  const diffTargetVersion = versions[safeTargetIdx] || null;
  const diffLines =
    diffBaseVersion && diffTargetVersion
      ? computeLineDiff(diffBaseVersion.artifact.content, diffTargetVersion.artifact.content)
      : [];
  const diffSummary =
    diffBaseVersion && diffTargetVersion
      ? summarizeVersionDiff(diffBaseVersion.artifact.content, diffTargetVersion.artifact.content)
      : { added: 0, removed: 0, unchanged: 0 };

  const latexSyntaxIssues =
    isLatexArtifact && !artifact.isStreaming ? validateLatexSyntax(effectiveContent) : [];

  const latexDiagnosticMessage = latexCompileError
    ? `LaTeX compiler error:\n${latexCompileError}`
    : latexSyntaxIssues.length > 0
    ? latexSyntaxIssues.map((iss) => `Line ${iss.line}: ${iss.message}`).join('\n')
    : null;

  const modelShortName = activeModel.split(':')[0] || 'model';

  const handleCopy = () => {
    navigator.clipboard.writeText(effectiveContent).catch(() => {});
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  };

  const handleDownload = () => {
    if (artifact.type === 'mermaid' && renderedMermaidSvg) {
      const blob = new Blob([renderedMermaidSvg], { type: 'image/svg+xml;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${artifact.id || 'diagram'}.svg`;
      a.click();
      URL.revokeObjectURL(url);
      return;
    }

    const ext = getExtensionForArtifact(artifact, {
      isLatex: isLatexArtifact,
      isHtmlDoc: isHtmlDocArtifact,
    });
    const downloadPayload =
      artifact.type === 'svg' ? normalizeSvgMarkup(effectiveContent) : effectiveContent;
    const blob = new Blob([downloadPayload], {
      type: artifact.type === 'svg' ? 'image/svg+xml;charset=utf-8' : 'text/plain;charset=utf-8',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${artifact.id || 'artifact'}.${ext}`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const documentExportPayload = {
    title: artifact.title || 'Document',
    content: effectiveContent,
    format: isLatexArtifact
      ? ('latex' as const)
      : artifact.type === 'html' || isHtmlDocArtifact
      ? ('html' as const)
      : ('markdown' as const),
    pageSize,
  };

  const handleDownloadPdf = async () => {
    if (pdfExporting) return;
    setPdfExporting(true);
    setLatexCompileError(null);
    try {
      const res = await downloadSmartPdfDocument(documentExportPayload);
      if (res.compileError) {
        setLatexCompileError(res.compileError);
        setDismissedLatexError(false);
      }
      setExportToast('pdf');
      setTimeout(() => setExportToast((curr) => (curr === 'pdf' ? null : curr)), 1600);
    } finally {
      setPdfExporting(false);
    }
  };

  const handleDownloadDocx = async () => {
    await downloadDocxDocument(documentExportPayload);
    setExportToast('docx');
    setTimeout(() => setExportToast((curr) => (curr === 'docx' ? null : curr)), 1600);
  };

  const handlePrint = () => {
    printDocument(documentExportPayload);
  };

  const handleSaveFile = () => {
    onSaveToWorkspace(effectiveArtifact);
    setSavedToast(true);
    setTimeout(() => setSavedToast(false), 1800);
  };

  const handleCommitEdit = () => {
    if (!hasUnsavedEdit || !onSaveArtifactEdit) return;
    onSaveArtifactEdit(effectiveContent);
    setEditDraft(null);
  };

  const handleCodeSelectionChange = (sel: CodeEditorSelection | null) => {
    if (artifact.isStreaming || !onSaveArtifactEdit || !onRunInlineEdit) return;
    if (inlineApplying || inlineProposal) return;
    if (!sel) {
      if (!inlineInstruction.trim()) {
        setInlineSelection(null);
        setInlineError(null);
      }
      return;
    }
    setInlineSelection({
      from: sel.from,
      to: sel.to,
      startLine: sel.startLine,
      endLine: sel.endLine,
      selectedText: sel.text,
      source: 'code',
    });
    setInlineError(null);
  };

  const handlePreviewSelectionMouseUp = () => {
    if (artifact.isStreaming || !onSaveArtifactEdit || !onRunInlineEdit) return;
    if (inlineApplying || inlineProposal) return;
    const rawText = window.getSelection()?.toString() || '';
    if (rawText.trim().length < 2) return;
    const mapped = resolvePreviewSelectionToSource(effectiveContent, rawText);
    if (mapped) {
      setInlineSelection(mapped);
      setInlineError(null);
    }
  };

  const handleDismissInlineEdit = () => {
    inlineAbortRef.current?.abort();
    setInlineApplying(false);
    setInlineSelection(null);
    setInlineInstruction('');
    setInlineError(null);
    setInlineProposal(null);
  };

  const handleSubmitInlineEdit = async (instructionOverride?: string) => {
    if (!inlineSelection || !onRunInlineEdit || inlineApplying) return;
    const prompt = (instructionOverride ?? inlineInstruction).trim();
    if (!prompt) return;

    inlineAbortRef.current?.abort();
    const controller = new AbortController();
    inlineAbortRef.current = controller;

    setInlineApplying(true);
    setInlineError(null);
    setInlineProposal(null);
    try {
      const result = await onRunInlineEdit({
        fullContent: effectiveContent,
        selection: inlineSelection,
        instruction: prompt,
        artifact: effectiveArtifact,
        signal: controller.signal,
      });
      if (!controller.signal.aborted) {
        setInlineProposal(result);
      }
    } catch (err) {
      if ((err as Error)?.name !== 'AbortError' && !controller.signal.aborted) {
        setInlineError(err instanceof Error ? err.message : 'Inline edit failed.');
      }
    } finally {
      if (!controller.signal.aborted) {
        setInlineApplying(false);
      }
    }
  };

  const handleAcceptInlineEdit = () => {
    if (!inlineProposal || !onSaveArtifactEdit) return;
    onSaveArtifactEdit(inlineProposal.updatedContent);
    setEditDraft(null);
    handleDismissInlineEdit();
  };

  const handleReload = () => {
    setRuntimeError(null);
    setConsoleLogs([]);
    setSandboxReady(false);
    setReloadNonce((n) => n + 1);
  };

  const triggerJumpToPage = (targetPage: number) => {
    const clamped = Math.min(Math.max(1, targetPage), Math.max(1, pageInfo.totalPages));
    setJumpRequest((prev) => ({ page: clamped, nonce: (prev?.nonce ?? 0) + 1 }));
  };

  const stepZoom = (direction: -1 | 1) => {
    const currentNum = zoom === 'fit' ? 1 : zoom;
    const idx = ZOOM_STEPS.findIndex((z) => z === currentNum);
    const nextIdx =
      idx === -1
        ? direction > 0
          ? 2
          : 0
        : Math.min(ZOOM_STEPS.length - 1, Math.max(0, idx + direction));
    setZoom(ZOOM_STEPS[nextIdx]);
  };

  const viewportWidthClass =
    viewport === 'mobile'
      ? 'w-[390px] max-w-full border-x border-zinc-200 dark:border-white/[0.08] shadow-sm'
      : viewport === 'tablet'
      ? 'w-[768px] max-w-full border-x border-zinc-200 dark:border-white/[0.08] shadow-sm'
      : 'w-full';

  const currentVersionObj = versions[selectedVersionIndex] || versions[versions.length - 1];
  const currentVersionNumber = currentVersionObj?.version ?? 1;

  const renderPaginatedDocPreview = () => {
    if (isLatexArtifact) {
      return (
        <LatexDocumentSheet
          title={artifact.title}
          content={effectiveContent}
          pageSize={pageSize}
          isStreaming={artifact.isStreaming}
          zoom={zoom}
          jumpRequest={jumpRequest}
          onPaginationChange={handlePaginationChange}
        />
      );
    }
    if (isHtmlDocArtifact) {
      return (
        <div
          data-testid="document-paper-preview"
          className="w-full h-full overflow-y-auto p-6 sm:p-8 bg-zinc-200/70 dark:bg-[#09090B] flex flex-col items-center"
        >
          <div
            className={`w-full ${
              pageSize === 'a4' ? 'max-w-[794px]' : 'max-w-[816px]'
            } shrink-0 min-h-[760px] bg-white rounded-sm shadow-lg border border-zinc-300/80 dark:border-white/[0.08] overflow-hidden flex flex-col`}
          >
            <iframe
              key={`doc-${pageSize}-${artifact.id}-${reloadNonce}`}
              srcDoc={buildPrintableHtmlDocument(documentExportPayload)}
              title={artifact.title}
              sandbox=""
              className="w-full flex-1 min-h-[760px] border-0 bg-white"
            />
          </div>
        </div>
      );
    }
    if (artifact.type === 'markdown') {
      return (
        <div className="w-full h-full overflow-y-auto p-8 bg-white dark:bg-[#0E0E11]">
          <div className="max-w-2xl mx-auto">
            <MarkdownRenderer text={effectiveContent} theme={theme} />
          </div>
        </div>
      );
    }
    return (
      <MarkdownDocumentSheet
        title={artifact.title}
        content={effectiveContent}
        pageSize={pageSize}
        isStreaming={artifact.isStreaming}
        zoom={zoom}
        jumpRequest={jumpRequest}
        onPaginationChange={handlePaginationChange}
      />
    );
  };

  return (
    <div className="h-full flex flex-col bg-white dark:bg-[#0E0E11]">
      {/* Studio Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 border-b border-zinc-200/80 dark:border-white/[0.07] bg-zinc-50/70 dark:bg-[#0E0E11]">
        <div className="flex items-center gap-2 min-w-0">
          {allArtifacts.length > 1 ? (
            <select
              aria-label="Select artifact"
              data-testid="artifact-switcher-select"
              value={artifact.id}
              onChange={(e) => onSelectArtifact(e.target.value)}
              className="text-xs font-semibold bg-white dark:bg-[#18181B] border border-zinc-200 dark:border-white/[0.09] rounded-lg px-2.5 py-1.5 text-zinc-900 dark:text-zinc-100 max-w-[180px] truncate"
            >
              {allArtifacts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.title}
                </option>
              ))}
            </select>
          ) : (
            <span className="text-xs font-semibold text-zinc-900 dark:text-zinc-100 truncate max-w-[200px]">
              {artifact.title}
            </span>
          )}

          {onChangeArtifactType && !artifact.isStreaming && (
            <select
              aria-label="Artifact format"
              data-testid="artifact-format-select"
              title="Switch artifact renderer format (creates an undoable version)"
              value={artifact.type}
              onChange={(e) => onChangeArtifactType(artifact.id, e.target.value as ArtifactType)}
              className="text-xs font-mono bg-white dark:bg-[#18181B] border border-zinc-200 dark:border-white/[0.08] rounded-lg px-2 py-1 text-zinc-700 dark:text-zinc-200 hover:border-zinc-300 dark:hover:border-white/[0.16] transition-colors cursor-pointer shrink-0"
            >
              {ARTIFACT_FORMAT_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          )}

          {/* Version History Popover */}
          {versions.length > 0 && (
            <div ref={historyMenuRef} className="relative">
              <button
                type="button"
                data-testid="artifact-history-btn"
                aria-label="Artifact version history"
                aria-expanded={historyOpen}
                onClick={() => setHistoryOpen((v) => !v)}
                className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg text-xs font-mono border transition-colors whitespace-nowrap shrink-0 ${
                  historyOpen
                    ? 'border-zinc-400 dark:border-white/25 bg-zinc-100 dark:bg-white/[0.1] text-zinc-900 dark:text-zinc-100'
                    : 'border-zinc-200 dark:border-white/[0.08] bg-white dark:bg-white/[0.04] text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-white/[0.08]'
                }`}
              >
                <History className="w-3 h-3" />
                <span>v{currentVersionNumber}</span>
                {versions.length > 1 && (
                  <span className="text-[10px] text-zinc-400">({versions.length})</span>
                )}
              </button>

              {historyOpen && (
                <div
                  data-testid="artifact-history-popover"
                  className="absolute left-0 top-full mt-1.5 z-40 w-80 max-w-[88vw] rounded-2xl border border-zinc-200 dark:border-white/[0.1] bg-white dark:bg-[#18181B] shadow-2xl overflow-hidden"
                >
                  <div className="px-3.5 py-2.5 border-b border-zinc-200/80 dark:border-white/[0.07] flex items-center justify-between">
                    <span className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                      Version History ({versions.length})
                    </span>
                    {hasMultipleVersions && (
                      <button
                        type="button"
                        onClick={() => {
                          setViewTab('diff');
                          setHistoryOpen(false);
                        }}
                        className="text-[11px] font-medium text-zinc-600 dark:text-zinc-300 hover:text-zinc-900 dark:hover:text-white hover:underline"
                      >
                        Compare Diff
                      </button>
                    )}
                  </div>
                  <div className="max-h-64 overflow-y-auto divide-y divide-zinc-100 dark:divide-white/[0.06]">
                    {[...versions]
                      .map((v, idx) => ({ v, idx }))
                      .reverse()
                      .map(({ v, idx }) => {
                        const isSelected = idx === selectedVersionIndex;
                        const isLatest = idx === versions.length - 1;
                        const prevContent = idx > 0 ? versions[idx - 1].artifact.content : null;
                        const delta =
                          prevContent !== null
                            ? summarizeVersionDiff(prevContent, v.artifact.content)
                            : null;
                        const lineCount = v.artifact.content.split('\n').length;
                        const timeLabel = new Date(v.timestamp).toLocaleTimeString([], {
                          hour: '2-digit',
                          minute: '2-digit',
                        });
                        const sourceLabel =
                          v.source === 'edit'
                            ? 'Edited'
                            : v.source === 'restore'
                            ? 'Restored'
                            : 'Model';

                        return (
                          <div
                            key={`${v.version}-${v.timestamp}`}
                            className={`px-3.5 py-2.5 flex items-center justify-between gap-2 transition-colors ${
                              isSelected
                                ? 'bg-zinc-100 dark:bg-white/[0.07]'
                                : 'hover:bg-zinc-50 dark:hover:bg-white/[0.04]'
                            }`}
                          >
                            <button
                              type="button"
                              onClick={() => {
                                onSelectVersion(idx);
                                setHistoryOpen(false);
                              }}
                              className="flex-1 min-w-0 text-left"
                            >
                              <div className="flex items-center gap-1.5 text-xs">
                                <span className="font-mono font-semibold text-zinc-900 dark:text-zinc-100">
                                  v{v.version}
                                </span>
                                <span className="text-[10.5px] px-1.5 py-0.5 rounded bg-zinc-100 dark:bg-white/[0.06] text-zinc-600 dark:text-zinc-300">
                                  {v.label || sourceLabel}
                                </span>
                                {isLatest && (
                                  <span className="text-[10px] font-medium text-emerald-600 dark:text-emerald-400">
                                    Latest
                                  </span>
                                )}
                              </div>
                              <div className="mt-0.5 flex items-center gap-2 text-[11px] font-mono text-zinc-400 tabular-nums">
                                <span>{timeLabel}</span>
                                <span>·</span>
                                <span>{lineCount}L</span>
                                {delta && (delta.added > 0 || delta.removed > 0) && (
                                  <>
                                    <span>·</span>
                                    <span className="text-emerald-600 dark:text-emerald-400">
                                      +{delta.added}
                                    </span>
                                    <span className="text-red-500 dark:text-red-400">
                                      -{delta.removed}
                                    </span>
                                  </>
                                )}
                              </div>
                            </button>

                            {!isLatest && onRestoreVersion && (
                              <button
                                type="button"
                                data-testid={`restore-version-${v.version}`}
                                onClick={() => {
                                  onRestoreVersion(idx);
                                  setHistoryOpen(false);
                                }}
                                aria-label={`Restore version ${v.version}`}
                                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-medium border border-zinc-200 dark:border-white/[0.1] bg-white dark:bg-white/[0.04] text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-white/[0.08] shrink-0"
                              >
                                <RotateCcw className="w-3 h-3" />
                                Restore
                              </button>
                            )}
                          </div>
                        );
                      })}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Preview | Split | Code | Diff segmented control */}
          <div className="inline-flex items-center p-0.5 rounded-lg bg-zinc-200/60 dark:bg-white/[0.05] ml-0.5">
            <button
              type="button"
              onClick={() => setViewTab('preview')}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                viewTab === 'preview'
                  ? 'bg-white dark:bg-white/[0.12] text-zinc-900 dark:text-zinc-50 shadow-xs'
                  : 'text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200'
              }`}
            >
              <Eye className="w-3.5 h-3.5" />
              Preview
            </button>
            {supportsSplitEditor && !artifact.isStreaming && (
              <button
                type="button"
                data-testid="artifact-split-tab"
                onClick={() => setViewTab('split')}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  viewTab === 'split'
                    ? 'bg-white dark:bg-white/[0.12] text-zinc-900 dark:text-zinc-50 shadow-xs'
                    : 'text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200'
                }`}
              >
                <Columns2 className="w-3.5 h-3.5" />
                Split
              </button>
            )}
            <button
              type="button"
              onClick={() => setViewTab('code')}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                viewTab === 'code'
                  ? 'bg-white dark:bg-white/[0.12] text-zinc-900 dark:text-zinc-50 shadow-xs'
                  : 'text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200'
              }`}
            >
              <Code2 className="w-3.5 h-3.5" />
              Code
            </button>
            {hasMultipleVersions && (
              <button
                type="button"
                data-testid="artifact-diff-tab"
                onClick={() => setViewTab('diff')}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  viewTab === 'diff'
                    ? 'bg-white dark:bg-white/[0.12] text-zinc-900 dark:text-zinc-50 shadow-xs'
                    : 'text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200'
                }`}
              >
                <FileDiff className="w-3.5 h-3.5" />
                Diff
              </button>
            )}
          </div>
        </div>

        {/* Right Controls */}
        <div className="flex items-center gap-1.5 shrink-0">
          {hasUnsavedEdit && onSaveArtifactEdit && (
            <div className="inline-flex items-center gap-1 mr-1">
              <button
                type="button"
                onClick={() => setEditDraft(null)}
                className="px-2 py-1 rounded-md text-xs text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100 transition-colors"
              >
                Discard
              </button>
              <button
                type="button"
                data-testid="artifact-save-version-btn"
                onClick={handleCommitEdit}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium bg-emerald-600 hover:bg-emerald-500 text-white transition-colors whitespace-nowrap shrink-0"
              >
                <Save className="w-3.5 h-3.5" />
                Save Version
              </button>
            </div>
          )}

          {viewTab === 'preview' && (artifact.type === 'react' || artifact.type === 'html') && (
            <div className="hidden sm:inline-flex items-center p-0.5 rounded-lg bg-zinc-200/60 dark:bg-white/[0.05] mr-1">
              <button
                type="button"
                onClick={() => setViewport('desktop')}
                aria-label="Desktop preview"
                className={`p-1 rounded-md ${
                  viewport === 'desktop'
                    ? 'bg-white dark:bg-white/[0.12] text-zinc-900 dark:text-zinc-50'
                    : 'text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-200'
                }`}
              >
                <Monitor className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setViewport('tablet')}
                aria-label="Tablet preview"
                className={`p-1 rounded-md ${
                  viewport === 'tablet'
                    ? 'bg-white dark:bg-white/[0.12] text-zinc-900 dark:text-zinc-50'
                    : 'text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-200'
                }`}
              >
                <Tablet className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setViewport('mobile')}
                aria-label="Mobile preview"
                className={`p-1 rounded-md ${
                  viewport === 'mobile'
                    ? 'bg-white dark:bg-white/[0.12] text-zinc-900 dark:text-zinc-50'
                    : 'text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-200'
                }`}
              >
                <Smartphone className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {viewTab === 'preview' && (artifact.type === 'react' || artifact.type === 'html') && (
            <button
              type="button"
              onClick={handleReload}
              aria-label="Reload preview"
              className="p-1.5 rounded-lg text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100 hover:bg-zinc-200/60 dark:hover:bg-white/[0.06] transition-colors"
            >
              <RefreshCw className="w-3.5 h-3.5" />
            </button>
          )}

          {isDocumentExportable && !artifact.isStreaming && (
            <>
              <select
                aria-label="Page size"
                value={pageSize}
                onChange={(e) => setPageSize(e.target.value as DocumentPageSize)}
                className="text-xs font-mono bg-white dark:bg-[#18181B] border border-zinc-200 dark:border-white/[0.09] rounded-lg px-1.5 py-1 text-zinc-700 dark:text-zinc-300"
              >
                <option value="letter">Letter</option>
                <option value="a4">A4</option>
              </select>

              <button
                type="button"
                data-testid="artifact-print-btn"
                onClick={handlePrint}
                aria-label="Print document"
                title="Print or Save as PDF via browser print"
                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-xs font-medium text-zinc-700 dark:text-zinc-300 bg-white dark:bg-white/[0.04] border border-zinc-200 dark:border-white/[0.08] hover:bg-zinc-100 dark:hover:bg-white/[0.08] transition-colors whitespace-nowrap shrink-0"
              >
                <Printer className="w-3.5 h-3.5" />
                <span className="hidden xl:inline">Print</span>
              </button>

              <button
                type="button"
                data-testid="artifact-pdf-btn"
                onClick={handleDownloadPdf}
                disabled={pdfExporting}
                aria-label="Download PDF"
                title={
                  isLatexArtifact
                    ? 'Compile & download PDF (uses local TeX engine if installed, else built-in PDF)'
                    : 'Download PDF'
                }
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium bg-zinc-900 hover:bg-zinc-800 dark:bg-zinc-100 dark:hover:bg-white disabled:opacity-60 text-white dark:text-zinc-950 transition-colors whitespace-nowrap shrink-0"
              >
                {exportToast === 'pdf' ? (
                  <Check className="w-3.5 h-3.5" />
                ) : (
                  <FileDown className="w-3.5 h-3.5" />
                )}
                {pdfExporting ? 'PDF...' : 'PDF'}
              </button>

              <button
                type="button"
                data-testid="artifact-docx-btn"
                onClick={handleDownloadDocx}
                aria-label="Download Word document"
                title="Download Word (.docx)"
                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-xs font-medium text-zinc-700 dark:text-zinc-300 bg-white dark:bg-white/[0.04] border border-zinc-200 dark:border-white/[0.08] hover:bg-zinc-100 dark:hover:bg-white/[0.08] transition-colors whitespace-nowrap shrink-0"
              >
                {exportToast === 'docx' ? (
                  <Check className="w-3.5 h-3.5 text-emerald-500" />
                ) : (
                  <FileText className="w-3.5 h-3.5" />
                )}
                DOCX
              </button>
            </>
          )}

          <button
            type="button"
            onClick={handleSaveFile}
            aria-label="Save artifact to workspace"
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium text-zinc-700 dark:text-zinc-300 bg-white dark:bg-white/[0.04] border border-zinc-200 dark:border-white/[0.08] hover:bg-zinc-100 dark:hover:bg-white/[0.08] transition-colors whitespace-nowrap shrink-0"
          >
            {savedToast ? <Check className="w-3.5 h-3.5 text-emerald-500" /> : <FolderPlus className="w-3.5 h-3.5" />}
            {savedToast ? 'Saved' : 'Save File'}
          </button>

          <button
            type="button"
            onClick={handleCopy}
            aria-label="Copy artifact code"
            className="p-1.5 rounded-lg text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100 hover:bg-zinc-200/60 dark:hover:bg-white/[0.06] transition-colors"
          >
            {copied ? <Check className="w-3.5 h-3.5 text-emerald-500" /> : <Copy className="w-3.5 h-3.5" />}
          </button>

          <button
            type="button"
            onClick={handleDownload}
            aria-label="Download artifact"
            title="Download source file"
            className="p-1.5 rounded-lg text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100 hover:bg-zinc-200/60 dark:hover:bg-white/[0.06] transition-colors"
          >
            <Download className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Document Studio Sub-Toolbar: Page Counter / Jump + Zoom */}
      {isPaginatedDocument && (viewTab === 'preview' || viewTab === 'split') && !artifact.isStreaming && (
        <div
          data-testid="document-studio-controls"
          className="shrink-0 px-4 py-1.5 border-b border-zinc-200/80 dark:border-white/[0.07] bg-white dark:bg-[#131317] flex flex-wrap items-center justify-between gap-2 text-xs"
        >
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => triggerJumpToPage(pageInfo.currentPage - 1)}
              disabled={pageInfo.currentPage <= 1}
              aria-label="Previous page"
              className="p-1 rounded text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100 disabled:opacity-35 hover:bg-zinc-100 dark:hover:bg-white/[0.06] transition-colors"
            >
              <ChevronLeft className="w-3.5 h-3.5" />
            </button>
            <select
              aria-label="Jump to page"
              data-testid="document-page-jump"
              value={pageInfo.currentPage}
              onChange={(e) => triggerJumpToPage(Number(e.target.value))}
              className="text-xs font-mono tabular-nums bg-zinc-50 dark:bg-[#18181B] border border-zinc-200 dark:border-white/[0.09] rounded-md px-2 py-0.5 text-zinc-700 dark:text-zinc-200"
            >
              {Array.from({ length: Math.max(1, pageInfo.totalPages) }, (_, idx) => (
                <option key={idx + 1} value={idx + 1}>
                  Page {idx + 1} of {Math.max(1, pageInfo.totalPages)}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => triggerJumpToPage(pageInfo.currentPage + 1)}
              disabled={pageInfo.currentPage >= pageInfo.totalPages}
              aria-label="Next page"
              className="p-1 rounded text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100 disabled:opacity-35 hover:bg-zinc-100 dark:hover:bg-white/[0.06] transition-colors"
            >
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => stepZoom(-1)}
              aria-label="Zoom out"
              className="p-1 rounded text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-white/[0.06] transition-colors"
            >
              <ZoomOut className="w-3.5 h-3.5" />
            </button>
            <select
              aria-label="Document zoom"
              data-testid="document-zoom-select"
              value={String(zoom)}
              onChange={(e) => {
                const raw = e.target.value;
                setZoom(raw === 'fit' ? 'fit' : (Number(raw) as DocumentZoomMode));
              }}
              className="text-xs font-mono tabular-nums bg-zinc-50 dark:bg-[#18181B] border border-zinc-200 dark:border-white/[0.09] rounded-md px-2 py-0.5 text-zinc-700 dark:text-zinc-200"
            >
              <option value="fit">Fit</option>
              <option value="0.75">75%</option>
              <option value="1">100%</option>
              <option value="1.25">125%</option>
              <option value="1.5">150%</option>
            </select>
            <button
              type="button"
              onClick={() => stepZoom(1)}
              aria-label="Zoom in"
              className="p-1 rounded text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-white/[0.06] transition-colors"
            >
              <ZoomIn className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* Main Viewport Body */}
      <div className="flex-1 min-h-0 relative overflow-hidden flex flex-col">
        {viewTab === 'preview' && (
          <div className="flex-1 min-h-0 flex flex-col items-center bg-zinc-100 dark:bg-[#09090B] overflow-auto">
            {artifact.type === 'react' && artifact.isStreaming && (
              <div className="w-full h-full flex flex-col bg-white dark:bg-[#0E0E11]">
                <div
                  className={`px-4 py-2 border-b border-zinc-200 dark:border-white/[0.07] text-xs font-mono ${
                    isStreamActive ? 'text-blue-500' : 'text-amber-600 dark:text-amber-300'
                  }`}
                >
                  {isStreamActive
                    ? 'Streaming React component... Preview renders automatically on completion'
                    : 'Incomplete React component — output stream was interrupted before completion'}
                </div>
                <pre className="flex-1 overflow-auto p-4 text-[12.5px] leading-6 font-mono text-zinc-700 dark:text-zinc-300 whitespace-pre-wrap">
                  {effectiveContent}
                </pre>
              </div>
            )}

            {artifact.type === 'react' && !artifact.isStreaming && (
              <div className={`h-full flex-1 flex flex-col bg-white dark:bg-[#0E0E11] ${viewportWidthClass}`}>
                <iframe
                  key={`react-${reloadNonce}`}
                  ref={iframeRef}
                  src="/preview.html"
                  title={artifact.title}
                  sandbox="allow-scripts allow-forms"
                  referrerPolicy="no-referrer"
                  className="w-full h-full flex-1 border-0"
                />
              </div>
            )}

            {artifact.type === 'html' && artifact.isStreaming && (
              <div className="w-full h-full flex flex-col bg-white dark:bg-[#0E0E11]">
                <div
                  className={`px-4 py-2 border-b border-zinc-200 dark:border-white/[0.07] text-xs font-mono ${
                    isStreamActive ? 'text-blue-500' : 'text-amber-600 dark:text-amber-300'
                  }`}
                >
                  {isStreamActive
                    ? 'Streaming HTML document... Preview renders automatically on completion'
                    : 'Incomplete HTML document — output stream was interrupted before completion'}
                </div>
                <pre className="flex-1 overflow-auto p-4 text-[12.5px] leading-6 font-mono text-zinc-700 dark:text-zinc-300 whitespace-pre-wrap">
                  {effectiveContent}
                </pre>
              </div>
            )}

            {artifact.type === 'html' && !artifact.isStreaming && (
              <div className={`h-full flex-1 flex flex-col bg-white ${viewportWidthClass}`}>
                <iframe
                  key={`html-${artifact.id}-${reloadNonce}`}
                  srcDoc={effectiveContent}
                  title={artifact.title}
                  sandbox="allow-scripts allow-forms"
                  referrerPolicy="no-referrer"
                  className="w-full h-full flex-1 border-0"
                />
              </div>
            )}

            {artifact.type === 'svg' && artifact.isStreaming && (
              <div className="w-full h-full flex flex-col bg-white dark:bg-[#0E0E11]">
                <div
                  className={`px-4 py-2 border-b border-zinc-200 dark:border-white/[0.07] text-xs font-mono ${
                    isStreamActive ? 'text-blue-500' : 'text-amber-600 dark:text-amber-300'
                  }`}
                >
                  {isStreamActive
                    ? 'Streaming SVG graphic... Preview renders automatically on completion'
                    : 'Incomplete SVG graphic — output stream was interrupted before completion'}
                </div>
                <pre className="flex-1 overflow-auto p-4 text-[12.5px] leading-6 font-mono text-zinc-700 dark:text-zinc-300 whitespace-pre-wrap">
                  {effectiveContent}
                </pre>
              </div>
            )}

            {artifact.type === 'svg' && !artifact.isStreaming && (
              <div className="w-full h-full flex items-center justify-center p-6 overflow-auto">
                <div className="w-full max-w-3xl rounded-2xl border border-zinc-200 dark:border-white/[0.08] overflow-hidden">
                  <InlineRenderablePreview
                    kind="svg"
                    content={effectiveContent}
                    title={artifact.title}
                    theme={theme}
                  />
                </div>
              </div>
            )}

            {artifact.type === 'mermaid' && (
              <MermaidDiagramView
                code={effectiveContent}
                isStreaming={artifact.isStreaming}
                theme={theme}
                onSvgReady={setRenderedMermaidSvg}
                onFixError={(err) => onFixErrorInChat(effectiveArtifact, err)}
                modelLabel={modelShortName}
              />
            )}

            {isHtmlDocArtifact && artifact.isStreaming && (
              <div className="w-full h-full flex flex-col bg-white dark:bg-[#0E0E11]">
                <div
                  className={`px-4 py-2 border-b border-zinc-200 dark:border-white/[0.07] text-xs font-mono ${
                    isStreamActive ? 'text-blue-500' : 'text-amber-600 dark:text-amber-300'
                  }`}
                >
                  {isStreamActive
                    ? 'Streaming formatted HTML document... Page preview renders automatically on completion'
                    : 'Incomplete HTML document — output stream was interrupted before completion'}
                </div>
                <pre className="flex-1 overflow-auto p-4 text-[12.5px] leading-6 font-mono text-zinc-700 dark:text-zinc-300 whitespace-pre-wrap">
                  {effectiveContent}
                </pre>
              </div>
            )}

            {(artifact.type === 'latex' ||
              artifact.type === 'markdown' ||
              (artifact.type === 'document' && !(isHtmlDocArtifact && artifact.isStreaming))) && (
              <div
                className="w-full h-full flex flex-col min-h-0"
                onMouseUp={handlePreviewSelectionMouseUp}
              >
                {renderPaginatedDocPreview()}
              </div>
            )}

            {artifact.type === 'code' && artifact.language.toLowerCase() === 'csv' && (
              <div className="w-full h-full overflow-hidden">
                <InlineRenderablePreview
                  kind="csv"
                  content={effectiveContent}
                  title={artifact.title}
                  theme={theme}
                />
              </div>
            )}

            {artifact.type === 'code' && artifact.language.toLowerCase() !== 'csv' && (
              <div className="w-full h-full overflow-hidden">
                <CodeEditor
                  value={effectiveContent}
                  language={artifact.language}
                  theme={theme}
                  readOnly={artifact.isStreaming || !onSaveArtifactEdit}
                  onChange={(val) => setEditDraft(val)}
                  onSelectionChange={handleCodeSelectionChange}
                  onQuickEditShortcut={() => setInlineFocusNonce((n) => n + 1)}
                  ariaLabel={`${artifact.title} source`}
                />
              </div>
            )}
          </div>
        )}

        {/* Side-by-Side Live Document Split Editor */}
        {viewTab === 'split' && supportsSplitEditor && !artifact.isStreaming && (
          <div
            data-testid="document-split-editor"
            className="flex-1 min-h-0 grid grid-cols-1 xl:grid-cols-2 divide-y xl:divide-y-0 xl:divide-x divide-zinc-200/80 dark:divide-white/[0.07] overflow-hidden"
          >
            <div className="min-h-0 flex flex-col bg-white dark:bg-[#0E0E11] overflow-hidden">
              <div className="px-3 py-1.5 border-b border-zinc-200/80 dark:border-white/[0.07] bg-zinc-50/70 dark:bg-[#131317] flex items-center justify-between text-[11px] font-mono text-zinc-500">
                <span>
                  {isLatexArtifact ? 'LaTeX Source (live preview)' : 'Document Source (live preview)'}
                </span>
                {hasUnsavedEdit && (
                  <span className="text-amber-600 dark:text-amber-400">Unsaved changes</span>
                )}
              </div>
              <div className="flex-1 min-h-0 overflow-hidden">
                <CodeEditor
                  value={effectiveContent}
                  language={isLatexArtifact ? 'latex' : artifact.language}
                  theme={theme}
                  readOnly={!onSaveArtifactEdit}
                  onChange={(val) => setEditDraft(val)}
                  onSelectionChange={handleCodeSelectionChange}
                  onQuickEditShortcut={() => setInlineFocusNonce((n) => n + 1)}
                  ariaLabel={`${artifact.title} live source editor`}
                />
              </div>
            </div>
            <div
              className="min-h-0 overflow-hidden flex flex-col"
              onMouseUp={handlePreviewSelectionMouseUp}
            >
              {renderPaginatedDocPreview()}
            </div>
          </div>
        )}

        {viewTab === 'code' && (
          <div className="flex-1 min-h-0 overflow-hidden bg-white dark:bg-[#0E0E11]">
            <CodeEditor
              value={effectiveContent}
              language={artifact.language}
              theme={theme}
              readOnly={artifact.isStreaming || !onSaveArtifactEdit}
              onChange={(val) => setEditDraft(val)}
              onSelectionChange={handleCodeSelectionChange}
              onQuickEditShortcut={() => setInlineFocusNonce((n) => n + 1)}
              ariaLabel={`${artifact.title} code`}
            />
          </div>
        )}

        {viewTab === 'diff' && hasMultipleVersions && diffBaseVersion && diffTargetVersion && (() => {
          const canVisualCompare = supportsVisualComparison(artifact.type, artifact.language);
          const effectiveDiffLayout =
            diffLayout === 'visual' && !canVisualCompare ? 'split' : diffLayout;

          const rawSplitRows =
            effectiveDiffLayout === 'split'
              ? buildSideBySideDiff(
                  diffBaseVersion.artifact.content,
                  diffTargetVersion.artifact.content
                )
              : [];
          const splitRows = diffChangesOnly
            ? rawSplitRows.filter((row, idx, arr) => {
                const isChanged = (r: (typeof arr)[number]) =>
                  r.leftType !== 'same' || r.rightType !== 'same';
                for (let offset = -2; offset <= 2; offset++) {
                  const candidate = arr[idx + offset];
                  if (candidate && isChanged(candidate)) return true;
                }
                return false;
              })
            : rawSplitRows;

          const visibleUnifiedLines = diffChangesOnly
            ? diffLines.filter((_, idx, arr) => {
                for (let offset = -2; offset <= 2; offset++) {
                  const candidate = arr[idx + offset];
                  if (candidate && candidate.type !== 'context') return true;
                }
                return false;
              })
            : diffLines;

          return (
            <div
              className={`flex-1 min-h-0 flex flex-col bg-white dark:bg-[#0E0E11] p-4 ${
                effectiveDiffLayout === 'visual' ? 'overflow-hidden' : 'overflow-auto'
              }`}
            >
              <div className="shrink-0 mb-3 flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex flex-wrap items-center gap-2 font-mono text-zinc-600 dark:text-zinc-300">
                  <span>Compare</span>
                  <select
                    aria-label="Diff base version"
                    data-testid="diff-base-select"
                    value={safeBaseIdx}
                    onChange={(e) => setDiffBaseIdx(Number(e.target.value))}
                    className="bg-zinc-50 dark:bg-[#18181B] border border-zinc-200 dark:border-white/[0.09] rounded-lg px-2 py-1 text-zinc-900 dark:text-zinc-100"
                  >
                    {versions.map((v, idx) => (
                      <option key={`base-${v.version}`} value={idx}>
                        v{v.version} {v.label ? `(${v.label})` : ''}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    data-testid="diff-swap-btn"
                    aria-label="Swap compared versions"
                    title="Swap versions"
                    onClick={() => {
                      setDiffBaseIdx(safeTargetIdx);
                      setDiffTargetIdx(safeBaseIdx);
                    }}
                    className="p-1 rounded-md text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-white/[0.06] cursor-pointer transition-colors"
                  >
                    <ArrowLeftRight className="w-3.5 h-3.5" />
                  </button>
                  <select
                    aria-label="Diff target version"
                    data-testid="diff-target-select"
                    value={safeTargetIdx}
                    onChange={(e) => setDiffTargetIdx(Number(e.target.value))}
                    className="bg-zinc-50 dark:bg-[#18181B] border border-zinc-200 dark:border-white/[0.09] rounded-lg px-2 py-1 text-zinc-900 dark:text-zinc-100"
                  >
                    {versions.map((v, idx) => (
                      <option key={`target-${v.version}`} value={idx}>
                        v{v.version} {v.label ? `(${v.label})` : ''}
                      </option>
                    ))}
                  </select>
                  <span className="text-emerald-600 dark:text-emerald-400 tabular-nums">
                    +{diffSummary.added}
                  </span>
                  <span className="text-red-500 dark:text-red-400 tabular-nums">
                    -{diffSummary.removed}
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <div className="inline-flex p-0.5 rounded-lg bg-zinc-200/70 dark:bg-white/[0.05]">
                    <button
                      type="button"
                      data-testid="artifact-diff-split-btn"
                      onClick={() => setDiffLayout('split')}
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-medium whitespace-nowrap cursor-pointer ${
                        effectiveDiffLayout === 'split'
                          ? 'bg-white dark:bg-white/[0.12] text-zinc-900 dark:text-zinc-50 shadow-xs'
                          : 'text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-200'
                      }`}
                    >
                      <Columns2 className="w-3 h-3 shrink-0" />
                      Side-by-Side
                    </button>
                    <button
                      type="button"
                      data-testid="artifact-diff-unified-btn"
                      onClick={() => setDiffLayout('unified')}
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-medium whitespace-nowrap cursor-pointer ${
                        effectiveDiffLayout === 'unified'
                          ? 'bg-white dark:bg-white/[0.12] text-zinc-900 dark:text-zinc-50 shadow-xs'
                          : 'text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-200'
                      }`}
                    >
                      <List className="w-3 h-3 shrink-0" />
                      Unified
                    </button>
                    {canVisualCompare && (
                      <button
                        type="button"
                        data-testid="artifact-diff-visual-btn"
                        onClick={() => setDiffLayout('visual')}
                        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-medium whitespace-nowrap cursor-pointer ${
                          effectiveDiffLayout === 'visual'
                            ? 'bg-white dark:bg-white/[0.12] text-zinc-900 dark:text-zinc-50 shadow-xs'
                            : 'text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-200'
                        }`}
                      >
                        <Eye className="w-3 h-3 shrink-0" />
                        Visual
                      </button>
                    )}
                  </div>

                  {effectiveDiffLayout !== 'visual' && (
                    <button
                      type="button"
                      data-testid="artifact-diff-changes-only-btn"
                      aria-pressed={diffChangesOnly}
                      onClick={() => setDiffChangesOnly((v) => !v)}
                      className={`px-2 py-1 rounded-lg text-[11px] font-medium border whitespace-nowrap cursor-pointer transition-colors ${
                        diffChangesOnly
                          ? 'border-blue-500/40 bg-blue-500/12 text-blue-700 dark:text-blue-300'
                          : 'border-zinc-200 dark:border-white/[0.1] text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-white/[0.06]'
                      }`}
                    >
                      Changes only
                    </button>
                  )}

                  {onRestoreVersion && safeBaseIdx !== versions.length - 1 && (
                    <button
                      type="button"
                      onClick={() => onRestoreVersion(safeBaseIdx)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium border border-zinc-200 dark:border-white/[0.1] text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-white/[0.06] whitespace-nowrap cursor-pointer"
                    >
                      <RotateCcw className="w-3 h-3 shrink-0" />
                      Restore v{diffBaseVersion.version}
                    </button>
                  )}
                </div>
              </div>

              {effectiveDiffLayout === 'visual' ? (
                <ArtifactVisualCompare
                  baseVersion={diffBaseVersion}
                  targetVersion={diffTargetVersion}
                  workspaceFiles={flatWorkspaceFiles}
                  theme={theme}
                />
              ) : effectiveDiffLayout === 'split' ? (
                <div
                  data-testid="artifact-diff-side-by-side"
                  className="font-mono text-[12px] leading-6 border border-zinc-200/80 dark:border-white/[0.08] rounded-xl overflow-x-auto"
                >
                  <div className="min-w-[600px]">
                    <div className="grid grid-cols-2 border-b border-zinc-200/80 dark:border-white/[0.08] bg-zinc-100/90 dark:bg-[#16161A] text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
                      <div className="px-3 py-1 border-r border-zinc-200/80 dark:border-white/[0.08]">
                        v{diffBaseVersion.version}
                      </div>
                      <div className="px-3 py-1">v{diffTargetVersion.version}</div>
                    </div>
                    {splitRows.length === 0 ? (
                      <div className="px-4 py-6 text-center text-xs text-zinc-400">
                        No differences between v{diffBaseVersion.version} and v{diffTargetVersion.version}.
                      </div>
                    ) : (
                      splitRows.map((row, i) => (
                        <div key={i} className="grid grid-cols-2">
                          <div
                            className={`flex border-r border-zinc-200/80 dark:border-white/[0.07] px-2 ${
                              row.leftType === 'remove'
                                ? 'bg-red-500/12 text-red-700 dark:text-red-300'
                                : row.leftType === 'empty'
                                ? 'bg-zinc-50 dark:bg-[#131317] text-zinc-400'
                                : 'text-zinc-600 dark:text-zinc-400'
                            }`}
                          >
                            <span className="w-8 shrink-0 select-none text-right pr-2 text-[10.5px] opacity-60 tabular-nums">
                              {row.leftLineNum ?? ''}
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
                                : 'text-zinc-600 dark:text-zinc-400'
                            }`}
                          >
                            <span className="w-8 shrink-0 select-none text-right pr-2 text-[10.5px] opacity-60 tabular-nums">
                              {row.rightLineNum ?? ''}
                            </span>
                            <span className="whitespace-pre-wrap break-all flex-1">
                              {row.rightText || ' '}
                            </span>
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              ) : (
                <div className="font-mono text-[12.5px] leading-6 border border-zinc-200/80 dark:border-white/[0.08] rounded-xl overflow-hidden">
                  {visibleUnifiedLines.length === 0 ? (
                    <div className="px-4 py-6 text-center text-xs text-zinc-400">
                      No differences between v{diffBaseVersion.version} and v{diffTargetVersion.version}.
                    </div>
                  ) : (
                    visibleUnifiedLines.map((line, i) => (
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
                        <span className="whitespace-pre-wrap break-all">{line.text || ' '}</span>
                      </div>
                    ))
                  )}
                </div>
              )}
            </div>
          );
        })()}

        {/* Studio "Highlight to Edit" Inline Canvas Bar */}
        {inlineSelection &&
          !artifact.isStreaming &&
          onSaveArtifactEdit &&
          onRunInlineEdit &&
          viewTab !== 'diff' && (
            <StudioInlineEditBar
              selection={inlineSelection}
              artifactType={artifact.type}
              language={artifact.language}
              modelShortName={modelShortName}
              instruction={inlineInstruction}
              onInstructionChange={setInlineInstruction}
              isApplying={inlineApplying}
              error={inlineError}
              proposal={inlineProposal}
              focusNonce={inlineFocusNonce}
              onSubmit={(override) => void handleSubmitInlineEdit(override)}
              onCancel={() => {
                inlineAbortRef.current?.abort();
                setInlineApplying(false);
              }}
              onAccept={handleAcceptInlineEdit}
              onRetry={() => {
                setInlineProposal(null);
                setInlineFocusNonce((n) => n + 1);
              }}
              onDismiss={handleDismissInlineEdit}
            />
          )}

        {/* LaTeX Syntax & Compiler Diagnostics Bar with One-Click Auto-Fix */}
        {latexDiagnosticMessage && !dismissedLatexError && (viewTab === 'preview' || viewTab === 'split' || viewTab === 'code') && (
          <div
            data-testid="latex-diagnostics-bar"
            className="border-t border-amber-500/30 bg-amber-500/8 dark:bg-amber-500/10 px-4 py-2.5 space-y-1.5"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="inline-flex items-center gap-2 text-xs font-medium text-amber-800 dark:text-amber-200">
                <AlertTriangle className="w-3.5 h-3.5 text-amber-500 shrink-0" />
                <span>
                  {latexCompileError
                    ? 'LaTeX Compiler Error (exported built-in fallback PDF)'
                    : `LaTeX Syntax ${latexSyntaxIssues.length === 1 ? 'Issue' : 'Issues'} Detected (${latexSyntaxIssues.length})`}
                </span>
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  data-testid="latex-fix-btn"
                  onClick={() => onFixErrorInChat(effectiveArtifact, latexDiagnosticMessage)}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium bg-blue-600 hover:bg-blue-500 text-white transition-colors"
                >
                  <Wrench className="w-3 h-3" />
                  Fix with {modelShortName}
                </button>
                <button
                  type="button"
                  aria-label="Dismiss LaTeX diagnostics"
                  onClick={() => setDismissedLatexError(true)}
                  className="p-1 text-zinc-400 hover:text-zinc-700 dark:hover:text-white rounded transition-colors"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
            <pre className="text-[11px] font-mono text-amber-900 dark:text-amber-200/90 whitespace-pre-wrap max-h-24 overflow-y-auto">
              {latexDiagnosticMessage}
            </pre>
          </div>
        )}

        {/* Runtime Error & Console Bar (React Preview) */}
        {(runtimeError || consoleLogs.length > 0) && viewTab === 'preview' && (
          <div className="border-t border-zinc-200/80 dark:border-white/[0.07] bg-zinc-50 dark:bg-[#141418]">
            <div className="flex items-center justify-between px-4 py-2">
              <button
                type="button"
                onClick={() => setConsoleOpen((o) => !o)}
                className="inline-flex items-center gap-2 text-xs font-medium text-zinc-700 dark:text-zinc-300"
              >
                {runtimeError ? (
                  <AlertTriangle className="w-3.5 h-3.5 text-amber-500" />
                ) : (
                  <Terminal className="w-3.5 h-3.5 text-zinc-400" />
                )}
                <span>
                  {runtimeError
                    ? 'Runtime Error Detected'
                    : `Console (${consoleLogs.length})`}
                </span>
              </button>

              <div className="flex items-center gap-2">
                {runtimeError && (
                  <button
                    type="button"
                    onClick={() => onFixErrorInChat(effectiveArtifact, runtimeError)}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium bg-zinc-900 hover:bg-zinc-800 dark:bg-zinc-100 dark:hover:bg-white text-white dark:text-zinc-950 transition-colors"
                  >
                    <Wrench className="w-3 h-3" />
                    Fix with {modelShortName}
                  </button>
                )}
              </div>
            </div>

            {(consoleOpen || runtimeError) && (
              <div className="px-4 pb-3 max-h-36 overflow-y-auto font-mono text-xs space-y-1 border-t border-zinc-200/70 dark:border-white/[0.06] pt-2">
                {runtimeError && (
                  <div className="text-red-600 dark:text-red-400 whitespace-pre-wrap">
                    {runtimeError}
                  </div>
                )}
                {consoleLogs.map((entry) => (
                  <div
                    key={entry.id}
                    className={
                      entry.level === 'error'
                        ? 'text-red-500'
                        : entry.level === 'warn'
                        ? 'text-amber-500'
                        : 'text-zinc-500 dark:text-zinc-400'
                    }
                  >
                    {entry.message}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
