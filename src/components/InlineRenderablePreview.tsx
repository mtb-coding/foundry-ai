import React, { useEffect, useMemo, useState } from 'react';
import { Download, Sun, Moon } from 'lucide-react';
import mermaid from 'mermaid';
import {
  looksLikeCompleteSvg,
  normalizeSvgMarkup,
  parseCsvRows,
  sanitizeMermaidSvg,
  svgToDataUrl,
  type RenderableKind,
} from '../utils/renderableTypes';

interface InlineRenderablePreviewProps {
  kind: Exclude<RenderableKind, 'markdown'>;
  content: string;
  title?: string;
  theme?: 'dark' | 'light';
  compact?: boolean;
}

const MermaidInline: React.FC<{
  code: string;
  theme: 'dark' | 'light';
  compact?: boolean;
}> = ({ code, theme, compact }) => {
  const [svg, setSvg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!code.trim()) return;
    let cancelled = false;
    const render = async () => {
      try {
        mermaid.initialize({
          startOnLoad: false,
          theme: theme === 'dark' ? 'dark' : 'default',
          securityLevel: 'strict',
          fontFamily: 'ui-sans-serif, system-ui, sans-serif',
        });
        const id = `foundry-inline-mmd-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
        const res = await mermaid.render(id, code.trim());
        if (!cancelled) {
          setSvg(sanitizeMermaidSvg(res.svg));
          setError(null);
        }
      } catch (err) {
        if (!cancelled) {
          setSvg(null);
          setError(err instanceof Error ? err.message : 'Invalid Mermaid diagram');
        }
      }
    };
    render();
    return () => {
      cancelled = true;
    };
  }, [code, theme]);

  if (error) {
    return (
      <div className="p-3 text-xs font-mono text-amber-600 dark:text-amber-400">
        Mermaid preview unavailable: {error}
      </div>
    );
  }

  if (!svg) {
    return (
      <div className="p-4 text-xs font-mono text-slate-400">
        Rendering diagram...
      </div>
    );
  }

  return (
    <div
      className={`w-full overflow-auto flex items-center justify-center p-4 bg-white dark:bg-[#0D1016] [&_svg]:max-w-full [&_svg]:h-auto ${
        compact ? 'max-h-72' : 'h-full'
      }`}
      dangerouslySetInnerHTML={{ __html: svg }}
    />
  );
};

export const InlineRenderablePreview: React.FC<InlineRenderablePreviewProps> = ({
  kind,
  content,
  title = 'Preview',
  theme = 'dark',
  compact = false,
}) => {
  const [svgBackdrop, setSvgBackdrop] = useState<'dark' | 'light'>('dark');

  const csvRows = useMemo(
    () => (kind === 'csv' ? parseCsvRows(content, compact ? 40 : 200) : []),
    [kind, content, compact]
  );

  if (kind === 'svg') {
    if (!looksLikeCompleteSvg(content)) {
      return (
        <div className="p-3 text-xs font-mono text-slate-400">
          Streaming SVG markup...
        </div>
      );
    }

    const imgUrl = svgToDataUrl(content);

    const handleDownloadSvg = (e: React.MouseEvent) => {
      e.stopPropagation();
      const blob = new Blob([normalizeSvgMarkup(content)], { type: 'image/svg+xml;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${title.replace(/[^a-z0-9_-]+/gi, '-').toLowerCase() || 'graphic'}.svg`;
      a.click();
      URL.revokeObjectURL(url);
    };

    return (
      <div
        className={`relative flex items-center justify-center p-4 transition-colors ${
          svgBackdrop === 'light'
            ? 'bg-slate-100'
            : 'bg-[#0B0E14]'
        } ${compact ? 'min-h-[140px] max-h-80' : 'h-full min-h-[260px]'}`}
      >
        <div className="absolute top-2 right-2 flex items-center gap-1 z-10">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setSvgBackdrop((b) => (b === 'dark' ? 'light' : 'dark'));
            }}
            aria-label="Toggle SVG canvas background"
            title="Toggle light/dark SVG backdrop"
            className="p-1.5 rounded-md bg-black/40 hover:bg-black/60 text-slate-200 transition-colors"
          >
            {svgBackdrop === 'dark' ? (
              <Sun className="w-3.5 h-3.5" />
            ) : (
              <Moon className="w-3.5 h-3.5" />
            )}
          </button>
          <button
            type="button"
            onClick={handleDownloadSvg}
            aria-label="Download SVG image"
            title="Download SVG"
            className="p-1.5 rounded-md bg-black/40 hover:bg-black/60 text-slate-200 transition-colors"
          >
            <Download className="w-3.5 h-3.5" />
          </button>
        </div>

        <img
          src={imgUrl}
          alt={title}
          className={`max-w-full object-contain ${compact ? 'max-h-64' : 'max-h-[70vh]'}`}
        />
      </div>
    );
  }

  if (kind === 'mermaid') {
    return <MermaidInline code={content} theme={theme} compact={compact} />;
  }

  if (kind === 'html') {
    return (
      <iframe
        srcDoc={content}
        title={title}
        sandbox="allow-scripts allow-forms"
        referrerPolicy="no-referrer"
        className={`w-full border-0 bg-white ${compact ? 'h-64' : 'h-full min-h-[320px]'}`}
      />
    );
  }

  if (kind === 'csv') {
    if (csvRows.length === 0) {
      return <div className="p-4 text-xs text-slate-400">Empty CSV content.</div>;
    }
    const [headers, ...body] = csvRows;
    return (
      <div className={`overflow-auto bg-white dark:bg-[#0B0D12] ${compact ? 'max-h-64' : 'h-full'}`}>
        <table className="w-full text-left border-collapse text-xs font-mono">
          <thead className="sticky top-0 bg-slate-100 dark:bg-[#141822] text-slate-700 dark:text-slate-200 border-b border-slate-200 dark:border-slate-800">
            <tr>
              {headers.map((h, i) => (
                <th key={i} className="px-3 py-2 font-semibold whitespace-nowrap">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200/70 dark:divide-slate-800/70 text-slate-700 dark:text-slate-300">
            {body.map((row, rIdx) => (
              <tr key={rIdx} className="hover:bg-slate-50 dark:hover:bg-slate-800/30">
                {headers.map((_, cIdx) => (
                  <td key={cIdx} className="px-3 py-1.5 whitespace-nowrap">
                    {row[cIdx] ?? ''}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }

  return null;
};
