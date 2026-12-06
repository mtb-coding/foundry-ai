import type { ChatMessage } from '../types/harness';
import { estimateTokens } from './harnessParser';

export interface CompactionPlan {
  needsCompaction: boolean;
  estimatedTokens: number;
  thresholdTokens: number;
  messagesToCompact: ChatMessage[];
  recentMessages: ChatMessage[];
}

export function estimateConversationTokens(
  messages: ChatMessage[],
  compactedSummary?: string
): number {
  let total = compactedSummary ? estimateTokens(compactedSummary) + 60 : 0;
  for (const m of messages) {
    total += estimateTokens(m.content) + 16;
    if (m.attachments) {
      for (const att of m.attachments) {
        if (att.kind === 'text' && att.textContent) {
          total += estimateTokens(att.textContent);
        } else if (att.kind === 'image') {
          total += 512;
        }
      }
    }
    if (m.agentSteps) {
      for (const step of m.agentSteps) {
        total += estimateTokens(step.output || '') + 24;
      }
    }
  }
  return total;
}

export function planContextCompaction(params: {
  messages: ChatMessage[];
  compactedMessageCount?: number;
  compactedSummary?: string;
  numCtx: number;
  thresholdRatio?: number;
  keepRecentCount?: number;
}): CompactionPlan {
  const {
    messages,
    compactedMessageCount = 0,
    compactedSummary = '',
    numCtx,
    thresholdRatio = 0.72,
    keepRecentCount = 4,
  } = params;

  const safeStart = Math.max(0, Math.min(compactedMessageCount, messages.length));
  const activeMessages = messages.slice(safeStart);
  const estimatedTokens = estimateConversationTokens(activeMessages, compactedSummary);
  const thresholdTokens = Math.max(1200, Math.floor(numCtx * thresholdRatio));

  if (activeMessages.length <= keepRecentCount + 1) {
    return {
      needsCompaction: false,
      estimatedTokens,
      thresholdTokens,
      messagesToCompact: [],
      recentMessages: activeMessages,
    };
  }

  const splitIdx = activeMessages.length - keepRecentCount;
  const messagesToCompact = activeMessages.slice(0, splitIdx);
  const recentMessages = activeMessages.slice(splitIdx);

  return {
    needsCompaction: estimatedTokens >= thresholdTokens,
    estimatedTokens,
    thresholdTokens,
    messagesToCompact,
    recentMessages,
  };
}

/**
 * Deterministic fallback summary builder used when offline/Demo Mode or if
 * an LLM summary call fails. Strips raw code/artifact bodies and retains
 * user goals, modified file paths, and key assistant outcomes.
 */
export function buildExtractiveCompactionSummary(
  previousSummary: string | undefined,
  messagesToCompact: ChatMessage[],
  maxChars = 2800
): string {
  const bullets: string[] = [];

  for (const msg of messagesToCompact) {
    const clean = msg.content
      .replace(/<think>[\s\S]*?<\/think>/g, '')
      .replace(/<artifact\b[^>]*>[\s\S]*?<\/artifact>/g, '[updated artifact]')
      .replace(/<(foundry_file|file)\b[^>]*path=["']([^"']+)["'][^>]*>[\s\S]*?<\/\1>/g, '[file: $2]')
      .replace(
        /<(foundry_patch|foundry_artifact_patch|artifact_patch|patch)\b[^>]*(?:artifact(?:_id|-id)?|id)=["']([^"']+)["'][^>]*>[\s\S]*?<\/\1>/g,
        '[artifact patch: $2]'
      )
      .replace(/<(foundry_patch|patch)\b[^>]*path=["']([^"']+)["'][^>]*>[\s\S]*?<\/\1>/g, '[patch: $2]')
      .replace(/\s+/g, ' ')
      .trim();

    if (!clean) continue;
    const prefix = msg.role === 'user' ? 'User' : 'Assistant';
    bullets.push(`- ${prefix}: ${clean.slice(0, 240)}${clean.length > 240 ? '...' : ''}`);
  }

  const parts: string[] = [];
  if (previousSummary && previousSummary.trim()) {
    parts.push(previousSummary.trim());
  }
  if (bullets.length > 0) {
    parts.push(bullets.join('\n'));
  }

  const combined = parts.join('\n');
  if (combined.length <= maxChars) return combined;
  return combined.slice(combined.length - maxChars);
}

export function buildCompactionPrompt(
  previousSummary: string | undefined,
  messagesToCompact: ChatMessage[],
  focus?: string
): string {
  const transcript = messagesToCompact
    .map((m) => {
      const compactBody = m.content
        .replace(/<think>[\s\S]*?<\/think>/g, '')
        .replace(/<artifact\b([^>]*)>[\s\S]*?<\/artifact>/g, '<artifact $1>[code omitted]</artifact>')
        .replace(/<(foundry_file|file)\b([^>]*)>[\s\S]*?<\/\1>/g, '<$1 $2>[code omitted]</$1>');
      return `[${m.role.toUpperCase()}]: ${compactBody.slice(0, 1400)}`;
    })
    .join('\n\n');

  const focusLine = focus?.trim()
    ? `\n4. Pay extra attention to preserving details related to: ${focus.trim()}`
    : '';

  return `Summarize the earlier conversation turns into concise engineering notes so work can continue seamlessly.
Preserve:
1. User requirements, constraints, and tech stack choices.
2. Files created or modified and architectural decisions made.
3. Unresolved bugs or next steps.${focusLine}
Do not include conversational filler. Keep under 300 words.

${previousSummary ? `Previous Summary:\n${previousSummary}\n\n` : ''}Turns to compact:\n${transcript}`;
}

export function sliceActiveMessagesForModel(
  messages: ChatMessage[],
  compactedMessageCount?: number
): ChatMessage[] {
  const safeStart = Math.max(
    0,
    Math.min(compactedMessageCount || 0, Math.max(0, messages.length - 1))
  );
  return messages.slice(safeStart);
}
