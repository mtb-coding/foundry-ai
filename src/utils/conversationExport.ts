import type {
  ChatMessage,
  MessageSource,
  StreamInterruption,
  StudioSession,
  UploadedAttachment,
} from '../types/harness';
import { renderChessboardAscii } from './chessboard';
import { stripStepTags } from './deepResearchTimeline';
import {
  parseMarkdownToBlocks,
  sanitizePdfText,
  slugifyDocumentFilename,
  stripInlineMarkdown,
  triggerBlobDownload,
  type DocumentPageSize,
} from './documentExport';
import { parseAssistantResponse } from './harnessParser';
import { tryParseMarkdownTable } from './markdownTables';

export type ConversationExportFormat = 'txt' | 'md' | 'pdf';

export interface ConversationExportOptions {
  exportedAt?: Date;
  includeThinking?: boolean;
  includeSources?: boolean;
  includeCompactedSummary?: boolean;
  pageSize?: DocumentPageSize;
}

export interface ExportedBranchInfo {
  /** 1-based active branch number (e.g. 2 in "< 2 / 3 >"). */
  version: number;
  total: number;
}

export interface ExportedAttachmentSummary {
  name: string;
  kind: UploadedAttachment['kind'];
  detail: string;
}

export interface ExportedPlanSummary {
  title: string;
  content: string;
  status?: 'draft' | 'approved' | 'executed';
}

export interface ExportedArtifactSummary {
  id: string;
  title: string;
  type: string;
  language?: string;
}

export interface ExportedFileOpSummary {
  path: string;
  action: 'created' | 'updated' | 'patched';
}

export interface ExportedConversationMessage {
  id: string;
  role: 'user' | 'assistant';
  createdAt: number;
  model?: string;
  branchInfo: ExportedBranchInfo | null;
  quotes: string[];
  attachments: ExportedAttachmentSummary[];
  bodyMarkdown: string;
  plans: ExportedPlanSummary[];
  artifacts: ExportedArtifactSummary[];
  fileOps: ExportedFileOpSummary[];
  sources: MessageSource[];
  thinking?: string;
  error?: string;
  interruption?: StreamInterruption;
}

export interface ExportedConversation {
  title: string;
  model: string;
  exportedAt: Date;
  isForkedSession: boolean;
  hasBranchedTurns: boolean;
  turnCount: number;
  messageCount: number;
  compactedSummary?: string;
  compactedMessageCount?: number;
  messages: ExportedConversationMessage[];
}

const PLAINTEXT_RULE = '------------------------------------------------------------';

