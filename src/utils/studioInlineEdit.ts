/**
 * Pure helpers for Studio "Highlight to Edit" (Inline Canvas Edits):
 * - Maps highlighted text in rendered document previews back to exact source offsets
 * - Builds compact surrounding-context prompts for targeted model rewrites
 * - Extracts clean replacement snippets from model output
 * - Splices replacements cleanly and provides a deterministic Demo Mode rewrite
 */

export interface StudioSelectionRange {
  from: number;
  to: number;
  startLine: number;
  endLine: number;
  selectedText: string;
  source: 'code' | 'preview';
}

export interface StudioInlineEditResult {
  replacement: string;
  updatedContent: string;
  source: 'model' | 'demo';
  modelUsed: string;
  note?: string;
}

export function getLineNumbersForRange(
  fullContent: string,
  from: number,
  to: number
): { startLine: number; endLine: number } {
  const safeFrom = Math.max(0, Math.min(fullContent.length, from));
  const safeTo = Math.max(safeFrom, Math.min(fullContent.length, to));
  const startLine = fullContent.slice(0, safeFrom).split('\n').length;
  const endPos = safeTo > safeFrom && fullContent[safeTo - 1] === '\n' ? safeTo - 1 : safeTo;
  const endLine = Math.max(startLine, fullContent.slice(0, endPos).split('\n').length);
  return { startLine, endLine };
}

/**
 * Maps highlighted text from a rendered Markdown/Document/LaTeX preview back to
 * exact character offsets inside `fullContent`.
 */
export function resolvePreviewSelectionToSource(
  fullContent: string,
  rawSelectedText: string
): StudioSelectionRange | null {
  const selected = rawSelectedText.trim();
  if (!fullContent || selected.length < 2) return null;

  // 1. Direct exact substring match
  const exactIdx = fullContent.indexOf(selected);
  if (exactIdx !== -1) {
    const from = exactIdx;
    const to = exactIdx + selected.length;
    const { startLine, endLine } = getLineNumbersForRange(fullContent, from, to);
    return {
      from,
      to,
      startLine,
      endLine,
      selectedText: fullContent.slice(from, to),
      source: 'preview',
    };
  }

  // 2. Whitespace & light inline-markdown tolerant search (handles rendered bold/code/newlines)
  const words = selected
    .split(/\s+/)
    .map((w) => w.trim())
    .filter(Boolean);
  if (words.length === 0) return null;

  const escapedWords = words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  // Allow optional markdown inline markers/whitespace between words (bounded to avoid catastrophic backtracking)
  const gap = '[\\s*_`~\\[\\]()#>:-]{1,12}';
  if (escapedWords.length <= 40) {
    try {
      const pattern = new RegExp(escapedWords.join(gap), 'm');
      const match = pattern.exec(fullContent);
      if (match && match.index !== undefined) {
        const from = match.index;
        const to = match.index + match[0].length;
        const { startLine, endLine } = getLineNumbersForRange(fullContent, from, to);
        return {
          from,
          to,
          startLine,
          endLine,
          selectedText: fullContent.slice(from, to),
          source: 'preview',
        };
      }
    } catch {
      // Ignore regex errors on unusual input
    }
  }

  return null;
}

export function buildInlineEditSystemPrompt(artifactType: string, language: string): string {
  const isProse =
    artifactType === 'markdown' ||
    artifactType === 'document' ||
    artifactType === 'latex' ||
    language.toLowerCase() === 'markdown' ||
    language.toLowerCase() === 'latex';

  return isProse
    ? `You are a precision inline document editor.
Rewrite ONLY the user's highlighted selection according to their instruction while keeping seamless flow with the surrounding document.
Rules:
1. Return ONLY the replacement text for the highlighted selection — no commentary, no preamble, no explanation, and do not repeat the surrounding context.
2. Preserve the document's markup format (${artifactType === 'latex' ? 'LaTeX' : 'Markdown/HTML'}), tone, and heading hierarchy unless asked to change them.
3. Do not wrap the response in outer markdown code fences unless the original selection itself was a code fence.`
    : `You are a precision inline code editor.
Rewrite ONLY the user's highlighted code selection according to their instruction so it drops cleanly into the surrounding file.
Rules:
1. Return ONLY the exact replacement code for the highlighted selection — no explanations, no prose, no diff markers, and do not repeat lines outside the selection.
2. Preserve surrounding indentation, imports, types, and coding conventions (${language || artifactType}).
3. Do not wrap the response in markdown code fences unless the selection itself contained fences.`;
}

