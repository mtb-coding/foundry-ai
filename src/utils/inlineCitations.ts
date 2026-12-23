import type { MessageSource } from '../types/harness';
import {
  extractHostname,
  isSafeHttpUrl,
  parseMarkdownImagesAndLinks,
  type ParsedMarkdownImage,
} from './markdownImages';

export interface InlineCitationToken {
  kind: 'citation';
  url: string;
  domain: string;
  title: string;
  displayLabel: string;
  variant: 'inline' | 'chip';
  index?: number;
  gapLeft?: boolean;
}

export type RichMarkdownSegment =
  | { kind: 'text'; text: string }
  | { kind: 'code'; text: string }
  | { kind: 'image'; image: ParsedMarkdownImage }
  | { kind: 'link'; label: string; url: string }
  | InlineCitationToken;

function normalizeSourceKey(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl.trim());
    parsed.hash = '';
    return parsed.toString().replace(/\/+$/, '').toLowerCase();
  } catch {
    return rawUrl.trim().replace(/\/+$/, '').toLowerCase();
  }
}

export function isNumericCitationLabel(label: string): boolean {
  const cleaned = label.trim();
  return /^(?:\[\s*\d+\s*\]|\d+|\^\d+)$/.test(cleaned);
}

function needsLeftGap(precedingText: string, prevWasCitation = false): boolean {
  if (prevWasCitation) return true;
  if (!precedingText) return false;
  const lastChar = precedingText[precedingText.length - 1];
  return !/[\s(\["'“‘—–/\-]/.test(lastChar);
}

export function formatConciseCitationLabel(title: string, domain: string, maxLen = 36): string {
  const candidate = (title || '').replace(/\s+/g, ' ').trim();
  if (!candidate) return domain;
  if (candidate.length <= maxLen) return candidate;
  const slice = candidate.slice(0, maxLen - 1);
  const lastSpace = slice.lastIndexOf(' ');
  const trimmed = lastSpace > 14 ? slice.slice(0, lastSpace) : slice;
  return `${trimmed.replace(/[,:;.\-–—]+$/, '')}…`;
}

export function isRawUrlLabel(label: string): boolean {
  return /^https?:\/\/\S+$/i.test(label.trim());
}

export function formatBareUrlDisplayLabel(
  url: string,
  domain: string,
  preferDomainOnly = false
): string {
  const cleanDomain = domain || extractHostname(url) || url;
  if (preferDomainOnly) return cleanDomain;
  try {
    const parsed = new URL(url);
    const cleanPath = parsed.pathname.replace(/\/+$/, '');
    if (!cleanPath || cleanPath === '/') return cleanDomain;
    if (
      !parsed.search &&
      !parsed.hash &&
      cleanPath.length <= 28 &&
      !/[a-f0-9]{10,}/i.test(cleanPath) &&
      !/\d{6,}/.test(cleanPath)
    ) {
      const combined = `${cleanDomain}${cleanPath}`;
      if (combined.length <= 36) {
        return combined;
      }
    }
    return cleanDomain;
  } catch {
    return cleanDomain;
  }
}

function extractLeadingLineTitle(line: string, urlStartOffset: number): string {
  const before = line
    .slice(0, urlStartOffset)
    .replace(/^\s*(?:[-*+]|\d+[.)])\s+/, '')
    .replace(/[*_`]+/g, '')
    .replace(/[\s—–\-:|]+$/, '')
    .replace(/\s+/g, ' ')
    .trim();
  return before.length >= 3 ? before : '';
}

/**
 * Extracts an ordered list of sources from a Markdown response's Sources/References section
 * (preserving 1-based numbering for `[1]` / `[2]` footnote citations), then appends any
 * additional deduplicated turn sources from tool calls.
 */
export function extractIndexedSources(
  markdownText: string,
  externalSources?: readonly MessageSource[]
): MessageSource[] {
  const result: MessageSource[] = [];
  const seen = new Set<string>();

  const pushSource = (candidate: {
    url: string;
    title?: string;
    domain?: string;
    snippet?: string;
    kind?: MessageSource['kind'];
  }) => {
    const url = (candidate.url || '').trim().replace(/[),.;]+$/, '');
    if (!isSafeHttpUrl(url)) return;
    const key = normalizeSourceKey(url);
    if (seen.has(key)) return;
    seen.add(key);
    const domain = candidate.domain || extractHostname(url) || url;
    const rawTitle = (candidate.title || '').replace(/\s+/g, ' ').trim();
    const title =
      rawTitle && !isNumericCitationLabel(rawTitle) && !isRawUrlLabel(rawTitle)
        ? rawTitle
        : domain;
    result.push({
      url,
      title,
      domain,
      snippet: candidate.snippet,
      kind: candidate.kind || 'link',
    });
  };

  if (markdownText) {
    // Prefer explicit Sources / References section ordering first so `[1]` matches Source #1
    const sourcesSectionMatch = markdownText.match(
      /(?:^|\n)(?:#{1,4}[ \t]+|(?:\*\*|__))(?:Sources|References|Citations|Bibliography)(?:\*\*|__)?[ \t]*:?[^\n]*\r?\n([\s\S]*)$/i
    );
    if (sourcesSectionMatch) {
      const sectionLines = sourcesSectionMatch[1].split(/\r?\n/);
      for (const line of sectionLines) {
        const trimmedLine = line.trim();
        if (
          /^#{1,4}\s+/.test(trimmedLine) ||
          /^(?:\*\*|__)[^*_\n]+(?:\*\*|__)\s*:?$/.test(trimmedLine)
        ) {
          break;
        }
        for (const tok of parseMarkdownImagesAndLinks(line)) {
          if (tok.kind === 'link') {
            let title = tok.label;
            if (tok.isAutolink || isRawUrlLabel(tok.label)) {
              const urlIdx = line.indexOf(tok.url);
              title = urlIdx > 0 ? extractLeadingLineTitle(line, urlIdx) : '';
            }
            pushSource({ url: tok.url, title, kind: 'link' });
          }
        }
      }
    }

    // Fallback: inline Markdown links in document order (excluding raw code fences)
    const stripped = markdownText.replace(/```[\s\S]*?```/g, ' ');
    for (const tok of parseMarkdownImagesAndLinks(stripped)) {
      if (tok.kind === 'link') {
        pushSource({
          url: tok.url,
          title: tok.isAutolink || isRawUrlLabel(tok.label) ? '' : tok.label,
          kind: 'link',
        });
      }
    }
  }

  if (externalSources && externalSources.length > 0) {
    for (const src of externalSources) {
      pushSource(src);
    }
  }

  return result;
}

function makeCitationToken(
  url: string,
  rawLabel: string,
  sources?: readonly MessageSource[],
  explicitIndex?: number,
  gapLeft?: boolean,
  variant: 'inline' | 'chip' = 'chip',
  customDisplayLabel?: string
): InlineCitationToken {
  const domain = extractHostname(url) || url;
  const matched = sources?.find(
    (s) => normalizeSourceKey(s.url) === normalizeSourceKey(url)
  );
  const cleanLabel = rawLabel.replace(/^\[|\]$/g, '').trim();
  const hasDescriptiveRaw = Boolean(
    cleanLabel &&
      !isNumericCitationLabel(cleanLabel) &&
      !isCitationDomainLabel(cleanLabel, domain) &&
      !isRawUrlLabel(cleanLabel)
  );
  const matchedTitle =
    matched?.title &&
    !isNumericCitationLabel(matched.title) &&
    !isRawUrlLabel(matched.title)
      ? matched.title
      : '';
  const title = hasDescriptiveRaw
    ? cleanLabel
    : matchedTitle || (isRawUrlLabel(cleanLabel) ? domain : cleanLabel) || domain;

  const displayLabel =
    customDisplayLabel ||
    (variant === 'inline'
      ? title
      : formatConciseCitationLabel(matchedTitle || title, domain));

  return {
    kind: 'citation',
    url,
    domain,
    title: matchedTitle || title,
    displayLabel,
    variant,
    ...(explicitIndex !== undefined ? { index: explicitIndex } : {}),
    ...(gapLeft ? { gapLeft: true } : {}),
  };
}

function isCitationDomainLabel(label: string, domain: string): boolean {
  const clean = label.trim().toLowerCase().replace(/^www\./, '');
  if (!clean || !domain) return false;
  return clean === domain.toLowerCase();
}

/**
 * Splits plain text into safe inline segments where:
 * - `` `code` `` spans are isolated first (never parsed as links/citations)
 * - Parenthesized titled citations `([Title](url))` keep clean parentheses around `[icon] Title`
 * - Numeric markdown links `[[1]](url)` / `[1](url)`, domain links `[example.com](url)`,
 *   and bare/autolink URLs (`https://...`, `<https://...>`) become compact icon+label chips
 * - Natural prose links `[DuckDB docs](url)` and images `![alt](url)` preserve their full label/image
 * - URLs are never exposed to emphasis tokenizers (`_` / `*`)
 */
export function extractLinksAndCitationsPreservingCode(
  text: string,
  sources?: readonly MessageSource[]
): RichMarkdownSegment[] {
  const segments: RichMarkdownSegment[] = [];
  const codeRegex = /(`[^`\n]+`)/g;
  let last = 0;
  let m: RegExpExecArray | null;

  const getPrecedingContext = (): { text: string; isCitation: boolean } => {
    const prev = segments[segments.length - 1];
    if (!prev) return { text: '', isCitation: false };
    if (prev.kind === 'citation') return { text: '', isCitation: true };
    if (prev.kind === 'text') return { text: prev.text, isCitation: false };
    return { text: ')', isCitation: false };
  };

  const pushNonCode = (chunk: string) => {
    if (!chunk) return;
    const rawTokens = parseMarkdownImagesAndLinks(chunk);

    // Inspect token sequences for parenthesized citation groups:
    // e.g. `(` + link (+ `,`/`;`/`·`/`|` + link)* + `)`
    let idx = 0;
    while (idx < rawTokens.length) {
      const tok = rawTokens[idx];

      if (tok.kind === 'image') {
        segments.push({ kind: 'image', image: tok.image });
        idx += 1;
        continue;
      }

      if (tok.kind === 'link') {
        const domain = extractHostname(tok.url);
        const numericMatch = tok.label.trim().match(/^\[?(\d+)\]?$/);
        const prevCtx = getPrecedingContext();
        const gapLeft = needsLeftGap(prevCtx.text, prevCtx.isCitation);
        if (numericMatch) {
          segments.push(
            makeCitationToken(
              tok.url,
              tok.label,
              sources,
              parseInt(numericMatch[1], 10),
              gapLeft,
              'chip'
            )
          );
        } else if (isCitationDomainLabel(tok.label, domain)) {
          segments.push(
            makeCitationToken(tok.url, tok.label, sources, undefined, gapLeft, 'chip')
          );
        } else if (tok.isAutolink || isRawUrlLabel(tok.label)) {
          const hasPreceding =
            prevCtx.text.trim().length > 0 || segments.length > 0;
          const hasTrailing = rawTokens
            .slice(idx + 1)
            .some((t) => t.kind !== 'text' || t.text.trim().length > 0);
          const isStandalone = !hasPreceding && !hasTrailing;
          const precededBySeparator = /(?:[—–|:]|\s-)\s*$/.test(prevCtx.text);
          const matched = sources?.find(
            (s) => normalizeSourceKey(s.url) === normalizeSourceKey(tok.url)
          );
          const matchedTitle =
            matched?.title &&
            !isNumericCitationLabel(matched.title) &&
            !isRawUrlLabel(matched.title) &&
            matched.title.toLowerCase() !== domain.toLowerCase()
              ? matched.title
              : '';
          const bareLabel =
            isStandalone && matchedTitle
              ? formatConciseCitationLabel(matchedTitle, domain)
              : formatBareUrlDisplayLabel(tok.url, domain, precededBySeparator);
          segments.push(
            makeCitationToken(
              tok.url,
              tok.label,
              sources,
              undefined,
              gapLeft,
              'chip',
              bareLabel
            )
          );
        } else {
          segments.push({ kind: 'link', label: tok.label, url: tok.url });
        }
        idx += 1;
        continue;
      }

      // `tok.kind === 'text'`: check if it ends with `(` (or `( `) followed by 1+ links separated by `,`/`;`/`·`/`|` and closed by `)`
      if (tok.text.trimEnd().endsWith('(') && idx + 2 < rawTokens.length) {
        const openIdx = tok.text.lastIndexOf('(');
        let scan = idx + 1;
        const groupedLinks: Array<{
          label: string;
          url: string;
          isAutolink?: boolean;
          sepBefore?: string;
        }> = [];
        let validGroup = false;

        while (scan < rawTokens.length) {
          const cur = rawTokens[scan];
          if (cur.kind !== 'link') break;
          groupedLinks.push({
            label: cur.label,
            url: cur.url,
            isAutolink: cur.isAutolink,
            sepBefore:
              scan > idx + 1 && rawTokens[scan - 1]?.kind === 'text'
                ? (rawTokens[scan - 1] as { kind: 'text'; text: string }).text
                : undefined,
          });

          const after = rawTokens[scan + 1];
          if (!after || after.kind !== 'text') break;

          // Next separator `,` / `;` / `·` / `|` before another link
          if (
            /^\s*[,;·|]\s*$/.test(after.text) &&
            scan + 2 < rawTokens.length &&
            rawTokens[scan + 2].kind === 'link'
          ) {
            scan += 2;
            continue;
          }

          // Closing paren `)`
          if (/^\s*\)/.test(after.text)) {
            validGroup = true;
            const allNumericOrDomain = groupedLinks.every((gl) => {
              const dom = extractHostname(gl.url);
              return (
                /^\[?\d+\]?$/.test(gl.label.trim()) ||
                isCitationDomainLabel(gl.label, dom) ||
                Boolean(gl.isAutolink) ||
                isRawUrlLabel(gl.label)
              );
            });

            if (allNumericOrDomain) {
              const beforeParen = tok.text.slice(0, openIdx);
              if (beforeParen) {
                segments.push({ kind: 'text', text: beforeParen });
              }
              groupedLinks.forEach((gl, gIdx) => {
                const numMatch = gl.label.trim().match(/^\[?(\d+)\]?$/);
                const prevCtx = getPrecedingContext();
                const gapLeft = needsLeftGap(
                  gIdx === 0 ? prevCtx.text : '',
                  gIdx > 0 || prevCtx.isCitation
                );
                const dom = extractHostname(gl.url);
                const isBare = Boolean(gl.isAutolink) || isRawUrlLabel(gl.label);
                segments.push(
                  makeCitationToken(
                    gl.url,
                    gl.label,
                    sources,
                    numMatch ? parseInt(numMatch[1], 10) : undefined,
                    gapLeft,
                    'chip',
                    isBare ? formatBareUrlDisplayLabel(gl.url, dom, true) : undefined
                  )
                );
              });
              const afterCloseIdx = after.text.indexOf(')');
              const remainder = after.text.slice(afterCloseIdx + 1);
              if (remainder) {
                rawTokens[scan + 1] = { kind: 'text', text: remainder };
                idx = scan + 1;
              } else {
                idx = scan + 2;
              }
            } else {
              // Titled parenthesized citations: keep `(` ... `)` and separators around `[icon] Title`
              const upToOpen = tok.text.slice(0, openIdx + 1);
              if (upToOpen) {
                segments.push({ kind: 'text', text: upToOpen });
              }
              groupedLinks.forEach((gl, gIdx) => {
                if (gIdx > 0) {
                  segments.push({ kind: 'text', text: gl.sepBefore || ', ' });
                }
                const numMatch = gl.label.trim().match(/^\[?(\d+)\]?$/);
                segments.push(
                  makeCitationToken(
                    gl.url,
                    gl.label,
                    sources,
                    numMatch ? parseInt(numMatch[1], 10) : undefined,
                    false,
                    'inline'
                  )
                );
              });
              const afterCloseIdx = after.text.indexOf(')');
              const closeAndRest = after.text.slice(afterCloseIdx);
              if (closeAndRest) {
                rawTokens[scan + 1] = { kind: 'text', text: closeAndRest };
                idx = scan + 1;
              } else {
                idx = scan + 2;
              }
            }
            break;
          }

          break;
        }

        if (validGroup) continue;
      }

      segments.push({ kind: 'text', text: tok.text });
      idx += 1;
    }
  };

  while ((m = codeRegex.exec(text)) !== null) {
    if (m.index > last) {
      pushNonCode(text.slice(last, m.index));
    }
    segments.push({ kind: 'code', text: m[1].slice(1, -1) });
    last = m.index + m[0].length;
  }
  if (last < text.length) {
    pushNonCode(text.slice(last));
  }

  return segments;
}

/**
 * Resolves bare footnote/numeric citations (`[1]`, `[1, 2]`, `[1][2]`, `[^1]`) in a plain non-math
 * text fragment into citation chip tokens when matching indexed sources exist.
 * Avoids false positives on code/array indexing such as `arr[1]` or `matrix[0][1]`.
 */
export function resolveBareNumericCitations(
  text: string,
  sources?: readonly MessageSource[]
): Array<{ kind: 'text'; text: string } | InlineCitationToken> {
  if (!text || !sources || sources.length === 0) {
    return text ? [{ kind: 'text', text }] : [];
  }

  const out: Array<{ kind: 'text'; text: string } | InlineCitationToken> = [];
  const regex = /(?<![A-Za-z0-9_$\]])((?:\[\^?\d+(?:\s*,\s*\d+)*\])+)(?!\s*\()/g;
  let last = 0;
  let match: RegExpExecArray | null;

  while ((match = regex.exec(text)) !== null) {
    const nums: number[] = [];
    const innerBracketRe = /\[\^?(\d+(?:\s*,\s*\d+)*)\]/g;
    let bm: RegExpExecArray | null;
    while ((bm = innerBracketRe.exec(match[1])) !== null) {
      for (const rawNum of bm[1].split(',')) {
        const parsed = parseInt(rawNum.trim(), 10);
        if (Number.isFinite(parsed)) nums.push(parsed);
      }
    }

    const allValid = nums.length > 0 && nums.every((n) => n >= 1 && n <= sources.length);
    if (!allValid) continue;

    const beforeSegment = text.slice(last, match.index);
    if (beforeSegment) {
      out.push({ kind: 'text', text: beforeSegment });
    }
    const prevNode = out[out.length - 1];
    const precedingText = prevNode?.kind === 'text' ? prevNode.text : '';
    const prevWasCitation = prevNode?.kind === 'citation';

    nums.forEach((num, nIdx) => {
      const src = sources[num - 1];
      const gapLeft = needsLeftGap(
        nIdx === 0 ? precedingText : '',
        nIdx > 0 || prevWasCitation
      );
      out.push(makeCitationToken(src.url, String(num), sources, num, gapLeft, 'chip'));
    });
    last = match.index + match[0].length;
  }

  if (last < text.length) {
    out.push({ kind: 'text', text: text.slice(last) });
  }

  return out;
}
