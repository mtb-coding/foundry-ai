import type {
  ArtifactType,
  MessageSegment,
  ParsedArtifact,
  ParsedAssistantPayload,
  ParsedFileOp,
  SystemPreset,
  WorkspaceFile,
} from '../types/harness';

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

export function extractThinking(raw: string): {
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

  // Must look like a valid filename or relative path with an extension, no spaces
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
 * - <artifact id="..." type="..." title="..." language="...">...</artifact> (or <antArtifact ...>)
 * - <foundry_file path="...">...</foundry_file> (or <file path="...">...</file>)
 * - Annotated fenced blocks ```tsx:src/App.tsx or ```ts file="src/foo.ts"
 * - Standard fenced blocks preceded by a filename line (e.g. `src/app.py`:) or first-line path comment
 */
export function parseAssistantResponse(raw: string): ParsedAssistantPayload {
  const { thinking, isThinking, body } = extractThinking(raw);
  const segments: MessageSegment[] = [];
  const artifacts: ParsedArtifact[] = [];
  const files: ParsedFileOp[] = [];

  // Combined matcher for structured tags and fenced code blocks
  const tokenRegex =
    /<(artifact|antArtifact)\b([^>]*)>([\s\S]*?)(<\/\1>|$)|<(foundry_file|file)\b([^>]*)>([\s\S]*?)(<\/\5>|$)|```([a-zA-Z0-9_+-]*)(?::([^\s\n]+)|[ \t]+(?:file|path)=["']([^"'\n]+)["'])?[^\n]*\n([\s\S]*?)(```|$)/g;

  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let autoArtifactCount = 0;

  while ((match = tokenRegex.exec(body)) !== null) {
    let precedingText = match.index > lastIndex ? body.slice(lastIndex, match.index) : '';

    if (match[1]) {
      if (precedingText.trim()) {
        segments.push({ kind: 'text', text: precedingText.trim() });
      }
      // <artifact> or <antArtifact>
      const attrs = parseAttributes(match[2] || '');
      const content = (match[3] || '').replace(/^\n/, '').replace(/\n$/, '');
      const isStreaming = match[4] === '';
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
      // <foundry_file> or <file>
      const attrs = parseAttributes(match[6] || '');
      const filePath = (attrs.path || attrs.name || 'untitled.txt').replace(/^\/+/, '');
      const content = (match[7] || '').replace(/^\n/, '').replace(/\n$/, '');
      const isStreaming = match[8] === '';
      const language = attrs.language || inferLanguageFromPath(filePath);
      const fileOp: ParsedFileOp = {
        path: filePath,
        language,
        content,
        isStreaming,
      };
      files.push(fileOp);
      segments.push({ kind: 'file', file: fileOp });
    } else if (match[9] !== undefined) {
      const lang = (match[9] || '').toLowerCase();
      let filePath = (match[10] || match[11] || '').replace(/^\/+/, '');
      let content = (match[12] || '').replace(/\n$/, '');
      const isStreaming = match[13] === '';

      // Check preceding non-empty line for a filename hint if not explicitly annotated in fence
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

      // Check first line of code block for a filepath comment (e.g. // src/App.tsx)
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
        // Plain code block without file path — keep as markdown text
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
  };
}

export function estimateTokens(text: string): number {
  if (!text) return 0;
  return Math.max(1, Math.ceil(text.length / 3.8));
}

export function buildHarnessSystemPrompt(
  preset: SystemPreset,
  customPrompt: string,
  workspaceFiles: Record<string, WorkspaceFile>
): string {
  if (preset === 'custom' && customPrompt.trim()) {
    return customPrompt.trim();
  }

  const presetIntro: Record<Exclude<SystemPreset, 'custom'>, string> = {
    vibe_coder:
      'You are an elite product engineer and creative technologist helping the user vibe-code software quickly, cleanly, and iteratively.',
    architect:
      'You are a principal systems architect focused on modular TypeScript, clear boundaries, reliability, and maintainable multi-file engineering.',
    ui_designer:
      'You are a staff design engineer obsessed with typography, clean spacing, accessible controls, and high-craft interactive interfaces.',
    reviewer:
      'You are a rigorous senior code reviewer identifying edge cases, bugs, security gaps, and concrete refactoring patches.',
  };

  const fileList = Object.keys(workspaceFiles).sort();
  const workspaceSummary =
    fileList.length > 0
      ? `\n\nCurrent workspace files (${fileList.length}):\n${fileList.map((f) => `- ${f}`).join('\n')}`
      : '\n\nThe workspace currently has no files yet.';

  const intro = preset === 'custom' ? presetIntro.vibe_coder : presetIntro[preset];

  return `${intro}

When creating or updating interactive apps, UI previews, diagrams, or standalone deliverables, wrap them in a Claude-style artifact tag so the studio renders a live preview automatically:

<artifact id="unique-kebab-id" type="react" title="Descriptive Title" language="tsx">
// Complete self-contained React component (default export) using Tailwind CSS classes and lucide-react icons if helpful.
</artifact>

Supported artifact types:
- type="react" (complete self-contained TSX component with \`export default function App()\` and Tailwind classes)
- type="html" (complete standalone HTML/CSS/JS document)
- type="svg" (complete standalone SVG vector graphic)
- type="markdown" (rich structured document)

When creating or modifying project source files in the workspace, wrap each file in:
<foundry_file path="src/path/to/file.tsx">
// complete file content
</foundry_file>

Guidelines:
- Write complete, runnable code with zero placeholders or "// ... rest of code".
- Keep prose concise and focus on clear explanations of what you built or changed.${workspaceSummary}`;
}
