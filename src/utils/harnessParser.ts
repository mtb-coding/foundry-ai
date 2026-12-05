import type {
  ArtifactType,
  MemoryEntry,
  MessageSegment,
  ParsedArtifact,
  ParsedAssistantPayload,
  ParsedFileOp,
  ParsedPatchOp,
  SystemPreset,
  WorkspaceFile,
} from '../types/harness';
import { formatMemoriesForSystemPrompt, MEMORY_PROMPT_MAX_CHARS } from './memoryStore';
import { parseSearchReplaceHunks } from './surgicalPatch';

export function inferLanguageFromPath(filePath: string): string {
  const ext = filePath.split('.').pop()?.toLowerCase() || '';
  const map: Record<string, string> = {
    ts: 'typescript',
    tsx: 'tsx',
    js: 'javascript',
    jsx: 'jsx',
    py: 'python',
    rs: 'rust',
    go: 'go',
    html: 'html',
    htm: 'html',
    css: 'css',
    scss: 'scss',
    json: 'json',
    md: 'markdown',
    mdx: 'markdown',
    svg: 'svg',
    sql: 'sql',
    sh: 'bash',
    bash: 'bash',
    yaml: 'yaml',
    yml: 'yaml',
    toml: 'toml',
    txt: 'plaintext',
    csv: 'csv',
  };
  return map[ext] || 'plaintext';
}

export function normalizeArtifactType(rawType?: string, language?: string): ArtifactType {
  const t = (rawType || '').toLowerCase();
  const lang = (language || '').toLowerCase();
  if (t.includes('react') || t === 'tsx' || t === 'jsx' || lang === 'tsx' || lang === 'jsx') {
    return 'react';
  }
  if (t.includes('html') || lang === 'html') {
    return 'html';
  }
  if (t.includes('svg') || lang === 'svg') {
    return 'svg';
  }
  if (t.includes('mermaid') || lang === 'mermaid') {
    return 'mermaid';
  }
  if (t.includes('markdown') || t === 'md' || lang === 'markdown' || lang === 'md') {
    return 'markdown';
  }
  return 'code';
}

