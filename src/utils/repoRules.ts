import type { WorkspaceFile } from '../types/harness';

/**
 * Standard project-level AI instruction filenames discovered automatically in
 * priority order when present in the workspace or linked local folder.
 */
export const REPO_RULE_FILENAMES: readonly string[] = [
  'FOUNDRY.md',
  'AGENTS.md',
  'CLAUDE.md',
  '.cursorrules',
  '.github/copilot-instructions.md',
];

export interface DiscoveredRepoRule {
  path: string;
  content: string;
  truncated: boolean;
}

const MAX_SINGLE_RULE_CHARS = 3_500;
const MAX_TOTAL_RULES_CHARS = 5_500;

function normalizePathKey(p: string): string {
  return p.replace(/\\/g, '/').replace(/^\/+/, '');
}

/**
 * Extracts matching repo instruction files from an in-memory workspace snapshot
 * and/or disk-loaded rules, merging in priority order and capping total size so
 * startup context stays lean.
 */
export function collectRepoRules(
  workspaceFiles: Record<string, WorkspaceFile>,
  diskRules?: ReadonlyArray<{ path: string; content: string }>
): DiscoveredRepoRule[] {
  const byPathLower = new Map<string, { path: string; content: string }>();

  for (const rule of diskRules || []) {
    const cleanPath = normalizePathKey(rule.path);
    const trimmed = (rule.content || '').trim();
    if (!cleanPath || !trimmed) continue;
    byPathLower.set(cleanPath.toLowerCase(), { path: cleanPath, content: trimmed });
  }

  // In-memory workspace files take precedence over disk versions so live edits apply immediately
  for (const [rawPath, file] of Object.entries(workspaceFiles || {})) {
    const cleanPath = normalizePathKey(rawPath);
    const trimmed = (file?.content || '').trim();
    if (!cleanPath || !trimmed) continue;
    byPathLower.set(cleanPath.toLowerCase(), { path: cleanPath, content: trimmed });
  }

  const discovered: DiscoveredRepoRule[] = [];
  let remaining = MAX_TOTAL_RULES_CHARS;

  for (const candidate of REPO_RULE_FILENAMES) {
    if (remaining <= 120) break;
    const hit = byPathLower.get(candidate.toLowerCase());
    if (!hit) continue;

    const maxAllowed = Math.min(MAX_SINGLE_RULE_CHARS, remaining);
    const truncated = hit.content.length > maxAllowed;
    const body = truncated
      ? `${hit.content.slice(0, maxAllowed - 40).trimEnd()}\n… [truncated for context budget]`
      : hit.content;

    discovered.push({
      path: hit.path,
      content: body,
      truncated,
    });
    remaining -= body.length;
  }

  return discovered;
}

/**
 * Formats discovered repo instruction files into a clean XML block appended to
 * the system prompt. Returns empty string when no rule files exist.
 */
export function formatRepoRulesBlock(rules: readonly DiscoveredRepoRule[]): string {
  if (!rules || rules.length === 0) return '';
  const sections = rules.map(
    (r) => `<rule_file path="${r.path.replace(/"/g, '')}">\n${r.content}\n</rule_file>`
  );
  return `\n\n<repo_instructions>\nFollow these project-level instructions automatically loaded from the repository:\n${sections.join('\n\n')}\n</repo_instructions>`;
}
