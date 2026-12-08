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
    .replace(/^["'“”‘’]+|["'“”‘’]+$/g, '')
    .replace(/[*_`]+/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 96);
}

/**
 * Parses model output (JSON array or bullet/numbered lines) into up to `maxItems` clean follow-ups.
 */
export function parseFollowUpSuggestions(raw: string, maxItems = 3): string[] {
  if (!raw || typeof raw !== 'string') return [];
  const withoutThinking = raw.replace(/<think>[\s\S]*?(?:<\/think>|$)/gi, '').trim();
  if (!withoutThinking) return [];

  let candidates: string[] = [];
  const bracketMatch = withoutThinking.match(/\[[\s\S]*\]/);
  if (bracketMatch) {
    try {
      const parsed = JSON.parse(bracketMatch[0]) as unknown;
      if (Array.isArray(parsed)) {
        candidates = parsed.filter((v): v is string => typeof v === 'string');
      }
    } catch {
      // fall through to line parser
    }
  }

  if (candidates.length === 0) {
    candidates = withoutThinking
      .replace(/^```[a-z]*\s*/i, '')
      .replace(/```$/i, '')
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
  }

  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of candidates) {
    const cleaned = cleanSuggestion(item);
    if (cleaned.length < 6) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(cleaned);
    if (out.length >= maxItems) break;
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
