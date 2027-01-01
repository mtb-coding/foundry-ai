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
import { formatRepoRulesBlock, type DiscoveredRepoRule } from './repoRules';
import { parseSearchReplaceHunks } from './surgicalPatch';
import { buildDeepResearchDirective } from './deepResearch';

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

function stripMarkdownCodeFences(content: string): string {
  return content
    .replace(/```[\s\S]*?(?:```|$)/g, '\n')
    .replace(/~~~[\s\S]*?(?:~~~|$)/g, '\n');
}

function hasStrongCodeIndicators(stripped: string): boolean {
  const trimmed = stripped.trim();
  if (!trimmed) return false;
  if (/^#!/.test(trimmed)) return true;
  if (/^[{[]/.test(trimmed)) return true;
  if (/^#\s*(?:include|define|pragma|if|ifdef|ifndef|endif|else|elif|undef|error|warning)\b/m.test(trimmed)) {
    return true;
  }
  if (looksLikePythonCode(trimmed)) return true;
  if (
    /^\s*export\s+(?:default|function|const|let|var|class|interface|type|enum)\b/m.test(trimmed) ||
    /^\s*import\s+(?:type\s+)?(?:\{[^}]+\}|\*\s+as\s+\w+|\w+(?:\s*,\s*\{[^}]+\})?)\s+from\s+['"]/m.test(trimmed) ||
    /^\s*import\s+['"][^'"]+['"]/m.test(trimmed) ||
    /^\s*(?:const|let|var)\s+[A-Za-z_$][\w$]*\s*(?::[^=\n]+)?=/m.test(trimmed) ||
    /^\s*(?:export\s+)?(?:async\s+)?function\s+[A-Za-z_$][\w$]*\s*\(/m.test(trimmed) ||
    /^\s*return\s*(?:\(\s*<|<[A-Za-z])/m.test(trimmed) ||
    /\bclassName\s*=/.test(trimmed) ||
    /^\s*<(?:div|span|main|section|header|footer|button|form|input|svg|canvas|table|ul|ol|p|h[1-6])\b/m.test(trimmed) ||
    /^[.#@]?[\w-]+\s*\{[^}]*:[^}]*;/m.test(trimmed)
  ) {
    return true;
  }
  return false;
}

export function looksLikeMarkdownContent(
  content: string,
  options?: { isStreaming?: boolean }
): boolean {
  const trimmed = content.trim();
  if (!trimmed) return false;
  const stripped = stripMarkdownCodeFences(trimmed);
  if (hasStrongCodeIndicators(stripped)) return false;

  const lines = stripped.split(/\r?\n/);
  const headingLines = lines.filter((line) => /^#{1,6}\s+\S/.test(line));
  const startsWithHeading = /^#{1,6}\s+[A-Za-z0-9*_`"'(\[]/.test(trimmed);
  const hasFrontmatter = /^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/.test(trimmed);
  const hasTable = /^\|.+\|\s*\r?\n\|[\s:|-]+\|/m.test(stripped);
  const listItemCount = lines.filter((line) => /^\s*(?:[-*+]|\d+\.)\s+\S/.test(line)).length;
  const hasLinkOrBold = /\[[^\]\n]+\]\([^)\s]+\)|\*\*[^*\n]+\*\*/.test(stripped);
  const hasBlockquote = /^>\s+\S/m.test(stripped);
  const hasProseSentence = lines.some((rawLine) => {
    const line = rawLine.trim();
    if (!line || line.startsWith('#') || line.startsWith('|') || line.startsWith('```')) return false;
    if (/[;{}]$/.test(line)) return false;
    const words = line.split(/\s+/).filter(Boolean);
    return words.length >= 4 && /[.?!:]$/.test(line);
  });
  const hasPlainParagraphAfterHeading =
    startsWithHeading &&
    lines.some((rawLine, idx) => {
      if (idx === 0) return false;
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) return false;
      if (/[;{}]$|=>|\b(?:print|echo|set)\s*\(/.test(line)) return false;
      if (/^[a-zA-Z0-9_-]+:\s+/.test(line)) return false;
      return line.split(/\s+/).length >= 3;
    });

  let score = 0;
  if (hasFrontmatter) score += 2;
  if (headingLines.length >= 2) score += 3;
  else if (headingLines.length === 1) score += 1;
  if (hasTable) score += 2;
  if (listItemCount >= 2) score += 1;
  if (hasLinkOrBold) score += 1;
  if (hasBlockquote) score += 1;
  if (hasProseSentence || hasPlainParagraphAfterHeading) score += 1;

  if (score >= 2) return true;
  if (options?.isStreaming && startsWithHeading && lines.length <= 2) return true;
  return false;
}

export function inferArtifactTypeFromContent(
  content: string,
  hints?: { id?: string; title?: string; isStreaming?: boolean }
): { type: ArtifactType; language: string } | null {
  const trimmed = content.trim();
  if (!trimmed) return null;

  if (/^(?:<!doctype\s+html|<html\b)/i.test(trimmed)) {
    return { type: 'html', language: 'html' };
  }
  if (/^<svg\b/i.test(trimmed)) {
    return { type: 'svg', language: 'svg' };
  }
  if (/^(?:\\documentclass\b|\\begin\{document\})/i.test(trimmed)) {
    return { type: 'latex', language: 'latex' };
  }
  if (
    /^(?:%%\{[\s\S]*?\}%%\s*)?(?:flowchart|graph\s+(?:TD|TB|BT|RL|LR)|sequenceDiagram|classDiagram|stateDiagram(?:-v2)?|erDiagram|gantt|pie(?:\s+showData|\s+title)?|mindmap|timeline|gitGraph|journey|quadrantChart|requirementDiagram|C4Context)\b/i.test(
      trimmed
    )
  ) {
    return { type: 'mermaid', language: 'mermaid' };
  }
  if (looksLikePythonCode(trimmed)) {
    return { type: 'code', language: 'python' };
  }

  const stripped = stripMarkdownCodeFences(trimmed);
  if (hasStrongCodeIndicators(stripped)) {
    return null;
  }

  if (looksLikeMarkdownContent(trimmed, { isStreaming: hints?.isStreaming })) {
    return { type: 'markdown', language: 'markdown' };
  }

  const hintText = [hints?.id || '', hints?.title || ''].map((s) => s.trim().toLowerCase());
  for (const h of hintText) {
    if (!h) continue;
    if (/(?:^|[._-])(?:md|markdown)$/.test(h)) return { type: 'markdown', language: 'markdown' };
    if (/(?:^|[._-])(?:html?|htm)$/.test(h)) return { type: 'html', language: 'html' };
    if (/(?:^|[._-])svg$/.test(h)) return { type: 'svg', language: 'svg' };
    if (/(?:^|[._-])(?:mmd|mermaid)$/.test(h)) return { type: 'mermaid', language: 'mermaid' };
    if (/(?:^|[._-])(?:tex|latex)$/.test(h)) return { type: 'latex', language: 'latex' };
  }

  return null;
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
    /<(artifact|antArtifact)\b([^>]*)>([\s\S]*?)(<\/\1>|$)|<(foundry_file|file)\b([^>]*)>([\s\S]*?)(<\/\5>|$)|<(foundry_patch|foundry_artifact_patch|artifact_patch|patch)\b([^>]*)>([\s\S]*?)(<\/\9>|$)|<(foundry_memory)\b([^>]*)>([\s\S]*?)(<\/\13>|$)|<(foundry_plan)\b([^>]*)>([\s\S]*?)(<\/\17>|$)|```([a-zA-Z0-9_+-]*)(?::([^\s\n]+)|[ \t]+(?:file|path)=["']([^"'\n]+)["'])?[^\n]*\n([\s\S]*?)(```|$)|<(step)\b[^>]*>(?:([\s\S]{0,200}?)<\/step>|([^\n<]*)(?=\n|$))/gi;

  const pushTextSegment = (rawText: string) => {
    const cleaned = options?.isFinal
      ? rawText.trim()
      : rawText.replace(/<\/?s(?:t(?:e(?:p(?:\s[^>]*)?)?)?)?$/i, '').trim();
    if (!cleaned) return;
    const prev = segments[segments.length - 1];
    if (prev && prev.kind === 'text') {
      prev.text = `${prev.text}\n\n${cleaned}`;
    } else {
      segments.push({ kind: 'text', text: cleaned });
    }
  };

  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let autoArtifactCount = 0;
  let autoPlanCount = 0;
  const streamFlag = (open: boolean) => (options?.isFinal ? false : open);

  while ((match = tokenRegex.exec(body)) !== null) {
    let precedingText = match.index > lastIndex ? body.slice(lastIndex, match.index) : '';

    if (match[1]) {
      pushTextSegment(precedingText);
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
      const inferred =
        !rawTypeAttr && !rawLangAttr && !inferredPython
          ? inferArtifactTypeFromContent(content, {
              id: attrs.id || attrs.identifier,
              title: attrs.title,
              isStreaming,
            })
          : null;
      const effectiveTypeAttr = rawTypeAttr || (inferredPython ? 'code' : inferred?.type || '');
      const effectiveLangAttr = rawLangAttr || (inferredPython ? 'python' : inferred?.language || '');
      const language =
        normalizeLanguage(
          effectiveLangAttr ||
            (effectiveTypeAttr.toLowerCase() === 'react'
              ? 'tsx'
              : effectiveTypeAttr || 'tsx')
        ) || 'tsx';
      const type = normalizeArtifactType(effectiveTypeAttr, language);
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
      pushTextSegment(precedingText);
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
      pushTextSegment(precedingText);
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
      pushTextSegment(precedingText);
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
      pushTextSegment(precedingText);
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
        pushTextSegment(precedingText);
        const fileOp: ParsedFileOp = {
          path: filePath,
          language: normalizeLanguage(lang) || inferLanguageFromPath(filePath),
          content,
          isStreaming,
        };
        files.push(fileOp);
        segments.push({ kind: 'file', file: fileOp });
      } else {
        pushTextSegment(precedingText + match[0]);
      }
    } else if (match[26]) {
      // Deep Research `<step>...</step>` directive: consumed silently so raw tags never appear in chat prose.
      pushTextSegment(precedingText);
    }

    lastIndex = match.index + match[0].length;
    if (match[0].length === 0) {
      tokenRegex.lastIndex += 1;
    }
  }

  if (lastIndex < body.length) {
    const trailing = body.slice(lastIndex);
    pushTextSegment(trailing);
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

export interface DeferredToolCatalogEntry {
  name: string;
  summary: string;
}

/**
 * Optional specialty tools omitted from default tool schemas to keep startup
 * context lean; models unlock them on demand via `load_tool(name)`.
 */
export const DEFERRED_TOOL_CATALOG: readonly DeferredToolCatalogEntry[] = [
  {
    name: 'render_chessboard',
    summary: 'interactive chessboards',
  },
];

export const DEFERRED_TOOL_NAMES: ReadonlySet<string> = new Set(
  DEFERRED_TOOL_CATALOG.map((entry) => entry.name)
);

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
  /** When false (Lean Everyday Mode), hides workspace file & shell tools while keeping artifacts and everyday tools. Defaults to true. */
  workspaceToolsEnabled?: boolean;
  findFilesToolEnabled?: boolean;
  runCommandEnabled?: boolean;
  pythonToolEnabled?: boolean;
  /** Cached Python third-party libraries detected once per server run; undefined omits the note. */
  pythonPackages?: string[];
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
  /** True when the `read_image` tool itself is exposed (defaults to `visionSupported`). */
  readImageToolEnabled?: boolean;
  /** True when automatic post-edit verification runs after workspace/artifact edits. */
  autoVerifyEnabled?: boolean;
  /** True when the current turn runs in read-only Plan Mode (explore -> editable plan -> user approval). */
  planMode?: boolean;
  /** True when the current turn runs in Deep Research Mode (multi-source parallel search + cited synthesis). */
  deepResearchMode?: boolean;
  /** True when parallel isolated sub-agent delegation (`spawn_subagents`) is available. */
  subAgentsEnabled?: boolean;
  /** True when interactive mid-loop user clarification (`ask_user`) is available. */
  askUserEnabled?: boolean;
  /** Optional list of active MCP namespaced tool names (`mcp__...`) exposed to the model. */
  mcpToolNames?: string[];
  /** Auto-loaded repo instruction files (FOUNDRY.md, AGENTS.md, CLAUDE.md, .cursorrules). */
  repoRules?: DiscoveredRepoRule[];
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

export const STANDARD_ASSISTANT_INTRO = `You are a capable, general-purpose AI assistant in Foundry, a local workspace studio for research, writing, analysis, design, and software development.
Be direct, proactive, and concise. Your real capabilities are defined by the Studio features and enabled tools below—never claim you lack a capability that is enabled. Use tools proactively instead of guessing, asking redundant permission, or describing deliverables instead of producing them.`;

/** Backwards-compatible alias for STANDARD_ASSISTANT_INTRO. */
export const STANDARD_ENGINEER_INTRO = STANDARD_ASSISTANT_INTRO;

/**
 * Pure guard used when syncing parsed inline `<foundry_file>` / `<foundry_patch>` blocks
 * so Plan Mode (and other read-only runs) never mutate workspace files or disk.
 */
export function shouldApplyInlineWorkspaceMutation(options: {
  readOnly?: boolean;
  autoApplyFiles: boolean;
  isFinal: boolean;
}): { allowFileWrites: boolean; allowPatches: boolean } {
  if (options.readOnly) {
    return { allowFileWrites: false, allowPatches: false };
  }
  return {
    allowFileWrites: Boolean(options.autoApplyFiles || options.isFinal),
    allowPatches: true,
  };
}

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
    workspaceToolsEnabled = true,
    findFilesToolEnabled = false,
    runCommandEnabled = true,
    pythonToolEnabled = true,
    pythonPackages,
    profileName,
    profileInstructions,
    skills = [],
    skillsWriteEnabled = true,
    visionSupported = false,
    readImageToolEnabled,
    autoVerifyEnabled = false,
    subAgentsEnabled = false,
    askUserEnabled = false,
    mcpToolNames = [],
    repoRules = [],
  } = options;

  const effectiveReadImageTool = readImageToolEnabled ?? visionSupported;
  const effectiveWorkspaceTools = !workspaceAccessDisabled && workspaceToolsEnabled;
  const canWriteArtifacts = !workspaceAccessDisabled && !workspaceReadOnly;
  const canWriteWorkspace = effectiveWorkspaceTools && !workspaceReadOnly;

  const profileBlock =
    profileInstructions && profileInstructions.trim()
      ? `\n\n<active_profile${profileName ? ` name="${profileName.replace(/"/g, '')}"` : ''}>\n${profileInstructions.trim()}\n</active_profile>`
      : '';

  const customInstructionsBlock =
    preset === 'custom' && customPrompt.trim()
      ? `\n\n<custom_instructions>\nApply alongside built-in workspace tools and tag formats:\n${customPrompt.trim()}\n</custom_instructions>`
      : '';

  const workspaceAccessBlock = workspaceAccessDisabled
    ? '\n\nWorkspace access is disabled for this run.'
    : '';

  const workspaceReadToolNames = workspaceAccessDisabled
    ? []
    : !effectiveWorkspaceTools
    ? ['read_artifact']
    : [
        'list_files',
        ...(findFilesToolEnabled ? ['find_files'] : []),
        'read_file',
        'read_artifact',
        'search_code',
        'code_intel',
        ...(activeEmbeddingModel ? [`semantic_search (embedding model: ${activeEmbeddingModel})`] : []),
      ];
  const workspaceWriteToolNames =
    workspaceAccessDisabled || workspaceReadOnly
      ? []
      : !effectiveWorkspaceTools
      ? ['write_artifact', 'patch_artifact']
      : [
          'write_file',
          'write_artifact',
          'patch_file',
          'patch_artifact',
          'delete_file',
          ...(runCommandEnabled ? ['run_command', 'terminal', 'inspect_browser'] : []),
        ];

  const enabledSkills = skills.filter((s) => s.enabled);

  const toolNames = [
    'get_current_time',
    'attach_file',
    ...(DEFERRED_TOOL_CATALOG.length > 0 ? ['load_tool'] : []),
    ...(pythonToolEnabled ? ['run_python'] : []),
    ...workspaceReadToolNames,
    ...workspaceWriteToolNames,
    ...(subAgentsEnabled ? ['spawn_subagents'] : []),
    ...(askUserEnabled ? ['ask_user'] : []),
    ...(webToolsEnabled ? ['web_search', 'fetch_url', 'search_images'] : []),
    ...(effectiveReadImageTool ? ['read_image'] : []),
    ...(compactionToolEnabled ? ['compact_context'] : []),
    ...(memoryEnabled ? ['memory_read', 'memory_write', 'memory_delete'] : []),
    ...(routinesToolEnabled ? ['routine_list', 'routine_create', 'routine_update', 'routine_delete'] : []),
    ...(enabledSkills.length > 0 ? ['read_skill'] : []),
    ...(skillsWriteEnabled ? ['write_skill', 'delete_skill'] : []),
    ...mcpToolNames,
  ];

  const searchGuidance = activeEmbeddingModel && effectiveWorkspaceTools
    ? `\n\nSemantic search is enabled (embedding model: ${activeEmbeddingModel}). Relevant snippets appear in <workspace_rag_context>. Treat those snippets as your search results.${
        agentMode
          ? ' You can also call the semantic_search tool for another query.'
          : ''
      }`
    : '';

  const memoryTagGuidance = memoryEnabled
    ? `\n\nProactively save durable user preferences or project facts (one atomic topic each):\n<foundry_memory title="Short Title" scope="global">\nConcise fact (scope="session" for session-only).\n</foundry_memory>`
    : '';

  const workspaceTagGuidance = canWriteWorkspace
    ? `\n\nNew workspace file:\n<foundry_file path="src/path/to/file.tsx">\n// complete content\n</foundry_file>\n\nSurgical edit (prefer over full rewrite):\n<foundry_patch path="src/path/to/file.tsx">\n<<<<<<< SEARCH\nexact lines\n=======\nreplacement\n>>>>>>> REPLACE\n</foundry_patch>\nOr for an artifact: <foundry_patch artifact="existing-artifact-id">...</foundry_patch>`
    : '';

  const preferToolsList = [
    ...(canWriteWorkspace
      ? ['write_artifact', 'write_file', 'patch_file', 'patch_artifact']
      : canWriteArtifacts
      ? ['write_artifact', 'patch_artifact']
      : []),
    ...(memoryEnabled ? ['memory_write'] : []),
  ];

  const agentGuidance =
    agentMode && toolNames.length > 0
      ? `\n\nAgent Tools Enabled: ${toolNames.join(', ')}.${
          preferToolsList.length > 0
            ? `\n- Prefer tool calls (${preferToolsList.join(', ')}) over inline <foundry_*> tags.`
            : ''
        }
- ${
          effectiveWorkspaceTools
            ? `Fetch live context first—date/time, workspace files, and artifacts are not pre-injected; call get_current_time, ${
                findFilesToolEnabled ? 'list_files/find_files' : 'list_files'
              }, read_artifact before assuming.`
            : !workspaceAccessDisabled
            ? 'Fetch live context first—call get_current_time or read_artifact before assuming.'
            : 'Fetch live context first—date/time, workspace files, and artifacts are not pre-injected; call get_current_time, tools before assuming.'
        }${
          effectiveWorkspaceTools
            ? `\n- Inspect via search_code, read_file${activeEmbeddingModel ? ', semantic_search' : ''}, code_intel (repo_map/diagnostics/definition/references), and read_artifact.`
            : ''
        }${
          canWriteWorkspace
            ? `\n- ALWAYS call write_artifact (never write_file) for artifacts; use write_file/patch_file/delete_file for files, preferring patch_file/patch_artifact over full rewrites.${
                runCommandEnabled
                  ? ` Use run_command, terminal, and inspect_browser (DOM, errors${visionSupported ? ', screenshots' : ''}).`
                  : ''
              }${
                autoVerifyEnabled
                  ? ' Finish edits before wrapping up so Auto-Verify runs.'
                  : ''
              }`
            : canWriteArtifacts
            ? '\n- ALWAYS call write_artifact for interactive visuals, reports, or PDFs; prefer patch_artifact over full rewrites.'
            : !workspaceAccessDisabled && workspaceReadOnly
            ? '\n- Workspace is READ-ONLY: do not write, patch, or delete files, or run commands.'
            : ''
        }
- Use attach_file for downloadable files${
          pythonToolEnabled
            ? `; call run_python for math, data, or charts (plt.show/savefig/.svg inline)${
                Array.isArray(pythonPackages)
                  ? pythonPackages.length > 0
                    ? ` (stdlib; libs: ${pythonPackages.join(', ')})`
                    : ' (stdlib only)'
                  : ''
              }`
            : ''
        }.${
          subAgentsEnabled
            ? '\n- Use spawn_subagents (1-3 parallel subtasks) to keep parent context lean.'
            : ''
        }${
          askUserEnabled
            ? '\n- Use ask_user only for genuine ambiguity (1-3 brief questions).'
            : ''
        }${
          memoryEnabled
            ? '\n- Proactively call memory_write for durable atomic facts/preferences; use memory_read for older memories.'
            : ''
        }${
          skillsWriteEnabled
            ? '\n- Use write_skill/delete_skill only for reusable multi-step playbooks (memory_write for short facts).'
            : ''
        }${
          compactionToolEnabled || routinesToolEnabled
            ? `\n- ${[
                compactionToolEnabled
                  ? 'Call compact_context only when long or asked.'
                  : '',
                routinesToolEnabled
                  ? 'Use routine_* tools only when asked about schedules.'
                  : '',
              ]
                .filter(Boolean)
                .join(' ')}`
            : ''
        }${
          webToolsEnabled
            ? '\n- Use web_search (topic="news", recency) and fetch_url for current info; embed images via `![descriptive alt](exact_image_url)`.'
            : ''
        }${
          effectiveReadImageTool
            ? '\n- Vision is enabled: attached images are visible directly; read_image(source) inspects image URLs or earlier uploads.'
            : visionSupported
            ? '\n- Vision is enabled: attached images and inspect_browser screenshots are visible directly.'
            : ''
        }${
          enabledSkills.length > 0
            ? '\n- Call read_skill(name) to load matching <available_skills> instructions before implementing.'
            : ''
        }${
          DEFERRED_TOOL_CATALOG.length > 0
            ? `\n- Call load_tool(name) to unlock optional tools: ${DEFERRED_TOOL_CATALOG.map(
                (t) => `${t.name} (${t.summary})`
              ).join(', ')}.`
            : ''
        }${
          mcpToolNames.length > 0
            ? '\n- mcp__* tools connect to live external MCP servers—use when relevant.'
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

  const formattedRepoRules = repoRules.length > 0 ? formatRepoRulesBlock(repoRules) : '';
  const repoRulesBlock = formattedRepoRules ? `\n\n${formattedRepoRules}` : '';

  const compactionBlock =
    compactedSummary && compactedSummary.trim()
      ? `\n\n<compacted_history_summary>\nSummary of earlier turns in this session:\n${compactedSummary.trim()}\n</compacted_history_summary>`
      : '';

  // Ordered from most globally constant to least static to maximize KV-cache prefix reuse.
  return `${STANDARD_ASSISTANT_INTRO}

Artifacts (live Studio preview${agentMode && canWriteWorkspace ? ' — prefer write_artifact tool' : ''}):
<artifact id="unique-kebab-id" type="react" title="Descriptive Title" language="tsx">
// Complete code (relative workspace imports supported)
</artifact>
Types: react (TSX + Tailwind/lucide-react/recharts), html, svg, mermaid, latex (type="latex" language="latex" — compiles to real PDF; \\documentclass[11pt]{article}), type="document", markdown, code (Python runs live in Studio; use ${agentMode && canWriteWorkspace ? 'write_file/' : ''}<foundry_file> for workspace files).${workspaceTagGuidance}${memoryTagGuidance}

Rules:
- Zero placeholders or "// ... rest of code". Keep prose brief.
- Use specific search queries and detailed routine prompts. Chat renders LaTeX ($...$ inline, $$...$$ display).${searchGuidance}${agentGuidance}${workspaceAccessBlock}${profileBlock}${customInstructionsBlock}${repoRulesBlock}${skillsBlock}${memoryBlock}${compactionBlock}`;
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
    deepResearchMode = false,
    webToolsEnabled = true,
    subAgentsEnabled = false,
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

  if (deepResearchMode) {
    blocks.push(
      buildDeepResearchDirective({
        webToolsEnabled,
        subAgentsEnabled,
      })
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
