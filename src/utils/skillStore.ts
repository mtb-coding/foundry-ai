import type { SkillEntry } from '../types/harness';

const SKILLS_STORAGE_KEY = 'foundry.skills.v1';

export function normalizeSkillSlug(raw: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return cleaned || 'custom-skill';
}

export const BUILT_IN_SKILLS: SkillEntry[] = [
  {
    id: 'skill-builtin-frontend-craft',
    slug: 'frontend-craft',
    name: 'Frontend UI Craft',
    description:
      'High-craft React & Tailwind UI design patterns: clear visual hierarchy, strong contrast, responsive grids, accessible controls, and zero boilerplate.',
    instructions: `# Frontend UI Craft

When building or refining user interfaces:
1. Establish a single focal visual hierarchy with crisp spacing, deliberate typography, and high-contrast text in both light and dark modes.
2. Use semantic native controls (\`<button>\`, \`<label>\`, \`<input>\`, \`<nav>\`, \`<main>\`) with explicit \`aria-label\`s on icon-only buttons.
3. Prefer clean functional state transitions (loading, empty, error, confirmation) over decorative chrome or marketing filler.
4. Keep layouts responsive across desktop and mobile without horizontal overflow or clipped labels.`,
    enabled: true,
    alwaysActive: false,
    builtIn: true,
    source: 'builtin',
    createdAt: 1700000000000,
    updatedAt: 1700000000000,
  },
  {
    id: 'skill-builtin-test-driven-fix',
    slug: 'test-driven-fix',
    name: 'Test-Driven Bug Fix',
    description:
      'Structured debugging workflow: isolate root cause, add a focused regression test first, apply a minimal surgical patch, and verify tests pass.',
    instructions: `# Test-Driven Bug Fix

Follow this sequence when fixing bugs or regressions:
1. Inspect the failing module and its callers using \`read_file\` and \`search_code\` before changing anything.
2. Write or extend a deterministic unit test reproducing the exact failure case.
3. Apply the smallest surgical edit via \`patch_file\` (avoid unrelated refactoring).
4. Run the test suite via \`run_command\` (or let Auto-Verify confirm) and verify all tests pass with zero warnings.`,
    enabled: true,
    alwaysActive: false,
    builtIn: true,
    source: 'builtin',
    createdAt: 1700000000001,
    updatedAt: 1700000000001,
  },
  {
    id: 'skill-builtin-code-review',
    slug: 'code-review',
    name: 'Code & Security Review',
    description:
      'Thorough engineering review checklist covering correctness, edge cases, race conditions, input validation, path/injection safety, and maintainability.',
    instructions: `# Code & Security Review

When auditing code or diffs, structure findings by severity (Critical, High, Medium, Low):
1. Correctness & Edge Cases: null/undefined paths, off-by-one bounds, async race conditions, error handling.
2. Security: untrusted input validation, command/SQL/HTML injection, path traversal, exposed secrets, missing auth checks.
3. Performance & Memory: unbounded loops/caches, accidental re-renders, leaked timers or listeners.
4. Cite exact file paths, line numbers, concrete reproduction scenarios, and minimal patch suggestions.`,
    enabled: true,
    alwaysActive: false,
    builtIn: true,
    source: 'builtin',
    createdAt: 1700000000002,
    updatedAt: 1700000000002,
  },
  {
    id: 'skill-builtin-arch-diagrams',
    slug: 'architecture-spec',
    name: 'Technical Specs & Diagrams',
    description:
      'Produce clear technical specifications with data models, API contracts, failure modes, and live Mermaid architecture/sequence diagrams.',
    instructions: `# Technical Specs & Diagrams

When designing systems, APIs, or architecture docs:
1. Start with a concise problem statement, constraints, and non-goals.
2. Include a live \`<artifact type="mermaid">\` flowchart or sequence diagram showing component boundaries and data flow.
3. Specify concrete TypeScript interfaces or API schemas, error states, and rollout/testing steps.`,
    enabled: true,
    alwaysActive: false,
    builtIn: true,
    source: 'builtin',
    createdAt: 1700000000003,
    updatedAt: 1700000000003,
  },
];

export function getDefaultSkills(): SkillEntry[] {
  return BUILT_IN_SKILLS.map((s) => ({ ...s }));
}

