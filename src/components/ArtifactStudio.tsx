import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Code2,
  Copy,
  Download,
  Eye,
  FileDiff,
  FileDown,
  FileText,
  FolderPlus,
  Layers,
  Monitor,
  Printer,
  RefreshCw,
  Smartphone,
  Tablet,
  Terminal,
  Wrench,
} from 'lucide-react';
import mermaid from 'mermaid';
import type { ArtifactVersion, ParsedArtifact, WorkspaceFile } from '../types/harness';
import { computeLineDiff } from '../utils/workspaceTree';
import { normalizeSvgMarkup, sanitizeMermaidSvg } from '../utils/renderableTypes';
import {
  buildPrintableHtmlDocument,
  downloadDocxDocument,
  downloadPdfDocument,
  isHtmlDocumentContent,
  printDocument,
  type DocumentPageSize,
} from '../utils/documentExport';
import { MarkdownRenderer } from './MarkdownRenderer';
import { CodeEditor } from './CodeEditor';
import { InlineRenderablePreview } from './InlineRenderablePreview';

interface ArtifactStudioProps {
  artifact: ParsedArtifact | null;
  versions: ArtifactVersion[];
  selectedVersionIndex: number;
  onSelectVersion: (index: number) => void;
  allArtifacts: ParsedArtifact[];
  onSelectArtifact: (artifactId: string) => void;
  onSaveToWorkspace: (artifact: ParsedArtifact) => void;
  onFixErrorInChat: (artifact: ParsedArtifact, errorMessage: string) => void;
  activeModel: string;
  workspaceFiles?: Record<string, WorkspaceFile>;
  theme?: 'dark' | 'light';
  isStreamActive?: boolean;
}

