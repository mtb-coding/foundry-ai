export const FOLLOW_UPS_SYSTEM_PROMPT =
  'You suggest 3 short, high-value next prompts a user would naturally ask next. Reply ONLY with a JSON array of 3 concise strings (each 4 to 10 words). No markdown fences, no commentary.';

function summarizeReplyForFollowUps(raw: string): string {
  return raw
    .replace(/<think>[\s\S]*?(?:<\/think>|$)/gi, ' ')
    .replace(/<artifact\b([^>]*)>[\s\S]*?(?:<\/artifact>|$)/gi, (_m, attrs: string) => {
      const title = attrs.match(/\btitle=["']([^"']+)["']/i)?.[1];
      return title ? ` [Artifact: ${title}] ` : ' [Artifact] ';
    })
    .replace(/<foundry_file\b[^>]*>[\s\S]*?(?:<\/foundry_file>|$)/gi, ' [Workspace file] ')
    .replace(/<foundry_patch\b[^>]*>[\s\S]*?(?:<\/foundry_patch>|$)/gi, ' [Code patch] ')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 700);
}

export function buildFollowUpPrompt(userPrompt: string, assistantReply: string): string {
  const cleanUser = userPrompt.replace(/\s+/g, ' ').trim().slice(0, 400);
  const cleanReply = summarizeReplyForFollowUps(assistantReply);
  return [
    `User asked: ${cleanUser || '(prompt)'}`,
    cleanReply ? `Assistant answered: ${cleanReply}` : '',
    'Return a JSON array of 3 short, specific follow-up prompts:',
  ]
    .filter(Boolean)
    .join('\n\n');
}