export function buildInlineEditUserPrompt(params: {
  fullContent: string;
  selection: StudioSelectionRange;
  instruction: string;
  artifactTitle: string;
  contextLines?: number;
}): string {
  const { fullContent, selection, instruction, artifactTitle, contextLines = 22 } = params;

  const beforeFull = fullContent.slice(0, selection.from);
  const afterFull = fullContent.slice(selection.to);

  const beforeLines = beforeFull.split('\n');
  const beforeSnippet = beforeLines.slice(Math.max(0, beforeLines.length - contextLines)).join('\n');

  const afterLines = afterFull.split('\n');
  const afterSnippet = afterLines.slice(0, contextLines).join('\n');

  return [
    `Artifact: "${artifactTitle}" (Lines ${selection.startLine}–${selection.endLine})`,
    `Instruction: ${instruction.trim()}`,
    '',
    '<context_before>',
    beforeSnippet,
    '</context_before>',
    '',
    '<selected_region>',
    selection.selectedText,
    '</selected_region>',
    '',
    '<context_after>',
    afterSnippet,
    '</context_after>',
    '',
    'Return ONLY the replacement for <selected_region>:',
  ].join('\n');
}

/**
 * Strips `<think>` blocks and accidental outer code fences from a model's inline
 * edit response while preserving intentional formatting and leading indentation.
 */
