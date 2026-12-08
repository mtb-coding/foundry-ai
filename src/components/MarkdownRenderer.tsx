import React, { useState } from 'react';
import { Check, Code2, Copy, Download, Eye } from 'lucide-react';
import { getRenderableKindFromLanguage, looksLikeCompleteSvg } from '../utils/renderableTypes';
import { InlineRenderablePreview } from './InlineRenderablePreview';
import {
  tableToCsv,
  tryParseMarkdownTable,
  type TableAlignment,
} from '../utils/markdownTables';
import {
  parseMarkdownMath,
  renderMarkdownMathToHtml,
  splitDisplayMathBlocks,
} from '../utils/markdownMath';
import {
  parseMarkdownImagesAndLinks,
  parseStandaloneMarkdownImages,
  type ParsedMarkdownImage,
} from '../utils/markdownImages';
import { ProxiedWebImage } from './ProxiedWebImage';

interface MarkdownRendererProps {
  text: string;
  theme?: 'dark' | 'light';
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

function renderRichSegments(text: string, keyPrefix: string): React.ReactNode[] {
  return parseMarkdownImagesAndLinks(text).map((tok, i) => {
    const key = `${keyPrefix}-r${i}`;
    if (tok.kind === 'image') {
      return <ProxiedWebImage key={key} image={tok.image} compact />;
    }
    if (tok.kind === 'link') {
      return (
        <a
          key={key}
          href={tok.url}
          target="_blank"
          rel="noopener noreferrer"
          className="text-blue-600 dark:text-blue-400 underline underline-offset-2 hover:text-blue-500 break-words"
        >
          {tok.label}
        </a>
      );
    }
    return <React.Fragment key={key}>{renderMathSegments(tok.text, key)}</React.Fragment>;
  });
}

function renderInline(text: string): React.ReactNode[] {
  const parts: React.ReactNode[] = [];
  const regex = /(`[^`]+`|\*\*[^*]+\*\*|\*[^*]+\*)/g;
  let last = 0;
  let match: RegExpExecArray | null;
  let key = 0;

  while ((match = regex.exec(text)) !== null) {
    if (match.index > last) {
      parts.push(...renderRichSegments(text.slice(last, match.index), `t${key}`));
    }
    const token = match[0];
    if (token.startsWith('`') && token.endsWith('`')) {
      parts.push(
        <code
          key={key++}
          className="px-1.5 py-0.5 mx-0.5 rounded bg-slate-200/80 dark:bg-slate-800/90 text-slate-900 dark:text-slate-200 font-mono text-[12.5px]"
        >
          {token.slice(1, -1)}
        </code>
      );
    } else if (token.startsWith('**') && token.endsWith('**')) {
      parts.push(
        <strong key={key++} className="font-semibold text-slate-900 dark:text-white">
          {renderRichSegments(token.slice(2, -2), `b${key}`)}
        </strong>
      );
    } else if (token.startsWith('*') && token.endsWith('*')) {
      parts.push(
        <em key={key++} className="italic">
          {renderRichSegments(token.slice(1, -1), `i${key}`)}
        </em>
      );
    }
    last = match.index + token.length;
  }

  if (last < text.length) {
    parts.push(...renderRichSegments(text.slice(last), `t${key}`));
  }
  return parts;
}

function CodeFenceBlock({
  language,
  code,
  theme,
}: {
  language: string;
  code: string;
  theme: 'dark' | 'light';
}) {
  const [copied, setCopied] = useState(false);
  const detectedKind =
    getRenderableKindFromLanguage(language) ||
    (looksLikeCompleteSvg(code) ? 'svg' : null);
  const autoPreviewable =
    detectedKind === 'svg' || detectedKind === 'mermaid' || detectedKind === 'csv';
  const [mode, setMode] = useState<'preview' | 'code'>(autoPreviewable ? 'preview' : 'code');

  const handleCopy = () => {
    navigator.clipboard.writeText(code).catch(() => {});
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  };

  return (
    <div className="my-3 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0D1016] overflow-hidden">
      <div className="flex items-center justify-between px-3 py-1.5 border-b border-slate-200 dark:border-slate-800 bg-slate-100/70 dark:bg-[#131720]">
        <div className="flex items-center gap-2">
          <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
            {language || (detectedKind ?? 'code')}
          </span>
          {detectedKind && detectedKind !== 'markdown' && (
            <div className="inline-flex p-0.5 rounded bg-slate-200/70 dark:bg-[#1A1F2B]">
              <button
                type="button"
                onClick={() => setMode('preview')}
                className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10.5px] font-medium ${
                  mode === 'preview'
                    ? 'bg-white dark:bg-[#252C3B] text-slate-900 dark:text-white'
                    : 'text-slate-500'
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
                    ? 'bg-white dark:bg-[#252C3B] text-slate-900 dark:text-white'
                    : 'text-slate-500'
                }`}
              >
                <Code2 className="w-2.5 h-2.5" />
                Code
              </button>
            </div>
          )}
        </div>
        <button
          type="button"
          onClick={handleCopy}
          className="inline-flex items-center gap-1 text-[11px] text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white transition-colors"
        >
          {copied ? <Check className="w-3 h-3 text-emerald-500" /> : <Copy className="w-3 h-3" />}
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>

      {mode === 'preview' && detectedKind && detectedKind !== 'markdown' ? (
        <InlineRenderablePreview
          kind={detectedKind}
          content={code}
          theme={theme}
          compact
        />
      ) : (
        <pre className="p-3 text-[12.5px] leading-relaxed font-mono text-slate-800 dark:text-slate-200 overflow-x-auto">
          <code>{code}</code>
        </pre>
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
}: {
  headers: string[];
  alignments: TableAlignment[];
  rows: string[][];
}) {
  const [copied, setCopied] = useState(false);
  const csv = tableToCsv(headers, rows);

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

  return (
    <div className="my-3 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0D1016] overflow-hidden">
      <div className="flex items-center justify-end gap-0.5 px-2 py-1.5 border-b border-slate-200 dark:border-slate-800 bg-slate-100/70 dark:bg-[#131720]">
        <button
          type="button"
          onClick={handleCopy}
          aria-label="Copy CSV"
          title={copied ? 'Copied' : 'Copy CSV'}
          className="inline-flex items-center justify-center p-1 rounded text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white transition-colors"
        >
          {copied ? <Check className="w-3 h-3 text-emerald-500" /> : <Copy className="w-3 h-3" />}
        </button>
        <button
          type="button"
          onClick={handleDownload}
          aria-label="Download CSV"
          title="Download CSV"
          className="inline-flex items-center justify-center p-1 rounded text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white transition-colors"
        >
          <Download className="w-3 h-3" />
        </button>
      </div>
      <div className="overflow-x-auto">
        <table className="min-w-full border-collapse text-[13.5px] leading-relaxed text-slate-700 dark:text-slate-300">
          <thead>
            <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-100/70 dark:bg-[#131720]">
              {headers.map((cell, i) => (
                <th
                  key={i}
                  className={`px-3 py-2 font-semibold whitespace-nowrap text-slate-900 dark:text-white ${ALIGN_CLASS[alignments[i] || 'left']}`}
                >
                  {renderInline(cell)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, r) => (
              <tr
                key={r}
                className="border-b border-slate-200 last:border-b-0 dark:border-slate-800"
              >
                {row.map((cell, c) => (
                  <td
                    key={c}
                    className={`px-3 py-2 whitespace-nowrap ${ALIGN_CLASS[alignments[c] || 'left']}`}
                  >
                    {renderInline(cell)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export const MarkdownRenderer: React.FC<MarkdownRendererProps> = ({ text, theme = 'dark' }) => {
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
    <div className="space-y-2.5 text-[14.5px] leading-[1.65] text-slate-700 dark:text-slate-300">
      {blocks.map((block, idx) => {
        if (block.kind === 'raw_svg') {
          return (
            <div
              key={idx}
              className="my-3 rounded-lg border border-slate-200 dark:border-slate-800 overflow-hidden"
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

              const lines = region.text.split('\n');
              const elements: React.ReactNode[] = [];
              let listBuffer: string[] = [];
              let imageBuffer: ParsedMarkdownImage[] = [];
              let lIdx = 0;
              const prefix = `${idx}-${rIdx}`;

              const flushList = (keyPrefix: string) => {
                if (listBuffer.length === 0) return;
                elements.push(
                  <ul key={`${keyPrefix}-ul`} className="list-disc pl-5 space-y-1">
                    {listBuffer.map((item, li) => (
                      <li key={li}>{renderInline(item)}</li>
                    ))}
                  </ul>
                );
                listBuffer = [];
              };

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

              while (lIdx < lines.length) {
                const trimmed = lines[lIdx].trim();
                if (!trimmed) {
                  flushList(`${prefix}-${lIdx}`);
                  flushImages(`${prefix}-${lIdx}`);
                  lIdx += 1;
                  continue;
                }

                const standaloneImgs = parseStandaloneMarkdownImages(trimmed);
                if (standaloneImgs) {
                  flushList(`${prefix}-${lIdx}`);
                  imageBuffer.push(...standaloneImgs);
                  lIdx += 1;
                  continue;
                }

                flushImages(`${prefix}-${lIdx}`);

                if (!/^#{1,3}\s/.test(trimmed)) {
                  const table = tryParseMarkdownTable(lines, lIdx);
                  if (table) {
                    flushList(`${prefix}-${lIdx}`);
                    elements.push(
                      <MarkdownTable
                        key={`table-${lIdx}`}
                        headers={table.headers}
                        alignments={table.alignments}
                        rows={table.rows}
                      />
                    );
                    lIdx = table.endIndex;
                    continue;
                  }
                }

                if (trimmed.startsWith('### ')) {
                  flushList(`${prefix}-${lIdx}`);
                  elements.push(
                    <h3 key={lIdx} className="text-[15px] font-semibold text-slate-900 dark:text-white pt-1">
                      {renderInline(trimmed.slice(4))}
                    </h3>
                  );
                } else if (trimmed.startsWith('## ')) {
                  flushList(`${prefix}-${lIdx}`);
                  elements.push(
                    <h2 key={lIdx} className="text-[16px] font-semibold text-slate-900 dark:text-white pt-1.5">
                      {renderInline(trimmed.slice(3))}
                    </h2>
                  );
                } else if (trimmed.startsWith('# ')) {
                  flushList(`${prefix}-${lIdx}`);
                  elements.push(
                    <h1 key={lIdx} className="text-[18px] font-semibold text-slate-900 dark:text-white pt-1.5">
                      {renderInline(trimmed.slice(2))}
                    </h1>
                  );
                } else if (/^[-*]\s+/.test(trimmed) || /^\d+\.\s+/.test(trimmed)) {
                  listBuffer.push(trimmed.replace(/^([-*]|\d+\.)\s+/, ''));
                } else {
                  flushList(`${prefix}-${lIdx}`);
                  elements.push(<p key={lIdx}>{renderInline(trimmed)}</p>);
                }
                lIdx += 1;
              }
              flushList(`${prefix}-end`);
              flushImages(`${prefix}-end`);
              return <React.Fragment key={`t-${rIdx}`}>{elements}</React.Fragment>;
            })}
          </React.Fragment>
        );
      })}
    </div>
  );
};
