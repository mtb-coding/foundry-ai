import type { ArtifactType, ArtifactVersion, ParsedArtifact, StudioSession } from '../types/harness';
import { computeLineDiff } from './workspaceTree';

export interface VersionDiffSummary {
  added: number;
  removed: number;
  unchanged: number;
}

export interface ArtifactPromptSummary {
  id: string;
  title: string;
  type: ArtifactType;
  language: string;
  version: number;
  lineCount: number;
  description: string;
  updatedAt: number;
}

export interface LibraryArtifactItem extends ArtifactPromptSummary {
  sessionId: string;
  sessionTitle: string;
  versionCount: number;
  pinned: boolean;
  artifact: ParsedArtifact;
}

export const ARTIFACT_FORMAT_OPTIONS: Array<{ value: ArtifactType; label: string }> = [
  { value: 'react', label: 'React' },
  { value: 'html', label: 'HTML' },
  { value: 'svg', label: 'SVG' },
  { value: 'mermaid', label: 'Mermaid' },
  { value: 'latex', label: 'LaTeX' },
  { value: 'document', label: 'Document' },
  { value: 'markdown', label: 'Markdown' },
  { value: 'code', label: 'Code' },
];

export function canonicalLanguageForArtifactType(type: ArtifactType, currentLanguage?: string): string {
  switch (type) {
    case 'react':
      return 'tsx';
    case 'html':
      return 'html';
    case 'svg':
      return 'svg';
    case 'mermaid':
      return 'mermaid';
    case 'latex':
      return 'latex';
    case 'document':
      return currentLanguage === 'html' ? 'html' : 'markdown';
    case 'markdown':
      return 'markdown';
    case 'code':
      return currentLanguage && !['markdown', 'document', 'latex', 'mermaid'].includes(currentLanguage)
        ? currentLanguage
        : 'txt';
    default:
      return currentLanguage || 'txt';
  }
}

export function summarizeVersionDiff(prevContent: string, nextContent: string): VersionDiffSummary {
  const lines = computeLineDiff(prevContent, nextContent);
  let added = 0;
  let removed = 0;
  let unchanged = 0;
  for (const line of lines) {
    if (line.type === 'add') added += 1;
    else if (line.type === 'remove') removed += 1;
    else unchanged += 1;
  }
  return { added, removed, unchanged };
}

/**
 * Non-destructively restores an earlier artifact version by appending a new latest revision.
 */
export function createRestoredVersion(
  versions: ArtifactVersion[],
  sourceIndex: number,
  now = Date.now()
): ArtifactVersion[] {
  if (sourceIndex < 0 || sourceIndex >= versions.length) return versions;
  const source = versions[sourceIndex];
  const nextVersionNumber = (versions[versions.length - 1]?.version ?? versions.length) + 1;

  const restored: ArtifactVersion = {
    version: nextVersionNumber,
    timestamp: now,
    messageId: `restore-${source.version}-${now}`,
    label: `Restored from v${source.version}`,
    source: 'restore',
    artifact: {
      ...source.artifact,
      isStreaming: false,
    },
  };

  return [...versions, restored];
}

/**
 * Appends a manual user edit from the Studio Split/Code editor as a new artifact revision.
 */
export function createEditedVersion(
  versions: ArtifactVersion[],
  baseIndex: number,
  nextContent: string,
  now = Date.now()
): ArtifactVersion[] {
  if (baseIndex < 0 || baseIndex >= versions.length) return versions;
  const base = versions[baseIndex];
  if (base.artifact.content === nextContent) return versions;

  const nextVersionNumber = (versions[versions.length - 1]?.version ?? versions.length) + 1;
  const edited: ArtifactVersion = {
    version: nextVersionNumber,
    timestamp: now,
    messageId: `edit-${nextVersionNumber}-${now}`,
    label: 'Manual edit',
    source: 'edit',
    artifact: {
      ...base.artifact,
      content: nextContent,
      isStreaming: false,
    },
  };

  return [...versions, edited];
}

