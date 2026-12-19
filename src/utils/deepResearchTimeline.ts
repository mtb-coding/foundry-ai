import type { AgentRound, AgentToolStep } from '../types/harness';

export interface ResearchWebResult {
  title: string;
  url: string;
  domain: string;
  snippet?: string;
}

export type ResearchEvent =
  | {
      id: string;
      kind: 'reasoning';
      phaseId: string;
      bullets: string[];
      raw: string;
    }
  | {
      id: string;
      kind: 'search';
      phaseId: string;
      query: string;
      status: AgentToolStep['status'];
      results: ResearchWebResult[];
      totalCount: number;
      durationMs?: number;
      error?: string;
    }
  | {
      id: string;
      kind: 'browse';
      phaseId: string;
      url: string;
      domain: string;
      title: string;
      excerpt?: string;
      status: AgentToolStep['status'];
      durationMs?: number;
      error?: string;
    }
  | {
      id: string;
      kind: 'subagents';
      phaseId: string;
      status: AgentToolStep['status'];
      durationMs?: number;
      branches: Array<{
        id: string;
        role: string;
        task: string;
        status: string;
        activeTool?: string;
        toolCount: number;
      }>;
    }
  | {
      id: string;
      kind: 'tool';
      phaseId: string;
      name: string;
      summary: string;
      status: AgentToolStep['status'];
      output?: string;
      durationMs?: number;
    };

export interface ResearchPhase {
  id: string;
  title: string;
  status: 'completed' | 'active' | 'pending';
  eventCount: number;
}

export interface ResearchTimelineModel {
  phases: ResearchPhase[];
  events: ResearchEvent[];
  uniquePages: ResearchWebResult[];
  totalDurationMs: number;
  isActive: boolean;
  activePhaseId: string | null;
}

/**
 * Extracts a clean display hostname (without leading `www.`) from a URL.
 */
export function extractDomain(url: string): string {
  const trimmed = (url || '').trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    return parsed.hostname.replace(/^www\./i, '');
  } catch {
    const stripped = trimmed.replace(/^https?:\/\//i, '').replace(/^www\./i, '');
    return stripped.split(/[/?#]/)[0] || trimmed;
  }
}

/**
 * Parses formatted `web_search` tool output (live `agentRunner` format or numbered parenthetical format)
 * into structured web results with title, URL, domain, and optional snippet.
 */
export function parseWebSearchOutput(output: string): ResearchWebResult[] {
  if (!output || !output.trim()) return [];
  const results: ResearchWebResult[] = [];
  const seen = new Set<string>();

  // Format A (agentRunner.ts live output):
  // 1. **Title**
  //    URL: https://example.com/path
  //    Optional snippet line
  const blockRegex =
    /(?:^|\n)\s*\d+\.\s+\*\*(.+?)\*\*\s*\n\s*URL:\s*(https?:\/\/[^\s)\]]+)(?:\n[ \t]+([^\n]+))?/g;
  let match: RegExpExecArray | null;
  while ((match = blockRegex.exec(output)) !== null) {
    const title = match[1].trim();
    const url = match[2].trim().replace(/[.,;]+$/, '');
    const rawSnippet = match[3]?.trim();
    const snippet =
      rawSnippet && !/^Use fetch_url/i.test(rawSnippet) && !/^\d+\.\s/.test(rawSnippet)
        ? rawSnippet
        : undefined;
    if (url && !seen.has(url)) {
      seen.add(url);
      results.push({
        title: title || extractDomain(url),
        url,
        domain: extractDomain(url),
        snippet,
      });
    }
  }

  if (results.length > 0) return results;

  // Format B (numbered markdown links or parenthetical URLs):
  // 1. [Title](https://example.com) — snippet
  // 1. Title (https://example.com)
  const lines = output.split('\n');
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!/^\d+\.\s+/.test(line)) continue;
    const mdMatch = line.match(/^\d+\.\s+\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)(?:\s*[-—:]\s*(.+))?/);
    if (mdMatch) {
      const url = mdMatch[2].trim();
      if (!seen.has(url)) {
        seen.add(url);
        results.push({
          title: mdMatch[1].trim(),
          url,
          domain: extractDomain(url),
          snippet: mdMatch[3]?.trim() || undefined,
        });
      }
      continue;
    }
    const parenMatch = line.match(/^\d+\.\s+(.+?)\s+\((https?:\/\/[^\s)]+)\)(?:\s*[-—:]\s*(.+))?$/);
    if (parenMatch) {
      const url = parenMatch[2].trim();
      if (!seen.has(url)) {
        seen.add(url);
        results.push({
          title: parenMatch[1].replace(/^\*\*|\*\*$/g, '').trim(),
          url,
          domain: extractDomain(url),
          snippet: parenMatch[3]?.trim() || undefined,
        });
      }
    }
  }

  return results;
}