export function extractInlineEditReplacement(
  rawOutput: string,
  originalSelection: string
): string {
  let cleaned = rawOutput.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  if (!cleaned) return originalSelection;

  // Unwrap <replacement>...</replacement> or <selected_region>...</selected_region> if echoed
  const tagMatch = cleaned.match(/^<(?:replacement|selected_region)>([\s\S]*?)<\/(?:replacement|selected_region)>$/i);
  if (tagMatch) {
    cleaned = tagMatch[1];
  }

  // Strip a single outer fenced block if the original selection wasn't itself fenced
  const origStartsWithFence = /^\s*```/.test(originalSelection);
  if (!origStartsWithFence) {
    const fenceMatch = cleaned.match(/^```[a-zA-Z0-9_+-]*[ \t]*\r?\n([\s\S]*?)\r?\n```$/);
    if (fenceMatch) {
      cleaned = fenceMatch[1];
    }
  }

  // Preserve leading indentation of the first line if the selection started indented and the model stripped it
  const origIndent = originalSelection.match(/^([ \t]+)/)?.[1] ?? '';
  if (origIndent && !cleaned.startsWith(origIndent) && !cleaned.startsWith('\n')) {
    const firstLineHasNoIndent = /^[^\s]/.test(cleaned);
    if (firstLineHasNoIndent && !originalSelection.includes('\n')) {
      cleaned = `${origIndent}${cleaned}`;
    }
  }

  // Preserve trailing newline if the original selection ended with one
  if (originalSelection.endsWith('\n') && !cleaned.endsWith('\n')) {
    cleaned = `${cleaned}\n`;
  } else if (!originalSelection.endsWith('\n') && cleaned.endsWith('\n')) {
    cleaned = cleaned.replace(/\n+$/, '');
  }

  return cleaned;
}

export function applyInlineEditReplacement(
  fullContent: string,
  selection: Pick<StudioSelectionRange, 'from' | 'to'>,
  replacement: string
): string {
  const safeFrom = Math.max(0, Math.min(fullContent.length, selection.from));
  const safeTo = Math.max(safeFrom, Math.min(fullContent.length, selection.to));
  return `${fullContent.slice(0, safeFrom)}${replacement}${fullContent.slice(safeTo)}`;
}

export function getInlineEditQuickActions(
  artifactType: string,
  language: string
): Array<{ label: string; instruction: string }> {
  const isProse =
    artifactType === 'markdown' ||
    artifactType === 'document' ||
    artifactType === 'latex' ||
    language.toLowerCase() === 'markdown' ||
    language.toLowerCase() === 'latex';

  if (isProse) {
    return [
      { label: 'Make concise', instruction: 'Tighten this passage to be clearer and more concise without losing key details.' },
      { label: 'Polish tone', instruction: 'Polish the phrasing and flow for clarity and executive readability.' },
      { label: 'Expand details', instruction: 'Expand this section with concrete, helpful supporting details.' },
    ];
  }

  return [
    { label: 'Refactor cleanly', instruction: 'Refactor this code for clarity, readability, and maintainability without changing behavior.' },
    { label: 'Add comments', instruction: 'Add concise, helpful comments explaining the non-obvious logic here.' },
    { label: 'Handle edge cases', instruction: 'Add defensive checks and clean error/edge-case handling for this selection.' },
  ];
}

/**
 * Deterministic, meaningful inline rewrite used in Demo Mode so users can test
 * the complete highlight -> preview diff -> accept/discard flow offline.
 */
export function buildDemoInlineEditReplacement(params: {
  selectedText: string;
  instruction: string;
  artifactType: string;
  language: string;
}): string {
  const { selectedText, instruction, artifactType, language } = params;
  const lower = instruction.toLowerCase();
  const isProse =
    artifactType === 'markdown' ||
    artifactType === 'document' ||
    artifactType === 'latex' ||
    language.toLowerCase() === 'markdown' ||
    language.toLowerCase() === 'latex';

  const baseIndent = selectedText.match(/^([ \t]*)/)?.[1] ?? '';

  if (isProse) {
    if (/\b(concise|shorter|tighten|brief|trim)\b/.test(lower)) {
      const sentences = selectedText
        .trim()
        .split(/(?<=[.!?])\s+/)
        .filter(Boolean);
      if (sentences.length > 1) {
        return `${baseIndent}${sentences.slice(0, Math.max(1, Math.ceil(sentences.length / 2))).join(' ')}`;
      }
      return `${baseIndent}${selectedText.trim().replace(/\b(very|really|basically|actually|simply|just)\s+/gi, '')}`;
    }
    if (/\b(expand|detail|elaborate)\b/.test(lower)) {
      return `${selectedText.trimEnd()} Additionally, this ensures predictable behavior and clearer context for readers.`;
    }
    if (/\b(bullet|list)\b/.test(lower)) {
      const parts = selectedText
        .trim()
        .split(/(?<=[.!?])\s+/)
        .filter(Boolean);
      return parts.map((p) => `${baseIndent}- ${p}`).join('\n');
    }
    return `${selectedText.trimEnd()} (refined per: "${instruction.trim()}")`;
  }

  const commentPrefix =
    language.toLowerCase() === 'python' || language.toLowerCase() === 'bash'
      ? '#'
      : language.toLowerCase() === 'sql'
      ? '--'
      : '//';

  if (/\b(comments?|document\w*|docs?|explain\w*)\b/.test(lower)) {
    return `${baseIndent}${commentPrefix} Clarified section logic for maintainability\n${selectedText}`;
  }

  if (/\b(edge|guard|error|check|safe|valid)\b/.test(lower)) {
    return `${baseIndent}${commentPrefix} Guarded edge cases for selection\n${selectedText}`;
  }

  if (/\b(remove|delete)\b/.test(lower)) {
    return '';
  }

  // Default code refinement: add crisp inline annotation + clean trailing whitespace
  const cleanedLines = selectedText
    .split('\n')
    .map((line) => line.replace(/[ \t]+$/, ''))
    .join('\n');
  return `${baseIndent}${commentPrefix} Updated (${instruction.trim().slice(0, 60)})\n${cleanedLines}`;
}