function cleanSuggestion(raw: string): string {
  return raw
    .replace(/^[-*•\d.)\]]+\s*/, '')
    .replace(/^\[\s*/, '')
    .replace(/\s*,?\s*\]?$/, '')
    .replace(/^["'“”‘’`]+|["'“”‘’`]+$/g, '')
    .replace(/\\"/g, '"')
    .replace(/\\'/g, "'")
    .replace(/[*_`]+/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 96);
}

function extractStringsFromParsedJson(parsed: unknown): string[] {
  if (Array.isArray(parsed)) {
    const out: string[] = [];
    for (const item of parsed) {
      if (typeof item === 'string') {
        out.push(item);
      } else if (item && typeof item === 'object') {
        const rec = item as Record<string, unknown>;
        const text =
          rec.prompt ?? rec.text ?? rec.suggestion ?? rec.question ?? rec.label ?? rec.title;
        if (typeof text === 'string') out.push(text);
      }
    }
    return out;
  }
  if (parsed && typeof parsed === 'object') {
    const rec = parsed as Record<string, unknown>;
    for (const key of ['suggestions', 'followUps', 'follow_ups', 'prompts', 'items']) {
      if (Array.isArray(rec[key])) {
        return extractStringsFromParsedJson(rec[key]);
      }
    }
  }
  return [];
}

function extractQuotedArrayItems(text: string): string[] {
  const normalized = text
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'");
  // Match double-quoted strings first, then single-quoted strings if none found
  const doubleQuoted: string[] = [];
  const dqRegex = /"((?:[^"\\]|\\.)+)"/g;
  let m: RegExpExecArray | null;
  while ((m = dqRegex.exec(normalized)) !== null) {
    doubleQuoted.push(m[1]);
  }
  if (doubleQuoted.length > 0) return doubleQuoted;

  const singleQuoted: string[] = [];
  const sqRegex = /'((?:[^'\\]|\\.)+)'/g;
  while ((m = sqRegex.exec(normalized)) !== null) {
    singleQuoted.push(m[1]);
  }
  return singleQuoted;
}

/**
 * Parses model output (JSON array, wrapped JSON object, single-quoted/truncated JSON array,
 * or bullet/numbered lines) into up to `maxItems` clean follow-ups.
 */
export function parseFollowUpSuggestions(raw: string, maxItems = 3): string[] {
  if (!raw || typeof raw !== 'string') return [];
  const withoutThinking = raw
    .replace(/<think>[\s\S]*?(?:<\/think>|$)/gi, '')
    .replace(/^```(?:json|js|javascript|text)?\s*/i, '')
    .replace(/\s*```\s*$/i, '')
    .trim();
  if (!withoutThinking) return [];

  let candidates: string[] = [];

  // 1. Try JSON parsing on full text, bracketed array, or object payload
  const jsonTargets = [
    withoutThinking,
    withoutThinking.match(/\[[\s\S]*\]/)?.[0],
    withoutThinking.match(/\{[\s\S]*\}/)?.[0],
  ].filter((t): t is string => Boolean(t));

  for (const target of jsonTargets) {
    const repaired = target
      .replace(/[“”]/g, '"')
      .replace(/,\s*([}\]])/g, '$1');
    try {
      const parsed = JSON.parse(repaired) as unknown;
      const extracted = extractStringsFromParsedJson(parsed);
      if (extracted.length > 0) {
        candidates = extracted;
        break;
      }
    } catch {
      // try next strategy
    }
  }

  // 2. Handle malformed, single-quoted, or truncated JSON arrays (e.g. `["A", "B", "C`)
  if (candidates.length === 0 && /^\s*\[/.test(withoutThinking)) {
    const quoted = extractQuotedArrayItems(withoutThinking);
    if (quoted.length > 0) {
      candidates = quoted;
    } else {
      const inner = withoutThinking.replace(/^\s*\[/, '').replace(/\]\s*$/, '');
      candidates = inner.split(/\s*,\s*/).filter(Boolean);
    }
  }

  // 3. Fallback to line-delimited suggestions
  if (candidates.length === 0) {
    candidates = withoutThinking
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line && line !== '[' && line !== ']' && line !== '{' && line !== '}');
  }

  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of candidates) {
    const cleaned = cleanSuggestion(item);
    if (cleaned.length < 6) continue;
    // Never allow a raw JSON array literal to leak as a single chip
    if (/^\[.*["'].*["'].*\]$/.test(cleaned)) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(cleaned);
    if (out.length >= maxItems) break;
  }
  return out;
}

/**
 * Normalizes a persisted or live `followUps` array so any accidentally unparsed raw JSON
 * array strings (e.g. `['["Prompt 1", "Prompt 2"]']`) are expanded into clean individual chips.
 */
export function normalizeFollowUpList(followUps: unknown, maxItems = 3): string[] {
  if (typeof followUps === 'string') {
    return parseFollowUpSuggestions(followUps, maxItems);
  }
  if (!Array.isArray(followUps)) return [];

  const seen = new Set<string>();
  const out: string[] = [];
  for (const entry of followUps) {
    if (typeof entry !== 'string') continue;
    const trimmed = entry.trim();
    if (!trimmed) continue;
    const expanded =
      trimmed.startsWith('[') || trimmed.startsWith('```')
        ? parseFollowUpSuggestions(trimmed, maxItems)
        : [cleanSuggestion(trimmed)];
    for (const item of expanded) {
      if (item.length < 4) continue;
      const key = item.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(item);
      if (out.length >= maxItems) return out;
    }
  }
  return out;
}

/**
 * Deterministic context-aware follow-ups used in Demo Mode or when local model generation fails.
 */
export function buildFallbackFollowUps(params: {
  userPrompt: string;
  assistantReply: string;
  artifactType?: string;
  hasFiles?: boolean;
}): string[] {
  const { userPrompt, assistantReply, artifactType, hasFiles } = params;
  const combined = `${userPrompt} ${assistantReply}`.toLowerCase();

  if (artifactType === 'mermaid' || /mermaid|diagram|flowchart|architecture/.test(combined)) {
    return [
      'Add error handling and retry paths to the diagram',
      'Break this into a sequence diagram for one request',
      'Explain the main bottlenecks in this architecture',
    ];
  }

  if (artifactType === 'react' || artifactType === 'html') {
    return [
      'Add keyboard shortcuts and undo support',
      'Improve mobile responsiveness and empty states',
      'Add import and export to JSON',
    ];
  }

  if (artifactType === 'latex' || artifactType === 'document' || artifactType === 'markdown') {
    return [
      'Add an executive summary at the top',
      'Include a comparison table with key metrics',
      'Tighten the prose and fix formatting',
    ];
  }

  if (hasFiles || /function|class|python|typescript|bug|refactor|test/.test(combined)) {
    return [
      'Write unit tests covering edge cases',
      'Review this for performance or security issues',
      'Refactor the code to simplify complex parts',
    ];
  }

  return [
    'Give me a concrete step-by-step example',
    'What are the main trade-offs and edge cases?',
    'Summarize this as a quick checklist',
  ];
}
