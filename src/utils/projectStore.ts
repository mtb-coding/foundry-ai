import type { StudioProject, WorkspaceFile } from '../types/harness';

export const PROJECTS_STORAGE_KEY = 'foundry.projects.v1';

export const PROJECT_COLORS: StudioProject['color'][] = [
  'blue',
  'emerald',
  'violet',
  'amber',
  'rose',
  'cyan',
];

export const PROJECT_COLOR_DOT_CLASSES: Record<StudioProject['color'], string> = {
  blue: 'bg-blue-500',
  emerald: 'bg-emerald-500',
  violet: 'bg-violet-500',
  amber: 'bg-amber-500',
  rose: 'bg-rose-500',
  cyan: 'bg-cyan-500',
};

export function loadProjects(storage?: Pick<Storage, 'getItem'>): StudioProject[] {
  try {
    const store = storage ?? (typeof localStorage !== 'undefined' ? localStorage : undefined);
    if (!store) return [];
    const raw = store.getItem(PROJECTS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is StudioProject =>
        Boolean(
          item &&
            typeof item === 'object' &&
            typeof (item as StudioProject).id === 'string' &&
            typeof (item as StudioProject).name === 'string'
        )
    ).map((p) => ({
      ...p,
      description: typeof p.description === 'string' ? p.description : '',
      instructions: typeof p.instructions === 'string' ? p.instructions : '',
      color: PROJECT_COLORS.includes(p.color) ? p.color : 'blue',
      files: p.files && typeof p.files === 'object' ? p.files : {},
      createdAt: typeof p.createdAt === 'number' ? p.createdAt : Date.now(),
      updatedAt: typeof p.updatedAt === 'number' ? p.updatedAt : Date.now(),
    }));
  } catch {
    return [];
  }
}

export function saveProjects(
  projects: StudioProject[],
  storage?: Pick<Storage, 'setItem'>
): void {
  try {
    const store = storage ?? (typeof localStorage !== 'undefined' ? localStorage : undefined);
    if (!store) return;
    store.setItem(PROJECTS_STORAGE_KEY, JSON.stringify(projects));
  } catch {
    // Ignore storage quota errors
  }
}

export function createProject(input: {
  name: string;
  description?: string;
  instructions?: string;
  color?: StudioProject['color'];
  files?: Record<string, WorkspaceFile>;
  id?: string;
  now?: number;
}): StudioProject {
  const now = input.now ?? Date.now();
  return {
    id: input.id || `proj-${now}-${Math.random().toString(36).slice(2, 6)}`,
    name: input.name.trim() || 'Untitled Project',
    description: (input.description || '').trim(),
    instructions: (input.instructions || '').trim(),
    color: input.color && PROJECT_COLORS.includes(input.color) ? input.color : 'blue',
    files: input.files ? { ...input.files } : {},
    createdAt: now,
    updatedAt: now,
  };
}

export function upsertProject(
  projects: StudioProject[],
  project: StudioProject
): StudioProject[] {
  const exists = projects.some((p) => p.id === project.id);
  if (exists) {
    return projects.map((p) => (p.id === project.id ? { ...project, updatedAt: Date.now() } : p));
  }
  return [project, ...projects];
}

export function deleteProject(projects: StudioProject[], projectId: string): StudioProject[] {
  return projects.filter((p) => p.id !== projectId);
}

/**
 * Formats a project's shared instructions into a compact system prompt section.
 */
export function buildProjectContextBlock(project: StudioProject | undefined): string {
  if (!project) return '';
  const parts: string[] = [`[ACTIVE PROJECT: ${project.name}]`];
  if (project.description.trim()) {
    parts.push(`Project Summary: ${project.description.trim()}`);
  }
  if (project.instructions.trim()) {
    parts.push(`Shared Project Instructions:\n${project.instructions.trim()}`);
  }
  const filePaths = Object.keys(project.files || {});
  if (filePaths.length > 0) {
    parts.push(
      `Shared Project Reference Files (${filePaths.length}): ${filePaths.slice(0, 20).join(', ')}`
    );
  }
  return parts.length > 1 ? parts.join('\n') : '';
}

/**
 * Merges shared project reference files with session workspace files, giving
 * session-level edits precedence over project baseline files.
 */
export function mergeProjectAndSessionFiles(
  project: StudioProject | undefined,
  sessionFiles: Record<string, WorkspaceFile>
): Record<string, WorkspaceFile> {
  if (!project || Object.keys(project.files || {}).length === 0) {
    return sessionFiles;
  }
  return {
    ...project.files,
    ...sessionFiles,
  };
}
