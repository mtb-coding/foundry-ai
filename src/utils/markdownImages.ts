export interface ParsedMarkdownImage {
  alt: string;
  url: string;
  title?: string;
  linkUrl?: string;
}

export type MarkdownInlineToken =
  | { kind: 'text'; text: string }
  | { kind: 'image'; image: ParsedMarkdownImage }
  | { kind: 'link'; label: string; url: string; isAutolink?: boolean };

/**
 * Defense-in-depth client check: only permits public http(s) URLs.
 * Full DNS/IP SSRF validation is enforced server-side in /api/web/image.
 */
export function isSafeHttpUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed || /[\s<>"'`]/.test(trimmed)) return false;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    if (parsed.username || parsed.password) return false;
    const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (
      !host ||
      host === 'localhost' ||
      host.endsWith('.localhost') ||
      host === '127.0.0.1' ||
      host === '0.0.0.0' ||
      host === '::1' ||
      host.startsWith('10.') ||
      host.startsWith('192.168.') ||
      host.startsWith('169.254.') ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(host)
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

export function extractHostname(rawUrl: string): string {
  try {
    return new URL(rawUrl).hostname.replace(/^www\./i, '');
  } catch {
    return '';
  }
}

/**
 * Parses a balanced `(...)` destination starting at `openParenIdx`, supporting
 * nested parentheses common in Wikipedia/Wikimedia image URLs like `Saturn_(planet).jpg`
 * and optional quoted titles `url "caption"`.
 */
function parseParenDestination(
  text: string,
  openParenIdx: number
): { url: string; title?: string; endIdx: number } | null {
  if (text[openParenIdx] !== '(') return null;
  let i = openParenIdx + 1;
  while (i < text.length && text[i] === ' ') i++;

  let url = '';
  if (text[i] === '<') {
    const closeAngle = text.indexOf('>', i + 1);
    if (closeAngle === -1) return null;
    url = text.slice(i + 1, closeAngle).trim();
    i = closeAngle + 1;
  } else {
    let depth = 0;
    const start = i;
    while (i < text.length) {
      const ch = text[i];
      if (ch === '\\' && i + 1 < text.length) {
        i += 2;
        continue;
      }
      if (ch === '(') {
        depth += 1;
        i += 1;
        continue;
      }
      if (ch === ')') {
        if (depth === 0) break;
        depth -= 1;
        i += 1;
        continue;
      }
      if (ch === ' ' || ch === '\t' || ch === '\n') {
        break;
      }
      i += 1;
    }
    url = text.slice(start, i).trim();
  }

  while (i < text.length && (text[i] === ' ' || text[i] === '\t')) i++;

  let title: string | undefined;
  if (i < text.length && (text[i] === '"' || text[i] === "'")) {
    const quote = text[i];
    i += 1;
    const tStart = i;
    while (i < text.length && text[i] !== quote) {
      if (text[i] === '\\' && i + 1 < text.length) i += 2;
      else i += 1;
    }
    if (i >= text.length) return null;
    title = text.slice(tStart, i).trim();
    i += 1;
    while (i < text.length && (text[i] === ' ' || text[i] === '\t')) i++;
  }

  if (text[i] !== ')') return null;
  return { url, title, endIdx: i + 1 };
}

function parseBracketText(text: string, openBracketIdx: number): { label: string; closeIdx: number } | null {
  if (text[openBracketIdx] !== '[') return null;
  let depth = 0;
  let i = openBracketIdx;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '\\' && i + 1 < text.length) {
      i += 2;
      continue;
    }
    if (ch === '[') depth += 1;
    else if (ch === ']') {
      depth -= 1;
      if (depth === 0) {
        return { label: text.slice(openBracketIdx + 1, i), closeIdx: i };
      }
    }
    i += 1;
  }
  return null;
}

function countChar(str: string, ch: string): number {
  let count = 0;
  for (let i = 0; i < str.length; i++) {
    if (str[i] === ch) count += 1;
  }
  return count;
}

