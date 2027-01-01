import type { ModelProfile } from '../types/harness';

export const CUSTOM_PROFILES_STORAGE_KEY = 'foundry.customProfiles.v1';

export const BUILT_IN_PROFILES: ModelProfile[] = [
  {
    id: 'standard',
    name: 'Standard Engineer',
    description: 'Direct technical execution: writes complete code without filler or pitches.',
    instructions: '',
    temperature: 0.2,
    agentMode: true,
    thinkEnabled: true,
    builtIn: true,
  },
  {
    id: 'latex_researcher',
    name: 'LaTeX Researcher',
    description: 'Publication-grade LaTeX papers, mathematical proofs, booktabs tables, and multi-page reports.',
    instructions:
      'Default to complete, compilable <artifact type="latex" language="latex"> documents for reports, proposals, technical specs, and derivations. Use amsmath, amssymb, booktabs, and geometry, format equations cleanly, include numbered sections and theorem/definition blocks where appropriate, and insert explicit \\newpage breaks before major appendices or standalone sections.',
    temperature: 0.2,
    agentMode: true,
    thinkEnabled: true,
    builtIn: true,
  },
  {
    id: 'frontend_builder',
    name: 'Frontend Builder',
    description: 'Interactive React + TypeScript + Tailwind UI components with crisp visual hierarchy.',
    instructions:
      'Focus on clean, production-grade React + TypeScript + Tailwind interfaces inside <artifact type="react"> or workspace files. Ensure strong typographic hierarchy, responsive layouts, accessible keyboard controls, clear empty/error states, and zero placeholder logic.',
    temperature: 0.35,
    agentMode: true,
    thinkEnabled: true,
    builtIn: true,
  },
  {
    id: 'code_reviewer',
    name: 'Code Reviewer',
    description: 'Concise security, edge-case, and correctness audits before applying surgical patches.',
    instructions:
      'Act as a strict senior code reviewer. Prioritize bugs, security flaws, race conditions, and missing edge cases ordered by severity. Cite exact file paths and symbols, keep feedback terse and actionable, and propose minimal <foundry_patch> diffs when fixing issues.',
    temperature: 0.1,
    agentMode: true,
    thinkEnabled: true,
    builtIn: true,
  },
  {
    id: 'technical_writer',
    name: 'Technical Writer',
    description: 'Clear structured Markdown documents, executive briefs, and SOPs ready for PDF/DOCX.',
    instructions:
      'Write clear, executive-ready documentation, guides, and specs inside <artifact type="document"> using structured headings, concise paragraphs, comparison tables, and actionable checklists. Avoid fluff and jargon.',
    temperature: 0.3,
    agentMode: false,
    thinkEnabled: false,
    autoThink: false,
    builtIn: true,
  },
];

export function sanitizeProfile(raw: Partial<ModelProfile>): ModelProfile | null {
  const name = typeof raw.name === 'string' ? raw.name.trim() : '';
  if (!name) return null;

  const id =
    typeof raw.id === 'string' && raw.id.trim()
      ? raw.id.trim()
      : `custom-${name
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-+|-+$/g, '')
          .slice(0, 32) || 'profile'}-${Date.now().toString(36)}`;

  const temp = typeof raw.temperature === 'number' && Number.isFinite(raw.temperature)
    ? Math.min(1.5, Math.max(0, Math.round(raw.temperature * 100) / 100))
    : 0.25;

  return {
    id,
    name: name.slice(0, 48),
    description: typeof raw.description === 'string' ? raw.description.trim().slice(0, 180) : '',
    instructions: typeof raw.instructions === 'string' ? raw.instructions.trim() : '',
    defaultModel:
      typeof raw.defaultModel === 'string' && raw.defaultModel.trim()
        ? raw.defaultModel.trim()
        : undefined,
    temperature: temp,
    agentMode: raw.agentMode !== false,
    thinkEnabled: raw.thinkEnabled !== false,
    ...(typeof raw.autoThink === 'boolean' ? { autoThink: raw.autoThink } : {}),
    builtIn: false,
  };
}

export function loadCustomProfiles(storage?: Pick<Storage, 'getItem'>): ModelProfile[] {
  try {
    const store = storage ?? (typeof localStorage !== 'undefined' ? localStorage : undefined);
    if (!store) return [];
    const raw = store.getItem(CUSTOM_PROFILES_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: ModelProfile[] = [];
    for (const item of parsed) {
      const clean = sanitizeProfile(item as Partial<ModelProfile>);
      if (clean && !BUILT_IN_PROFILES.some((b) => b.id === clean.id)) {
        out.push(clean);
      }
    }
    return out;
  } catch {
    return [];
  }
}

export function saveCustomProfiles(
  profiles: ModelProfile[],
  storage?: Pick<Storage, 'setItem'>
): void {
  try {
    const store = storage ?? (typeof localStorage !== 'undefined' ? localStorage : undefined);
    if (!store) return;
    const customOnly = profiles.filter((p) => !p.builtIn);
    store.setItem(CUSTOM_PROFILES_STORAGE_KEY, JSON.stringify(customOnly));
  } catch {
    // ignore quota errors
  }
}

export function getAllProfiles(customProfiles: ModelProfile[]): ModelProfile[] {
  return [...BUILT_IN_PROFILES, ...customProfiles.filter((p) => !p.builtIn)];
}

export function resolveActiveProfile(
  activeProfileId: string | undefined,
  customProfiles: ModelProfile[]
): ModelProfile {
  const all = getAllProfiles(customProfiles);
  if (activeProfileId) {
    const found = all.find((p) => p.id === activeProfileId);
    if (found) return found;
  }
  return BUILT_IN_PROFILES[0];
}

export function upsertCustomProfile(
  customProfiles: ModelProfile[],
  draft: Partial<ModelProfile>
): { profiles: ModelProfile[]; saved: ModelProfile | null } {
  const clean = sanitizeProfile(draft);
  if (!clean) return { profiles: customProfiles, saved: null };
  // Never overwrite built-in profile IDs
  if (BUILT_IN_PROFILES.some((b) => b.id === clean.id)) {
    clean.id = `custom-${clean.id}-${Date.now().toString(36)}`;
  }

  const idx = customProfiles.findIndex((p) => p.id === clean.id);
  const next =
    idx >= 0
      ? customProfiles.map((p, i) => (i === idx ? clean : p))
      : [...customProfiles, clean];

  return { profiles: next, saved: clean };
}

export function deleteCustomProfile(
  customProfiles: ModelProfile[],
  profileId: string
): ModelProfile[] {
  return customProfiles.filter((p) => p.id !== profileId);
}