export function loadSkills(): SkillEntry[] {
  try {
    const raw = localStorage.getItem(SKILLS_STORAGE_KEY);
    if (!raw) return getDefaultSkills();
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return getDefaultSkills();
    return parsed
      .filter(
        (item) =>
          item &&
          typeof item === 'object' &&
          typeof item.id === 'string' &&
          typeof item.name === 'string' &&
          typeof item.instructions === 'string'
      )
      .map((item) => ({
        ...item,
        slug: normalizeSkillSlug(typeof item.slug === 'string' && item.slug ? item.slug : item.name),
        description: typeof item.description === 'string' ? item.description : '',
        enabled: item.enabled !== false,
        alwaysActive: Boolean(item.alwaysActive),
        source:
          item.source === 'builtin' ||
          item.source === 'user' ||
          item.source === 'imported' ||
          item.source === 'model'
            ? item.source
            : 'user',
        createdAt: typeof item.createdAt === 'number' ? item.createdAt : Date.now(),
        updatedAt: typeof item.updatedAt === 'number' ? item.updatedAt : Date.now(),
      }));
  } catch {
    return getDefaultSkills();
  }
}

export function saveSkills(skills: SkillEntry[]): void {
  try {
    localStorage.setItem(SKILLS_STORAGE_KEY, JSON.stringify(skills));
  } catch {
    // ignore storage quota errors
  }
}

export interface UpsertSkillInput {
  id?: string;
  target?: string;
  slug?: string;
  name?: string;
  description?: string;
  instructions?: string;
  enabled?: boolean;
  alwaysActive?: boolean;
  source?: SkillEntry['source'];
}

export function upsertSkillEntry(
  skills: SkillEntry[],
  input: UpsertSkillInput,
  now = Date.now()
): { skills: SkillEntry[]; saved: SkillEntry; updatedExisting: boolean } {
  const cleanName = (input.name || '').trim();
  const cleanTarget = (input.target || '').trim();
  const requestedSlug = (input.slug || '').trim();

  const existing =
    (input.id ? skills.find((s) => s.id === input.id) : undefined) ||
    (cleanTarget ? findSkillByTarget(skills, cleanTarget) : undefined) ||
    (requestedSlug
      ? skills.find((s) => s.slug === normalizeSkillSlug(requestedSlug))
      : undefined) ||
    (cleanName
      ? skills.find(
          (s) =>
            s.slug === normalizeSkillSlug(cleanName) ||
            s.name.toLowerCase() === cleanName.toLowerCase()
        )
      : undefined);

  const baseSlug = normalizeSkillSlug(
    requestedSlug || (existing && !cleanName ? existing.slug : existing && !requestedSlug ? existing.slug : cleanName)
  );

  // Ensure slug uniqueness when creating or renaming
  const usedSlugs = new Set(
    skills.filter((s) => !existing || s.id !== existing.id).map((s) => s.slug)
  );
  let uniqueSlug = baseSlug;
  let counter = 2;
  while (usedSlugs.has(uniqueSlug)) {
    uniqueSlug = `${baseSlug}-${counter++}`;
  }

  if (existing) {
    const updated: SkillEntry = {
      ...existing,
      slug: requestedSlug ? uniqueSlug : existing.slug,
      name: cleanName || existing.name,
      description:
        input.description !== undefined && input.description.trim()
          ? input.description.trim()
          : existing.description,
      instructions:
        input.instructions !== undefined && input.instructions.trim()
          ? input.instructions.trim()
          : existing.instructions,
      enabled: input.enabled !== undefined ? input.enabled : existing.enabled,
      alwaysActive: input.alwaysActive !== undefined ? input.alwaysActive : existing.alwaysActive,
      updatedAt: now,
    };
    return {
      skills: skills.map((s) => (s.id === existing.id ? updated : s)),
      saved: updated,
      updatedExisting: true,
    };
  }

  const created: SkillEntry = {
    id: `skill-${now}-${Math.random().toString(36).slice(2, 6)}`,
    slug: uniqueSlug,
    name: cleanName || uniqueSlug,
    description: (input.description || '').trim() || `Reusable instructions for ${cleanName || uniqueSlug}.`,
    instructions: (input.instructions || '').trim(),
    enabled: input.enabled !== false,
    alwaysActive: Boolean(input.alwaysActive),
    builtIn: false,
    source: input.source || 'user',
    createdAt: now,
    updatedAt: now,
  };
  return {
    skills: [created, ...skills],
    saved: created,
    updatedExisting: false,
  };
}

export function findSkillByTarget(skills: SkillEntry[], target: string): SkillEntry | undefined {
  const clean = target.trim().replace(/^\/+/, '').toLowerCase();
  if (!clean) return undefined;
  return (
    skills.find((s) => s.slug.toLowerCase() === clean) ||
    skills.find((s) => s.id.toLowerCase() === clean) ||
    skills.find((s) => s.name.toLowerCase() === clean) ||
    skills.find(
      (s) => s.slug.toLowerCase().includes(clean) || s.name.toLowerCase().includes(clean)
    )
  );
}