/**
 * Appends a format-conversion revision onto an existing artifact's version history (undoable).
 */
export function createFormatChangedVersion(
  versions: ArtifactVersion[],
  baseIndex: number,
  nextType: ArtifactType,
  now = Date.now()
): ArtifactVersion[] {
  if (baseIndex < 0 || baseIndex >= versions.length) return versions;
  const base = versions[baseIndex];
  if (base.artifact.type === nextType) return versions;

  const nextVersionNumber = (versions[versions.length - 1]?.version ?? versions.length) + 1;
  const nextLanguage = canonicalLanguageForArtifactType(nextType, base.artifact.language);
  const converted: ArtifactVersion = {
    version: nextVersionNumber,
    timestamp: now,
    messageId: `format-${nextType}-${nextVersionNumber}-${now}`,
    label: `Changed format to ${nextType}`,
    source: 'edit',
    artifact: {
      ...base.artifact,
      type: nextType,
      language: nextLanguage,
      isStreaming: false,
    },
  };

  return [...versions, converted];
}

/**
 * Appends a surgical patch revision onto an existing artifact's version history.
 */
export function createPatchedVersion(
  versions: ArtifactVersion[],
  patchedContent: string,
  options?: {
    messageId?: string;
    label?: string;
    title?: string;
    type?: ArtifactType;
    language?: string;
    now?: number;
  }
): ArtifactVersion[] {
  if (versions.length === 0) return versions;
  const base = versions[versions.length - 1];
  const now = options?.now ?? Date.now();
  const nextVersionNumber = (base.version ?? versions.length) + 1;
  const nextType = options?.type ?? base.artifact.type;
  const nextLanguage =
    options?.language?.trim()
      ? options.language.trim()
      : options?.type && options.type !== base.artifact.type
      ? canonicalLanguageForArtifactType(options.type, base.artifact.language)
      : base.artifact.language;
  const patched: ArtifactVersion = {
    version: nextVersionNumber,
    timestamp: now,
    messageId: options?.messageId || `patch-${nextVersionNumber}-${now}`,
    label: options?.label || 'Surgical patch',
    source: 'model',
    artifact: {
      ...base.artifact,
      title: options?.title?.trim() ? options.title.trim() : base.artifact.title,
      type: nextType,
      language: nextLanguage,
      content: patchedContent,
      isStreaming: false,
    },
  };
  return [...versions, patched];
}

/**
 * Builds a concise line-numbered excerpt around the closest matching line when a patch hunk misses,
 * helping the model self-correct on the next step without dumping the entire artifact.
 */
export function buildPatchMismatchExcerpt(
  content: string,
  search: string,
  windowLines = 12
): string {
  const lines = (content || '').split('\n');
  if (lines.length === 0) return '(artifact is empty)';

  const searchTokens = (search || '')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length >= 3);

  let bestLineIdx = 0;
  let bestScore = -1;

  if (searchTokens.length > 0) {
    const firstNeedle = searchTokens[0].toLowerCase();
    const keywords = Array.from(
      new Set(
        searchTokens
          .join(' ')
          .toLowerCase()
          .split(/[^a-z0-9_]+/)
          .filter((w) => w.length >= 4)
      )
    ).slice(0, 8);

    for (let i = 0; i < lines.length; i++) {
      const lower = lines[i].toLowerCase();
      let score = 0;
      if (firstNeedle && lower.includes(firstNeedle.slice(0, 28))) score += 10;
      for (const kw of keywords) {
        if (lower.includes(kw)) score += 2;
      }
      if (score > bestScore) {
        bestScore = score;
        bestLineIdx = i;
      }
    }
  }

  const half = Math.floor(windowLines / 2);
  const start = Math.max(0, Math.min(lines.length - 1, bestScore > 0 ? bestLineIdx - half : 0));
  const end = Math.min(lines.length, start + windowLines);
  const numbered = lines
    .slice(start, end)
    .map((line, offset) => `${start + offset + 1}: ${line}`)
    .join('\n');
  return `Nearby lines (${start + 1}-${end} of ${lines.length}):\n${numbered}`;
}