type ViewTab = 'preview' | 'code' | 'diff';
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
}> = ({ code, isStreaming, theme, onSvgReady }) => {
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
      try {
        mermaid.initialize({
          startOnLoad: false,
          theme: theme === 'dark' ? 'dark' : 'default',
          securityLevel: 'strict',
          fontFamily: 'ui-sans-serif, system-ui, sans-serif',
        });
        const renderId = `foundry-mmd-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
        const result = await mermaid.render(renderId, code.trim());
        const safeSvg = sanitizeMermaidSvg(result.svg);
        if (!cancelled) {
          setSvg(safeSvg);
          setError(null);
          onSvgReady?.(safeSvg);
        }
      } catch (err) {
        if (!cancelled) {
          setSvg(null);
          setError(err instanceof Error ? err.message : 'Failed to parse Mermaid syntax');
          onSvgReady?.(null);
        }
      }
    };

    renderDiagram();
    return () => {
      cancelled = true;
    };
  }, [code, isStreaming, theme, onSvgReady]);

  if (isStreaming) {
    return (
      <div className="w-full h-full flex flex-col bg-white dark:bg-[#0B0D12]">
        <div className="px-4 py-2 border-b border-slate-200 dark:border-slate-800 text-xs font-mono text-blue-500">
          Streaming Mermaid diagram... SVG renders automatically on completion
        </div>
        <pre className="flex-1 overflow-auto p-4 text-[12.5px] leading-6 font-mono text-slate-700 dark:text-slate-300 whitespace-pre-wrap">
          {code}
        </pre>
      </div>
    );
  }

  if (error) {
    return (
      <div className="w-full h-full overflow-auto p-6 space-y-4">
        <div className="p-3 rounded-lg border border-amber-500/30 bg-amber-500/10 text-xs text-amber-700 dark:text-amber-300 font-mono">
          Mermaid parse note: {error}
        </div>
        <pre className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#11141C] text-[12.5px] font-mono text-slate-700 dark:text-slate-300 whitespace-pre-wrap">
          {code}
        </pre>
      </div>
    );
  }

  if (!svg) {
    return (
      <div className="w-full h-full flex items-center justify-center text-xs font-mono text-slate-400">
        Rendering Mermaid diagram...
      </div>
    );
  }

  return (
    <div className="w-full h-full flex items-center justify-center p-6 overflow-auto">
      <div
        data-testid="mermaid-svg-container"
        className="w-full max-w-4xl p-6 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#11141C] overflow-auto flex items-center justify-center [&_svg]:w-full [&_svg]:max-w-3xl [&_svg]:h-auto"
        dangerouslySetInnerHTML={{ __html: svg }}
      />
    </div>
  );
};

export const ArtifactStudio: React.FC<ArtifactStudioProps> = ({
  artifact,
  versions,
  selectedVersionIndex,
  onSelectVersion,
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
  const [exportToast, setExportToast] = useState<'pdf' | 'docx' | null>(null);
  const [sandboxReady, setSandboxReady] = useState(false);
  const [runtimeError, setRuntimeError] = useState<string | null>(null);
  const [consoleLogs, setConsoleLogs] = useState<ConsoleEntry[]>([]);
  const [consoleOpen, setConsoleOpen] = useState(false);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [renderedMermaidSvg, setRenderedMermaidSvg] = useState<string | null>(null);

  const iframeRef = useRef<HTMLIFrameElement | null>(null);

  const flatWorkspaceFiles = useMemo(() => {
    const out: Record<string, string> = {};
    for (const [path, file] of Object.entries(workspaceFiles)) {
      out[path] = file.content;
    }
    return out;
  }, [workspaceFiles]);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (iframeRef.current?.contentWindow && event.source !== iframeRef.current.contentWindow) {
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
      <div className="h-full flex flex-col items-center justify-center p-8 text-center">
        <div className="w-12 h-12 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-100 dark:bg-[#131720] flex items-center justify-center mb-4">
          <Layers className="w-5 h-5 text-slate-500 dark:text-slate-400" />
        </div>
        <h2 className="text-base font-semibold text-slate-900 dark:text-white mb-1.5">
          Artifact Studio
        </h2>
        <p className="text-sm text-slate-500 dark:text-slate-400 max-w-sm leading-relaxed">
          Interactive multi-file React apps, HTML pages, Mermaid architecture diagrams, SVG graphics, and documents render live right here.
        </p>
      </div>
    );
  }

  const prevVersion = selectedVersionIndex > 0 ? versions[selectedVersionIndex - 1]?.artifact : null;
  const diffLines = prevVersion ? computeLineDiff(prevVersion.content, artifact.content) : [];

  const handleCopy = () => {
    navigator.clipboard.writeText(artifact.content).catch(() => {});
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

    const extMap: Record<string, string> = {
      react: 'tsx',
      html: 'html',
      svg: 'svg',
      markdown: 'md',
      document: isHtmlDocumentContent(artifact.content) ? 'html' : 'md',
      mermaid: 'mmd',
      code: artifact.language || 'txt',
    };
    const ext = extMap[artifact.type] || 'txt';
    const downloadPayload =
      artifact.type === 'svg' ? normalizeSvgMarkup(artifact.content) : artifact.content;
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

  const isDocumentExportable =
    artifact.type === 'document' || artifact.type === 'markdown' || artifact.type === 'html';

  const documentExportPayload = {
    title: artifact.title || 'Document',
    content: artifact.content,
    format:
      artifact.type === 'html' || (artifact.type === 'document' && isHtmlDocumentContent(artifact.content))
        ? ('html' as const)
        : ('markdown' as const),
    pageSize,
  };

  const handleDownloadPdf = () => {
    downloadPdfDocument(documentExportPayload);
    setExportToast('pdf');
    setTimeout(() => setExportToast((curr) => (curr === 'pdf' ? null : curr)), 1600);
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
    onSaveToWorkspace(artifact);
    setSavedToast(true);
    setTimeout(() => setSavedToast(false), 1800);
  };

  const handleReload = () => {
    setRuntimeError(null);
    setConsoleLogs([]);
    setSandboxReady(false);
    setReloadNonce((n) => n + 1);
  };

  const viewportWidthClass =
    viewport === 'mobile'
      ? 'w-[390px] max-w-full border-x border-slate-200 dark:border-slate-800 shadow-sm'
      : viewport === 'tablet'
      ? 'w-[768px] max-w-full border-x border-slate-200 dark:border-slate-800 shadow-sm'
      : 'w-full';

  return (
    <div className="h-full flex flex-col bg-white dark:bg-[#0D1016]">
      {/* Studio Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#11141C]">
        <div className="flex items-center gap-2 min-w-0">
          {allArtifacts.length > 1 ? (
            <select
              aria-label="Select artifact"
              value={artifact.id}
              onChange={(e) => onSelectArtifact(e.target.value)}
              className="text-xs font-semibold bg-white dark:bg-[#171B24] border border-slate-200 dark:border-slate-700 rounded-md px-2.5 py-1.5 text-slate-900 dark:text-white max-w-[200px] truncate"
            >
              {allArtifacts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.title}
                </option>
              ))}
            </select>
          ) : (
            <span className="text-xs font-semibold text-slate-900 dark:text-white truncate max-w-[220px]">
              {artifact.title}
            </span>
          )}

          {versions.length > 1 && (
            <select
              aria-label="Artifact version"
              value={selectedVersionIndex}
              onChange={(e) => onSelectVersion(Number(e.target.value))}
              className="text-xs font-mono bg-white dark:bg-[#171B24] border border-slate-200 dark:border-slate-700 rounded-md px-2 py-1 text-slate-600 dark:text-slate-300"
            >
              {versions.map((v, idx) => (
                <option key={v.version} value={idx}>
                  v{v.version}
                </option>
              ))}
            </select>
          )}

          {/* Preview | Code | Diff segmented control */}
          <div className="inline-flex items-center p-0.5 rounded-lg bg-slate-200/70 dark:bg-[#181C26] ml-1">
            <button
              type="button"
              onClick={() => setViewTab('preview')}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                viewTab === 'preview'
                  ? 'bg-white dark:bg-[#242A38] text-slate-900 dark:text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              <Eye className="w-3.5 h-3.5" />
              Preview
            </button>
            <button
              type="button"
              onClick={() => setViewTab('code')}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                viewTab === 'code'
                  ? 'bg-white dark:bg-[#242A38] text-slate-900 dark:text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              <Code2 className="w-3.5 h-3.5" />
              Code
            </button>
            {prevVersion && (
              <button
                type="button"
                onClick={() => setViewTab('diff')}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  viewTab === 'diff'
                    ? 'bg-white dark:bg-[#242A38] text-slate-900 dark:text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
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
          {viewTab === 'preview' && (artifact.type === 'react' || artifact.type === 'html') && (
            <div className="hidden sm:inline-flex items-center p-0.5 rounded-lg bg-slate-200/70 dark:bg-[#181C26] mr-1">
              <button
                type="button"
                onClick={() => setViewport('desktop')}
                aria-label="Desktop preview"
                className={`p-1 rounded-md ${
                  viewport === 'desktop'
                    ? 'bg-white dark:bg-[#242A38] text-slate-900 dark:text-white'
                    : 'text-slate-500 hover:text-slate-900 dark:hover:text-white'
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
                    ? 'bg-white dark:bg-[#242A38] text-slate-900 dark:text-white'
                    : 'text-slate-500 hover:text-slate-900 dark:hover:text-white'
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
                    ? 'bg-white dark:bg-[#242A38] text-slate-900 dark:text-white'
                    : 'text-slate-500 hover:text-slate-900 dark:hover:text-white'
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
              className="p-1.5 rounded-md text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white hover:bg-slate-200/60 dark:hover:bg-slate-800 transition-colors"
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
                className="text-xs font-mono bg-white dark:bg-[#171B24] border border-slate-200 dark:border-slate-700 rounded-md px-1.5 py-1 text-slate-700 dark:text-slate-300"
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
                className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-xs font-medium text-slate-700 dark:text-slate-200 bg-white dark:bg-[#171B24] border border-slate-200 dark:border-slate-700 hover:border-slate-300 dark:hover:border-slate-600 transition-colors whitespace-nowrap shrink-0"
              >
                <Printer className="w-3.5 h-3.5" />
                <span className="hidden xl:inline">Print</span>
              </button>

              <button
                type="button"
                data-testid="artifact-pdf-btn"
                onClick={handleDownloadPdf}
                aria-label="Download PDF"
                title="Download PDF"
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-medium bg-blue-600 hover:bg-blue-500 text-white transition-colors whitespace-nowrap shrink-0"
              >
                {exportToast === 'pdf' ? (
                  <Check className="w-3.5 h-3.5" />
                ) : (
                  <FileDown className="w-3.5 h-3.5" />
                )}
                PDF
              </button>

              <button
                type="button"
                data-testid="artifact-docx-btn"
                onClick={handleDownloadDocx}
                aria-label="Download Word document"
                title="Download Word (.docx)"
                className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-xs font-medium text-slate-700 dark:text-slate-200 bg-white dark:bg-[#171B24] border border-slate-200 dark:border-slate-700 hover:border-slate-300 dark:hover:border-slate-600 transition-colors whitespace-nowrap shrink-0"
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
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-medium text-slate-700 dark:text-slate-200 bg-white dark:bg-[#171B24] border border-slate-200 dark:border-slate-700 hover:border-slate-300 dark:hover:border-slate-600 transition-colors whitespace-nowrap shrink-0"
          >
            {savedToast ? <Check className="w-3.5 h-3.5 text-emerald-500" /> : <FolderPlus className="w-3.5 h-3.5" />}
            {savedToast ? 'Saved' : 'Save File'}
          </button>

          <button
            type="button"
            onClick={handleCopy}
            aria-label="Copy artifact code"
            className="p-1.5 rounded-md text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white hover:bg-slate-200/60 dark:hover:bg-slate-800 transition-colors"
          >
            {copied ? <Check className="w-3.5 h-3.5 text-emerald-500" /> : <Copy className="w-3.5 h-3.5" />}
          </button>

          <button
            type="button"
            onClick={handleDownload}
            aria-label="Download artifact"
            title="Download source file"
            className="p-1.5 rounded-md text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white hover:bg-slate-200/60 dark:hover:bg-slate-800 transition-colors"
          >
            <Download className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Main Viewport Body */}
      <div className="flex-1 min-h-0 relative overflow-hidden flex flex-col">
        {viewTab === 'preview' && (
          <div className="flex-1 min-h-0 flex flex-col items-center bg-slate-100 dark:bg-[#080A0F] overflow-auto">
            {artifact.type === 'react' && artifact.isStreaming && (
              <div className="w-full h-full flex flex-col bg-white dark:bg-[#0B0D12]">
                <div
                  className={`px-4 py-2 border-b border-slate-200 dark:border-slate-800 text-xs font-mono ${
                    isStreamActive ? 'text-blue-500' : 'text-amber-600 dark:text-amber-300'
                  }`}
                >
                  {isStreamActive
                    ? 'Streaming React component... Preview renders automatically on completion'
                    : 'Incomplete React component — output stream was interrupted before completion'}
                </div>
                <pre className="flex-1 overflow-auto p-4 text-[12.5px] leading-6 font-mono text-slate-700 dark:text-slate-300 whitespace-pre-wrap">
                  {artifact.content}
                </pre>
              </div>
            )}

            {artifact.type === 'react' && !artifact.isStreaming && (
              <div className={`h-full flex-1 flex flex-col bg-white dark:bg-slate-950 ${viewportWidthClass}`}>
                <iframe
                  key={`react-${reloadNonce}`}
                  ref={iframeRef}
                  src="/preview.html"
                  title={artifact.title}
                  sandbox="allow-scripts"
                  className="w-full h-full flex-1 border-0"
                />
              </div>
            )}

            {artifact.type === 'html' && (
              <div className={`h-full flex-1 flex flex-col bg-white ${viewportWidthClass}`}>
                <iframe
                  key={`html-${reloadNonce}-${artifact.content.length}`}
                  srcDoc={artifact.content}
                  title={artifact.title}
                  sandbox="allow-scripts"
                  className="w-full h-full flex-1 border-0"
                />
              </div>
            )}

            {artifact.type === 'svg' && (
              <div className="w-full h-full flex items-center justify-center p-6 overflow-auto">
                <div className="w-full max-w-3xl rounded-xl border border-slate-200 dark:border-slate-800 overflow-hidden">
                  <InlineRenderablePreview
                    kind="svg"
                    content={artifact.content}
                    title={artifact.title}
                    theme={theme}
                  />
                </div>
              </div>
            )}

            {artifact.type === 'mermaid' && (
              <MermaidDiagramView
                code={artifact.content}
                isStreaming={artifact.isStreaming}
                theme={theme}
                onSvgReady={setRenderedMermaidSvg}
              />
            )}

            {artifact.type === 'document' && (
              <div
                data-testid="document-paper-preview"
                className="w-full h-full overflow-y-auto p-6 sm:p-8 bg-slate-200/70 dark:bg-[#080A0F] flex flex-col items-center"
              >
                <div
                  className={`w-full ${
                    pageSize === 'a4' ? 'max-w-[794px]' : 'max-w-[816px]'
                  } flex-1 min-h-[760px] bg-white rounded-sm shadow-lg border border-slate-300/80 dark:border-slate-800 overflow-hidden flex flex-col`}
                >
                  <iframe
                    key={`doc-${pageSize}-${artifact.id}-${artifact.content.length}`}
                    srcDoc={buildPrintableHtmlDocument(documentExportPayload)}
                    title={artifact.title}
                    sandbox=""
                    className="w-full flex-1 min-h-[760px] border-0 bg-white"
                  />
                </div>
              </div>
            )}

            {artifact.type === 'markdown' && (
              <div className="w-full h-full overflow-y-auto p-8 bg-white dark:bg-[#0D1016]">
                <div className="max-w-2xl mx-auto">
                  <MarkdownRenderer text={artifact.content} theme={theme} />
                </div>
              </div>
            )}

            {artifact.type === 'code' && artifact.language.toLowerCase() === 'csv' && (
              <div className="w-full h-full overflow-hidden">
                <InlineRenderablePreview
                  kind="csv"
                  content={artifact.content}
                  title={artifact.title}
                  theme={theme}
                />
              </div>
            )}

            {artifact.type === 'code' && artifact.language.toLowerCase() !== 'csv' && (
              <div className="w-full h-full overflow-hidden">
                <CodeEditor
                  value={artifact.content}
                  language={artifact.language}
                  theme={theme}
                  readOnly
                  ariaLabel={`${artifact.title} source`}
                />
              </div>
            )}
          </div>
        )}

        {viewTab === 'code' && (
          <div className="flex-1 min-h-0 overflow-hidden bg-white dark:bg-[#0B0D12]">
            <CodeEditor
              value={artifact.content}
              language={artifact.language}
              theme={theme}
              readOnly
              ariaLabel={`${artifact.title} code`}
            />
          </div>
        )}

        {viewTab === 'diff' && prevVersion && (
          <div className="flex-1 overflow-auto bg-white dark:bg-[#0B0D12] p-4">
            <div className="mb-3 text-xs text-slate-500 dark:text-slate-400 font-mono">
              Comparing v{selectedVersionIndex} vs v{selectedVersionIndex + 1}
            </div>
            <div className="font-mono text-[12.5px] leading-6 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
              {diffLines.map((line, i) => (
                <div
                  key={i}
                  className={`flex px-3 ${
                    line.type === 'add'
                      ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'
                      : line.type === 'remove'
                      ? 'bg-red-500/12 text-red-700 dark:text-red-300'
                      : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  <span className="w-6 shrink-0 select-none opacity-60">
                    {line.type === 'add' ? '+' : line.type === 'remove' ? '-' : ' '}
                  </span>
                  <span className="whitespace-pre-wrap break-all">{line.text || ' '}</span>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Runtime Error & Console Bar */}
        {(runtimeError || consoleLogs.length > 0) && viewTab === 'preview' && (
          <div className="border-t border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#11141C]">
            <div className="flex items-center justify-between px-4 py-2">
              <button
                type="button"
                onClick={() => setConsoleOpen((o) => !o)}
                className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-300"
              >
                {runtimeError ? (
                  <AlertTriangle className="w-3.5 h-3.5 text-amber-500" />
                ) : (
                  <Terminal className="w-3.5 h-3.5 text-slate-400" />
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
                    onClick={() => onFixErrorInChat(artifact, runtimeError)}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium bg-blue-600 hover:bg-blue-500 text-white transition-colors"
                  >
                    <Wrench className="w-3 h-3" />
                    Fix with {activeModel.split(':')[0]}
                  </button>
                )}
              </div>
            </div>

            {(consoleOpen || runtimeError) && (
              <div className="px-4 pb-3 max-h-36 overflow-y-auto font-mono text-xs space-y-1 border-t border-slate-200/70 dark:border-slate-800/70 pt-2">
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
                        : 'text-slate-500 dark:text-slate-400'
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
