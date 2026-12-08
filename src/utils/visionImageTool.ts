import type { ChatMessage } from '../types/harness';
import type { OllamaWireMessage } from './ollamaClient';

export const MAX_READ_IMAGES_PER_TURN = 4;

export interface SessionImageAttachmentRef {
  /** 1-indexed chronological attachment number across the session */
  index: number;
  id: string;
  name: string;
  mimeType: string;
  base64: string;
  dataUrl?: string;
  size: number;
  messageIndex: number;
}

export interface InspectedImagePayload {
  label: string;
  source: string;
  base64: string;
  mimeType?: string;
  dimensions?: string;
}

/**
 * Collects all user-uploaded image attachments across the session in chronological order.
 */
export function collectSessionImageAttachments(messages: ChatMessage[]): SessionImageAttachmentRef[] {
  const result: SessionImageAttachmentRef[] = [];
  let index = 1;
  for (let msgIdx = 0; msgIdx < messages.length; msgIdx++) {
    const msg = messages[msgIdx];
    if (!msg.attachments || msg.attachments.length === 0) continue;
    for (const att of msg.attachments) {
      if (att.kind === 'image' && att.base64) {
        result.push({
          index: index++,
          id: att.id,
          name: att.name || `image-${index - 1}`,
          mimeType: att.mimeType || 'image/png',
          base64: att.base64,
          dataUrl: att.dataUrl,
          size: att.size || 0,
          messageIndex: msgIdx,
        });
      }
    }
  }
  return result;
}

/**
 * Resolves a model-provided attachment reference by:
 * - "attachment:N", "#N", or bare integer "N" (1-indexed)
 * - exact attachment ID
 * - exact filename (case-insensitive; latest match wins if duplicates exist)
 * - case-insensitive basename / substring match (latest match wins)
 */
export function findSessionImageAttachment(
  attachments: SessionImageAttachmentRef[],
  rawTarget: string
): SessionImageAttachmentRef | null {
  if (attachments.length === 0) return null;
  const target = rawTarget.trim();
  if (!target) return null;

  const indexMatch = target.match(/^(?:attachment:|image:|#)?(\d+)$/i);
  if (indexMatch) {
    const idx = Number(indexMatch[1]);
    const byIdx = attachments.find((a) => a.index === idx);
    if (byIdx) return byIdx;
  }

  const byId = attachments.find((a) => a.id === target);
  if (byId) return byId;

  const lower = target.toLowerCase();
  // Prefer most recent upload when multiple files share a name
  for (let i = attachments.length - 1; i >= 0; i--) {
    if (attachments[i].name.toLowerCase() === lower) {
      return attachments[i];
    }
  }

  for (let i = attachments.length - 1; i >= 0; i--) {
    const nameLower = attachments[i].name.toLowerCase();
    const base = nameLower.split('/').pop() || nameLower;
    if (base === lower || nameLower.includes(lower)) {
      return attachments[i];
    }
  }

  return null;
}

export function formatSessionAttachmentsManifest(attachments: SessionImageAttachmentRef[]): string {
  if (attachments.length === 0) {
    return 'No user-uploaded images exist in this conversation yet. You can still pass any public http(s) image URL (for example from search_images or fetch_url) to read_image(source).';
  }
  const lines = attachments.map((att) => {
    const kb = att.size > 0 ? `${Math.max(1, Math.round(att.size / 1024))} KB` : 'uploaded';
    return `- attachment:${att.index} — "${att.name}" (${att.mimeType}, ${kb})`;
  });
  return `Uploaded images in this conversation (${attachments.length}):\n${lines.join('\n')}\n\nCall read_image(source) with an attachment reference (e.g. "attachment:1" or filename) or any public http(s) image URL from search_images / fetch_url.`;
}

/**
 * Formats a follow-up user-role visual observation message so Ollama chat templates
 * reliably inject multimodal vision tokens across all vision-capable model families
 * (since many Ollama templates only process `images` on `role: "user"` messages).
 */
export function buildVisualObservationMessage(
  entries: InspectedImagePayload[]
): OllamaWireMessage | null {
  const valid = entries.filter((e) => Boolean(e.base64 && e.base64.trim()));
  if (valid.length === 0) return null;

  const lines = valid.map((entry, idx) => {
    const metaParts = [entry.dimensions, entry.mimeType].filter(Boolean);
    const meta = metaParts.length > 0 ? ` (${metaParts.join(', ')})` : '';
    return `${idx + 1}. ${entry.label}${meta} — source: ${entry.source}`;
  });

  const plural = valid.length > 1;
  return {
    role: 'user',
    content: `[Visual observation from read_image tool]\nAttached ${
      plural ? `${valid.length} images` : 'image'
    } in order:\n${lines.join('\n')}\n\nInspect ${
      plural ? 'these images' : 'this image'
    } directly to evaluate relevance, clarity, text/details, or watermarks, then continue your response (or call search_images / read_image again if you need a better image).`,
    images: valid.map((e) => e.base64),
  };
}
