import type { AgentToolStep, MessageSource } from '../types/harness';
import { extractHostname, isSafeHttpUrl, parseMarkdownImagesAndLinks } from './markdownImages';

function normalizeDedupKey(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl.trim());
    parsed.hash = '';
    return parsed.toString().replace(/\/+$/, '').toLowerCase();
  } catch {
    return rawUrl.trim().replace(/\/+$/, '').toLowerCase();
  }
}

function titleFromUrl(url: string): string {
  try {
    const parsed = new URL(url);
    const segment = decodeURIComponent(parsed.pathname.split('/').filter(Boolean).pop() || '');
    const cleaned = segment.replace(/[-_]+/g, ' ').replace(/\.[a-z0-9]{2,5}$/i, '').trim();
    if (cleaned.length >= 3) {
      return cleaned.slice(0, 72);
    }
    return parsed.hostname.replace(/^www\./i, '');
  } catch {
    return url;
  }
}

function addSource(
  map: Map<string, MessageSource>,
  candidate: {
    url: string;
    title?: string;
    snippet?: string;
    kind: MessageSource['kind'];
  }
) {
  const url = candidate.url.trim().replace(/[),.;]+$/, '');
  if (!isSafeHttpUrl(url)) return;
  const key = normalizeDedupKey(url);
  const domain = extractHostname(url) || url;
  const rawTitle = (candidate.title || '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^(?:\*\*|__|[*`])+/, '')
    .replace(/(?:\*\*|__|[*`])+$/, '')
    .trim();
  const cleanTitle =
    /^(?:\[\s*\d+\s*\]|\d+|\^\d+)$/.test(rawTitle) || /^https?:\/\//i.test(rawTitle)
      ? ''
      : rawTitle;
  const cleanSnippet = (candidate.snippet || '').replace(/\s+/g, ' ').trim().slice(0, 180);

  const existing = map.get(key);
  if (existing) {
    if ((!existing.title || existing.title === existing.domain) && cleanTitle) {
      existing.title = cleanTitle;
    }
    if (!existing.snippet && cleanSnippet) {
      existing.snippet = cleanSnippet;
    }
    return;
  }

  map.set(key, {
    url,
    title: cleanTitle || titleFromUrl(url),
    domain,
    snippet: cleanSnippet || undefined,
    kind: candidate.kind,
  });
}

function parseStepSources(step: AgentToolStep, map: Map<string, MessageSource>) {
  if (step.status !== 'completed') return;
  const output = step.output || '';
  const args = step.arguments || {};

  if (step.name === 'fetch_url' && typeof args.url === 'string') {
    const titleMatch = output.match(/^(?:#+\s*|Title:\s*)(.+)$/m);
    addSource(map, {
      url: args.url,
      title: titleMatch?.[1]?.trim(),
      kind: 'web',
    });
  }

  if (step.name === 'web_search' || step.name === 'search_images') {
    const kind: MessageSource['kind'] = step.name === 'search_images' ? 'image' : 'web';
    const lines = output.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].trim();
      // Pattern: "1. Title — https://..." or "1. [Title](https://...)"
      const numberedDash = line.match(/^\d+\.\s+(.+?)\s+[—–-]\s+(https?:\/\/\S+)/);
      if (numberedDash) {
        const nextLine = lines[i + 1]?.trim() || '';
        const snippet = nextLine && !/^\d+\./.test(nextLine) && !/^https?:\/\//.test(nextLine) ? nextLine : undefined;
        addSource(map, { url: numberedDash[2], title: numberedDash[1], snippet, kind });
        continue;
      }

      // Pattern: "Source: https://..." or "URL: https://..."
      const labeledUrl = line.match(/^(?:Source|URL|Page|Link)\s*:\s*(https?:\/\/\S+)/i);
      if (labeledUrl) {
        const prevTitle = lines[i - 1]?.trim().replace(/^\d+\.\s+/, '').replace(/^[-*]\s+/, '');
        addSource(map, {
          url: labeledUrl[1],
          title: prevTitle && !/^https?:\/\//.test(prevTitle) ? prevTitle : undefined,
          kind,
        });
        continue;
      }

      // Markdown links on the line
      for (const tok of parseMarkdownImagesAndLinks(line)) {
        if (tok.kind === 'link') {
          addSource(map, { url: tok.url, title: tok.label, kind });
        } else if (tok.kind === 'image') {
          const target = tok.image.linkUrl || tok.image.url;
          addSource(map, { url: target, title: tok.image.title || tok.image.alt, kind: 'image' });
        }
      }

      // Fallback bare URLs in search step output
      const bareMatches = line.match(/https?:\/\/[^\s<>"'`)\]]+/g);
      if (bareMatches) {
        for (const u of bareMatches) {
          addSource(map, { url: u, kind });
        }
      }
    }
  }
}

/**
 * Extracts and deduplicates all safe public web sources from an assistant turn's
 * agent tool outputs (web_search, fetch_url, search_images) and Markdown citations.
 */
export function extractSourcesFromTurn(
  assistantText: string,
  agentSteps?: AgentToolStep[]
): MessageSource[] {
  const map = new Map<string, MessageSource>();

  if (agentSteps && agentSteps.length > 0) {
    for (const step of agentSteps) {
      parseStepSources(step, map);
    }
  }

  if (assistantText) {
    const cleanText = assistantText
      .replace(/<think>[\s\S]*?(?:<\/think>|$)/gi, ' ')
      .replace(/<artifact\b[^>]*>[\s\S]*?(?:<\/artifact>|$)/gi, ' ')
      .replace(/<foundry_file\b[^>]*>[\s\S]*?(?:<\/foundry_file>|$)/gi, ' ')
      .replace(/<foundry_patch\b[^>]*>[\s\S]*?(?:<\/foundry_patch>|$)/gi, ' ')
      .replace(/```[\s\S]*?```/g, ' ');

    for (const tok of parseMarkdownImagesAndLinks(cleanText)) {
      if (tok.kind === 'link') {
        addSource(map, { url: tok.url, title: tok.label, kind: 'link' });
      } else if (tok.kind === 'image' && tok.image.linkUrl) {
        addSource(map, {
          url: tok.image.linkUrl,
          title: tok.image.title || tok.image.alt,
          kind: 'image',
        });
      }
    }
  }

  return Array.from(map.values()).slice(0, 16);
}
