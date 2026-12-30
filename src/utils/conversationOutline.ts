import type { ChatMessage } from '../types/harness';

export const STORAGE_OUTLINE_PINNED_KEY = 'foundry_outline_pinned_v1';

export interface ConversationOutlineEntry {
  index: number;
  userMessageId: string;
  assistantMessageId: string | null;
  promptPreview: string;
  artifactCount: number;
  toolStepCount: number;
  imageCount: number;
  hasError: boolean;
  createdAt: number;
}

const ARTIFACT_TAG_OPEN_RE = /<(?:artifact|antArtifact|foundry_file)\b/gi;

function buildPromptPreview(msg: ChatMessage, maxLen = 84): string {
  const collapsed = (msg.content || '')
    .replace(/\r\n/g, '\n')
    .replace(/\s+/g, ' ')
    .trim();

  if (collapsed) {
    if (collapsed.length <= maxLen) return collapsed;
    return `${collapsed.slice(0, maxLen - 1).trimEnd()}…`;
  }

  if (msg.attachments && msg.attachments.length > 0) {
    const names = msg.attachments.map((a) => a.name).filter(Boolean);
    const label = names.length > 0 ? `Attached: ${names.join(', ')}` : `${msg.attachments.length} attachment(s)`;
    return label.length <= maxLen ? label : `${label.slice(0, maxLen - 1).trimEnd()}…`;
  }

  return 'Empty prompt';
}

function countArtifactTags(content: string): number {
  if (!content) return 0;
  const matches = content.match(ARTIFACT_TAG_OPEN_RE);
  return matches ? matches.length : 0;
}

/**
 * Groups user messages with their subsequent assistant responses into a compact
 * outline for the Conversation Outline / Turn Minimap rail.
 */
export function buildConversationOutline(
  messages: readonly ChatMessage[]
): ConversationOutlineEntry[] {
  const entries: ConversationOutlineEntry[] = [];
  let current: ConversationOutlineEntry | null = null;

  for (const msg of messages) {
    if (msg.role === 'user') {
      current = {
        index: entries.length + 1,
        userMessageId: msg.id,
        assistantMessageId: null,
        promptPreview: buildPromptPreview(msg),
        artifactCount: 0,
        toolStepCount: 0,
        imageCount: 0,
        hasError: false,
        createdAt: msg.createdAt,
      };
      entries.push(current);
      continue;
    }

    if (msg.role === 'assistant' && current) {
      current.assistantMessageId = msg.id;
      const artifactRefsCount = msg.artifactRefs?.length || 0;
      const tagCount = countArtifactTags(msg.content || '');
      current.artifactCount += Math.max(artifactRefsCount, tagCount);
      current.toolStepCount += msg.agentSteps?.length || 0;
      current.imageCount += msg.attachments?.filter((a) => a.kind === 'image').length || 0;
      if (msg.error || msg.interruption) {
        current.hasError = true;
      } else if (msg.agentSteps?.some((s) => s.status === 'error')) {
        current.hasError = true;
      }
    }
  }

  return entries;
}

/**
 * Resolves which outline turn is currently active given element offsets inside
 * the chat scroll container.
 */
export function findActiveOutlineMessageId(
  offsets: readonly { id: string; top: number }[],
  scrollTop: number,
  viewportHeight: number
): string | null {
  if (offsets.length === 0) return null;
  const anchor = scrollTop + Math.min(180, Math.max(64, viewportHeight * 0.28));
  let activeId = offsets[0].id;
  for (const item of offsets) {
    if (item.top <= anchor) {
      activeId = item.id;
    } else {
      break;
    }
  }
  return activeId;
}
