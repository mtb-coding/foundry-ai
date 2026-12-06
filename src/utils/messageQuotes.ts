import type { QuotedExcerpt } from '../types/harness';

export const DEFAULT_MAX_QUOTE_CHARS = 1500;
export const MAX_PENDING_QUOTES = 4;

/**
 * Normalizes highlighted text from an assistant message for quoting:
 * standardizes newlines, strips outer whitespace and trailing spaces per line,
 * collapses excessive blank lines, and clips very long selections cleanly.
 */
export function normalizeQuotedText(raw: string, maxChars = DEFAULT_MAX_QUOTE_CHARS): string {
  const cleaned = raw
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[ \t]+$/g, ''))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  if (!cleaned) return '';
  if (cleaned.length <= maxChars) return cleaned;
  return `${cleaned.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`;
}

/**
 * Appends a quoted excerpt to the pending composer list while avoiding exact duplicates
 * from the same message and capping the queue length.
 */
export function appendUniqueQuote(
  existing: QuotedExcerpt[],
  incoming: Omit<QuotedExcerpt, 'id'> & { id?: string },
  maxQuotes = MAX_PENDING_QUOTES
): QuotedExcerpt[] {
  const text = normalizeQuotedText(incoming.text);
  if (!text) return existing;

  const isDup = existing.some(
    (item) => item.messageId === incoming.messageId && item.text === text
  );
  if (isDup) return existing;

  const entry: QuotedExcerpt = {
    id: incoming.id || `quote-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    messageId: incoming.messageId,
    text,
    ...(incoming.model ? { model: incoming.model } : {}),
  };

  return [...existing, entry].slice(-Math.max(1, maxQuotes));
}

function escapeXmlAttr(value: string): string {
  return value.replace(/["<>]/g, '').trim();
}

/**
 * Formats a user message with any quoted assistant excerpts into a clear, structured
 * prompt payload so the model knows the exact passage(s) being referenced.
 */
export function formatUserMessageWithQuotes(
  content: string,
  quotes?: QuotedExcerpt[]
): string {
  if (!quotes || quotes.length === 0) return content;

  const validBlocks = quotes
    .map((q) => {
      const normalized = normalizeQuotedText(q.text);
      if (!normalized) return null;
      const modelAttr = q.model ? ` model="${escapeXmlAttr(q.model)}"` : '';
      const blockquote = normalized
        .split('\n')
        .map((line) => (line.length > 0 ? `> ${line}` : '>'))
        .join('\n');
      return `<quoted_from_assistant${modelAttr}>\n${blockquote}\n</quoted_from_assistant>`;
    })
    .filter((block): block is string => Boolean(block));

  if (validBlocks.length === 0) return content;

  const trimmedContent = content.trim();
  const quoteSection = validBlocks.join('\n\n');
  return trimmedContent ? `${quoteSection}\n\n${trimmedContent}` : quoteSection;
}
