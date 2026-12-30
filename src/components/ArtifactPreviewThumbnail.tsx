import React, { useEffect, useMemo, useState } from 'react';
import { Code2, FileCode2, FileText, GitBranch, Layers } from 'lucide-react';
import type { LibraryArtifactItem } from '../utils/artifactVersions';
import { isHtmlDocumentContent } from '../utils/documentExport';
import { isLatexDocumentContent } from '../utils/latexDocument';
import { renderMermaidSafe } from '../utils/mermaidRenderer';
import { looksLikeCompleteSvg, svgToDataUrl } from '../utils/renderableTypes';
import {
  extractCodePreviewLines,
  extractDocumentPreview,
  extractReactPreview,
} from '../utils/artifactThumbnail';
import { extensionForArtifact } from '../utils/zipExport';

interface ArtifactPreviewThumbnailProps {
  item: LibraryArtifactItem;
  compact?: boolean;
}

const REACT_PALETTES = [
  {
    stage: 'from-slate-200/80 via-slate-100 to-zinc-200/70 dark:from-[#171A22] dark:via-[#14171E] dark:to-[#111319]',
    accentBar: 'bg-blue-500/80 dark:bg-blue-400/75',
    accentSoft: 'bg-blue-500/12 dark:bg-blue-400/15',
    chartBars: [38, 62, 50, 82, 68, 92],
  },
  {
    stage: 'from-zinc-200/80 via-stone-100 to-zinc-200/70 dark:from-[#18191D] dark:via-[#15161A] dark:to-[#111215]',
    accentBar: 'bg-emerald-500/75 dark:bg-emerald-400/70',
    accentSoft: 'bg-emerald-500/12 dark:bg-emerald-400/15',
    chartBars: [46, 58, 76, 64, 88, 72],
  },
  {
    stage: 'from-slate-200/75 via-zinc-100 to-slate-200/60 dark:from-[#171820] dark:via-[#14151C] dark:to-[#101117]',
    accentBar: 'bg-indigo-500/75 dark:bg-indigo-400/75',
    accentSoft: 'bg-indigo-500/12 dark:bg-indigo-400/15',
    chartBars: [30, 52, 68, 56, 78, 86],
  },
  {
    stage: 'from-stone-200/80 via-zinc-100 to-stone-200/70 dark:from-[#1B1917] dark:via-[#171615] dark:to-[#131211]',
    accentBar: 'bg-amber-500/80 dark:bg-amber-400/75',
    accentSoft: 'bg-amber-500/12 dark:bg-amber-400/15',
    chartBars: [54, 42, 70, 84, 60, 78],
  },
  {
    stage: 'from-slate-200/80 via-sky-50/70 to-zinc-200/70 dark:from-[#141A1F] dark:via-[#12171B] dark:to-[#101418]',
    accentBar: 'bg-sky-500/80 dark:bg-sky-400/75',
    accentSoft: 'bg-sky-500/12 dark:bg-sky-400/15',
    chartBars: [44, 66, 54, 74, 90, 64],
  },
];