/**
 * Parses `fetch_url` tool output into a clean page record and concise finding excerpt.
 */
export function parseFetchUrlOutput(
  output: string,
  fallbackUrl = ''
): { url: string; domain: string; title: string; excerpt: string } {
  const safeOutput = (output || '').trim();
  let url = fallbackUrl.trim();
  let title = '';
  let body = safeOutput;

  // Live format: `Fetched: https://example.com (Page Title) [truncated]\n\n<body>`
  const fetchedMatch = safeOutput.match(
    /^Fetched:\s*(https?:\/\/[^\s(]+)(?:\s+\(([^)]+)\))?(?:\s+\[truncated\])?\s*(?:\n+([\s\S]*))?$/i
  );
  if (fetchedMatch) {
    url = fetchedMatch[1].trim();
    title = (fetchedMatch[2] || '').trim();
    body = (fetchedMatch[3] || '').trim();
  } else {
    // Demo / summary format: `Fetched primary source (https://...) — ...`
    const altMatch = safeOutput.match(/(https?:\/\/[^\s)]+)/);
    if (altMatch && !url) {
      url = altMatch[1].trim();
    }
    const dashIdx = safeOutput.indexOf('—');
    if (dashIdx >= 0) {
      body = safeOutput.slice(dashIdx + 1).trim();
    }
  }

  const domain = extractDomain(url);
  // Extract a clean first non-heading sentence/paragraph as excerpt
  const cleanedLines = body
    .split('\n')
    .map((l) => l.replace(/^#+\s*/, '').replace(/^[-*•]\s+/, '').trim())
    .filter((l) => l.length > 16 && !/^!\[/.test(l) && !/^https?:\/\//i.test(l));

  let excerpt = cleanedLines.slice(0, 2).join(' ').replace(/\s+/g, ' ').trim();
  if (excerpt.length > 220) {
    excerpt = `${excerpt.slice(0, 217).trimEnd()}…`;
  }

  return {
    url,
    domain,
    title: title || domain || url || 'Web page',
    excerpt,
  };
}

const COMPLETE_STEP_TAG_REGEX = /<step\b[^>]*>([\s\S]{0,200}?)<\/step>/gi;
const UNCLOSED_LINE_STEP_TAG_REGEX = /<step\b[^>]*>([^\n<]*)(?=\n)/gi;
const TRAILING_INCOMPLETE_STEP_TAG_REGEX = /<step\b[^>]*>([^\n<]*)$/i;
const TRAILING_PARTIAL_STEP_OPEN_REGEX = /<\/?s(?:t(?:e(?:p(?:\s[^>]*)?)?)?)?$/i;

function normalizeStepTitle(raw: string): string {
  const cleaned = raw
    .replace(/\r?\n+/g, ' ')
    .replace(/^#{1,6}\s+/, '')
    .replace(/^[*_`"'•\-–—]+|[*_`"'•\-–—:;.,]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return '';
  return cleaned.length > 64 ? `${cleaned.slice(0, 61).trimEnd()}…` : cleaned;
}

/**
 * Extracts all AI-generated `<step>...</step>` milestone titles from text.
 * Also recovers single-line unclosed `<step>Title\n...` tags (common with local models),
 * and when `allowPartial` is true (streaming), extracts an in-progress trailing `<step>...` tag.
 */
export function extractStepTags(
  text: string,
  options?: { allowPartial?: boolean }
): string[] {
  if (!text) return [];
  const titles: string[] = [];
  const orderedMatches: Array<{ index: number; raw: string }> = [];

  for (const match of text.matchAll(COMPLETE_STEP_TAG_REGEX)) {
    orderedMatches.push({ index: match.index ?? 0, raw: match[1] || '' });
  }

  // Recover single-line unclosed `<step>Title\n...` tags without swallowing following paragraphs.
  const maskedComplete = text.replace(COMPLETE_STEP_TAG_REGEX, (m) => ' '.repeat(m.length));
  for (const match of maskedComplete.matchAll(UNCLOSED_LINE_STEP_TAG_REGEX)) {
    orderedMatches.push({ index: match.index ?? 0, raw: match[1] || '' });
  }

  orderedMatches.sort((a, b) => a.index - b.index);
  for (const item of orderedMatches) {
    const normalized = normalizeStepTitle(item.raw);
    if (normalized) {
      titles.push(normalized);
    }
  }

  if (options?.allowPartial) {
    const maskedAll = maskedComplete.replace(UNCLOSED_LINE_STEP_TAG_REGEX, (m) =>
      ' '.repeat(m.length)
    );
    const partial = maskedAll.match(TRAILING_INCOMPLETE_STEP_TAG_REGEX);
    if (partial) {
      const normalized = normalizeStepTitle(partial[1] || '');
      if (normalized.length >= 2) {
        titles.push(normalized);
      }
    }
  }

  return titles;
}

/**
 * Returns the latest `<step>...</step>` milestone title found in text, if any.
 */
export function extractLatestStepTag(
  text: string,
  options?: { allowPartial?: boolean }
): string | undefined {
  const titles = extractStepTags(text, options);
  return titles.length > 0 ? titles[titles.length - 1] : undefined;
}

/**
 * Removes `<step>...</step>` tags (plus single-line unclosed `<step>Title\n` tags and optional
 * trailing incomplete `<step>...` streaming fragments) without swallowing report prose beneath.
 */
export function stripStepTags(
  text: string,
  options?: { stripIncomplete?: boolean }
): string {
  if (!text) return '';
  let result = text.replace(COMPLETE_STEP_TAG_REGEX, '');
  result = result.replace(UNCLOSED_LINE_STEP_TAG_REGEX, '');
  if (options?.stripIncomplete) {
    result = result.replace(TRAILING_INCOMPLETE_STEP_TAG_REGEX, '');
    result = result.replace(TRAILING_PARTIAL_STEP_OPEN_REGEX, '');
  }
  return result
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Turns a round's reasoning or pre-tool narration into concise display bullets,
 * an AI-generated `<step>` title (if present), and an optional bold milestone heading fallback.
 */
export function extractReasoningSummary(
  text: string,
  options?: { allowPartialStepTag?: boolean }
): {
  stepTitle?: string;
  heading?: string;
  bullets: string[];
  raw: string;
} {
  const source = text || '';
  const stepTitle = extractLatestStepTag(source, {
    allowPartial: options?.allowPartialStepTag,
  });
  const raw = stripStepTags(source, {
    stripIncomplete: options?.allowPartialStepTag,
  });
  if (!raw) return { stepTitle, bullets: [], raw: '' };

  const lines = raw
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

  let heading: string | undefined;
  const bullets: string[] = [];

  for (const line of lines) {
    // Explicit bold/heading milestone line (e.g. `**Assessing user intent**` or `### Checking benchmarks`)
    const boldHeading = line.match(/^(?:#{1,4}\s+|\*\*)([^*\n]{3,48})(?:\*\*)?:?$/);
    if (boldHeading && !heading && bullets.length === 0) {
      heading = boldHeading[1].trim().replace(/[.:\s]+$/, '');
      continue;
    }

    const cleaned = line
      .replace(/^[-*•]\s+/, '')
      .replace(/^\d+\.\s+/, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (!cleaned) continue;

    if (bullets.length < 6) {
      bullets.push(cleaned.length > 260 ? `${cleaned.slice(0, 257).trimEnd()}…` : cleaned);
    }
  }

  // Fallback if everything was one paragraph: split into up to 5 clean sentences
  if (bullets.length === 0 && raw) {
    const sentences = raw
      .replace(/\s+/g, ' ')
      .split(/(?<=[.!?])\s+/)
      .filter((s) => s.trim().length > 6);
    for (const s of sentences.slice(0, 5)) {
      bullets.push(s.length > 260 ? `${s.slice(0, 257).trimEnd()}…` : s);
    }
  }

  return { stepTitle, heading, bullets, raw };
}

function summarizeGenericToolArgs(step: AgentToolStep): string {
  const args = step.arguments || {};
  if (typeof args.query === 'string' && args.query.trim()) return `"${args.query.trim()}"`;
  if (typeof args.path === 'string' && args.path.trim()) return args.path.trim();
  if (typeof args.url === 'string' && args.url.trim()) return extractDomain(args.url.trim());
  if (typeof args.directory === 'string' && args.directory.trim()) return args.directory.trim();
  return '';
}

function derivePhaseTitle(
  roundIndex: number,
  roundSteps: AgentToolStep[],
  reasoningHeading?: string,
  explicitStepTitle?: string
): string {
  if (explicitStepTitle) {
    return explicitStepTitle;
  }
  if (reasoningHeading && reasoningHeading.length <= 48) {
    return reasoningHeading;
  }
  const hasSearch = roundSteps.some((s) => s.name === 'web_search');
  const hasBrowse = roundSteps.some((s) => s.name === 'fetch_url');
  const hasSubAgents = roundSteps.some((s) => s.name === 'spawn_subagents');
  const hasTime = roundSteps.some((s) => s.name === 'get_current_time');

  if (hasSubAgents) return 'Parallel research branches';
  if (hasSearch && hasBrowse) {
    return roundIndex === 0 ? 'Searching & reading sources' : 'Cross-checking sources';
  }
  if (hasSearch) {
    const firstQuery = String(
      roundSteps.find((s) => s.name === 'web_search')?.arguments?.query || ''
    ).trim();
    if (roundIndex === 0) return 'Exploring initial sources';
    if (firstQuery) {
      const compact = firstQuery.length > 26 ? `${firstQuery.slice(0, 24).trimEnd()}…` : firstQuery;
      return `Investigating ${compact}`;
    }
    return `Follow-up search ${roundIndex + 1}`;
  }
  if (hasBrowse) {
    const firstUrl = String(
      roundSteps.find((s) => s.name === 'fetch_url')?.arguments?.url || ''
    ).trim();
    const dom = extractDomain(firstUrl);
    return dom ? `Reading ${dom}` : 'Browsing primary sources';
  }
  if (hasTime) return 'Verifying current timeline';
  if (roundIndex === 0) return 'Assessing research scope';
  return `Research step ${roundIndex + 1}`;
}

/**
 * Builds the structured two-pane Deep Research timeline model from agent rounds,
 * tool steps, live thinking streams, and optional live content containing `<step>` tags.
 */
export function buildDeepResearchTimeline(params: {
  rounds?: AgentRound[];
  steps: AgentToolStep[];
  liveThinking?: string;
  liveContent?: string;
  isThinkingNow?: boolean;
  isStreaming: boolean;
  hasFinalContent: boolean;
}): ResearchTimelineModel {
  const {
    rounds,
    steps,
    liveThinking,
    liveContent,
    isThinkingNow,
    isStreaming,
    hasFinalContent,
  } = params;

  const phases: ResearchPhase[] = [];
  const events: ResearchEvent[] = [];
  const uniquePageMap = new Map<string, ResearchWebResult>();
  let totalDurationMs = 0;

  const recordPage = (page: ResearchWebResult) => {
    if (!page.url) return;
    const existing = uniquePageMap.get(page.url);
    if (!existing) {
      uniquePageMap.set(page.url, page);
    } else if ((!existing.title || existing.title === existing.domain) && page.title) {
      uniquePageMap.set(page.url, { ...existing, title: page.title });
    }
  };

  const stepById = new Map<string, AgentToolStep>();
  for (const s of steps) {
    stepById.set(s.id, s);
    if (typeof s.durationMs === 'number' && Number.isFinite(s.durationMs)) {
      totalDurationMs += s.durationMs;
    }
  }

  // Group steps into chronological rounds. If `rounds` isn't present yet (e.g. mid-first-round or legacy saved turns),
  // synthesize logical groups from the flat `steps` array so the two-pane view always shines.
  interface RoundBucket {
    thinking?: string;
    text?: string;
    steps: AgentToolStep[];
  }
  const buckets: RoundBucket[] = [];
  const accountedIds = new Set<string>();

  if (rounds && rounds.length > 0) {
    for (const r of rounds) {
      const rSteps = r.stepIds
        .map((id) => stepById.get(id))
        .filter((s): s is AgentToolStep => Boolean(s));
      for (const s of rSteps) accountedIds.add(s.id);
      if (rSteps.length > 0 || (r.thinking && r.thinking.trim()) || (r.text && r.text.trim())) {
        buckets.push({ thinking: r.thinking, text: r.text, steps: rSteps });
      }
    }
  }

  const remainingSteps = steps.filter((s) => !accountedIds.has(s.id));
  const lastRoundThinking =
    buckets.length > 0 ? (buckets[buckets.length - 1].thinking || '').trim() : '';
  const activeTrailingThinking =
    isStreaming && liveThinking && liveThinking.trim() && liveThinking.trim() !== lastRoundThinking
      ? liveThinking
      : undefined;
  const lastRoundText =
    buckets.length > 0 ? (buckets[buckets.length - 1].text || '').trim() : '';
  const activeTrailingContent =
    isStreaming && liveContent && liveContent.trim() && liveContent.trim() !== lastRoundText
      ? liveContent
      : undefined;

  if (remainingSteps.length > 0) {
    if (buckets.length === 0) {
      // Group consecutive steps of the same kind (e.g., batched searches together, then fetches together)
      let currentGroup: AgentToolStep[] = [];
      let currentKind = '';
      for (const s of remainingSteps) {
        const kind =
          s.name === 'web_search' ? 'search' : s.name === 'fetch_url' ? 'browse' : s.name;
        if (currentGroup.length > 0 && kind !== currentKind) {
          buckets.push({ steps: currentGroup });
          currentGroup = [s];
          currentKind = kind;
        } else {
          currentGroup.push(s);
          currentKind = kind;
        }
      }
      if (currentGroup.length > 0) {
        buckets.push({ steps: currentGroup });
      }
      if (buckets.length > 0) {
        if (activeTrailingThinking) buckets[buckets.length - 1].thinking = activeTrailingThinking;
        if (activeTrailingContent) buckets[buckets.length - 1].text = activeTrailingContent;
      }
    } else {
      buckets.push({
        ...(activeTrailingThinking ? { thinking: activeTrailingThinking } : {}),
        ...(activeTrailingContent ? { text: activeTrailingContent } : {}),
        steps: remainingSteps,
      });
    }
  }

  const liveContentStepTitle = extractLatestStepTag(liveContent || '', {
    allowPartial: isStreaming,
  });

  // Initial milestone when streaming starts before any tool call lands.
  if (buckets.length === 0) {
    const phaseId = 'phase-thinking';
    const summary = extractReasoningSummary(liveThinking || '', {
      allowPartialStepTag: isStreaming,
    });
    const openingStepTitle = liveContentStepTitle || summary.stepTitle;
    if (summary.bullets.length > 0) {
      events.push({
        id: 'evt-live-thinking',
        kind: 'reasoning',
        phaseId,
        bullets: summary.bullets,
        raw: summary.raw,
      });
    }
    phases.push({
      id: phaseId,
      title: openingStepTitle || summary.heading || 'Thinking',
      status: isStreaming ? 'active' : 'completed',
      eventCount: summary.bullets.length,
    });
  } else {
    buckets.forEach((bucket, idx) => {
      const phaseId = `phase-${idx}`;
      const isLastBucket = idx === buckets.length - 1;
      const allowPartial = isStreaming && isLastBucket;
      const bucketStepTitle =
        extractLatestStepTag(bucket.text || '', { allowPartial }) ||
        extractLatestStepTag(bucket.thinking || '', { allowPartial });
      const combinedReasoning = [bucket.thinking, bucket.text]
        .filter((part): part is string => Boolean(part && part.trim()))
        .join('\n\n');
      const summary = extractReasoningSummary(combinedReasoning, {
        allowPartialStepTag: allowPartial,
      });
      let phaseEventCount = 0;

      if (summary.bullets.length > 0) {
        events.push({
          id: `evt-reason-${idx}`,
          kind: 'reasoning',
          phaseId,
          bullets: summary.bullets,
          raw: summary.raw,
        });
        phaseEventCount += 1;
      }

      for (const step of bucket.steps) {
        if (step.name === 'preparing_tool_call') continue;

        if (step.name === 'web_search') {
          const query = String(step.arguments?.query || '').trim();
          const parsedResults = step.output ? parseWebSearchOutput(step.output) : [];
          for (const res of parsedResults) recordPage(res);
          events.push({
            id: `evt-${step.id}`,
            kind: 'search',
            phaseId,
            query: query || 'web search',
            status: step.status,
            results: parsedResults,
            totalCount: parsedResults.length,
            durationMs: step.durationMs,
            error: step.status === 'error' ? step.output : undefined,
          });
          phaseEventCount += 1;
          continue;
        }

        if (step.name === 'fetch_url') {
          const fallbackUrl = String(step.arguments?.url || '').trim();
          const parsed = parseFetchUrlOutput(step.output || '', fallbackUrl);
          if (parsed.url) {
            recordPage({
              title: parsed.title,
              url: parsed.url,
              domain: parsed.domain,
              snippet: parsed.excerpt,
            });
          }
          events.push({
            id: `evt-${step.id}`,
            kind: 'browse',
            phaseId,
            url: parsed.url || fallbackUrl,
            domain: parsed.domain || extractDomain(fallbackUrl),
            title: parsed.title,
            excerpt: step.status === 'error' ? undefined : parsed.excerpt,
            status: step.status,
            durationMs: step.durationMs,
            error: step.status === 'error' ? step.output : undefined,
          });
          phaseEventCount += 1;
          continue;
        }

        if (step.name === 'spawn_subagents' && step.subAgents && step.subAgents.length > 0) {
          for (const sub of step.subAgents) {
            for (const subStep of sub.toolSteps || []) {
              if (subStep.name === 'web_search' && subStep.output) {
                parseWebSearchOutput(subStep.output).forEach(recordPage);
              } else if (subStep.name === 'fetch_url') {
                const parsed = parseFetchUrlOutput(
                  subStep.output || '',
                  String(subStep.arguments?.url || '')
                );
                if (parsed.url) {
                  recordPage({
                    title: parsed.title,
                    url: parsed.url,
                    domain: parsed.domain,
                    snippet: parsed.excerpt,
                  });
                }
              }
            }
          }
          events.push({
            id: `evt-${step.id}`,
            kind: 'subagents',
            phaseId,
            status: step.status,
            durationMs: step.durationMs,
            branches: step.subAgents.map((sub) => ({
              id: sub.id,
              role: sub.role,
              task: sub.task,
              status: sub.status,
              activeTool: sub.activeTool,
              toolCount: sub.toolCount ?? sub.toolSteps?.length ?? 0,
            })),
          });
          phaseEventCount += 1;
          continue;
        }

        events.push({
          id: `evt-${step.id}`,
          kind: 'tool',
          phaseId,
          name: step.name,
          summary: summarizeGenericToolArgs(step),
          status: step.status,
          output: step.output,
          durationMs: step.durationMs,
        });
        phaseEventCount += 1;
      }

      const hasRunningStep = bucket.steps.some(
        (s) => s.status === 'running' || s.status === 'awaiting_approval'
      );
      const phaseActive =
        hasRunningStep || (isStreaming && isLastBucket && !hasFinalContent && !isThinkingNow);

      phases.push({
        id: phaseId,
        title: derivePhaseTitle(idx, bucket.steps, summary.heading, bucketStepTitle || summary.stepTitle),
        status: phaseActive ? 'active' : 'completed',
        eventCount: phaseEventCount,
      });
    });

    const lastPhaseTitle = phases.length > 0 ? phases[phases.length - 1].title : '';
    const distinctLiveStepTitle =
      liveContentStepTitle && liveContentStepTitle !== lastPhaseTitle
        ? liveContentStepTitle
        : undefined;

    // If live thinking or a fresh `<step>` tag is currently streaming for the next round (before its tools start)
    if (
      remainingSteps.length === 0 &&
      isStreaming &&
      !hasFinalContent &&
      (isThinkingNow || Boolean(activeTrailingThinking) || Boolean(distinctLiveStepTitle))
    ) {
      const synthSummary = extractReasoningSummary(activeTrailingThinking || liveThinking || '', {
        allowPartialStepTag: true,
      });
      const phaseId = 'phase-live-thinking';
      if (synthSummary.bullets.length > 0) {
        events.push({
          id: 'evt-live-thinking-next',
          kind: 'reasoning',
          phaseId,
          bullets: synthSummary.bullets,
          raw: synthSummary.raw,
        });
      }
      // Mark earlier phases completed if they aren't running tools
      for (const p of phases) {
        if (p.status === 'active') p.status = 'completed';
      }
      phases.push({
        id: phaseId,
        title:
          distinctLiveStepTitle ||
          synthSummary.stepTitle ||
          synthSummary.heading ||
          'Synthesizing findings',
        status: 'active',
        eventCount: synthSummary.bullets.length,
      });
    } else if (
      !isStreaming ||
      (hasFinalContent && !phases.some((p) => p.status === 'active'))
    ) {
      // Append a crisp final synthesis milestone once active tool steps finish and final output streams/finishes
      for (const p of phases) {
        if (p.status === 'active' && !isStreaming) p.status = 'completed';
      }
      if (phases.length > 0 && !phases.some((p) => p.id === 'phase-synthesis')) {
        const finalStepTitle =
          distinctLiveStepTitle ||
          extractLatestStepTag(liveThinking || '', { allowPartial: isStreaming });
        const useFinalStepTitle =
          finalStepTitle && finalStepTitle !== lastPhaseTitle ? finalStepTitle : undefined;
        phases.push({
          id: 'phase-synthesis',
          title:
            useFinalStepTitle || (isStreaming ? 'Synthesizing report' : 'Report synthesized'),
          status: isStreaming ? 'active' : 'completed',
          eventCount: 0,
        });
      }
    }
  }

  const activePhase = phases.find((p) => p.status === 'active') || null;

  return {
    phases,
    events,
    uniquePages: Array.from(uniquePageMap.values()),
    totalDurationMs,
    isActive: isStreaming || Boolean(activePhase),
    activePhaseId: activePhase?.id || (phases[phases.length - 1]?.id ?? null),
  };
}
