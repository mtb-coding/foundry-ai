import type { StudioSession } from '../types/harness';

export const CHAT_TITLE_SYSTEM_PROMPT =
  'You generate ultra-concise chat titles. Reply with ONLY a short 2 to 5 word title summarizing the conversation. No quotes, no markdown, no prefix like "Title:", and no trailing punctuation.';

const GENERIC_TITLES = new Set([
  'new session',
  'new chat',
  'chat',
  'session',
  'untitled',
  'conversation',
  'assistant',
]);

const LEADING_FILLER_RE =
  /^(?:hey|hi|hello|please|can you|could you|would you|will you|help me|i want to|i need to|i'd like to|i would like to|let's|lets|please help me|write me|build me|create me|make me|show me|tell me about|explain to me|explain how to|how do i|how to)\s+/i;

const LEADING_ARTICLE_RE = /^(?:a|an|the|some|my)\s+/i;

function summarizeAssistantForTitle(raw: string): string {
  const withoutThinking = raw.replace(/<think>[\s\S]*?(?:<\/think>|$)/gi, ' ');
  // Keep artifact titles as high-signal clues while dropping huge source code bodies
  const withArtifactTitles = withoutThinking.replace(
    /<artifact\b([^>]*)>[\s\S]*?(?:<\/artifact>|$)/gi,
    (_m, attrs: string) => {
      const titleMatch = attrs.match(/\btitle=["']([^"']+)["']/i);
      return titleMatch ? ` [Artifact: ${titleMatch[1]}] ` : ' ';
    }
  );
  const withoutFiles = withArtifactTitles
    .replace(/<foundry_file\b[^>]*>[\s\S]*?(?:<\/foundry_file>|$)/gi, ' ')
    .replace(/<foundry_patch\b[^>]*>[\s\S]*?(?:<\/foundry_patch>|$)/gi, ' ')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return withoutFiles.slice(0, 650);
}

/**
 * Builds a compact prompt asking the model to name the conversation after its first turn.
 */
export function buildChatTitlePrompt(userPrompt: string, assistantReply: string): string {
  const cleanUser = userPrompt.replace(/\s+/g, ' ').trim().slice(0, 480);
  const cleanAssistant = summarizeAssistantForTitle(assistantReply);
  const parts = [`User: ${cleanUser || '(attachment or excerpt)'}`];
  if (cleanAssistant) {
    parts.push(`Assistant: ${cleanAssistant}`);
  }
  parts.push('Write a concise 2-5 word title for this chat:');
  return parts.join('\n\n');
}

/**
 * Cleans a raw model-generated title (stripping think tags, markdown, quotes, labels, and excess length).
 */
export function sanitizeGeneratedChatTitle(raw: string, maxChars = 48): string {
  if (!raw || typeof raw !== 'string') return '';
  const withoutThinking = raw.replace(/<think>[\s\S]*?(?:<\/think>|$)/gi, '').trim();
  if (!withoutThinking) return '';

  const firstLine =
    withoutThinking
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find(Boolean) || '';

  let cleaned = firstLine
    .replace(/^#+\s*/, '')
    .replace(/^[-*•]\s*/, '')
    .replace(/[*_`]+/g, '')
    .replace(/^["'“”‘’«»]+|["'“”‘’«»]+$/g, '')
    .replace(/^(?:title|chat\s*title|session\s*title|topic|summary|name)\s*:\s*/i, '')
    .replace(/^["'“”‘’«»]+|["'“”‘’«»]+$/g, '')
    .replace(/\s+/g, ' ')
    .replace(/[.:;!,]+$/g, '')
    .trim();

  if (!cleaned || GENERIC_TITLES.has(cleaned.toLowerCase())) {
    return '';
  }

  // Clamp to at most 7 words and maxChars on a word boundary
  const words = cleaned.split(' ');
  if (words.length > 7) {
    cleaned = words.slice(0, 7).join(' ');
  }
  if (cleaned.length > maxChars) {
    const sliced = cleaned.slice(0, maxChars);
    const lastSpace = sliced.lastIndexOf(' ');
    cleaned = (lastSpace > 16 ? sliced.slice(0, lastSpace) : sliced).trim();
  }

  return cleaned.replace(/[.:;!,]+$/g, '').trim();
}

/**
 * Deterministic fallback title generator used in Demo Mode or if the local model
 * fails/times out during background title generation.
 */
export function buildFallbackChatTitle(userPrompt: string, assistantReply = ''): string {
  // If the first turn created a named artifact, its title is usually the sharpest summary
  const artifactTitleMatch = assistantReply.match(/<artifact\b[^>]*\btitle=["']([^"']{3,52})["']/i);
  if (artifactTitleMatch) {
    const cleanedArtifact = sanitizeGeneratedChatTitle(artifactTitleMatch[1]);
    if (cleanedArtifact) return cleanedArtifact;
  }

  let candidate = userPrompt
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  // Strip up to two conversational filler prefixes ("Hey, can you help me build a ...")
  for (let i = 0; i < 3; i++) {
    const next = candidate.replace(LEADING_FILLER_RE, '').trim();
    if (next === candidate) break;
    candidate = next;
  }
  candidate = candidate.replace(/^(?:build|create|make|write|design|generate|implement)\s+/i, (m) => m);
  candidate = candidate.replace(LEADING_ARTICLE_RE, '').trim();

  // Take first sentence/clause before heavy punctuation
  const clause = candidate.split(/[.?!;\n]/)[0]?.trim() || candidate;
  const words = clause
    .replace(/[^\p{L}\p{N}\s/+.#-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .split(' ')
    .filter(Boolean)
    .slice(0, 6);

  if (words.length === 0) return 'New Session';

  const minorWords = new Set(['a', 'an', 'the', 'and', 'or', 'for', 'of', 'in', 'on', 'to', 'with', 'by', 'at']);
  const titleCased = words
    .map((word, idx) => {
      if (word.length > 1 && word === word.toUpperCase()) return word; // preserve acronyms (SQL, API, PDF)
      if (/[A-Z]/.test(word.slice(1))) return word; // preserve camelCase/PascalCase (TypeScript, React, NextJS)
      const lower = word.toLowerCase();
      if (idx > 0 && minorWords.has(lower)) return lower;
      return lower.charAt(0).toUpperCase() + lower.slice(1);
    })
    .join(' ');

  return sanitizeGeneratedChatTitle(titleCased, 44) || 'New Session';
}

/**
 * Returns true when a session has just completed its first user+assistant exchange
 * and has not yet been auto-titled or manually renamed.
 */
export function shouldAutoTitleSession(session: StudioSession): boolean {
  if (session.autoTitled || session.manuallyRenamed || session.parentSessionId) {
    return false;
  }
  const userMessages = session.messages.filter((m) => m.role === 'user');
  const assistantMessages = session.messages.filter((m) => m.role === 'assistant');
  if (userMessages.length !== 1 || assistantMessages.length !== 1) {
    return false;
  }
  const reply = assistantMessages[0];
  if (reply.interruption && reply.interruption.kind === 'stopped' && !reply.content.trim()) {
    return false;
  }
  const hasSignal =
    reply.content.trim().length > 0 ||
    Object.keys(session.artifactVersions || {}).length > 0 ||
    Object.keys(session.files || {}).length > 0;
  return hasSignal;
}