function clampDescription(text: string, maxLen = 120): string {
  const cleaned = text.replace(/\s+/g, ' ').trim();
  if (!cleaned) return '';
  if (cleaned.length <= maxLen) return cleaned;
  return `${cleaned.slice(0, maxLen - 1).trimEnd()}…`;
}

function stripLatexInline(text: string): string {
  return text
    .replace(/\\(?:textbf|textit|emph|texttt|underline)\{([^}]*)\}/g, '$1')
    .replace(/\\[a-zA-Z]+\*?(\[[^\]]*\])?/g, '')
    .replace(/[{}]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Derives a brief, deterministic 1-line summary of an artifact's contents
 * so the model retains awareness of created artifacts without bloating context.
 */
export function extractArtifactDescription(artifact: ParsedArtifact): string {
  const raw = (artifact.content || '').trim();
  if (!raw) return `${artifact.type} artifact (empty)`;

  if (artifact.type === 'latex') {
    const sections = Array.from(raw.matchAll(/\\(?:section|subsection)\*?\{([^}]+)\}/g))
      .map((m) => stripLatexInline(m[1]))
      .filter(Boolean)
      .slice(0, 4);
    const titleMatch = raw.match(/\\title\{([^}]+)\}/);
    const texTitle = titleMatch ? stripLatexInline(titleMatch[1]) : '';
    if (sections.length > 0) {
      const prefix = texTitle && texTitle.toLowerCase() !== artifact.title.toLowerCase()
        ? `${texTitle} — `
        : '';
      return clampDescription(`${prefix}Sections: ${sections.join(', ')}`);
    }
    if (texTitle) return clampDescription(`LaTeX document: ${texTitle}`);
    const bodyMatch = raw.match(/\\begin\{document\}([\s\S]*?)(?:\\end\{document\}|$)/);
    const bodyText = stripLatexInline(bodyMatch ? bodyMatch[1] : raw);
    if (bodyText) return clampDescription(bodyText);
    return 'LaTeX document';
  }

  if (artifact.type === 'mermaid') {
    const firstDirective = raw
      .split('\n')
      .map((l) => l.trim())
      .find((l) => l && !l.startsWith('%%'));
    const kind = firstDirective ? firstDirective.split(/\s+/)[0] : 'diagram';
    const labels = Array.from(raw.matchAll(/[\[\(\{]"?([^\]\)\}"\n]{2,32})"?[\]\)\}]/g))
      .map((m) => m[1].trim())
      .filter((s) => s && !/^[-=>|]+$/.test(s))
      .slice(0, 4);
    if (labels.length > 0) {
      return clampDescription(`Mermaid ${kind} covering ${labels.join(', ')}`);
    }
    return clampDescription(`Mermaid ${firstDirective || 'diagram'}`);
  }

  if (artifact.type === 'svg') {
    const titleMatch = raw.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    const descMatch = raw.match(/<desc[^>]*>([\s\S]*?)<\/desc>/i);
    if (descMatch && descMatch[1].trim()) return clampDescription(descMatch[1]);
    if (titleMatch && titleMatch[1].trim()) return clampDescription(`SVG graphic: ${titleMatch[1]}`);
    const vbMatch = raw.match(/viewBox=["']([^"']+)["']/i);
    const textEls = Array.from(raw.matchAll(/<text[^>]*>([^<]{2,30})<\/text>/gi))
      .map((m) => m[1].trim())
      .filter(Boolean)
      .slice(0, 3);
    if (textEls.length > 0) {
      return clampDescription(`SVG illustration (${textEls.join(', ')})`);
    }
    return clampDescription(vbMatch ? `SVG graphic (viewBox ${vbMatch[1]})` : 'SVG graphic');
  }

  if (artifact.type === 'html' || (artifact.type === 'document' && /<html|<body|<h1/i.test(raw))) {
    const titleMatch = raw.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    const headings = Array.from(raw.matchAll(/<h[12][^>]*>([\s\S]*?)<\/h[12]>/gi))
      .map((m) => m[1].replace(/<[^>]+>/g, '').trim())
      .filter(Boolean)
      .slice(0, 3);
    if (headings.length > 0) {
      return clampDescription(`Headings: ${headings.join(', ')}`);
    }
    if (titleMatch && titleMatch[1].trim()) {
      return clampDescription(titleMatch[1]);
    }
    const visible = raw
      .replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, ' ')
      .replace(/<[^>]+>/g, ' ');
    if (visible.trim()) return clampDescription(visible);
    return 'HTML document';
  }

  if (artifact.type === 'markdown' || artifact.type === 'document') {
    const headings = raw
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => /^#{1,3}\s+/.test(l))
      .map((l) => l.replace(/^#{1,3}\s+/, '').trim())
      .slice(0, 4);
    if (headings.length > 0) {
      return clampDescription(`Sections: ${headings.join(', ')}`);
    }
    const firstPara = raw
      .split('\n')
      .map((l) => l.trim())
      .find((l) => l && !l.startsWith('```') && !l.startsWith('---'));
    if (firstPara) return clampDescription(firstPara.replace(/[*_`]/g, ''));
    return 'Markdown document';
  }

  // React or general code artifact
  const docComment = raw.match(/^\/\*\*([\s\S]*?)\*\//);
  if (docComment) {
    const docText = docComment[1]
      .replace(/^\s*\*\s?/gm, '')
      .replace(/@\w+.*$/gm, '')
      .trim();
    if (docText) return clampDescription(docText);
  }

  const lineComment = raw.match(/^\/\/\s*(.{8,120})/);
  if (lineComment && !/^file(?:path)?:/i.test(lineComment[1].trim())) {
    return clampDescription(lineComment[1]);
  }

  const parts: string[] = [];
  if (artifact.type === 'react') {
    const jsxHeadings = Array.from(raw.matchAll(/<h[12][^>]*>([^<{]{2,40})<\/h[12]>/gi))
      .map((m) => m[1].trim())
      .filter(Boolean)
      .slice(0, 2);
    if (jsxHeadings.length > 0) {
      parts.push(`UI: ${jsxHeadings.join(', ')}`);
    }
  }

  const symbols = Array.from(
    raw.matchAll(
      /(?:export\s+(?:default\s+)?)?(?:async\s+)?(?:function|class|const|def)\s+([A-Za-z_][A-Za-z0-9_]*)/g
    )
  )
    .map((m) => m[1])
    .filter((name, idx, arr) => arr.indexOf(name) === idx && !/^(use[A-Z]|handle[A-Z])/.test(name))
    .slice(0, 4);

  if (symbols.length > 0) {
    parts.push(`Defines ${symbols.join(', ')}`);
  }

  if (parts.length > 0) {
    return clampDescription(parts.join(' · '));
  }

  const firstCodeLine = raw
    .split('\n')
    .map((l) => l.trim())
    .find((l) => l && !l.startsWith('import '));
  return clampDescription(firstCodeLine || `${artifact.language || artifact.type} artifact`);
}

export function buildArtifactPromptSummaries(
  artifactVersions: Record<string, ArtifactVersion[]>,
  maxItems = 25
): { summaries: ArtifactPromptSummary[]; overflowCount: number } {
  const all: ArtifactPromptSummary[] = [];

  for (const [id, list] of Object.entries(artifactVersions || {})) {
    if (!list || list.length === 0) continue;
    const latest = list[list.length - 1];
    if (!latest?.artifact) continue;
    const lineCount = latest.artifact.content
      ? latest.artifact.content.split('\n').length
      : 0;
    all.push({
      id: latest.artifact.id || id,
      title: latest.artifact.title || id,
      type: latest.artifact.type,
      language: latest.artifact.language,
      version: latest.version || list.length,
      lineCount,
      description: extractArtifactDescription(latest.artifact),
      updatedAt: latest.timestamp || 0,
    });
  }

  all.sort((a, b) => b.updatedAt - a.updatedAt);
  const summaries = all.slice(0, maxItems);
  const overflowCount = Math.max(0, all.length - summaries.length);
  return { summaries, overflowCount };
}

/**
 * Formats the session's created artifacts as a compact background registry
 * for the system prompt so the model remembers artifact names, ids, and purpose.
 */
export function formatArtifactsForSystemPrompt(
  artifactVersions: Record<string, ArtifactVersion[]> | undefined,
  maxItems = 25
): string {
  if (!artifactVersions) return '';
  const { summaries, overflowCount } = buildArtifactPromptSummaries(artifactVersions, maxItems);
  if (summaries.length === 0) return '';

  const lines = summaries.map(
    (s) =>
      `- "${s.title}" (id: ${s.id}, type: ${s.type}, v${s.version}, ${s.lineCount} lines): ${s.description}`
  );
  if (overflowCount > 0) {
    lines.push(`- ...and ${overflowCount} older artifact${overflowCount === 1 ? '' : 's'}`);
  }

  return `<session_artifacts>\nArtifacts created in this session (reuse an existing id ONLY when updating that same artifact; choose a new unique id when creating a separate artifact; use read_artifact(id) to inspect an artifact and prefer patch_artifact for targeted edits):\n${lines.join('\n')}\n</session_artifacts>`;
}

/**
 * Renames an artifact's latest revision title without altering its content or version history.
 */
export function renameArtifactInVersions(
  versions: ArtifactVersion[],
  nextTitle: string
): ArtifactVersion[] {
  const cleanTitle = (nextTitle || '').trim().slice(0, 120);
  if (!cleanTitle || versions.length === 0) return versions;
  const lastIdx = versions.length - 1;
  const last = versions[lastIdx];
  if (!last?.artifact || last.artifact.title === cleanTitle) return versions;
  return versions.map((v, idx) =>
    idx === lastIdx
      ? {
          ...v,
          artifact: {
            ...v.artifact,
            title: cleanTitle,
          },
        }
      : v
  );
}

/**
 * Toggles an artifact ID inside a session's pinnedArtifactIds array.
 */
export function togglePinnedArtifactId(
  pinnedIds: string[] | undefined,
  artifactId: string
): string[] {
  const current = Array.isArray(pinnedIds) ? pinnedIds : [];
  if (current.includes(artifactId)) {
    return current.filter((id) => id !== artifactId);
  }
  return [...current, artifactId];
}

/**
 * Collects all latest artifacts across all chat sessions for the unified Library,
 * sorting pinned artifacts first and newest-first within each group.
 */
export function collectLibraryArtifacts(
  sessions: Array<
    Pick<StudioSession, 'id' | 'title' | 'updatedAt' | 'artifactVersions' | 'pinnedArtifactIds'>
  >
): LibraryArtifactItem[] {
  const items: LibraryArtifactItem[] = [];
  for (const sess of sessions || []) {
    const versionsMap = sess.artifactVersions || {};
    const pinnedSet = new Set(sess.pinnedArtifactIds || []);
    for (const [id, list] of Object.entries(versionsMap)) {
      if (!list || list.length === 0) continue;
      const latest = list[list.length - 1];
      if (!latest?.artifact) continue;
      const resolvedId = latest.artifact.id || id;
      const lineCount = latest.artifact.content
        ? latest.artifact.content.split('\n').length
        : 0;
      items.push({
        id: resolvedId,
        title: latest.artifact.title || id,
        type: latest.artifact.type,
        language: latest.artifact.language,
        version: latest.version || list.length,
        versionCount: list.length,
        lineCount,
        description: extractArtifactDescription(latest.artifact),
        updatedAt: latest.timestamp || sess.updatedAt || 0,
        sessionId: sess.id,
        sessionTitle: sess.title || 'Untitled Chat',
        pinned: pinnedSet.has(id) || pinnedSet.has(resolvedId),
        artifact: latest.artifact,
      });
    }
  }
  items.sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    return b.updatedAt - a.updatedAt;
  });
  return items;
}

