import React, { useState } from 'react';
import { Check, Copy } from 'lucide-react';

interface MarkdownRendererProps {
  text: string;
}

function renderInline(text: string): React.ReactNode[] {
  const parts: React.ReactNode[] = [];
  const regex = /(`[^`]+`|\*\*[^*]+\*\*|\*[^*]+\*)/g;
  let last = 0;
  let match: RegExpExecArray | null;
  let key = 0;

  while ((match = regex.exec(text)) !== null) {
    if (match.index > last) {
      parts.push(text.slice(last, match.index));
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
          {token.slice(2, -2)}
        </strong>
      );
    } else if (token.startsWith('*') && token.endsWith('*')) {
      parts.push(
        <em key={key++} className="italic">
          {token.slice(1, -1)}
        </em>
      );
    }
    last = match.index + token.length;
  }

  if (last < text.length) {
    parts.push(text.slice(last));
  }
  return parts;
}

function CodeFenceBlock({ language, code }: { language: string; code: string }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = () => {
    navigator.clipboard.writeText(code).catch(() => {});
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  };

  return (
    <div className="my-3 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0D1016] overflow-hidden">
      <div className="flex items-center justify-between px-3 py-1.5 border-b border-slate-200 dark:border-slate-800 bg-slate-100/70 dark:bg-[#131720]">
        <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
          {language || 'code'}
        </span>
        <button
          type="button"
          onClick={handleCopy}
          className="inline-flex items-center gap-1 text-[11px] text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white transition-colors"
        >
          {copied ? <Check className="w-3 h-3 text-emerald-500" /> : <Copy className="w-3 h-3" />}
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <pre className="p-3 text-[12.5px] leading-relaxed font-mono text-slate-800 dark:text-slate-200 overflow-x-auto">
        <code>{code}</code>
      </pre>
    </div>
  );
}

export const MarkdownRenderer: React.FC<MarkdownRendererProps> = ({ text }) => {
  // Split out fenced code blocks first
  const blocks: Array<{ kind: 'text' | 'code'; content: string; lang?: string }> = [];
  const fenceRegex = /```([a-zA-Z0-9_+-]*)\n([\s\S]*?)(?:```|$)/g;
  let lastIdx = 0;
  let m: RegExpExecArray | null;

  while ((m = fenceRegex.exec(text)) !== null) {
    if (m.index > lastIdx) {
      blocks.push({ kind: 'text', content: text.slice(lastIdx, m.index) });
    }
    blocks.push({ kind: 'code', lang: m[1] || 'text', content: m[2].replace(/\n$/, '') });
    lastIdx = m.index + m[0].length;
  }
  if (lastIdx < text.length) {
    blocks.push({ kind: 'text', content: text.slice(lastIdx) });
  }

  return (
    <div className="space-y-2.5 text-[14.5px] leading-[1.65] text-slate-700 dark:text-slate-300">
      {blocks.map((block, idx) => {
        if (block.kind === 'code') {
          return <CodeFenceBlock key={idx} language={block.lang || 'code'} code={block.content} />;
        }

        const lines = block.content.split('\n');
        const elements: React.ReactNode[] = [];
        let listBuffer: string[] = [];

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

        lines.forEach((line, lIdx) => {
          const trimmed = line.trim();
          if (!trimmed) {
            flushList(`${idx}-${lIdx}`);
            return;
          }
          if (trimmed.startsWith('### ')) {
            flushList(`${idx}-${lIdx}`);
            elements.push(
              <h3 key={lIdx} className="text-[15px] font-semibold text-slate-900 dark:text-white pt-1">
                {renderInline(trimmed.slice(4))}
              </h3>
            );
          } else if (trimmed.startsWith('## ')) {
            flushList(`${idx}-${lIdx}`);
            elements.push(
              <h2 key={lIdx} className="text-[16px] font-semibold text-slate-900 dark:text-white pt-1.5">
                {renderInline(trimmed.slice(3))}
              </h2>
            );
          } else if (trimmed.startsWith('# ')) {
            flushList(`${idx}-${lIdx}`);
            elements.push(
              <h1 key={lIdx} className="text-[18px] font-semibold text-slate-900 dark:text-white pt-1.5">
                {renderInline(trimmed.slice(2))}
              </h1>
            );
          } else if (/^[-*]\s+/.test(trimmed) || /^\d+\.\s+/.test(trimmed)) {
            listBuffer.push(trimmed.replace(/^([-*]|\d+\.)\s+/, ''));
          } else {
            flushList(`${idx}-${lIdx}`);
            elements.push(<p key={lIdx}>{renderInline(trimmed)}</p>);
          }
        });
        flushList(`${idx}-end`);

        return <React.Fragment key={idx}>{elements}</React.Fragment>;
      })}
    </div>
  );
};