/**
 * Parses a SKILL.md document (YAML frontmatter + Markdown body) or plain Markdown file
 * into structured skill fields.
 */
export function parseSkillMarkdown(
  rawText: string,
  fallbackFilename?: string
): { name: string; slug: string; description: string; instructions: string; alwaysActive: boolean } {
  const normalized = rawText.replace(/\r\n/g, '\n').trim();
  const frontmatterMatch = normalized.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);

  let fmName = '';
  let fmSlug = '';
  let fmDescription = '';
  let fmAlwaysActive = false;
  let body = normalized;

  if (frontmatterMatch) {
    const fmBlock = frontmatterMatch[1];
    body = frontmatterMatch[2].trim();
    const lines = fmBlock.split('\n');
    let activeMultilineKey: string | null = null;
    const multilineBuf: string[] = [];

    const flushMultiline = () => {
      if (!activeMultilineKey) return;
      const joined = multilineBuf.join(' ').replace(/\s+/g, ' ').trim();
      if (activeMultilineKey === 'description') fmDescription = joined;
      else if (activeMultilineKey === 'name') fmName = joined;
      activeMultilineKey = null;
      multilineBuf.length = 0;
    };

    for (const line of lines) {
      if (activeMultilineKey && (/^\s+/.test(line) || line.trim() === '')) {
        if (line.trim()) multilineBuf.push(line.trim());
        continue;
      }
      flushMultiline();
      const kv = line.match(/^([a-zA-Z0-9_-]+)\s*:\s*(.*)$/);
      if (!kv) continue;
      const key = kv[1].toLowerCase();
      const val = kv[2].trim();
      if (val === '>' || val === '>-' || val === '|' || val === '|-') {
        activeMultilineKey = key;
        continue;
      }
      const unquoted = val.replace(/^["']|["']$/g, '').trim();
      if (key === 'name') fmName = unquoted;
      else if (key === 'slug') fmSlug = unquoted;
      else if (key === 'description') fmDescription = unquoted;
      else if (key === 'always_active' || key === 'alwaysactive') {
        fmAlwaysActive = unquoted.toLowerCase() === 'true';
      }
    }
    flushMultiline();
  }

  // Fallback title from first H1 heading or filename
  if (!fmName) {
    const h1 = body.match(/^#\s+(.+)$/m);
    if (h1) {
      fmName = h1[1].trim();
    } else if (fallbackFilename) {
      fmName = fallbackFilename
        .replace(/\.md$/i, '')
        .replace(/^skill$/i, 'Imported Skill')
        .replace(/[-_]+/g, ' ')
        .trim();
    } else {
      fmName = 'Imported Skill';
    }
  }

  if (!fmDescription) {
    const firstPara = body
      .split('\n')
      .map((l) => l.trim())
      .find((l) => l.length > 0 && !l.startsWith('#') && !l.startsWith('```'));
    fmDescription = (firstPara || `Custom instructions for ${fmName}`).slice(0, 220);
  }

  const slug = normalizeSkillSlug(fmSlug || fmName);
  return {
    name: fmName,
    slug,
    description: fmDescription,
    instructions: body || `# ${fmName}\n\n${fmDescription}`,
    alwaysActive: fmAlwaysActive,
  };
}

export function serializeSkillMarkdown(skill: Pick<SkillEntry, 'slug' | 'name' | 'description' | 'instructions' | 'alwaysActive'>): string {
  const safeName = skill.name.replace(/"/g, '\\"');
  const safeDesc = skill.description.replace(/\s+/g, ' ').replace(/"/g, '\\"').trim();
  const lines = [
    '---',
    `name: "${safeName}"`,
    `slug: ${skill.slug}`,
    `description: "${safeDesc}"`,
  ];
  if (skill.alwaysActive) {
    lines.push('always_active: true');
  }
  lines.push('---', '', skill.instructions.trim(), '');
  return lines.join('\n');
}

/**
 * Extracts explicit `/skill-slug` invocations from a user message, matching only enabled skills.
 */
export function extractInvokedSkills(promptText: string, skills: SkillEntry[]): SkillEntry[] {
  if (!promptText || skills.length === 0) return [];
  const enabled = skills.filter((s) => s.enabled);
  if (enabled.length === 0) return [];

  const bySlug = new Map(enabled.map((s) => [s.slug.toLowerCase(), s]));
  const found: SkillEntry[] = [];
  const seen = new Set<string>();
  const regex = /(?:^|[\s(])\/([a-z0-9][a-z0-9-]{0,48})(?=$|[\s.,;:!?)])/gi;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(promptText)) !== null) {
    const slug = match[1].toLowerCase();
    const skill = bySlug.get(slug);
    if (skill && !seen.has(skill.id)) {
      seen.add(skill.id);
      found.push(skill);
    }
  }
  return found;
}

export const SKILLS_PROMPT_MAX_CHARS = 7000;

/**
 * Formats enabled skills for the system prompt using progressive disclosure:
 * - Skills marked `alwaysActive` or explicitly invoked via `/slug` have their full instructions injected.
 * - Remaining enabled skills are listed in a compact catalog so the model can load them via `read_skill(name)`.
 */
export function formatSkillsForSystemPrompt(
  skills: SkillEntry[],
  options: {
    agentMode?: boolean;
    invokedSkillIds?: string[];
    maxChars?: number;
  } = {}
): string {
  const enabled = skills.filter((s) => s.enabled);
  if (enabled.length === 0) return '';

  const invokedSet = new Set(options.invokedSkillIds || []);
  const maxChars = options.maxChars ?? SKILLS_PROMPT_MAX_CHARS;

  const activeFull = enabled.filter((s) => s.alwaysActive || invokedSet.has(s.id));
  const catalogOnly = enabled.filter((s) => !s.alwaysActive && !invokedSet.has(s.id));

  const sections: string[] = [];
  let usedChars = 0;

  if (activeFull.length > 0) {
    const blocks: string[] = [];
    for (const s of activeFull) {
      const header = `<skill slug="${s.slug}" name="${s.name.replace(/"/g, '')}">`;
      const footer = `</skill>`;
      const remaining = maxChars - usedChars - header.length - footer.length - 4;
      if (remaining < 120) break;
      const body =
        s.instructions.length > remaining
          ? `${s.instructions.slice(0, Math.max(80, remaining - 18)).trimEnd()}\n... [truncated]`
          : s.instructions;
      const block = `${header}\n${body}\n${footer}`;
      blocks.push(block);
      usedChars += block.length + 2;
    }
    if (blocks.length > 0) {
      sections.push(`<active_skills>\nFollow these active skill instructions for this task:\n${blocks.join('\n\n')}\n</active_skills>`);
    }
  }

  if (catalogOnly.length > 0) {
    const catalogLines = catalogOnly.map((s) => `- ${s.slug} (${s.name}): ${s.description}`);
    const hint = options.agentMode
      ? 'Call read_skill(name="<slug>") before editing whenever a task matches one of these skills.'
      : 'The user can invoke any skill directly with /<slug>.';
    sections.push(`<available_skills>\n${hint}\n${catalogLines.join('\n')}\n</available_skills>`);
  }

  return sections.join('\n\n');
}

/**
 * Formats skills explicitly invoked via `/slug` on the current user message (excluding
 * `alwaysActive` skills that are already present in the static system prompt).
 * Attaching this to the latest user turn preserves KV-cache stability on the system prompt.
 */
export function formatInvokedSkillsForTurn(
  skills: SkillEntry[],
  invokedSkillIds?: string[],
  maxChars = SKILLS_PROMPT_MAX_CHARS
): string {
  if (!invokedSkillIds || invokedSkillIds.length === 0) return '';
  const invokedSet = new Set(invokedSkillIds);
  const targets = skills.filter((s) => s.enabled && !s.alwaysActive && invokedSet.has(s.id));
  if (targets.length === 0) return '';

  const blocks: string[] = [];
  let usedChars = 0;
  for (const s of targets) {
    const header = `<skill slug="${s.slug}" name="${s.name.replace(/"/g, '')}">`;
    const footer = `</skill>`;
    const remaining = maxChars - usedChars - header.length - footer.length - 4;
    if (remaining < 120) break;
    const body =
      s.instructions.length > remaining
        ? `${s.instructions.slice(0, Math.max(80, remaining - 18)).trimEnd()}\n... [truncated]`
        : s.instructions;
    const block = `${header}\n${body}\n${footer}`;
    blocks.push(block);
    usedChars += block.length + 2;
  }

  if (blocks.length === 0) return '';
  return `<invoked_skills>\nFollow these explicitly invoked skill instructions for this message:\n${blocks.join('\n\n')}\n</invoked_skills>`;
}