function parseAttributes(attrString: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrRegex = /([a-zA-Z0-9_-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m: RegExpExecArray | null;
  while ((m = attrRegex.exec(attrString)) !== null) {
    attrs[m[1].toLowerCase()] = m[2] ?? m[3] ?? '';
  }
  return attrs;
}

export interface ParseAssistantOptions {
  isFinal?: boolean;
}

export function extractThinking(
  raw: string,
  options?: ParseAssistantOptions
): {
  thinking: string | null;
  isThinking: boolean;
  body: string;
} {
  const openIdx = raw.indexOf('<think>');
  if (openIdx === -1) {
    return { thinking: null, isThinking: false, body: raw };
  }

  const closeIdx = raw.indexOf('</think>', openIdx + 7);
  if (closeIdx === -1) {
    const thinking = raw.slice(openIdx + 7).trimStart();
    const before = raw.slice(0, openIdx).trim();
    if (options?.isFinal) {
      return {
        thinking,
        isThinking: false,
        body: [before, thinking].filter(Boolean).join('\n'),
      };
    }
    return {
      thinking,
      isThinking: true,
      body: before,
    };
  }

  const thinking = raw.slice(openIdx + 7, closeIdx).trim();
  const body = (raw.slice(0, openIdx) + raw.slice(closeIdx + 8)).trimStart();
  return {
    thinking,
    isThinking: false,
    body,
  };
}

function extractPathFromHint(hint: string): string | null {
  const cleaned = hint
    .trim()
    .replace(/^#{1,6}\s+/, '')
    .replace(/^(?:file|filename|path)\s*:\s*/i, '')
    .replace(/^[*_`"'<]+|[*_`"'<>:]+$/g, '')
    .trim();

  if (
    /^[a-zA-Z0-9_.-]+(?:\/[a-zA-Z0-9_.-]+)*\.[a-zA-Z0-9]{1,8}$/.test(cleaned) &&
    !cleaned.startsWith('http')
  ) {
    return cleaned.replace(/^\/+/, '');
  }
  return null;
}

function extractPathFromFirstCodeLine(
  firstLine: string
): { path: string; stripFirstLine: boolean } | null {
  const trimmed = firstLine.trim();
  const commentMatch = trimmed.match(
    /^(?:\/\/|#|\/\*|<!--)\s*(?:file(?:path)?:\s*)?([a-zA-Z0-9_.-]+(?:\/[a-zA-Z0-9_.-]+)*\.[a-zA-Z0-9]{1,8})\s*(?:\*\/|-->)?$/i
  );
  if (commentMatch) {
    return { path: commentMatch[1].replace(/^\/+/, ''), stripFirstLine: true };
  }
  return null;
}

/**
 * Parses streaming or completed assistant output containing:
 * - <think>...</think> reasoning traces
 * - <artifact ...>...</artifact> (or <antArtifact ...>)
 * - <foundry_file path="...">...</foundry_file> (or <file path="...">...</file>)
 * - <foundry_patch path="...">...</foundry_patch> (search/replace surgical diffs)
 * - Annotated or filename-hinted fenced code blocks
 */
export function parseAssistantResponse(
  raw: string,
  options?: ParseAssistantOptions
): ParsedAssistantPayload {
  const { thinking, isThinking, body } = extractThinking(raw, options);
  const segments: MessageSegment[] = [];
  const artifacts: ParsedArtifact[] = [];
  const files: ParsedFileOp[] = [];
  const patches: ParsedPatchOp[] = [];

  const tokenRegex =
    /<(artifact|antArtifact)\b([^>]*)>([\s\S]*?)(<\/\1>|$)|<(foundry_file|file)\b([^>]*)>([\s\S]*?)(<\/\5>|$)|<(foundry_patch|patch)\b([^>]*)>([\s\S]*?)(<\/\9>|$)|```([a-zA-Z0-9_+-]*)(?::([^\s\n]+)|[ \t]+(?:file|path)=["']([^"'\n]+)["'])?[^\n]*\n([\s\S]*?)(```|$)/g;

  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let autoArtifactCount = 0;
  const streamFlag = (open: boolean) => (options?.isFinal ? false : open);

  while ((match = tokenRegex.exec(body)) !== null) {
    let precedingText = match.index > lastIndex ? body.slice(lastIndex, match.index) : '';

    if (match[1]) {
      if (precedingText.trim()) {
        segments.push({ kind: 'text', text: precedingText.trim() });
      }
      const attrs = parseAttributes(match[2] || '');
      const content = (match[3] || '').replace(/^\n/, '').replace(/\n$/, '');
      const isStreaming = streamFlag(match[4] === '');
      autoArtifactCount += 1;
      const language = attrs.language || (attrs.type === 'react' ? 'tsx' : attrs.type || 'tsx');
      const type = normalizeArtifactType(attrs.type, language);
      const artifact: ParsedArtifact = {
        id: attrs.id || attrs.identifier || `artifact-${autoArtifactCount}`,
        title: attrs.title || `Artifact ${autoArtifactCount}`,
        type,
        language: type === 'react' && !attrs.language ? 'tsx' : language,
        content,
        isStreaming,
      };
      artifacts.push(artifact);
      segments.push({ kind: 'artifact', artifact });
    } else if (match[5]) {
      if (precedingText.trim()) {
        segments.push({ kind: 'text', text: precedingText.trim() });
      }
      const attrs = parseAttributes(match[6] || '');
      const filePath = (attrs.path || attrs.name || 'untitled.txt').replace(/^\/+/, '');
      const content = (match[7] || '').replace(/^\n/, '').replace(/\n$/, '');
      const isStreaming = streamFlag(match[8] === '');
      const language = attrs.language || inferLanguageFromPath(filePath);
      const fileOp: ParsedFileOp = {
        path: filePath,
        language,
        content,
        isStreaming,
      };
      files.push(fileOp);
      segments.push({ kind: 'file', file: fileOp });
    } else if (match[9]) {
      if (precedingText.trim()) {
        segments.push({ kind: 'text', text: precedingText.trim() });
      }
      const attrs = parseAttributes(match[10] || '');
      const filePath = (attrs.path || attrs.file || 'untitled.txt').replace(/^\/+/, '');
      const rawContent = (match[11] || '').replace(/^\n/, '').replace(/\n$/, '');
      const isStreaming = streamFlag(match[12] === '');
      const hunks = parseSearchReplaceHunks(rawContent);
      const patchOp: ParsedPatchOp = {
        path: filePath,
        hunks,
        rawContent,
        isStreaming,
      };
      patches.push(patchOp);
      segments.push({ kind: 'patch', patch: patchOp });
    } else if (match[13] !== undefined) {
      const lang = (match[13] || '').toLowerCase();
      let filePath = (match[14] || match[15] || '').replace(/^\/+/, '');
      let content = (match[16] || '').replace(/\n$/, '');
      const isStreaming = streamFlag(match[17] === '');

      if (!filePath && precedingText.trim()) {
        const lines = precedingText.trimEnd().split('\n');
        const lastLine = lines[lines.length - 1];
        const hinted = extractPathFromHint(lastLine);
        if (hinted) {
          filePath = hinted;
          lines.pop();
          precedingText = lines.join('\n');
        }
      }

      if (!filePath && content) {
        const newlineIdx = content.indexOf('\n');
        const firstLine = newlineIdx === -1 ? content : content.slice(0, newlineIdx);
        const commentHint = extractPathFromFirstCodeLine(firstLine);
        if (commentHint) {
          filePath = commentHint.path;
          if (commentHint.stripFirstLine && newlineIdx !== -1) {
            content = content.slice(newlineIdx + 1);
          }
        }
      }

      if (filePath) {
        if (precedingText.trim()) {
          segments.push({ kind: 'text', text: precedingText.trim() });
        }
        const fileOp: ParsedFileOp = {
          path: filePath,
          language: lang || inferLanguageFromPath(filePath),
          content,
          isStreaming,
        };
        files.push(fileOp);
        segments.push({ kind: 'file', file: fileOp });
      } else {
        const fullBlockText = (precedingText + match[0]).trim();
        if (fullBlockText) {
          segments.push({ kind: 'text', text: fullBlockText });
        }
      }
    }

    lastIndex = match.index + match[0].length;
    if (match[0].length === 0) {
      tokenRegex.lastIndex += 1;
    }
  }

  if (lastIndex < body.length) {
    const trailing = body.slice(lastIndex);
    if (trailing.trim()) {
      segments.push({ kind: 'text', text: trailing.trim() });
    }
  }

  return {
    thinking,
    isThinking,
    segments,
    artifacts,
    files,
    patches,
  };
}

export function estimateTokens(text: string): number {
  if (!text) return 0;
  return Math.max(1, Math.ceil(text.length / 3.8));
}

export interface HarnessPromptOptions {
  activeEmbeddingModel?: string;
  memories?: MemoryEntry[];
  sessionId?: string;
  compactedSummary?: string;
  memoryEnabled?: boolean;
  rankedMemories?: MemoryEntry[];
  relevantMemoryIds?: string[];
}

export const STANDARD_ENGINEER_INTRO = `You are a senior software engineer working inside Foundry, a local development workspace.
Be direct, concise, and technical. Never ask the user to choose between brainstormed themes or concepts, never invent startup/marketing branding unless requested, and never summarize features instead of writing code.
When the user asks you to build, modify, or fix software, start implementing immediately using workspace tools or <artifact> / <foundry_file> / <foundry_patch> blocks. If minor details are unspecified, choose sensible engineering defaults and produce complete, runnable code.`;

export function buildHarnessSystemPrompt(
  preset: SystemPreset,
  customPrompt: string,
  workspaceFiles: Record<string, WorkspaceFile>,
  agentMode = false,
  options: HarnessPromptOptions = {}
): string {
  if (preset === 'custom' && customPrompt.trim()) {
    return customPrompt.trim();
  }

  const {
    activeEmbeddingModel,
    memories = [],
    sessionId = '',
    compactedSummary,
    memoryEnabled = true,
  } = options;

  const fileList = Object.keys(workspaceFiles).sort();
  const workspaceSummary =
    fileList.length > 0
      ? `\n\nCurrent workspace files (${fileList.length}):\n${fileList.map((f) => `- ${f}`).join('\n')}`
      : '\n\nThe workspace currently has no files yet.';

  const toolNames = [
    'list_files',
    'read_file',
    'search_code',
    ...(activeEmbeddingModel ? [`semantic_search (embedding model: ${activeEmbeddingModel})`] : []),
    'write_file',
    'patch_file',
    'run_command',
    'delete_file',
    ...(memoryEnabled ? ['memory_read', 'memory_write', 'memory_delete'] : []),
  ];

  const searchGuidance = activeEmbeddingModel
    ? `\n\nSemantic search is enabled (embedding model: ${activeEmbeddingModel}). Relevant workspace snippets are retrieved automatically for each message and provided in <workspace_rag_context>. Treat those snippets as your search results and use them in your answer.${
        agentMode
          ? ' You can also call the semantic_search tool if you need a different query.'
          : ''
      }`
    : '';

  const agentGuidance = agentMode
    ? `\n\nAgent Tools Enabled:
You have access to workspace tools: ${toolNames.join(', ')}.
- Inspect files with read_file, search_code${activeEmbeddingModel ? ', or semantic_search (vector retrieval via the active embedding model)' : ''} before editing existing code.
- Prefer patch_file (or <foundry_patch>) for targeted edits instead of rewriting entire files.\n- Use delete_file to remove a file inside the workspace. Only files inside the workspace can be deleted.${
        memoryEnabled
          ? '\n- Use memory_write to store durable user preferences, architecture decisions, or project conventions across sessions, and memory_read to recall them.'
          : ''
      }`
    : '';

  const memoryBlock =
    memoryEnabled && memories.length > 0
      ? `\n\n${formatMemoriesForSystemPrompt(memories, sessionId, MEMORY_PROMPT_MAX_CHARS, {
          agentMode,
          ranked: options.rankedMemories,
          relevantIds: options.relevantMemoryIds,
        })}`
      : '';

  const compactionBlock =
    compactedSummary && compactedSummary.trim()
      ? `\n\n<compacted_history_summary>\nSummary of earlier turns in this session:\n${compactedSummary.trim()}\n</compacted_history_summary>`
      : '';

  return `${STANDARD_ENGINEER_INTRO}

When creating or updating interactive apps, UI previews, diagrams, or standalone deliverables, wrap them in an artifact tag so the studio renders a live preview automatically:

<artifact id="unique-kebab-id" type="react" title="Descriptive Title" language="tsx">
// Complete React component (default export). Relative imports to workspace files like './components/Card' are resolved automatically!
</artifact>

Supported artifact types:
- type="react" (TSX component with \`export default function App()\`, Tailwind classes, lucide-react, and relative workspace imports)
- type="html" (standalone HTML/CSS/JS document)
- type="svg" (standalone SVG graphic)
- type="mermaid" (Mermaid diagram syntax rendered to SVG)
- type="markdown" (structured document)

When creating a NEW file in the workspace, use:
<foundry_file path="src/path/to/file.tsx">
// complete file content
</foundry_file>

When making a SURGICAL EDIT to an existing file, prefer search/replace patching instead of rewriting the entire file:
<foundry_patch path="src/path/to/file.tsx">
<<<<<<< SEARCH
exact lines to find
=======
replacement lines
>>>>>>> REPLACE
</foundry_patch>

Guidelines:
- Write complete, runnable code with zero placeholders or "// ... rest of code".
- Keep prose concise and focus strictly on technical changes or answers.${searchGuidance}${agentGuidance}${memoryBlock}${compactionBlock}${workspaceSummary}`;
}
