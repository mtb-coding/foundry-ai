import type {
  ArtifactType,
  ArtifactVersion,
  MemoryEntry,
  MessageSegment,
  ParsedArtifact,
  ParsedAssistantPayload,
  ParsedFileOp,
  ParsedMemoryOp,
  ParsedPatchOp,
  ParsedPlan,
  SkillEntry,
  SystemPreset,
  WorkspaceFile,
} from '../types/harness';
import { formatArtifactsForSystemPrompt } from './artifactVersions';
import {
  formatMemoriesForSystemPrompt,
  formatOverflowRelevantMemoriesForTurn,
  MEMORY_PROMPT_MAX_CHARS,
} from './memoryStore';
import { formatInvokedSkillsForTurn, formatSkillsForSystemPrompt } from './skillStore';
import { parseSearchReplaceHunks } from './surgicalPatch';

export function isPythonLanguage(lang?: string): boolean {
  const l = (lang || '').trim().toLowerCase();
  return l === 'python' || l === 'python3' || l === 'py' || l === 'py3' || l === 'pyw' || l === 'pyi';
}

export function normalizeLanguage(rawLang?: string): string {
  const l = (rawLang || '').trim().toLowerCase();
  if (!l) return '';
  if (isPythonLanguage(l)) return 'python';
  if (l === 'js') return 'javascript';
  if (l === 'ts') return 'typescript';
  if (l === 'sh' || l === 'shell' || l === 'zsh') return 'bash';
  if (l === 'yml') return 'yaml';
  if (l === 'md' || l === 'mdx') return 'markdown';
  if (l === 'tex') return 'latex';
  if (l === 'htm') return 'html';
  return l;
}