function formatTimestamp(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '';
  return new Date(ms).toLocaleString('en-US', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatExportDate(date: Date): string {
  return date.toLocaleString('en-US', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function summarizeAttachment(att: UploadedAttachment): ExportedAttachmentSummary {
  const details: string[] = [];
  if (att.documentType) {
    details.push(att.documentType.toUpperCase());
  } else if (att.kind === 'image') {
    details.push('image');
  } else if (att.kind === 'text') {
    details.push('text');
  } else {
    details.push('file');
  }
  if (typeof att.pageCount === 'number' && att.pageCount > 0) {
    details.push(`${att.pageCount} ${att.pageCount === 1 ? 'page' : 'pages'}`);
  } else if (typeof att.lineCount === 'number' && att.lineCount > 0) {
    details.push(`${att.lineCount} ${att.lineCount === 1 ? 'line' : 'lines'}`);
  }
  return {
    name: att.name || 'attachment',
    kind: att.kind,
    detail: details.join(', '),
  };
}

function resolveBranchInfo(
  msg: ChatMessage,
  versionGroups?: StudioSession['versionGroups']
): ExportedBranchInfo | null {
  if (!msg.versionGroupId || !versionGroups) return null;
  const group = versionGroups[msg.versionGroupId];
  if (!group || !Array.isArray(group.branches) || group.branches.length < 2) {
    return null;
  }
  const total = group.branches.length;
  const clampedActive = Math.max(0, Math.min(group.activeIndex, total - 1));
  let resolvedIdx = clampedActive;
  if (group.branches[clampedActive]?.[0]?.id !== msg.id) {
    const matched = group.branches.findIndex((branch) => branch?.[0]?.id === msg.id);
    if (matched >= 0) {
      resolvedIdx = matched;
    }
  }
  return { version: resolvedIdx + 1, total };
}

function joinUniqueThinking(parts: Array<string | null | undefined>): string | undefined {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of parts) {
    const trimmed = (raw || '').trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out.length > 0 ? out.join('\n\n') : undefined;
}

/**
 * Resolves the currently open conversation branch into a clean, format-agnostic representation.
 * Walks strictly `session.messages` (never `session.versionGroups`) so inactive regenerations,
 * edited prompt branches, and nested inactive branches never leak into the export while newly
 * appended follow-up turns on the active branch are always included.
 */
export function resolveExportableConversation(
  session: StudioSession,
  options: ConversationExportOptions = {}
): ExportedConversation {
  const includeThinking = Boolean(options.includeThinking);
  const includeSources = options.includeSources !== false;
  const includeCompactedSummary = options.includeCompactedSummary !== false;
  const exportedAt = options.exportedAt || new Date();

  const messages: ExportedConversationMessage[] = [];

  for (const msg of session.messages) {
    if (msg.role === 'system') continue;

    const branchInfo = resolveBranchInfo(msg, session.versionGroups);
    const attachments = (msg.attachments || []).map(summarizeAttachment);

    if (msg.role === 'user') {
      const quotes = (msg.quotes || [])
        .map((q) => (q.text || '').trim())
        .filter(Boolean);
      const bodyMarkdown = (msg.content || '').trim();
      messages.push({
        id: msg.id,
        role: 'user',
        createdAt: msg.createdAt,
        branchInfo,
        quotes,
        attachments,
        bodyMarkdown,
        plans: [],
        artifacts: [],
        fileOps: [],
        sources: [],
      });
      continue;
    }

    // Assistant turn: combine chronological agentRounds + final content without duplication.
    const rawTexts: string[] = [];
    if (Array.isArray(msg.agentRounds) && msg.agentRounds.length > 0) {
      for (const round of msg.agentRounds) {
        if (round.text && round.text.trim()) {
          rawTexts.push(round.text);
        }
      }
    }
    const mainContent = msg.content || '';
    if (mainContent.trim()) {
      const lastRound = rawTexts[rawTexts.length - 1];
      if (!lastRound || lastRound.trim() !== mainContent.trim()) {
        rawTexts.push(mainContent);
      }
    }

    const proseParts: string[] = [];
    const thinkingParts: Array<string | null | undefined> = [msg.thinking];
    const planMap = new Map<string, ExportedPlanSummary>();
    const artifactMap = new Map<string, ExportedArtifactSummary>();
    const fileOpMap = new Map<string, ExportedFileOpSummary>();

    for (const raw of rawTexts) {
      const cleaned = msg.deepResearchMode
        ? stripStepTags(raw, { stripIncomplete: false })
        : raw;
      const parsed = parseAssistantResponse(cleaned, { isFinal: true });
      if (parsed.thinking) {
        thinkingParts.push(parsed.thinking);
      }
      for (const seg of parsed.segments) {
        if (seg.kind === 'text') {
          const text = seg.text.trim();
          if (text) proseParts.push(text);
        } else if (seg.kind === 'plan') {
          const edited = msg.planStates?.[seg.plan.id];
          const planContent = (edited?.content ?? seg.plan.content ?? '').trim();
          planMap.set(seg.plan.id, {
            title: seg.plan.title || 'Implementation Plan',
            content: planContent,
            status: edited?.status,
          });
        } else if (seg.kind === 'artifact') {
          artifactMap.set(seg.artifact.id, {
            id: seg.artifact.id,
            title: seg.artifact.title || seg.artifact.id,
            type: seg.artifact.type,
            language: seg.artifact.language,
          });
        } else if (seg.kind === 'file') {
          const key = `file:${seg.file.path}`;
          if (!fileOpMap.has(key)) {
            fileOpMap.set(key, { path: seg.file.path, action: 'updated' });
          }
        } else if (seg.kind === 'patch') {
          const key = `patch:${seg.patch.path}`;
          if (!fileOpMap.has(key)) {
            fileOpMap.set(key, { path: seg.patch.path, action: 'patched' });
          }
        }
      }
    }

    for (const ref of msg.artifactRefs || []) {
      if (!artifactMap.has(ref.id)) {
        artifactMap.set(ref.id, {
          id: ref.id,
          title: ref.title || ref.id,
          type: ref.type,
          language: ref.language,
        });
      }
    }

    for (const step of msg.agentSteps || []) {
      if (step.status !== 'completed' || !step.chessboard) continue;
      const cb = step.chessboard;
      const lines: string[] = [`### ${cb.title || 'Chess Position'}`];
      const meta: string[] = [];
      if (cb.statusLabel) meta.push(cb.statusLabel);
      if (cb.materialBalance) {
        meta.push(`Material ${cb.materialBalance > 0 ? `+${cb.materialBalance}` : cb.materialBalance}`);
      }
      if (meta.length > 0) lines.push(meta.join(' · '));
      lines.push(`\`\`\`text\n${renderChessboardAscii(cb.fen, cb.orientation)}\n\`\`\``);
      lines.push(`FEN: \`${cb.fen}\``);
      if (cb.pgn) lines.push(`PGN: \`${cb.pgn}\``);
      if (cb.caption) lines.push(cb.caption);
      proseParts.push(lines.join('\n\n'));
    }

    const sources: MessageSource[] = [];
    if (includeSources && Array.isArray(msg.sources)) {
      const seenUrls = new Set<string>();
      for (const src of msg.sources) {
        const key = (src.url || '').trim();
        if (!key || seenUrls.has(key)) continue;
        seenUrls.add(key);
        sources.push(src);
      }
    }

    const bodyMarkdown = proseParts.join('\n\n').trim();
    const plans = Array.from(planMap.values());
    const artifacts = Array.from(artifactMap.values());
    const fileOps = Array.from(fileOpMap.values());
    const thinking = includeThinking ? joinUniqueThinking(thinkingParts) : undefined;
    const error = msg.error?.trim() || undefined;
    const interruption = msg.interruption;

    // Skip empty pending assistant placeholders created mid-generation.
    if (
      !bodyMarkdown &&
      plans.length === 0 &&
      artifacts.length === 0 &&
      fileOps.length === 0 &&
      attachments.length === 0 &&
      !thinking &&
      !error &&
      !interruption
    ) {
      continue;
    }

    messages.push({
      id: msg.id,
      role: 'assistant',
      createdAt: msg.createdAt,
      model: msg.model || session.model || undefined,
      branchInfo,
      quotes: [],
      attachments,
      bodyMarkdown,
      plans,
      artifacts,
      fileOps,
      sources,
      thinking,
      error,
      interruption,
    });
  }

  const turnCount = messages.filter((m) => m.role === 'user').length;
  const hasBranchedTurns = messages.some((m) => m.branchInfo !== null);
  const compactedSummary =
    includeCompactedSummary && session.compactedSummary?.trim()
      ? session.compactedSummary.trim()
      : undefined;

  return {
    title: (session.title || 'Untitled Conversation').trim() || 'Untitled Conversation',
    model: session.model || 'Foundry',
    exportedAt,
    isForkedSession: Boolean(session.parentSessionId),
    hasBranchedTurns,
    turnCount,
    messageCount: messages.length,
    compactedSummary,
    compactedMessageCount: compactedSummary ? session.compactedMessageCount : undefined,
    messages,
  };
}

function stripInlineMarkdownForPlainText(line: string): string {
  const tokens: string[] = [];
  const mask = (value: string) => {
    const marker = `\uE000T${tokens.length}\uE001`;
    tokens.push(value);
    return marker;
  };

  let out = line;

  // Mask inline code spans so underscores/asterisks inside code stay intact.
  out = out.replace(/`([^`\n]+)`/g, (_m, code: string) => mask(code));

  // Convert images before links.
  out = out.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (_m, alt: string) =>
    mask(alt.trim() ? `[Image: ${alt.trim()}]` : '[Image]')
  );

  // Convert links to "label (url)" and mask so URL underscores stay untouched.
  out = out.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (_m, label: string, url: string) => {
    const cleanLabel = label.trim();
    return mask(!cleanLabel || cleanLabel === url ? url : `${cleanLabel} (${url})`);
  });

  // Strip emphasis and strikethrough without touching snake_case identifiers.
  out = out
    .replace(/\*\*([^*\n]+)\*\*/g, '$1')
    .replace(/__([^_\n]+)__/g, '$1')
    .replace(/~~([^~\n]+)~~/g, '$1')
    .replace(/(^|[^\w*])\*([^*\n]+)\*(?=$|[^\w*])/g, '$1$2')
    .replace(/(^|[^\w_])_([^_\n]+)_(?=$|[^\w_])/g, '$1$2');

  // Restore masked spans.
  out = out.replace(/\uE000T(\d+)\uE001/g, (_m, idx: string) => tokens[Number(idx)] ?? '');

  return out;
}

/**
 * Converts Markdown prose into clean, readable plain text while preserving fenced code blocks
 * verbatim and leaving underscores inside identifiers/URLs untouched.
 */
export function markdownToPlainText(markdown: string): string {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
  const out: string[] = [];
  let i = 0;

  while (i < lines.length) {
    const rawLine = lines[i];
    const trimmed = rawLine.trim();

    // Fenced code blocks: keep verbatim contents with clear markers.
    const fenceMatch = trimmed.match(/^```([a-zA-Z0-9_+-]*)/);
    if (fenceMatch) {
      const lang = fenceMatch[1].trim();
      out.push(lang ? `[Code: ${lang}]` : '[Code]');
      i += 1;
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        out.push(lines[i]);
        i += 1;
      }
      if (i < lines.length && lines[i].trim().startsWith('```')) {
        i += 1;
      }
      out.push('[End code]');
      continue;
    }

    if (!trimmed) {
      out.push('');
      i += 1;
      continue;
    }

    // Horizontal rule
    if (/^(?:-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      out.push(PLAINTEXT_RULE);
      i += 1;
      continue;
    }

    // Tables
    const table = tryParseMarkdownTable(lines, i);
    if (table) {
      const cleanHeaders = table.headers.map((h) => stripInlineMarkdownForPlainText(h.trim()));
      out.push(cleanHeaders.join(' | '));
      out.push(cleanHeaders.map((h) => '-'.repeat(Math.max(3, Math.min(h.length, 24)))).join(' | '));
      for (const row of table.rows) {
        out.push(row.map((cell) => stripInlineMarkdownForPlainText(cell.trim())).join(' | '));
      }
      i = table.endIndex;
      continue;
    }

    // Headings
    const headingMatch = trimmed.match(/^#{1,6}\s+(.+)$/);
    if (headingMatch) {
      out.push(stripInlineMarkdownForPlainText(headingMatch[1].trim()));
      i += 1;
      continue;
    }

    // Blockquotes
    if (trimmed.startsWith('>')) {
      const quoteBody = trimmed.replace(/^>\s?/, '');
      out.push(`  | ${stripInlineMarkdownForPlainText(quoteBody)}`);
      i += 1;
      continue;
    }

    // Unordered list items
    const bulletMatch = rawLine.match(/^(\s*)[-*+]\s+(.+)$/);
    if (bulletMatch) {
      out.push(`${bulletMatch[1]}- ${stripInlineMarkdownForPlainText(bulletMatch[2])}`);
      i += 1;
      continue;
    }

    // Ordered list items
    const orderedMatch = rawLine.match(/^(\s*)(\d+)[.)]\s+(.+)$/);
    if (orderedMatch) {
      out.push(`${orderedMatch[1]}${orderedMatch[2]}. ${stripInlineMarkdownForPlainText(orderedMatch[3])}`);
      i += 1;
      continue;
    }

    out.push(stripInlineMarkdownForPlainText(rawLine));
    i += 1;
  }

  return out
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function getConversationExportFilename(
  title: string,
  format: ConversationExportFormat
): string {
  return slugifyDocumentFilename(title || 'conversation', format);
}

/**
 * Formats the currently open conversation branch as clean, portable Markdown (.md).
 */
export function formatConversationAsMarkdown(
  session: StudioSession,
  options: ConversationExportOptions = {}
): string {
  const conv = resolveExportableConversation(session, options);
  const lines: string[] = [];

  lines.push(`# ${conv.title}`);
  lines.push('');
  lines.push(`- **Exported:** ${formatExportDate(conv.exportedAt)}`);
  lines.push(`- **Model:** ${conv.model}`);
  lines.push(
    `- **Messages:** ${conv.messageCount} (${conv.turnCount} ${conv.turnCount === 1 ? 'turn' : 'turns'})`
  );
  if (conv.isForkedSession) {
    lines.push('- **Branch:** Forked conversation');
  }
  if (conv.hasBranchedTurns) {
    lines.push('- **Versions:** Active branch exported');
  }

  if (conv.compactedSummary) {
    lines.push('');
    const countNote =
      conv.compactedMessageCount && conv.compactedMessageCount > 0
        ? ` (${conv.compactedMessageCount} earlier messages)`
        : '';
    lines.push(`## Earlier Context Summary${countNote}`);
    lines.push('');
    for (const summaryLine of conv.compactedSummary.split('\n')) {
      lines.push(summaryLine ? `> ${summaryLine}` : '>');
    }
  }

  for (const msg of conv.messages) {
    lines.push('');
    lines.push('---');
    lines.push('');

    const branchSuffix = msg.branchInfo
      ? ` *(branch ${msg.branchInfo.version} of ${msg.branchInfo.total})*`
      : '';
    if (msg.role === 'user') {
      lines.push(`## User${branchSuffix}`);
    } else {
      const modelSuffix = msg.model ? ` · ${msg.model}` : '';
      lines.push(`## Assistant${modelSuffix}${branchSuffix}`);
    }
    const ts = formatTimestamp(msg.createdAt);
    if (ts) {
      lines.push(`*${ts}*`);
    }

    if (msg.quotes.length > 0) {
      lines.push('');
      for (const quote of msg.quotes) {
        for (const qLine of quote.split('\n')) {
          lines.push(qLine ? `> ${qLine}` : '>');
        }
        lines.push('');
      }
      if (lines[lines.length - 1] === '') lines.pop();
    }

    if (msg.attachments.length > 0) {
      lines.push('');
      lines.push(
        `**Attachments:** ${msg.attachments.map((a) => `\`${a.name}\` (${a.detail})`).join(', ')}`
      );
    }

    if (msg.thinking) {
      lines.push('');
      lines.push('<details>');
      lines.push('<summary>Thinking</summary>');
      lines.push('');
      lines.push(msg.thinking);
      lines.push('');
      lines.push('</details>');
    }

    if (msg.bodyMarkdown) {
      lines.push('');
      lines.push(msg.bodyMarkdown);
    }

    for (const plan of msg.plans) {
      lines.push('');
      const statusSuffix = plan.status ? ` (${plan.status})` : '';
      lines.push(`### Plan: ${plan.title}${statusSuffix}`);
      if (plan.content) {
        lines.push('');
        lines.push(plan.content);
      }
    }

    if (msg.artifacts.length > 0) {
      lines.push('');
      lines.push(
        `**Artifacts:** ${msg.artifacts
          .map((a) => `${a.title} (${a.language || a.type})`)
          .join(', ')}`
      );
    }

    if (msg.fileOps.length > 0) {
      lines.push('');
      lines.push(
        `**Workspace files:** ${msg.fileOps.map((f) => `\`${f.path}\` (${f.action})`).join(', ')}`
      );
    }

    if (msg.sources.length > 0) {
      lines.push('');
      lines.push('**Sources:**');
      for (const src of msg.sources) {
        const label = src.title || src.domain || src.url;
        lines.push(`- [${label}](${src.url})`);
      }
    }

    if (msg.error) {
      lines.push('');
      lines.push(`> **Error:** ${msg.error}`);
    } else if (msg.interruption) {
      lines.push('');
      lines.push(`> **${msg.interruption.title}:** ${msg.interruption.reason}`);
    }
  }

  return `${lines.join('\n').trim()}\n`;
}

/**
 * Formats the currently open conversation branch as clean plain text (.txt).
 */
export function formatConversationAsPlainText(
  session: StudioSession,
  options: ConversationExportOptions = {}
): string {
  const conv = resolveExportableConversation(session, options);
  const lines: string[] = [];

  lines.push(conv.title);
  lines.push('='.repeat(Math.min(60, Math.max(12, conv.title.length))));
  lines.push(`Exported: ${formatExportDate(conv.exportedAt)}`);
  lines.push(`Model: ${conv.model}`);
  lines.push(
    `Messages: ${conv.messageCount} (${conv.turnCount} ${conv.turnCount === 1 ? 'turn' : 'turns'})`
  );
  if (conv.isForkedSession) {
    lines.push('Branch: Forked conversation');
  }
  if (conv.hasBranchedTurns) {
    lines.push('Versions: Active branch exported');
  }

  if (conv.compactedSummary) {
    lines.push('');
    lines.push(PLAINTEXT_RULE);
    const countNote =
      conv.compactedMessageCount && conv.compactedMessageCount > 0
        ? ` (${conv.compactedMessageCount} earlier messages)`
        : '';
    lines.push(`[EARLIER CONTEXT SUMMARY${countNote.toUpperCase()}]`);
    lines.push(markdownToPlainText(conv.compactedSummary));
  }

  for (const msg of conv.messages) {
    lines.push('');
    lines.push(PLAINTEXT_RULE);
    const headerParts: string[] = [
      msg.role === 'user' ? 'USER' : msg.model ? `ASSISTANT - ${msg.model}` : 'ASSISTANT',
    ];
    if (msg.branchInfo) {
      headerParts.push(`Branch ${msg.branchInfo.version} of ${msg.branchInfo.total}`);
    }
    const ts = formatTimestamp(msg.createdAt);
    if (ts) headerParts.push(ts);
    lines.push(`[${headerParts.join(' | ')}]`);

    if (msg.quotes.length > 0) {
      lines.push('');
      for (const quote of msg.quotes) {
        for (const qLine of quote.split('\n')) {
          lines.push(`  | ${qLine}`);
        }
      }
    }

    if (msg.attachments.length > 0) {
      lines.push('');
      lines.push(
        `Attachments: ${msg.attachments.map((a) => `${a.name} (${a.detail})`).join(', ')}`
      );
    }

    if (msg.thinking) {
      lines.push('');
      lines.push('[Thinking]');
      lines.push(markdownToPlainText(msg.thinking));
      lines.push('[End thinking]');
    }

    if (msg.bodyMarkdown) {
      lines.push('');
      lines.push(markdownToPlainText(msg.bodyMarkdown));
    }

    for (const plan of msg.plans) {
      lines.push('');
      const statusSuffix = plan.status ? ` (${plan.status})` : '';
      lines.push(`Plan: ${plan.title}${statusSuffix}`);
      if (plan.content) {
        lines.push(markdownToPlainText(plan.content));
      }
    }

    if (msg.artifacts.length > 0) {
      lines.push('');
      lines.push(
        `Artifacts: ${msg.artifacts.map((a) => `${a.title} (${a.language || a.type})`).join(', ')}`
      );
    }

    if (msg.fileOps.length > 0) {
      lines.push('');
      lines.push(
        `Workspace files: ${msg.fileOps.map((f) => `${f.path} (${f.action})`).join(', ')}`
      );
    }

    if (msg.sources.length > 0) {
      lines.push('');
      lines.push('Sources:');
      for (const src of msg.sources) {
        const label = src.title || src.domain || src.url;
        lines.push(`- ${label} (${src.url})`);
      }
    }

    if (msg.error) {
      lines.push('');
      lines.push(`Error: ${msg.error}`);
    } else if (msg.interruption) {
      lines.push('');
      lines.push(`${msg.interruption.title}: ${msg.interruption.reason}`);
    }
  }

  return `${lines.join('\n').trim()}\n`;
}

/**
 * Generates a styled, multi-page, selectable-text PDF binary (Uint8Array) of the active branch.
 */
export async function generateConversationPdfBytes(
  session: StudioSession,
  options: ConversationExportOptions = {}
): Promise<Uint8Array> {
  const conv = resolveExportableConversation(session, options);
  const { jsPDF } = await import('jspdf');
  const pageSize = options.pageSize === 'a4' ? 'a4' : 'letter';
  const doc = new jsPDF({
    unit: 'pt',
    format: pageSize,
    orientation: 'portrait',
  });

  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const marginX = 48;
  const marginTop = 52;
  const marginBottom = 50;
  const contentWidth = pageWidth - marginX * 2;
  let y = marginTop;

  const ensureSpace = (neededHeight: number) => {
    if (y + neededHeight > pageHeight - marginBottom) {
      doc.addPage();
      y = marginTop;
    }
  };

  const renderMarkdownBlocks = (markdown: string) => {
    const blocks = parseMarkdownToBlocks(markdown);
    for (const block of blocks) {
      if (block.kind === 'hr') {
        ensureSpace(14);
        doc.setDrawColor(203, 213, 225);
        doc.setLineWidth(0.6);
        doc.line(marginX, y + 4, pageWidth - marginX, y + 4);
        y += 14;
        continue;
      }

      if (block.kind === 'heading') {
        const size = block.level === 1 ? 13.5 : block.level === 2 ? 11.5 : 10.5;
        const lineH = Math.round(size * 1.32);
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(size);
        const lines = doc.splitTextToSize(
          sanitizePdfText(stripInlineMarkdown(block.text)),
          contentWidth
        );
        ensureSpace(lines.length * lineH + 14);
        doc.setTextColor(15, 23, 42);
        doc.text(lines, marginX, y);
        y += lines.length * lineH + 4;
        continue;
      }

      if (block.kind === 'paragraph') {
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(9.8);
        doc.setTextColor(30, 41, 59);
        const lines = doc.splitTextToSize(
          sanitizePdfText(stripInlineMarkdown(block.text)),
          contentWidth
        );
        for (const line of lines) {
          ensureSpace(15);
          doc.text(line, marginX, y);
          y += 14;
        }
        y += 5;
        continue;
      }

      if (block.kind === 'list') {
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(9.8);
        doc.setTextColor(30, 41, 59);
        const indent = 15;
        block.items.forEach((item, idx) => {
          const marker = block.ordered ? `${idx + 1}.` : '-';
          const lines = doc.splitTextToSize(
            sanitizePdfText(stripInlineMarkdown(item)),
            contentWidth - indent
          );
          lines.forEach((line: string, lineIdx: number) => {
            ensureSpace(15);
            if (lineIdx === 0) {
              doc.setFont('helvetica', 'bold');
              doc.text(marker, marginX + 2, y);
              doc.setFont('helvetica', 'normal');
            }
            doc.text(line, marginX + indent, y);
            y += 13.8;
          });
          y += 2;
        });
        y += 4;
        continue;
      }

      if (block.kind === 'blockquote') {
        doc.setFont('helvetica', 'italic');
        doc.setFontSize(9.4);
        const lines = doc.splitTextToSize(
          sanitizePdfText(stripInlineMarkdown(block.text)),
          contentWidth - 20
        );
        const lineH = 13.5;
        let idx = 0;
        while (idx < lines.length) {
          const available = pageHeight - marginBottom - y - 10;
          const maxHere = Math.max(1, Math.floor(available / lineH));
          if (available < lineH + 10) {
            doc.addPage();
            y = marginTop;
            continue;
          }
          const slice = lines.slice(idx, idx + maxHere);
          const boxH = slice.length * lineH + 10;
          doc.setFillColor(248, 250, 252);
          doc.rect(marginX, y - 9, contentWidth, boxH, 'F');
          doc.setFillColor(148, 163, 184);
          doc.rect(marginX, y - 9, 2.5, boxH, 'F');
          doc.setTextColor(71, 85, 105);
          let qy = y + 1;
          for (const line of slice) {
            doc.text(line, marginX + 12, qy);
            qy += lineH;
          }
          y += boxH + 4;
          idx += slice.length;
          if (idx < lines.length) {
            doc.addPage();
            y = marginTop;
          }
        }
        continue;
      }

      if (block.kind === 'code') {
        doc.setFont('courier', 'normal');
        doc.setFontSize(8.2);
        const wrapped: string[] = [];
        for (const rawLine of block.code.split('\n')) {
          const safeLine = sanitizePdfText(rawLine || ' ');
          const parts = doc.splitTextToSize(safeLine, contentWidth - 18);
          wrapped.push(...(parts.length > 0 ? parts : [' ']));
        }
        const lineH = 11.4;
        let idx = 0;
        let firstChunk = true;
        while (idx < wrapped.length) {
          const headerH = firstChunk && block.language ? 14 : 0;
          const available = pageHeight - marginBottom - y - headerH - 12;
          const maxHere = Math.max(1, Math.floor(available / lineH));
          if (available < lineH + 12) {
            doc.addPage();
            y = marginTop;
            continue;
          }
          const slice = wrapped.slice(idx, idx + maxHere);
          const boxH = headerH + slice.length * lineH + 10;
          doc.setFillColor(248, 250, 252);
          doc.setDrawColor(226, 232, 240);
          doc.setLineWidth(0.6);
          doc.rect(marginX, y - 9, contentWidth, boxH, 'FD');
          let cy = y + 1;
          if (firstChunk && block.language) {
            doc.setFont('helvetica', 'bold');
            doc.setFontSize(7.5);
            doc.setTextColor(100, 116, 139);
            doc.text(sanitizePdfText(block.language.toUpperCase()), marginX + 9, cy);
            cy += 12;
            doc.setFont('courier', 'normal');
            doc.setFontSize(8.2);
          }
          doc.setTextColor(30, 41, 59);
          for (const line of slice) {
            doc.text(line, marginX + 9, cy);
            cy += lineH;
          }
          y += boxH + 5;
          idx += slice.length;
          firstChunk = false;
          if (idx < wrapped.length) {
            doc.addPage();
            y = marginTop;
          }
        }
        continue;
      }

      if (block.kind === 'table' && block.headers.length > 0) {
        const colCount = block.headers.length;
        const colWidth = contentWidth / colCount;
        const cellPadX = 5;
        const cellPadY = 4;
        const lineH = 11.8;

        const renderRow = (cells: string[], isHeader: boolean) => {
          doc.setFont('helvetica', isHeader ? 'bold' : 'normal');
          doc.setFontSize(8.8);
          const wrappedCells = Array.from({ length: colCount }, (_, cIdx) => {
            const text = sanitizePdfText(stripInlineMarkdown(cells[cIdx] || ''));
            const lines = doc.splitTextToSize(text || ' ', Math.max(24, colWidth - cellPadX * 2));
            return lines.length > 0 ? lines : [' '];
          });
          const maxLines = Math.max(...wrappedCells.map((l) => l.length));
          const rowH = maxLines * lineH + cellPadY * 2;
          if (y + rowH > pageHeight - marginBottom) {
            doc.addPage();
            y = marginTop;
            if (!isHeader) {
              renderRow(block.headers, true);
            }
          }
          if (isHeader) {
            doc.setFillColor(241, 245, 249);
            doc.rect(marginX, y, contentWidth, rowH, 'F');
          }
          doc.setDrawColor(203, 213, 225);
          doc.setLineWidth(0.5);
          doc.setTextColor(isHeader ? 15 : 30, isHeader ? 23 : 41, isHeader ? 42 : 59);
          for (let c = 0; c < colCount; c += 1) {
            const x = marginX + c * colWidth;
            doc.rect(x, y, colWidth, rowH, 'S');
            wrappedCells[c].forEach((line: string, lIdx: number) => {
              doc.text(line, x + cellPadX, y + cellPadY + 8.5 + lIdx * lineH);
            });
          }
          y += rowH;
        };

        ensureSpace(40);
        renderRow(block.headers, true);
        for (const row of block.rows) {
          renderRow(row, false);
        }
        y += 10;
      }
    }
  };

  const renderMetaLine = (label: string, value: string) => {
    doc.setFontSize(8.5);
    const full = sanitizePdfText(`${label}: ${value}`);
    const lines = doc.splitTextToSize(full, contentWidth - 4);
    for (let i = 0; i < lines.length; i += 1) {
      ensureSpace(12);
      doc.setFont('helvetica', i === 0 ? 'bold' : 'normal');
      doc.setTextColor(100, 116, 139);
      if (i === 0) {
        const prefix = sanitizePdfText(`${label}: `);
        const prefixW = doc.getTextWidth(prefix);
        doc.text(prefix, marginX, y);
        doc.setFont('helvetica', 'normal');
        const rest = lines[0].slice(prefix.length);
        doc.text(rest, marginX + prefixW, y);
      } else {
        doc.text(lines[i], marginX, y);
      }
      y += 11.5;
    }
    y += 2;
  };

  // Title header
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(18);
  doc.setTextColor(15, 23, 42);
  const titleLines = doc.splitTextToSize(sanitizePdfText(conv.title), contentWidth);
  doc.text(titleLines, marginX, y);
  y += titleLines.length * 22 + 2;

  const metaParts = [
    conv.model,
    `Exported ${formatExportDate(conv.exportedAt)}`,
    `${conv.messageCount} ${conv.messageCount === 1 ? 'message' : 'messages'} (${conv.turnCount} ${conv.turnCount === 1 ? 'turn' : 'turns'})`,
  ];
  if (conv.isForkedSession) metaParts.push('Forked branch');
  if (conv.hasBranchedTurns) metaParts.push('Active branch');

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.8);
  doc.setTextColor(100, 116, 139);
  const subLines = doc.splitTextToSize(sanitizePdfText(metaParts.join('  |  ')), contentWidth);
  doc.text(subLines, marginX, y);
  y += subLines.length * 12 + 4;

  doc.setDrawColor(226, 232, 240);
  doc.setLineWidth(1.1);
  doc.line(marginX, y, pageWidth - marginX, y);
  y += 16;

  // Compacted context summary
  if (conv.compactedSummary) {
    renderMetaLine('Earlier Context Summary', conv.compactedSummary.replace(/\s+/g, ' '));
    y += 8;
  }

  // Messages
  for (const msg of conv.messages) {
    ensureSpace(58);

    const isUser = msg.role === 'user';
    const barH = 22;
    doc.setFillColor(isUser ? 241 : 248, isUser ? 245 : 250, isUser ? 249 : 252);
    doc.rect(marginX, y - 14, contentWidth, barH, 'F');
    if (isUser) {
      doc.setFillColor(184, 93, 36);
    } else {
      doc.setFillColor(37, 99, 235);
    }
    doc.rect(marginX, y - 14, 3, barH, 'F');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.8);
    doc.setTextColor(15, 23, 42);
    doc.text(isUser ? 'USER' : 'ASSISTANT', marginX + 10, y);

    const rightMeta: string[] = [];
    if (!isUser && msg.model) rightMeta.push(msg.model);
    if (msg.branchInfo) rightMeta.push(`Branch ${msg.branchInfo.version} of ${msg.branchInfo.total}`);
    const ts = formatTimestamp(msg.createdAt);
    if (ts) rightMeta.push(ts);
    if (rightMeta.length > 0) {
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7.8);
      doc.setTextColor(100, 116, 139);
      doc.text(
        sanitizePdfText(rightMeta.join('  |  ')).slice(0, 88),
        pageWidth - marginX - 8,
        y,
        { align: 'right' }
      );
    }

    y += 20;

    if (msg.quotes.length > 0) {
      for (const quote of msg.quotes) {
        renderMarkdownBlocks(`> ${quote.split('\n').join('\n> ')}`);
      }
    }

    if (msg.attachments.length > 0) {
      renderMetaLine(
        'Attachments',
        msg.attachments.map((a) => `${a.name} (${a.detail})`).join(', ')
      );
    }

    if (msg.thinking) {
      renderMetaLine('Thinking', msg.thinking.replace(/\s+/g, ' '));
    }

    if (msg.bodyMarkdown) {
      renderMarkdownBlocks(msg.bodyMarkdown);
    }

    for (const plan of msg.plans) {
      const statusSuffix = plan.status ? ` (${plan.status})` : '';
      renderMarkdownBlocks(`### Plan: ${plan.title}${statusSuffix}\n\n${plan.content}`);
    }

    if (msg.artifacts.length > 0) {
      renderMetaLine(
        'Artifacts',
        msg.artifacts.map((a) => `${a.title} (${a.language || a.type})`).join(', ')
      );
    }

    if (msg.fileOps.length > 0) {
      renderMetaLine(
        'Workspace files',
        msg.fileOps.map((f) => `${f.path} (${f.action})`).join(', ')
      );
    }

    if (msg.sources.length > 0) {
      const sourceText = msg.sources
        .map((src) => `${src.title || src.domain || src.url} (${src.url})`)
        .join('; ');
      renderMetaLine('Sources', sourceText);
    }

    if (msg.error) {
      renderMetaLine('Error', msg.error);
    } else if (msg.interruption) {
      renderMetaLine(msg.interruption.title, msg.interruption.reason);
    }

    y += 10;
  }

  // Running footer on every page
  const totalPages = doc.getNumberOfPages();
  const safeFooterTitle = sanitizePdfText(conv.title).slice(0, 72);
  for (let p = 1; p <= totalPages; p += 1) {
    doc.setPage(p);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.setTextColor(148, 163, 184);
    doc.text(safeFooterTitle, marginX, pageHeight - 24);
    doc.text(`Page ${p} of ${totalPages}`, pageWidth - marginX, pageHeight - 24, {
      align: 'right',
    });
  }

  return new Uint8Array(doc.output('arraybuffer'));
}

