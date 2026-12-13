import type { ChatMessage } from '../types/harness';
import { estimateTokens } from './harnessParser';
import { buildAssistantAttachmentsWireSummary } from './chatAttachments';

export interface CompactionPlan {
  needsCompaction: boolean;
  estimatedTokens: number;
  thresholdTokens: number;
  messagesToCompact: ChatMessage[];
  recentMessages: ChatMessage[];
}

export function estimateConversationTokens(
  messages: ChatMessage[],
  compactedSummary?: string,
  overheadTokens = 0
): number {
  let total = Math.max(0, Math.floor(overheadTokens));
  if (compactedSummary) {
    total += estimateTokens(compactedSummary) + 60;
  }
  for (const m of messages) {
    if (m.role === 'system') continue;
    total += estimateTokens(m.content) + 16;
    if (m.quotes && m.quotes.length > 0) {
      for (const q of m.quotes) {
        total += estimateTokens(q.text) + 8;
      }
    }
    if (m.attachments && m.attachments.length > 0) {
      if (m.role === 'assistant') {
        total += estimateTokens(buildAssistantAttachmentsWireSummary(m.attachments)) + 4;
      } else {
        for (const att of m.attachments) {
          if (att.kind === 'text' && att.textContent) {
            total += estimateTokens(att.textContent) + 12;
          } else if (att.kind === 'image') {
            total += 512;
          }
        }
      }
    }
    // Historical agentSteps are NOT resent on subsequent turns by formatActiveChatMessagesToWire,
    // so omit them here to avoid over-estimating context usage and triggering premature compaction.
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
  overheadTokens?: number;
}): CompactionPlan {
  const {
    messages,
    compactedMessageCount = 0,
    compactedSummary = '',
    numCtx,
    thresholdRatio = 0.72,
    keepRecentCount = 4,
    overheadTokens = 0,
  } = params;

  const safeStart = Math.max(0, Math.min(compactedMessageCount, messages.length));
  const activeMessages = messages.slice(safeStart);
  const estimatedTokens = estimateConversationTokens(
    activeMessages,
    compactedSummary,
    overheadTokens
  );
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
        .replace(/<artifact\b([^>]*)>[\s\S]*?<\/artifact>/g, '<artifact $1>[content omitted]</artifact>')
        .replace(/<(foundry_file|file)\b([^>]*)>[\s\S]*?<\/\1>/g, '<$1 $2>[content omitted]</$1>');
      return `[${m.role.toUpperCase()}]: ${compactBody.slice(0, 1400)}`;
    })
    .join('\n\n');

  const focusLine = focus?.trim()
    ? `\n4. Pay extra attention to preserving details related to: ${focus.trim()}`
    : '';

  return `Summarize the earlier conversation turns into concise working notes so the conversation can continue seamlessly.
Preserve:
1. User goals, preferences, constraints, and key facts established.
2. Important decisions, conclusions, and any files or artifacts created or modified.
3. Open questions, unresolved issues, or next steps.${focusLine}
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