export function looksLikePythonCode(content: string): boolean {
  const trimmed = content.trim();
  if (!trimmed) return false;
  if (
    /\bexport\s+default\b/.test(trimmed) ||
    /^\s*<!doctype\s+html/i.test(trimmed) ||
    /^\s*\\documentclass\b/.test(trimmed) ||
    /\b(?:const|let|var|function|interface)\s+[A-Za-z_$]/.test(trimmed)
  ) {
    return false;
  }
  if (/^#!.*\bpython3?\b/m.test(trimmed)) return true;
  let score = 0;
  if (/^\s*(?:async\s+)?def\s+[A-Za-z_]\w*\s*\(/m.test(trimmed)) score += 2;
  if (/^\s*class\s+[A-Za-z_]\w*(?:\([^)]*\))?\s*:/m.test(trimmed)) score += 2;
  if (/^\s*from\s+[A-Za-z_][\w.]*\s+import\s+/m.test(trimmed)) score += 2;
  if (/^\s*import\s+[A-Za-z_][\w.]*(?:\s+as\s+[A-Za-z_]\w*)?\s*(?:#.*)?$/m.test(trimmed)) score += 1;
  if (/if\s+__name__\s*==\s*['"]__main__['"]\s*:/.test(trimmed)) score += 2;
  if (/^\s*elif\s+.*:/m.test(trimmed)) score += 2;
  return score >= 2;
}

export function inferLanguageFromPath(filePath: string): string {
  const ext = filePath.split('.').pop()?.toLowerCase() || '';
  const map: Record<string, string> = {
    ts: 'typescript',
    tsx: 'tsx',
    js: 'javascript',
    jsx: 'jsx',
    py: 'python',
    pyw: 'python',
    pyi: 'python',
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
    tex: 'latex',
    latex: 'latex',
  };
  return map[ext] || 'plaintext';
}

export function normalizeArtifactType(rawType?: string, language?: string): ArtifactType {
  const t = (rawType || '').trim().toLowerCase();
  const lang = (language || '').trim().toLowerCase();
  if (isPythonLanguage(t) || isPythonLanguage(lang)) {
    return 'code';
  }
  if (t.includes('react') || t === 'tsx' || t === 'jsx' || lang === 'tsx' || lang === 'jsx') {
    return 'react';
  }
  if (t === 'latex' || t === 'tex' || lang === 'latex' || lang === 'tex') {
    return 'latex';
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
  if (
    t === 'document' ||
    t === 'doc' ||
    t === 'pdf' ||
    t === 'docx' ||
    t === 'report' ||
    t === 'paper'
  ) {
    return 'document';
  }
  if (t.includes('markdown') || t === 'md' || lang === 'markdown' || lang === 'md') {
    return 'markdown';
  }
  return 'code';
}

export function getExtensionForArtifact(
  artifact: Pick<ParsedArtifact, 'type' | 'language'>,
  opts?: { isLatex?: boolean; isHtmlDoc?: boolean }
): string {
  switch (artifact.type) {
    case 'react':
      return 'tsx';
    case 'html':
      return 'html';
    case 'svg':
      return 'svg';
    case 'markdown':
      return 'md';
    case 'latex':
      return 'tex';
    case 'mermaid':
      return 'mmd';
    case 'document':
      return opts?.isLatex ? 'tex' : opts?.isHtmlDoc ? 'html' : 'md';
    default: {
      const lang = normalizeLanguage(artifact.language);
      const codeExtMap: Record<string, string> = {
        python: 'py',
        typescript: 'ts',
        tsx: 'tsx',
        javascript: 'js',
        jsx: 'jsx',
        rust: 'rs',
        go: 'go',
        bash: 'sh',
        yaml: 'yml',
        markdown: 'md',
        latex: 'tex',
        ruby: 'rb',
        csharp: 'cs',
        'c++': 'cpp',
        cpp: 'cpp',
        c: 'c',
        java: 'java',
        kotlin: 'kt',
        swift: 'swift',
        sql: 'sql',
        json: 'json',
        csv: 'csv',
        css: 'css',
        scss: 'scss',
        html: 'html',
        toml: 'toml',
        plaintext: 'txt',
        text: 'txt',
      };
      return codeExtMap[lang] || (lang && /^[a-z0-9]{1,8}$/.test(lang) ? lang : 'txt');
    }
  }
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
 * - <foundry_memory title="..." scope="global|session">...</foundry_memory>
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
  const memories: ParsedMemoryOp[] = [];
  const plans: ParsedPlan[] = [];

  const tokenRegex =
    /<(artifact|antArtifact)\b([^>]*)>([\s\S]*?)(<\/\1>|$)|<(foundry_file|file)\b([^>]*)>([\s\S]*?)(<\/\5>|$)|<(foundry_patch|foundry_artifact_patch|artifact_patch|patch)\b([^>]*)>([\s\S]*?)(<\/\9>|$)|<(foundry_memory)\b([^>]*)>([\s\S]*?)(<\/\13>|$)|<(foundry_plan)\b([^>]*)>([\s\S]*?)(<\/\17>|$)|```([a-zA-Z0-9_+-]*)(?::([^\s\n]+)|[ \t]+(?:file|path)=["']([^"'\n]+)["'])?[^\n]*\n([\s\S]*?)(```|$)/g;

  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let autoArtifactCount = 0;
  let autoPlanCount = 0;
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
      const rawTypeAttr = (attrs.type || '').trim();
      const rawLangAttr = (attrs.language || '').trim();
      const inferredPython =
        !rawLangAttr &&
        (!rawTypeAttr || rawTypeAttr.toLowerCase() === 'code') &&
        looksLikePythonCode(content);
      const language =
        normalizeLanguage(
          rawLangAttr ||
            (inferredPython
              ? 'python'
              : rawTypeAttr.toLowerCase() === 'react'
              ? 'tsx'
              : rawTypeAttr || 'tsx')
        ) || 'tsx';
      const type = normalizeArtifactType(
        rawTypeAttr || (inferredPython ? 'code' : ''),
        language
      );
      const artifact: ParsedArtifact = {
        id: attrs.id || attrs.identifier || `artifact-${autoArtifactCount}`,
        title: attrs.title || `Artifact ${autoArtifactCount}`,
        type,
        language:
          type === 'react' && !rawLangAttr
            ? 'tsx'
            : type === 'latex' && !rawLangAttr
            ? 'latex'
            : language,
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
      const language = normalizeLanguage(attrs.language) || inferLanguageFromPath(filePath);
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
      const tagName = match[9].toLowerCase();
      const attrs = parseAttributes(match[10] || '');
      const rawArtifactAttr = (
        attrs.artifact ||
        attrs.artifact_id ||
        attrs['artifact-id'] ||
        attrs.id ||
        ''
      ).trim();
      const isArtifactPatch =
        tagName === 'foundry_artifact_patch' ||
        tagName === 'artifact_patch' ||
        attrs.target?.toLowerCase() === 'artifact' ||
        Boolean(rawArtifactAttr);
      const targetPath = isArtifactPatch
        ? (rawArtifactAttr || attrs.path || attrs.file || 'artifact-1').trim()
        : (attrs.path || attrs.file || 'untitled.txt').replace(/^\/+/, '');
      const rawContent = (match[11] || '').replace(/^\n/, '').replace(/\n$/, '');
      const isStreaming = streamFlag(match[12] === '');
      const hunks = parseSearchReplaceHunks(rawContent);
      const patchOp: ParsedPatchOp = {
        path: targetPath,
        targetType: isArtifactPatch ? 'artifact' : 'file',
        ...(isArtifactPatch ? { artifactId: targetPath } : {}),
        hunks,
        rawContent,
        isStreaming,
      };
      patches.push(patchOp);
      segments.push({ kind: 'patch', patch: patchOp });
    } else if (match[13]) {
      if (precedingText.trim()) {
        segments.push({ kind: 'text', text: precedingText.trim() });
      }
      const attrs = parseAttributes(match[14] || '');
      const content = (match[15] || '').trim();
      const isStreaming = streamFlag(match[16] === '');
      const scope: 'global' | 'session' =
        attrs.scope?.toLowerCase() === 'session' ? 'session' : 'global';
      const title = (attrs.title || attrs.name || 'Saved Memory').trim() || 'Saved Memory';
      const memoryOp: ParsedMemoryOp = {
        title,
        content,
        scope,
        isStreaming,
      };
      memories.push(memoryOp);
      segments.push({ kind: 'memory', memory: memoryOp });
    } else if (match[17]) {
      if (precedingText.trim()) {
        segments.push({ kind: 'text', text: precedingText.trim() });
      }
      const attrs = parseAttributes(match[18] || '');
      const content = (match[19] || '').replace(/^\n/, '').replace(/\n$/, '');
      const isStreaming = streamFlag(match[20] === '');
      autoPlanCount += 1;
      const plan: ParsedPlan = {
        id: (attrs.id || `plan-${autoPlanCount}`).trim() || `plan-${autoPlanCount}`,
        title: (attrs.title || attrs.name || 'Implementation Plan').trim() || 'Implementation Plan',
        content,
        isStreaming,
      };
      plans.push(plan);
      segments.push({ kind: 'plan', plan });
    } else if (match[21] !== undefined) {
      const lang = (match[21] || '').toLowerCase();
      let filePath = (match[22] || match[23] || '').replace(/^\/+/, '');
      let content = (match[24] || '').replace(/\n$/, '');
      const isStreaming = streamFlag(match[25] === '');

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
          language: normalizeLanguage(lang) || inferLanguageFromPath(filePath),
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
    memories,
    plans,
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
  webToolsEnabled?: boolean;
  compactionToolEnabled?: boolean;
  routinesToolEnabled?: boolean;
  workspaceReadOnly?: boolean;
  workspaceAccessDisabled?: boolean;
  findFilesToolEnabled?: boolean;
  runCommandEnabled?: boolean;
  workspaceScopeNote?: string;
  rankedMemories?: MemoryEntry[];
  relevantMemoryIds?: string[];
  artifactVersions?: Record<string, ArtifactVersion[]>;
  profileName?: string;
  profileInstructions?: string;
  skills?: SkillEntry[];
  invokedSkillIds?: string[];
  skillsWriteEnabled?: boolean;
  visionSupported?: boolean;
  /** True when the current turn runs in read-only Plan Mode (explore -> editable plan -> user approval). */
  planMode?: boolean;
  /** True when parallel isolated sub-agent delegation (`spawn_subagents`) is available. */
  subAgentsEnabled?: boolean;
  /** Optional one-turn instruction (e.g. regenerate modifier) attached to the latest user turn. */
  turnDirective?: string;
  now?: Date;
}

export function formatSystemPromptDateTime(now = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  const year = now.getFullYear();
  const month = pad(now.getMonth() + 1);
  const day = pad(now.getDate());
  const hours = pad(now.getHours());
  const minutes = pad(now.getMinutes());
  const seconds = pad(now.getSeconds());
  const offsetMinutes = -now.getTimezoneOffset();
  const sign = offsetMinutes >= 0 ? '+' : '-';
  const absOffset = Math.abs(offsetMinutes);
  const offsetStr = `${sign}${pad(Math.floor(absOffset / 60))}:${pad(absOffset % 60)}`;
  let tzName = '';
  try {
    tzName = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
  } catch {
    tzName = '';
  }
  const weekday = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][
    now.getDay()
  ];
  return `${weekday}, ${year}-${month}-${day} ${hours}:${minutes}:${seconds} (UTC${offsetStr}${
    tzName ? `, ${tzName}` : ''
  })`;
}

export const STANDARD_ASSISTANT_INTRO = `You are a capable, general-purpose AI assistant working inside Foundry, a local workspace studio for research, writing, analysis, design, and software development.
Be direct, clear, and concise. Never ask the user to choose between brainstormed themes or concepts, never invent marketing branding unless requested, and never summarize deliverables instead of producing them.
When the user asks you to write, analyze, research, build, modify, or fix something, act directly using workspace tools or <artifact> / <foundry_file> / <foundry_patch> blocks. If minor details are unspecified, choose sensible defaults and produce complete, ready-to-use output.`;

/** Backwards-compatible alias for STANDARD_ASSISTANT_INTRO. */
export const STANDARD_ENGINEER_INTRO = STANDARD_ASSISTANT_INTRO;

/**
 * Builds the cache-stable system prompt sent as `messages[0]`.
 *
 * Intentionally excludes per-turn / rapidly changing runtime state (current date/time,
 * live workspace file listings, session artifact versions, per-query RAG snippets,
 * per-turn `/slug` invoked skills, and per-query overflow memory rankings) so local
 * Ollama / llama.cpp KV caches can reuse the full system prompt prefix across turns.
 * Dynamic state is accessed via tools in Agent Mode (`get_current_time`, `list_files`,
 * `read_artifact`, `memory_read`, `read_skill`) or attached to the latest user turn via
 * `buildHarnessTurnContext`.
 */
export function buildHarnessSystemPrompt(
  preset: SystemPreset,
  customPrompt: string,
  _workspaceFiles: Record<string, WorkspaceFile>,
  agentMode = false,
  options: HarnessPromptOptions = {}
): string {
  const {
    activeEmbeddingModel,
    memories = [],
    sessionId = '',
    compactedSummary,
    memoryEnabled = true,
    webToolsEnabled = true,
    compactionToolEnabled = true,
    routinesToolEnabled = true,
    workspaceReadOnly = false,
    workspaceAccessDisabled = false,
    findFilesToolEnabled = false,
    runCommandEnabled = true,
    profileName,
    profileInstructions,
    skills = [],
    skillsWriteEnabled = true,
    visionSupported = false,
    subAgentsEnabled = false,
  } = options;

  const profileBlock =
    profileInstructions && profileInstructions.trim()
      ? `\n\n<active_profile${profileName ? ` name="${profileName.replace(/"/g, '')}"` : ''}>\n${profileInstructions.trim()}\n</active_profile>`
      : '';

  const customInstructionsBlock =
    preset === 'custom' && customPrompt.trim()
      ? `\n\n<custom_instructions>\nAdditional user instructions (apply these on top of the built-in workspace guidelines while keeping all workspace tools, artifact/file/patch/memory formats, and context active):\n${customPrompt.trim()}\n</custom_instructions>`
      : '';

  const workspaceAccessBlock = workspaceAccessDisabled
    ? '\n\nWorkspace access is disabled for this run.'
    : '';

  const workspaceReadToolNames = workspaceAccessDisabled
    ? []
    : [
        'list_files',
        ...(findFilesToolEnabled ? ['find_files'] : []),
        'read_file',
        'read_artifact',
        'search_code',
        ...(activeEmbeddingModel ? [`semantic_search (embedding model: ${activeEmbeddingModel})`] : []),
      ];
  const workspaceWriteToolNames =
    workspaceAccessDisabled || workspaceReadOnly
      ? []
      : [
          'write_file',
          'patch_file',
          'patch_artifact',
          'delete_file',
          ...(runCommandEnabled ? ['run_command'] : []),
        ];

  const enabledSkills = skills.filter((s) => s.enabled);

  const toolNames = [
    'get_current_time',
    ...workspaceReadToolNames,
    ...workspaceWriteToolNames,
    ...(subAgentsEnabled ? ['spawn_subagents'] : []),
    ...(webToolsEnabled ? ['web_search', 'fetch_url', 'search_images'] : []),
    ...(visionSupported ? ['read_image'] : []),
    ...(compactionToolEnabled ? ['compact_context'] : []),
    ...(memoryEnabled ? ['memory_read', 'memory_write', 'memory_delete'] : []),
    ...(routinesToolEnabled ? ['routine_list', 'routine_create', 'routine_update', 'routine_delete'] : []),
    ...(enabledSkills.length > 0 ? ['read_skill'] : []),
    ...(skillsWriteEnabled ? ['write_skill', 'delete_skill'] : []),
  ];

  const searchGuidance = activeEmbeddingModel && !workspaceAccessDisabled
    ? `\n\nSemantic search is enabled (embedding model: ${activeEmbeddingModel}). Relevant workspace snippets are retrieved automatically for each message and provided in <workspace_rag_context>. Treat those snippets as your search results and use them in your answer.${
        agentMode
          ? ' You can also call the semantic_search tool if you need a different query.'
          : ''
      }`
    : '';

  const memoryTagGuidance = memoryEnabled
    ? `\n\nWhen the user asks you to remember a preference, rule, or project fact for future turns or sessions, save it using:\n<foundry_memory title="Short Title" scope="global">\nConcise fact or convention to remember.\n</foundry_memory>\nUse scope="global" for cross-session conventions or scope="session" for notes specific to the current session.`
    : '';

  const agentGuidance =
    agentMode && toolNames.length > 0
      ? `\n\nAgent Tools Enabled:
You have access to tools: ${toolNames.join(', ')}.
- Dynamic runtime context (current date/time, workspace file list, and session artifacts) is NOT pre-injected in the system prompt. Never guess or assume today's date/time, which files exist in the workspace, or existing artifact IDs—always call the corresponding tool first whenever a task depends on them.
- Call get_current_time whenever you need the current local date, time, day of week, or timezone (e.g. for date/time questions, "today/latest/recent" queries, scheduling routines, dated documents, or recency-sensitive web searches).${
          !workspaceAccessDisabled
            ? `\n- Call ${findFilesToolEnabled ? 'list_files or find_files (glob/substring)' : 'list_files'} first to discover workspace files before assuming the workspace is empty or guessing paths; inspect contents with search_code (supports query/regex, path_filter, case_sensitive, and max_results), read_file${activeEmbeddingModel ? ', or semantic_search' : ''}; and call read_artifact() (or read_artifact(id="*")) to list or inspect existing session artifacts before referencing or patching them.`
            : ''
        }${
          !workspaceAccessDisabled && !workspaceReadOnly
            ? '\n- Prefer patch_file (or <foundry_patch path="...">) for targeted workspace edits and patch_artifact (or <foundry_patch artifact="...">, after inspecting with read_artifact if needed) for targeted edits to existing artifacts instead of rewriting them completely.\n- Use delete_file to remove a file inside the workspace. Only files inside the workspace can be deleted.\n- Finish writing all required code edits before wrapping up; when Auto-Verify is enabled, Foundry automatically verifies your changes after all code is written and feeds any failures back to you to fix.'
            : !workspaceAccessDisabled && workspaceReadOnly
            ? '\n- Workspace access is READ-ONLY in this run; do not attempt to write, patch, or delete files.'
            : ''
        }${
          subAgentsEnabled
            ? '\n- Use spawn_subagents to delegate 1 to 3 independent subtasks in parallel (e.g. codebase research, web lookup, verification, summarization, or isolated file edits). Each sub-agent runs in its own separate context window and returns a concise summary so your parent context window stays lean.'
            : ''
        }${
          webToolsEnabled
            ? '\n- Use web_search to look up current libraries, error messages, docs, or breaking news (returns titles, URLs, snippets, and publication dates). For news or recent events, pass topic="news" and recency="day" or "week" and check publication dates carefully so you never cite outdated articles. When a snippet lacks detail or code examples, call fetch_url on a returned URL to browse the full page as clean Markdown.\n- Use search_images when the user asks to see, find, or illustrate something with real photos, diagrams, or visual references (or reuse image URLs extracted by fetch_url). Display fetched images directly inline in your chat reply using standard Markdown `![descriptive alt](exact_image_url)` — Foundry proxies and renders them cleanly inline. Never fabricate or guess image URLs.'
            : ''
        }${
          visionSupported
            ? '\n- Use read_image(source) to visually inspect candidate image URLs returned by search_images or fetch_url before recommending or embedding them (so you can verify relevance, clarity, and absence of watermarks or broken links, and re-search if a better image is needed), or to re-examine earlier user-uploaded images by filename or "attachment:N". Images attached to the user\'s latest message are already visible to you automatically—do not call read_image redundantly on them.'
            : ''
        }${
          compactionToolEnabled
            ? '\n- Use compact_context when conversation history grows long or when shifting tasks to summarize earlier turns and free context window space.'
            : ''
        }${
          memoryEnabled
            ? '\n- Use memory_write (or <foundry_memory title="..." scope="global|session">...</foundry_memory>) to store durable user preferences, architecture decisions, or project conventions across sessions, and memory_read to recall them.'
            : ''
        }${
          routinesToolEnabled
            ? '\n- Use routine_list, routine_create, routine_update, and routine_delete whenever the user asks to view, schedule, edit, pause/resume, or delete recurring hourly, daily, or weekly Routines (optionally setting workspace_scope to "none", "session", or "all_readonly").'
            : ''
        }${
          enabledSkills.length > 0 || skillsWriteEnabled
            ? `\n- ${
                enabledSkills.length > 0
                  ? 'Use read_skill(name) to load full instructions from <available_skills> before implementing'
                  : 'Manage reusable skills'
              }${
                skillsWriteEnabled
                  ? ', and use write_skill (create new or pass target/slug to edit an existing skill in place) or delete_skill whenever the user asks you to create, edit, or remove a reusable skill.'
                  : '.'
              }`
            : ''
        }`
      : '';

  // Keep skills static in the system prompt (alwaysActive + catalog only);
  // per-turn `/slug` invocations are attached to the user turn via buildHarnessTurnContext.
  const formattedSkills =
    enabledSkills.length > 0 ? formatSkillsForSystemPrompt(enabledSkills, { agentMode }) : '';
  const skillsBlock = formattedSkills ? `\n\n${formattedSkills}` : '';

  // Keep persistent memory in stable default order in the system prompt;
  // per-query overflow relevance hits are attached to the user turn via buildHarnessTurnContext.
  const memoryBlock =
    memoryEnabled && memories.length > 0
      ? `\n\n${formatMemoriesForSystemPrompt(memories, sessionId, MEMORY_PROMPT_MAX_CHARS, {
          agentMode,
        })}`
      : '';

  const compactionBlock =
    compactedSummary && compactedSummary.trim()
      ? `\n\n<compacted_history_summary>\nSummary of earlier turns in this session:\n${compactedSummary.trim()}\n</compacted_history_summary>`
      : '';

  // Ordered from most globally constant to least static to maximize KV-cache prefix reuse.
  return `${STANDARD_ASSISTANT_INTRO}

When creating or updating interactive apps, UI previews, diagrams, or standalone deliverables, wrap them in an artifact tag so the studio renders a live preview automatically:

<artifact id="unique-kebab-id" type="react" title="Descriptive Title" language="tsx">
// Complete React component (default export). Relative imports to workspace files like './components/Card' are resolved automatically!
</artifact>

Supported artifact types:
- type="react" (TSX component with \`export default function App()\`, Tailwind classes, lucide-react, recharts for charts/data-viz, and relative workspace imports)
- type="html" (standalone HTML/CSS/JS document)
- type="svg" (standalone SVG graphic)
- type="mermaid" (Mermaid diagram syntax rendered to SVG)
- type="latex" language="latex" (PREFERRED for PDFs, academic papers, technical reports, proposals, resumes/CVs, invoices, exams, and any custom-formatted printable document—write complete, compilable LaTeX starting with \`\\documentclass[11pt]{article}\`, standard packages like \`geometry\`, \`amsmath\`, \`amssymb\`, \`booktabs\`, \`hyperref\`, \`\\title{...}\`, \`\\author{...}\`, \`\\date{\\today}\`, \`\\begin{document}\`, \`\\maketitle\`, sections, equations, tables, and lists; Foundry previews it live with KaTeX math and compiles it to PDF via a local TeX engine when available or its built-in PDF/Print/DOCX engine otherwise)
- type="document" (simpler printable Markdown or standalone HTML/CSS document when the user specifically requests Markdown/HTML instead of LaTeX)
- type="markdown" (structured markdown notes, also exportable to Print/PDF/DOCX)
- type="code" language="python" (standalone Python 3 scripts or other non-web code artifacts; prefer <foundry_file path="..."> for workspace scripts and multi-file projects)

When creating a NEW file in the workspace, use:
<foundry_file path="src/path/to/file.tsx">
// complete file content
</foundry_file>

When making a SURGICAL EDIT to an existing workspace file or an existing session artifact, prefer search/replace patching instead of rewriting the entire file or artifact:
<foundry_patch path="src/path/to/file.tsx">
<<<<<<< SEARCH
exact lines to find
=======
replacement lines
>>>>>>> REPLACE
</foundry_patch>

To surgically patch an existing artifact by its id, use:
<foundry_patch artifact="existing-artifact-id">
<<<<<<< SEARCH
exact lines to find inside the artifact
=======
replacement lines
>>>>>>> REPLACE
</foundry_patch>${memoryTagGuidance}

Guidelines:
- Write complete, runnable code with zero placeholders or "// ... rest of code".
- Keep prose concise and focus strictly on technical changes or answers.
- Use specific, targeted web search queries (concrete topics, entities, timeframes, or keywords rather than overly broad phrases) and write detailed, actionable routine prompts (clearly stating scope, sources/criteria, and desired output format) whenever specificity produces better results.
- Chat replies render LaTeX: $...$ inline and $$...$$ on its own line for display.${searchGuidance}${agentGuidance}${workspaceAccessBlock}${profileBlock}${customInstructionsBlock}${skillsBlock}${memoryBlock}${compactionBlock}`;
}

/**
 * Builds ephemeral per-turn dynamic context to attach to the latest user wire message
 * instead of the system prompt, preserving KV-cache hits across turns.
 *
 * - In Agent Mode: omits date/time, workspace file lists, and session artifacts (the
 *   model fetches those on demand via `get_current_time`, `list_files`, `read_artifact`).
 *   Returns an empty string on normal turns unless per-turn context exists (routine
 *   workspace scope note, `/slug` invoked skills, overflow relevant memories, or RAG hits).
 * - In Chat Mode (no tools): includes current date/time, workspace file summary, and
 *   session artifacts in addition to any per-turn skills, memories, or RAG hits.
 */
export function buildHarnessTurnContext(
  workspaceFiles: Record<string, WorkspaceFile>,
  agentMode = false,
  options: HarnessPromptOptions = {},
  ragContextBlock?: string
): string {
  const {
    memories = [],
    sessionId = '',
    memoryEnabled = true,
    workspaceAccessDisabled = false,
    findFilesToolEnabled = false,
    workspaceScopeNote,
    rankedMemories,
    relevantMemoryIds,
    artifactVersions,
    skills = [],
    invokedSkillIds = [],
    turnDirective,
    planMode = false,
    now,
  } = options;

  const blocks: string[] = [];

  if (!agentMode) {
    const turnLines: string[] = [`Current date and time: ${formatSystemPromptDateTime(now)}.`];
    if (workspaceScopeNote && workspaceScopeNote.trim()) {
      turnLines.push(workspaceScopeNote.trim());
    }
    if (!workspaceAccessDisabled) {
      const fileList = Object.keys(workspaceFiles).sort();
      if (fileList.length > 0) {
        const maxListedFiles = 80;
        const listedPaths = fileList.slice(0, maxListedFiles);
        const overflowCount = fileList.length - listedPaths.length;
        const fileSection = `Current workspace files (${fileList.length}):\n${listedPaths
          .map((f) => `- ${f}`)
          .join('\n')}${
          overflowCount > 0
            ? `\n- ...and ${overflowCount} more (use ${findFilesToolEnabled ? 'find_files or list_files' : 'list_files'} to browse)`
            : ''
        }`;
        turnLines.push(fileSection);
      }
    }
    blocks.push(`<turn_context>\n${turnLines.join('\n\n')}\n</turn_context>`);

    if (!workspaceAccessDisabled && artifactVersions) {
      const formattedArtifacts = formatArtifactsForSystemPrompt(artifactVersions);
      if (formattedArtifacts) {
        blocks.push(formattedArtifacts);
      }
    }
  } else if (workspaceScopeNote && workspaceScopeNote.trim()) {
    blocks.push(`<turn_context>\n${workspaceScopeNote.trim()}\n</turn_context>`);
  }

  if (planMode) {
    blocks.push(
      `<plan_mode>\nPlan Mode is ACTIVE (read-only exploration). Do NOT modify, create, or delete files, and do NOT run shell commands.\n1. Use read-only tools (list_files, find_files, read_file, read_artifact, search_code, web_search, fetch_url, or read-only spawn_subagents) to thoroughly understand the request and existing files.\n2. Produce a clear, concrete, step-by-step plan wrapped inside a single <foundry_plan title="Short Plan Title">...</foundry_plan> block containing:\n   - Goal & Scope\n   - Files / Deliverables to Create or Modify\n   - Ordered Execution Steps\n   - Verification & Edge Cases\n   - Open Questions / Assumptions (if any)\nThe user can review, edit, and approve your plan before execution begins.\n</plan_mode>`
    );
  }

  if (turnDirective && turnDirective.trim()) {
    blocks.push(turnDirective.trim());
  }

  const enabledSkills = skills.filter((s) => s.enabled);
  const invokedSkillsBlock = formatInvokedSkillsForTurn(enabledSkills, invokedSkillIds);
  if (invokedSkillsBlock) {
    blocks.push(invokedSkillsBlock);
  }

  if (memoryEnabled && memories.length > 0) {
    const overflowMemoryBlock = formatOverflowRelevantMemoriesForTurn(
      memories,
      sessionId,
      MEMORY_PROMPT_MAX_CHARS,
      {
        agentMode,
        ranked: rankedMemories,
        relevantIds: relevantMemoryIds,
      }
    );
    if (overflowMemoryBlock) {
      blocks.push(overflowMemoryBlock);
    }
  }

  if (ragContextBlock && ragContextBlock.trim()) {
    blocks.push(ragContextBlock.trim());
  }

  return blocks.join('\n\n');
}
