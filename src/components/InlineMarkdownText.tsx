import React from 'react';
import { tokenizeInlineMarkdown } from '../utils/markdownBlocks';
import { parseMarkdownMath, renderMarkdownMathToHtml } from '../utils/markdownMath';

interface ProtectedInlineSegment {
  kind: 'code' | 'math' | 'link_label';
  text: string;
  raw?: string;
}

const MARKER_RE = /\uE010SEG(\d+)\uE011/g;

function extractProtectedSegments(input: string): {
  masked: string;
  segments: ProtectedInlineSegment[];
} {
  const segments: ProtectedInlineSegment[] = [];
  const pushMarker = (seg: ProtectedInlineSegment): string => {
    const idx = segments.length;
    segments.push(seg);
    return `\uE010SEG${idx}\uE011`;
  };

  // 1. Parse math segments first (which already skips backtick code spans) so LaTeX
  // subscripts (`_`) and superscripts/stars (`*`) are protected before Markdown emphasis runs.
  let afterMath = '';
  for (const seg of parseMarkdownMath(input)) {
    if (seg.kind === 'inline' || seg.kind === 'display') {
      afterMath += pushMarker({ kind: 'math', text: seg.tex, raw: seg.raw });
    } else {
      afterMath += seg.text;
    }
  }

  // 2. Mask inline code spans (`...`) and Markdown links (`[label](url)`) in the non-math prose.
  // Inside buttons we render link labels as styled inline text rather than nested <a> tags.
  let masked = '';
  let i = 0;
  while (i < afterMath.length) {
    if (afterMath[i] === '`') {
      const end = afterMath.indexOf('`', i + 1);
      if (end > i + 1) {
        masked += pushMarker({ kind: 'code', text: afterMath.slice(i + 1, end) });
        i = end + 1;
        continue;
      }
    }

    if (afterMath[i] === '[') {
      const closeBracket = afterMath.indexOf(']', i + 1);
      if (closeBracket > i + 1 && afterMath[closeBracket + 1] === '(') {
        const closeParen = afterMath.indexOf(')', closeBracket + 2);
        if (closeParen > closeBracket + 2) {
          const label = afterMath.slice(i + 1, closeBracket);
          const href = afterMath.slice(closeBracket + 2, closeParen).trim();
          if (/^https?:\/\//i.test(href) || href.startsWith('/')) {
            masked += pushMarker({ kind: 'link_label', text: label });
            i = closeParen + 1;
            continue;
          }
        }
      }
    }

    masked += afterMath[i];
    i += 1;
  }

  return { masked, segments };
}

function renderInlineFragment(
  maskedSource: string,
  segments: readonly ProtectedInlineSegment[],
  depth: number,
  prefix: string
): React.ReactNode[] {
  const restorePlaceholders = (fragment: string, p: string): React.ReactNode[] => {
    if (!fragment) return [];
    const out: React.ReactNode[] = [];
    let last = 0;
    let m: RegExpExecArray | null;
    MARKER_RE.lastIndex = 0;
    let idx = 0;
    while ((m = MARKER_RE.exec(fragment)) !== null) {
      if (m.index > last) {
        out.push(<React.Fragment key={`${p}-t${idx++}`}>{fragment.slice(last, m.index)}</React.Fragment>);
      }
      const seg = segments[Number(m[1])];
      if (seg) {
        const key = `${p}-s${idx++}`;
        if (seg.kind === 'code') {
          out.push(
            <code
              key={key}
              className="px-1 py-0.5 mx-0.5 rounded bg-zinc-100 dark:bg-white/[0.08] text-zinc-900 dark:text-zinc-100 font-mono text-[0.92em]"
            >
              {seg.text}
            </code>
          );
        } else if (seg.kind === 'math') {
          const html = renderMarkdownMathToHtml(seg.text, false);
          if (html) {
            out.push(
              <span
                key={key}
                data-testid="inline-math-katex"
                className="inline-block align-baseline [&_.katex]:text-[1em]"
                dangerouslySetInnerHTML={{ __html: html }}
              />
            );
          } else {
            out.push(<React.Fragment key={key}>{seg.raw ?? seg.text}</React.Fragment>);
          }
        } else if (seg.kind === 'link_label') {
          out.push(
            <span
              key={key}
              className="underline underline-offset-2 decoration-zinc-400/70 dark:decoration-zinc-500/80"
            >
              {depth < 3
                ? renderInlineFragment(seg.text, segments, depth + 1, `${key}-ll`)
                : seg.text}
            </span>
          );
        }
      }
      last = m.index + m[0].length;
    }
    if (last < fragment.length) {
      out.push(<React.Fragment key={`${p}-t${idx++}`}>{fragment.slice(last)}</React.Fragment>);
    }
    return out;
  };

  const tokens = tokenizeInlineMarkdown(maskedSource);
  const renderNested = (inner: string, childPrefix: string): React.ReactNode[] =>
    depth < 3
      ? renderInlineFragment(inner, segments, depth + 1, childPrefix)
      : restorePlaceholders(inner, childPrefix);

  return tokens.map((tok, i) => {
    const key = `${prefix}-${i}`;
    if (tok.kind === 'code') {
      return (
        <code
          key={key}
          className="px-1 py-0.5 mx-0.5 rounded bg-zinc-100 dark:bg-white/[0.08] text-zinc-900 dark:text-zinc-100 font-mono text-[0.92em]"
        >
          {tok.text}
        </code>
      );
    }
    if (tok.kind === 'bold_italic') {
      return (
        <strong key={key} className="font-semibold italic text-zinc-900 dark:text-zinc-50">
          {renderNested(tok.text, `${key}-bi`)}
        </strong>
      );
    }
    if (tok.kind === 'bold') {
      return (
        <strong key={key} className="font-semibold text-zinc-900 dark:text-zinc-50">
          {renderNested(tok.text, `${key}-b`)}
        </strong>
      );
    }
    if (tok.kind === 'italic') {
      return (
        <em key={key} className="italic">
          {renderNested(tok.text, `${key}-i`)}
        </em>
      );
    }
    if (tok.kind === 'strike') {
      return (
        <del key={key} className="line-through text-zinc-400 dark:text-zinc-500">
          {renderNested(tok.text, `${key}-s`)}
        </del>
      );
    }
    return <React.Fragment key={key}>{restorePlaceholders(tok.text, `${key}-t`)}</React.Fragment>;
  });
}

interface InlineMarkdownTextProps {
  text: string;
  className?: string;
}

/**
 * Phrasing-only inline Markdown & LaTeX renderer safe for use inside <button> elements
 * (such as clickable follow-up suggestion chips).
 */
export const InlineMarkdownText: React.FC<InlineMarkdownTextProps> = React.memo(({
  text,
  className,
}) => {
  const { masked, segments } = extractProtectedSegments(text);
  return (
    <span className={className}>
      {renderInlineFragment(masked, segments, 0, 'im')}
    </span>
  );
});
InlineMarkdownText.displayName = 'InlineMarkdownText';