function trimTrailingBareUrlPunctuation(raw: string, prevChar: string): string {
  let url = raw;
  while (url.length > 0) {
    const last = url[url.length - 1];
    if (
      /[.,;:!?…"'”’»›。，；*]/.test(last) ||
      (last === '~' && prevChar === '~') ||
      (last === '_' && prevChar === '_')
    ) {
      url = url.slice(0, -1);
      continue;
    }
    if (last === ')') {
      if (countChar(url, ')') > countChar(url, '(')) {
        url = url.slice(0, -1);
        continue;
      }
      break;
    }
    if (last === ']') {
      if (countChar(url, ']') > countChar(url, '[')) {
        url = url.slice(0, -1);
        continue;
      }
      break;
    }
    if (last === '}') {
      if (countChar(url, '}') > countChar(url, '{')) {
        url = url.slice(0, -1);
        continue;
      }
      break;
    }
    break;
  }
  return url;
}

function parseAngleAutolink(
  text: string,
  openIdx: number
): { url: string; endIdx: number } | null {
  if (text[openIdx] !== '<') return null;
  const closeIdx = text.indexOf('>', openIdx + 1);
  if (closeIdx === -1) return null;
  const candidate = text.slice(openIdx + 1, closeIdx);
  if (!/^https?:\/\//i.test(candidate) || /\s/.test(candidate)) return null;
  if (!isSafeHttpUrl(candidate)) return null;
  const host = extractHostname(candidate);
  if (!host || !host.includes('.')) return null;
  return { url: candidate, endIdx: closeIdx + 1 };
}

function parseBareHttpUrl(
  text: string,
  startIdx: number
): { url: string; endIdx: number } | null {
  const ch = text[startIdx];
  if (ch !== 'h' && ch !== 'H') return null;
  const prefix = text.slice(startIdx, startIdx + 8).toLowerCase();
  if (!prefix.startsWith('http://') && !prefix.startsWith('https://')) return null;

  const prevChar = startIdx > 0 ? text[startIdx - 1] : '';
  if (prevChar && /[A-Za-z0-9_-]/.test(prevChar)) return null;

  let end = startIdx;
  while (end < text.length && !/[\s<>"'`]/.test(text[end])) {
    end += 1;
  }
  const candidate = trimTrailingBareUrlPunctuation(text.slice(startIdx, end), prevChar);
  if (!candidate || !isSafeHttpUrl(candidate)) return null;
  const host = extractHostname(candidate);
  if (!host || !host.includes('.')) return null;
  return { url: candidate, endIdx: startIdx + candidate.length };
}

/**
 * Splits plain text into text, Markdown image `![alt](url)`, linked image `[![alt](url)](href)`,
 * Markdown link `[label](url)`, angle-bracket autolink `<https://...>`, and bare `http(s)://...`
 * URL tokens while rejecting unsafe URL schemes and private/local hosts.
 */
export function parseMarkdownImagesAndLinks(text: string): MarkdownInlineToken[] {
  const tokens: MarkdownInlineToken[] = [];
  let i = 0;
  let textStart = 0;

  const pushText = (end: number) => {
    if (end > textStart) {
      tokens.push({ kind: 'text', text: text.slice(textStart, end) });
    }
  };

  while (i < text.length) {
    // 1) Linked image: [![alt](imgUrl)](linkUrl)
    if (text[i] === '[' && text[i + 1] === '!' && text[i + 2] === '[') {
      const altBracket = parseBracketText(text, i + 2);
      if (altBracket && text[altBracket.closeIdx + 1] === '(') {
        const imgDest = parseParenDestination(text, altBracket.closeIdx + 1);
        if (imgDest && text[imgDest.endIdx] === ']' && text[imgDest.endIdx + 1] === '(') {
          const linkDest = parseParenDestination(text, imgDest.endIdx + 1);
          if (linkDest && isSafeHttpUrl(imgDest.url)) {
            pushText(i);
            tokens.push({
              kind: 'image',
              image: {
                alt: altBracket.label.trim() || 'Web image',
                url: imgDest.url,
                title: imgDest.title,
                linkUrl: isSafeHttpUrl(linkDest.url) ? linkDest.url : undefined,
              },
            });
            i = linkDest.endIdx;
            textStart = i;
            continue;
          }
        }
      }
    }

    // 2) Standard image: ![alt](imgUrl "optional title")
    if (text[i] === '!' && text[i + 1] === '[') {
      const altBracket = parseBracketText(text, i + 1);
      if (altBracket && text[altBracket.closeIdx + 1] === '(') {
        const dest = parseParenDestination(text, altBracket.closeIdx + 1);
        if (dest && isSafeHttpUrl(dest.url)) {
          pushText(i);
          tokens.push({
            kind: 'image',
            image: {
              alt: altBracket.label.trim() || 'Web image',
              url: dest.url,
              title: dest.title,
            },
          });
          i = dest.endIdx;
          textStart = i;
          continue;
        }
      }
    }

    // 3) Standard link: [label](url)
    if (text[i] === '[') {
      const labelBracket = parseBracketText(text, i);
      if (labelBracket && labelBracket.label.trim() && text[labelBracket.closeIdx + 1] === '(') {
        const dest = parseParenDestination(text, labelBracket.closeIdx + 1);
        if (dest && isSafeHttpUrl(dest.url)) {
          pushText(i);
          tokens.push({
            kind: 'link',
            label: labelBracket.label,
            url: dest.url,
          });
          i = dest.endIdx;
          textStart = i;
          continue;
        }
      }
    }

    // 4) Angle-bracket autolink: <https://example.com>
    if (text[i] === '<') {
      const autoLink = parseAngleAutolink(text, i);
      if (autoLink) {
        pushText(i);
        tokens.push({
          kind: 'link',
          label: autoLink.url,
          url: autoLink.url,
          isAutolink: true,
        });
        i = autoLink.endIdx;
        textStart = i;
        continue;
      }
    }

    // 5) Bare public URL: https://example.com/path
    if (text[i] === 'h' || text[i] === 'H') {
      const bare = parseBareHttpUrl(text, i);
      if (bare) {
        pushText(i);
        tokens.push({
          kind: 'link',
          label: bare.url,
          url: bare.url,
          isAutolink: true,
        });
        i = bare.endIdx;
        textStart = i;
        continue;
      }
    }

    i += 1;
  }

  pushText(text.length);
  return tokens;
}

/**
 * If a trimmed Markdown line contains only one or more Markdown images (optionally separated by
 * whitespace or `|`), returns those images so the renderer can display them as a figure/gallery.
 */
export function parseStandaloneMarkdownImages(line: string): ParsedMarkdownImage[] | null {
  const trimmed = line.trim();
  if (!trimmed || !trimmed.includes('![')) return null;
  const tokens = parseMarkdownImagesAndLinks(trimmed);
  const images: ParsedMarkdownImage[] = [];
  for (const tok of tokens) {
    if (tok.kind === 'image') {
      images.push(tok.image);
    } else if (tok.kind === 'text') {
      if (tok.text.replace(/[\s|·•]+/g, '') !== '') {
        return null;
      }
    } else {
      return null;
    }
  }
  return images.length > 0 ? images : null;
}