const MermaidThumb: React.FC<{ code: string; compact?: boolean }> = ({ code, compact = false }) => {
  const [svg, setSvg] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    if (!code.trim()) return;
    const isDark =
      typeof document !== 'undefined' && document.documentElement.classList.contains('dark');
    void renderMermaidSafe({
      code,
      theme: isDark ? 'dark' : 'light',
      idPrefix: 'foundry-lib-mmd',
    }).then((res) => {
      if (!cancelled && res.ok) {
        setSvg(res.svg);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [code]);

  if (svg) {
    return (
      <div className={`w-full h-full flex items-center justify-center ${compact ? 'p-1.5' : 'p-4'} bg-zinc-100/90 dark:bg-[#121318] overflow-hidden`}>
        <div
          className="w-full h-full flex items-center justify-center [&_svg]:max-w-full [&_svg]:max-h-full [&_svg]:w-auto [&_svg]:h-auto pointer-events-none transition-transform duration-200 group-hover:scale-[1.03]"
          dangerouslySetInnerHTML={{ __html: svg }}
        />
      </div>
    );
  }

  return (
    <div className={`w-full h-full flex flex-col items-center justify-center ${compact ? 'gap-1 p-1.5' : 'gap-2.5 p-5'} bg-zinc-100/90 dark:bg-[#14151B]`}>
      <div className="flex items-center gap-1.5 transition-transform duration-200 group-hover:-translate-y-0.5">
        <div className={`${compact ? 'w-4 h-3' : 'w-12 h-7'} rounded-md border border-zinc-300/90 dark:border-white/[0.14] bg-white dark:bg-[#1E2028]`} />
        <div className={`${compact ? 'w-2' : 'w-5'} h-px bg-zinc-400/70 dark:bg-white/[0.2]`} />
        <div className={`${compact ? 'w-5 h-3.5' : 'w-14 h-7'} rounded-md border border-blue-500/40 bg-blue-500/10 dark:bg-blue-400/12 flex items-center justify-center`}>
          <GitBranch className={`${compact ? 'w-2.5 h-2.5' : 'w-3.5 h-3.5'} text-blue-600 dark:text-blue-400`} />
        </div>
        <div className={`${compact ? 'w-2' : 'w-5'} h-px bg-zinc-400/70 dark:bg-white/[0.2]`} />
        <div className={`${compact ? 'w-4 h-3' : 'w-12 h-7'} rounded-md border border-zinc-300/90 dark:border-white/[0.14] bg-white dark:bg-[#1E2028]`} />
      </div>
      {!compact && (
        <span className="text-[10.5px] font-mono text-zinc-500 dark:text-zinc-400">
          Mermaid diagram
        </span>
      )}
    </div>
  );
};

export const ArtifactPreviewThumbnail: React.FC<ArtifactPreviewThumbnailProps> = ({
  item,
  compact = false,
}) => {
  const content = item.artifact.content || '';
  const isLatex =
    item.type === 'latex' || (item.type === 'document' && isLatexDocumentContent(content));
  const isHtmlDoc =
    item.type === 'html' ||
    (item.type === 'document' && !isLatex && isHtmlDocumentContent(content));

  const svgDataUrl = useMemo(() => {
    if (item.type !== 'svg' || !looksLikeCompleteSvg(content)) return null;
    return svgToDataUrl(content);
  }, [item.type, content]);

  const docExtract = useMemo(() => {
    if (item.type !== 'markdown' && item.type !== 'document' && item.type !== 'latex') return null;
    if (isHtmlDoc) return null;
    return extractDocumentPreview(content, item.type, item.title);
  }, [item.type, isHtmlDoc, content, item.title]);

  const codeLines = useMemo(() => {
    if (item.type !== 'code') return null;
    return extractCodePreviewLines(content, compact ? 4 : 8);
  }, [item.type, content, compact]);

  const reactPreview = useMemo(() => {
    if (item.type !== 'react') return null;
    return extractReactPreview(content, item.id, item.title);
  }, [item.type, content, item.id, item.title]);

  // 1. Live SVG thumbnail
  if (svgDataUrl) {
    return (
      <div
        data-testid={`artifact-thumb-svg-${item.id}`}
        className={`w-full h-full flex items-center justify-center ${compact ? 'p-1.5' : 'p-3.5'} bg-zinc-100/95 dark:bg-[#0F1014] overflow-hidden`}
      >
        <img
          src={svgDataUrl}
          alt={item.title}
          referrerPolicy="no-referrer"
          className="max-w-full max-h-full w-auto h-auto object-contain rounded-md transition-transform duration-200 group-hover:scale-[1.03]"
        />
      </div>
    );
  }

  // 2. Live sandboxed miniature HTML preview (scripts disabled for safe instant snapshot)
  if (isHtmlDoc) {
    return (
      <div
        data-testid={`artifact-thumb-html-${item.id}`}
        className={`w-full h-full ${compact ? 'pt-1.5 px-1.5' : 'pt-3.5 px-3.5'} bg-zinc-200/70 dark:bg-[#16171C] flex flex-col overflow-hidden`}
      >
        <div className={`flex-1 min-h-0 ${compact ? 'rounded-t-md' : 'rounded-t-xl'} border border-b-0 border-zinc-300/80 dark:border-white/[0.1] bg-white overflow-hidden shadow-xs flex flex-col transition-transform duration-200 group-hover:-translate-y-0.5`}>
          {!compact && (
            <div className="h-4 shrink-0 px-2 bg-zinc-100 border-b border-zinc-200/90 flex items-center justify-between">
              <span className="text-[8.5px] font-mono text-zinc-500 truncate">
                {item.title || 'index.html'}
              </span>
              <FileCode2 className="w-2.5 h-2.5 text-zinc-400 shrink-0" />
            </div>
          )}
          <div className="relative flex-1 min-h-0 overflow-hidden bg-white">
            <iframe
              srcDoc={content}
              title={`${item.title} thumbnail`}
              sandbox=""
              tabIndex={-1}
              referrerPolicy="no-referrer"
              className={`absolute top-0 left-0 border-0 origin-top-left pointer-events-none select-none bg-white ${
                compact
                  ? 'w-[625%] h-[625%] scale-[0.16]'
                  : 'w-[333%] h-[333%] scale-[0.3]'
              }`}
            />
          </div>
        </div>
      </div>
    );
  }

  // 3. Live Mermaid diagram preview
  if (item.type === 'mermaid') {
    return <MermaidThumb code={content} compact={compact} />;
  }

  // 4. Editorial miniature paper sheet for Markdown / Document / LaTeX
  if (docExtract) {
    return (
      <div
        data-testid={`artifact-thumb-doc-${item.id}`}
        className={`w-full h-full ${compact ? 'pt-1.5 px-2' : 'pt-4 px-5'} bg-zinc-200/65 dark:bg-[#16171C] flex flex-col overflow-hidden`}
      >
        <div
          className={`flex-1 min-h-0 ${
            compact ? 'rounded-t-md px-2 pt-1.5 pb-1' : 'rounded-t-xl px-4 pt-3.5 pb-2'
          } border border-b-0 border-zinc-300/85 dark:border-white/[0.1] bg-white dark:bg-[#1D1E25] shadow-xs overflow-hidden transition-transform duration-200 group-hover:-translate-y-0.5`}
        >
          <div
            className={
              compact
                ? 'pb-1 mb-1 border-b border-zinc-200/70 dark:border-white/[0.07]'
                : docExtract.isAcademic
                ? 'text-center pb-2 mb-2 border-b border-zinc-200/80 dark:border-white/[0.08]'
                : 'pb-1.5 mb-2 border-b border-zinc-200/70 dark:border-white/[0.07]'
            }
          >
            <div
              className={`${compact ? 'text-[7.5px]' : 'text-[11.5px]'} font-semibold text-zinc-900 dark:text-zinc-100 truncate leading-tight ${
                docExtract.isAcademic ? 'font-serif tracking-tight' : ''
              }`}
            >
              {docExtract.heading}
            </div>
            {!compact && docExtract.subheading && (
              <div className="text-[9.5px] text-zinc-500 dark:text-zinc-400 truncate mt-0.5">
                {docExtract.subheading}
              </div>
            )}
          </div>
          <div className={compact ? 'space-y-0.5' : 'space-y-1'}>
            {docExtract.lines.length > 0 ? (
              docExtract.lines.slice(0, compact ? 3 : 5).map((line, idx) => (
                <p
                  key={idx}
                  className={`${compact ? 'text-[6.5px] leading-[1.3]' : 'text-[9.5px] leading-[1.45]'} text-zinc-600 dark:text-zinc-300/85 truncate`}
                >
                  {line}
                </p>
              ))
            ) : (
              <div className="flex items-center gap-1 text-[8px] text-zinc-400 pt-0.5">
                <FileText className="w-2.5 h-2.5 shrink-0" />
                {!compact && <span>Document ready to open</span>}
              </div>
            )}
          </div>
        </div>
      </div>
    );
  }

  // 5. Miniature syntax-tinted code editor window
  if (codeLines) {
    const ext = extensionForArtifact(item.type, item.language);
    const slug = (item.title || item.id || 'snippet')
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 26) || 'snippet';
    const filename = slug.endsWith(`.${ext}`) ? slug : `${slug}.${ext}`;
    return (
      <div
        data-testid={`artifact-thumb-code-${item.id}`}
        className={`w-full h-full ${compact ? 'pt-1.5 px-1.5' : 'pt-3.5 px-3.5'} bg-zinc-200/70 dark:bg-[#16171C] flex flex-col overflow-hidden`}
      >
        <div className={`flex-1 min-h-0 ${compact ? 'rounded-t-md' : 'rounded-t-xl'} border border-b-0 border-zinc-300/70 dark:border-white/[0.09] bg-[#111318] text-zinc-200 shadow-xs overflow-hidden flex flex-col transition-transform duration-200 group-hover:-translate-y-0.5`}>
          {!compact && (
            <div className="h-5 shrink-0 px-2.5 bg-[#181B22] border-b border-white/[0.07] flex items-center justify-between gap-2">
              <span className="text-[9.5px] font-mono text-zinc-400 truncate">{filename}</span>
              <Code2 className="w-2.5 h-2.5 text-zinc-500 shrink-0" />
            </div>
          )}
          <div className={`flex-1 min-h-0 ${compact ? 'px-1.5 py-1 text-[6.5px] leading-[1.35]' : 'px-2.5 py-2 text-[9.5px] leading-[1.45]'} font-mono overflow-hidden space-y-0.5`}>
            {codeLines.slice(0, compact ? 4 : 6).map((line) => (
              <div key={line.lineNumber} className={`flex items-baseline ${compact ? 'gap-1' : 'gap-2'} min-w-0`}>
                <span className={`${compact ? 'w-2' : 'w-3.5'} shrink-0 text-right text-zinc-600 select-none tabular-nums`}>
                  {line.lineNumber}
                </span>
                <span
                  className={`truncate ${
                    line.kind === 'comment'
                      ? 'text-zinc-500'
                      : line.kind === 'keyword'
                      ? 'text-sky-300'
                      : 'text-zinc-200/90'
                  }`}
                >
                  {line.text || ' '}
                </span>
              </div>
            ))}
          </div>
        </div>
      </div>
    );
  }

  // 6. Crafted interactive app preview stage for React artifacts
  if (reactPreview) {
    const palette = REACT_PALETTES[reactPreview.paletteIndex] || REACT_PALETTES[0];
    return (
      <div
        data-testid={`artifact-thumb-react-${item.id}`}
        className={`w-full h-full ${compact ? 'pt-1.5 px-1.5' : 'pt-3.5 px-3.5'} bg-gradient-to-br ${palette.stage} flex flex-col overflow-hidden`}
      >
        <div className={`flex-1 min-h-0 ${compact ? 'rounded-t-md' : 'rounded-t-xl'} border border-b-0 border-zinc-300/80 dark:border-white/[0.1] bg-white/95 dark:bg-[#191B22] shadow-xs overflow-hidden flex flex-col transition-transform duration-200 group-hover:-translate-y-0.5`}>
          {!compact && (
            <div className="h-5 shrink-0 px-2.5 border-b border-zinc-200/80 dark:border-white/[0.07] flex items-center justify-between gap-2">
              <span className="text-[9.5px] font-medium text-zinc-800 dark:text-zinc-200 truncate">
                {reactPreview.headline}
              </span>
              <span className="text-[8.5px] font-mono text-zinc-400 dark:text-zinc-500 shrink-0">
                React
              </span>
            </div>
          )}

          <div className={`flex-1 min-h-0 ${compact ? 'p-1.5 gap-1' : 'p-3 gap-2'} flex flex-col justify-between`}>
            {reactPreview.hasChart ? (
              <div className="flex-1 flex items-end gap-1.5 pt-2 px-1">
                {palette.chartBars.map((h, i) => (
                  <div
                    key={i}
                    style={{ height: `${h}%` }}
                    className={`flex-1 rounded-t-sm ${
                      i === palette.chartBars.length - 1
                        ? palette.accentBar
                        : 'bg-zinc-200 dark:bg-white/[0.1]'
                    }`}
                  />
                ))}
              </div>
            ) : reactPreview.hasTable ? (
              <div className="space-y-1.5 pt-0.5">
                <div className="grid grid-cols-3 gap-1.5">
                  <div className={`h-2.5 rounded-sm ${palette.accentSoft}`} />
                  <div className="h-2.5 rounded-sm bg-zinc-200/80 dark:bg-white/[0.07]" />
                  <div className="h-2.5 rounded-sm bg-zinc-200/80 dark:bg-white/[0.07]" />
                </div>
                {[0, 1, 2].map((row) => (
                  <div
                    key={row}
                    className="grid grid-cols-3 gap-1.5 pt-1 border-t border-zinc-200/60 dark:border-white/[0.05]"
                  >
                    <div className="h-2 rounded-sm bg-zinc-200/70 dark:bg-white/[0.08]" />
                    <div className="h-2 rounded-sm bg-zinc-100 dark:bg-white/[0.05]" />
                    <div className="h-2 rounded-sm bg-zinc-100 dark:bg-white/[0.05]" />
                  </div>
                ))}
              </div>
            ) : (
              <div className="grid grid-cols-3 gap-2 flex-1 items-center">
                <div className="col-span-2 space-y-1.5">
                  <div className="h-2.5 w-3/4 rounded-sm bg-zinc-300/80 dark:bg-white/[0.14]" />
                  <div className="h-2 w-full rounded-sm bg-zinc-200/75 dark:bg-white/[0.07]" />
                  <div className="h-2 w-5/6 rounded-sm bg-zinc-200/65 dark:bg-white/[0.06]" />
                </div>
                <div className={`h-11 rounded-lg border border-zinc-200/70 dark:border-white/[0.08] ${palette.accentSoft} flex items-center justify-center`}>
                  <div className={`w-5 h-5 rounded-md ${palette.accentBar}`} />
                </div>
              </div>
            )}

            {!compact && (
              <div className="flex items-center justify-between text-[9px] font-mono text-zinc-400 dark:text-zinc-500">
                <span>{reactPreview.badges.join(' · ')}</span>
                <span className="tabular-nums">{item.lineCount}L</span>
              </div>
            )}
          </div>
        </div>
      </div>
    );
  }

  // 7. Clean default fallback stage
  return (
    <div className="w-full h-full flex items-center justify-center bg-zinc-100/90 dark:bg-[#15161B]">
      <div className="w-11 h-11 rounded-xl border border-zinc-200/90 dark:border-white/[0.1] bg-white dark:bg-[#1E2028] flex items-center justify-center transition-transform duration-200 group-hover:scale-105">
        <Layers className="w-5 h-5 text-zinc-500 dark:text-zinc-400" />
      </div>
    </div>
  );
};
