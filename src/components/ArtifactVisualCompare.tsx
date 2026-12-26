import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { ArtifactType, ArtifactVersion } from '../types/harness';
import { buildPrintableHtmlDocument, isHtmlDocumentContent } from '../utils/documentExport';
import { isLatexDocumentContent } from '../utils/latexDocument';
import { InlineRenderablePreview } from './InlineRenderablePreview';
import { MarkdownRenderer } from './MarkdownRenderer';

export function supportsVisualComparison(type: ArtifactType, language?: string): boolean {
  if (
    type === 'react' ||
    type === 'html' ||
    type === 'svg' ||
    type === 'mermaid' ||
    type === 'markdown' ||
    type === 'document' ||
    type === 'latex'
  ) {
    return true;
  }
  return type === 'code' && (language || '').toLowerCase() === 'csv';
}

interface ArtifactVisualCompareProps {
  baseVersion: ArtifactVersion;
  targetVersion: ArtifactVersion;
  workspaceFiles?: Record<string, string>;
  theme?: 'dark' | 'light';
}

const ReactSandboxPane: React.FC<{
  content: string;
  title: string;
  workspaceFiles: Record<string, string>;
}> = ({ content, title, workspaceFiles }) => {
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (!iframeRef.current?.contentWindow || event.source !== iframeRef.current.contentWindow) {
        return;
      }
      const data = event.data;
      if (data?.source === 'foundry-sandbox' && data?.type === 'PREVIEW_READY') {
        setReady(true);
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, []);

  useEffect(() => {
    if (!ready || !iframeRef.current?.contentWindow) return;
    const timer = window.setTimeout(() => {
      iframeRef.current?.contentWindow?.postMessage(
        {
          type: 'RENDER_ARTIFACT',
          artifactType: 'react',
          content,
          workspaceFiles,
        },
        '*'
      );
    }, 20);
    return () => window.clearTimeout(timer);
  }, [ready, content, workspaceFiles]);

  return (
    <iframe
      ref={iframeRef}
      src="/preview.html"
      title={title}
      sandbox="allow-scripts allow-forms"
      referrerPolicy="no-referrer"
      className="w-full h-full min-h-[360px] flex-1 border-0 bg-white"
    />
  );
};

const VisualVersionPane: React.FC<{
  version: ArtifactVersion;
  workspaceFiles: Record<string, string>;
  theme: 'dark' | 'light';
  testId: string;
}> = ({ version, workspaceFiles, theme, testId }) => {
  const { artifact } = version;
  const isLatex =
    artifact.type === 'latex' ||
    (artifact.type === 'document' && isLatexDocumentContent(artifact.content));
  const isHtmlDoc =
    artifact.type === 'document' && !isLatex && isHtmlDocumentContent(artifact.content);

  const printableHtml = useMemo(() => {
    if (!isLatex) return null;
    return buildPrintableHtmlDocument({
      title: artifact.title || 'Document',
      content: artifact.content,
      format: 'latex',
      pageSize: 'letter',
    });
  }, [isLatex, artifact.title, artifact.content]);

  const timeLabel = version.timestamp
    ? new Date(version.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    : '';

  return (
    <div
      data-testid={testId}
      className="flex flex-col min-h-0 h-full overflow-hidden bg-white dark:bg-[#0E0E11]"
    >
      <div className="shrink-0 px-3 py-1.5 border-b border-zinc-200/80 dark:border-white/[0.08] bg-zinc-100/90 dark:bg-[#16161A] flex items-center justify-between gap-2 text-[11px] font-mono text-zinc-600 dark:text-zinc-300">
        <span className="truncate">
          v{version.version}
          {version.label ? ` · ${version.label}` : ''}
        </span>
        {timeLabel && <span className="text-zinc-400 dark:text-zinc-500 tabular-nums shrink-0">{timeLabel}</span>}
      </div>

      <div className="flex-1 min-h-0 overflow-auto flex flex-col">
        {artifact.type === 'react' ? (
          <ReactSandboxPane
            content={artifact.content}
            title={`${artifact.title} v${version.version}`}
            workspaceFiles={workspaceFiles}
          />
        ) : artifact.type === 'html' || isHtmlDoc ? (
          <iframe
            srcDoc={artifact.content}
            title={`${artifact.title} v${version.version}`}
            sandbox="allow-scripts allow-forms"
            referrerPolicy="no-referrer"
            className="w-full h-full min-h-[360px] flex-1 border-0 bg-white"
          />
        ) : artifact.type === 'svg' ? (
          <div className="flex-1 flex items-center justify-center p-4">
            <div className="w-full rounded-xl border border-zinc-200/80 dark:border-white/[0.08] overflow-hidden">
              <InlineRenderablePreview
                kind="svg"
                content={artifact.content}
                title={`${artifact.title}-v${version.version}`}
                theme={theme}
              />
            </div>
          </div>
        ) : artifact.type === 'mermaid' ? (
          <InlineRenderablePreview
            kind="mermaid"
            content={artifact.content}
            title={`${artifact.title}-v${version.version}`}
            theme={theme}
          />
        ) : artifact.type === 'code' && (artifact.language || '').toLowerCase() === 'csv' ? (
          <InlineRenderablePreview
            kind="csv"
            content={artifact.content}
            title={`${artifact.title}-v${version.version}`}
            theme={theme}
          />
        ) : isLatex && printableHtml ? (
          <iframe
            srcDoc={printableHtml}
            title={`${artifact.title} v${version.version}`}
            sandbox=""
            referrerPolicy="no-referrer"
            className="w-full h-full min-h-[360px] flex-1 border-0 bg-white"
          />
        ) : (
          <div className="p-4 text-sm text-zinc-800 dark:text-zinc-200">
            <MarkdownRenderer text={artifact.content} theme={theme} />
          </div>
        )}
      </div>
    </div>
  );
};

export const ArtifactVisualCompare: React.FC<ArtifactVisualCompareProps> = ({
  baseVersion,
  targetVersion,
  workspaceFiles = {},
  theme = 'dark',
}) => {
  return (
    <div
      data-testid="artifact-diff-visual-compare"
      className="flex-1 min-h-[380px] grid grid-cols-1 lg:grid-cols-2 divide-y lg:divide-y-0 lg:divide-x divide-zinc-200/80 dark:divide-white/[0.08] border border-zinc-200/80 dark:border-white/[0.08] rounded-xl overflow-hidden"
    >
      <VisualVersionPane
        version={baseVersion}
        workspaceFiles={workspaceFiles}
        theme={theme}
        testId="artifact-diff-visual-base"
      />
      <VisualVersionPane
        version={targetVersion}
        workspaceFiles={workspaceFiles}
        theme={theme}
        testId="artifact-diff-visual-target"
      />
    </div>
  );
};