export function downloadConversationMarkdown(
  session: StudioSession,
  options?: ConversationExportOptions
): void {
  const md = formatConversationAsMarkdown(session, options);
  triggerBlobDownload(
    md,
    'text/markdown;charset=utf-8',
    getConversationExportFilename(session.title, 'md')
  );
}

export function downloadConversationPlainText(
  session: StudioSession,
  options?: ConversationExportOptions
): void {
  const txt = formatConversationAsPlainText(session, options);
  triggerBlobDownload(
    txt,
    'text/plain;charset=utf-8',
    getConversationExportFilename(session.title, 'txt')
  );
}

export async function downloadConversationPdf(
  session: StudioSession,
  options?: ConversationExportOptions
): Promise<void> {
  const pdfBytes = await generateConversationPdfBytes(session, options);
  triggerBlobDownload(
    pdfBytes,
    'application/pdf',
    getConversationExportFilename(session.title, 'pdf')
  );
}

export async function exportConversation(
  session: StudioSession,
  format: ConversationExportFormat,
  options?: ConversationExportOptions
): Promise<void> {
  if (format === 'md') {
    downloadConversationMarkdown(session, options);
    return;
  }
  if (format === 'txt') {
    downloadConversationPlainText(session, options);
    return;
  }
  await downloadConversationPdf(session, options);
}
