export type ExecutionMode = 'agent' | 'plan' | 'research' | 'chat';

export interface ModeSlashCommand {
  mode: ExecutionMode;
  command: string;
  aliases: string[];
  label: string;
  shortLabel: string;
  description: string;
}

export const MODE_SLASH_COMMANDS: ModeSlashCommand[] = [
  {
    mode: 'agent',
    command: 'agent',
    aliases: ['tools'],
    label: 'Agent Mode',
    shortLabel: 'Agent',
    description: 'Autonomous tools, commands & workspace edits',
  },
  {
    mode: 'plan',
    command: 'plan',
    aliases: ['planner'],
    label: 'Plan Mode',
    shortLabel: 'Plan',
    description: 'Read-only exploration & editable plan for approval',
  },
  {
    mode: 'research',
    command: 'research',
    aliases: ['deep-research', 'deepresearch', 'deepsearch', 'dr'],
    label: 'Deep Research',
    shortLabel: 'Research',
    description: 'Multi-source web search & cited synthesis report',
  },
  {
    mode: 'chat',
    command: 'chat',
    aliases: ['direct', 'direct-chat'],
    label: 'Direct Chat',
    shortLabel: 'Chat',
    description: 'Fast conversational replies without agent tools',
  },
];

const COMMAND_LOOKUP = new Map<string, ModeSlashCommand>();
for (const entry of MODE_SLASH_COMMANDS) {
  COMMAND_LOOKUP.set(entry.command.toLowerCase(), entry);
  for (const alias of entry.aliases) {
    COMMAND_LOOKUP.set(alias.toLowerCase(), entry);
  }
}

/**
 * Resolves the active execution mode from the three composer boolean flags.
 */
export function resolveActiveExecutionMode(flags: {
  agentMode: boolean;
  planMode: boolean;
  deepResearchMode: boolean;
}): ExecutionMode {
  if (flags.deepResearchMode) return 'research';
  if (flags.planMode) return 'plan';
  if (flags.agentMode) return 'agent';
  return 'chat';
}

/**
 * Filters built-in mode slash commands for the composer `/` autocomplete menu.
 */
export function matchModeSlashCommands(query: string): ModeSlashCommand[] {
  const q = (query || '').trim().toLowerCase();
  if (!q) return MODE_SLASH_COMMANDS;
  return MODE_SLASH_COMMANDS.filter(
    (entry) =>
      entry.command.includes(q) ||
      entry.label.toLowerCase().includes(q) ||
      entry.aliases.some((alias) => alias.includes(q))
  );
}

/**
 * Parses a leading mode slash command from a submitted prompt, such as:
 * - `/research` -> switch to Deep Research mode with empty remainder
 * - `/research Compare SQLite vs DuckDB` -> switch to Deep Research and send remainder
 * - `/plan Refactor auth middleware` -> switch to Plan Mode and send remainder
 * - `/agent Fix the failing tests` -> switch to Agent Mode and send remainder
 * - `/chat Explain monads` -> switch to Direct Chat and send remainder
 *
 * Returns `null` if the input does not begin with a recognized mode slash command
 * (allowing `/skill` invocations and normal prompts to pass through untouched).
 */
export function parseLeadingModeSlashCommand(input: string): {
  mode: ExecutionMode;
  command: string;
  remainder: string;
} | null {
  const trimmed = (input || '').trimStart();
  const match = trimmed.match(/^\/([a-z0-9-]+)(?:\s+([\s\S]*))?$/i);
  if (!match) return null;

  const token = match[1].toLowerCase();
  const entry = COMMAND_LOOKUP.get(token);
  if (!entry) return null;

  return {
    mode: entry.mode,
    command: token,
    remainder: (match[2] || '').trim(),
  };
}

export type WorkspaceToolTier = 'everyday' | 'developer';

export interface WorkspaceTierSlashCommand {
  tier: WorkspaceToolTier;
  command: string;
  aliases: string[];
  label: string;
  shortLabel: string;
  description: string;
}

export const WORKSPACE_TIER_SLASH_COMMANDS: WorkspaceTierSlashCommand[] = [
  {
    tier: 'everyday',
    command: 'everyday',
    aliases: ['lean', 'general', 'simple'],
    label: 'Everyday Mode',
    shortLabel: 'Everyday',
    description: 'Lean prompt with Python, web, artifacts & memory',
  },
  {
    tier: 'developer',
    command: 'developer',
    aliases: ['dev', 'coding', 'workspace'],
    label: 'Developer Mode',
    shortLabel: 'Developer',
    description: 'Full coding workspace, file editing & shell tools',
  },
];

const TIER_COMMAND_LOOKUP = new Map<string, WorkspaceTierSlashCommand>();
for (const entry of WORKSPACE_TIER_SLASH_COMMANDS) {
  TIER_COMMAND_LOOKUP.set(entry.command.toLowerCase(), entry);
  for (const alias of entry.aliases) {
    TIER_COMMAND_LOOKUP.set(alias.toLowerCase(), entry);
  }
}

/**
 * Filters built-in everyday/developer tool-tier slash commands for the composer `/` menu.
 */
export function matchWorkspaceTierSlashCommands(query: string): WorkspaceTierSlashCommand[] {
  const q = (query || '').trim().toLowerCase();
  if (!q) return WORKSPACE_TIER_SLASH_COMMANDS;
  return WORKSPACE_TIER_SLASH_COMMANDS.filter(
    (entry) =>
      entry.command.includes(q) ||
      entry.label.toLowerCase().includes(q) ||
      entry.aliases.some((alias) => alias.includes(q))
  );
}

/**
 * Parses a leading `/everyday` or `/developer` (or alias like `/dev`, `/lean`, `/workspace`)
 * slash command from a submitted prompt, returning the target tier and any trailing prompt text.
 */
export function parseLeadingWorkspaceTierSlashCommand(input: string): {
  tier: WorkspaceToolTier;
  command: string;
  remainder: string;
} | null {
  const trimmed = (input || '').trimStart();
  const match = trimmed.match(/^\/([a-z0-9-]+)(?:\s+([\s\S]*))?$/i);
  if (!match) return null;

  const token = match[1].toLowerCase();
  const entry = TIER_COMMAND_LOOKUP.get(token);
  if (!entry) return null;

  return {
    tier: entry.tier,
    command: token,
    remainder: (match[2] || '').trim(),
  };
}

/**
 * Removes a trailing `/...` slash query token from the composer draft after the user
 * picks a mode command from the `/` autocomplete popup.
 */
export function stripTrailingSlashToken(prompt: string): string {
  return (prompt || '').replace(/(?:^|\s)\/[a-z0-9-]*$/i, (m) => (m.startsWith(' ') ? ' ' : '')).trimStart();
}

export interface SlashSkillLike {
  id: string;
  slug: string;
  name: string;
  description: string;
  enabled?: boolean;
}

export interface ActionSlashCommand {
  action: 'image';
  command: string;
  aliases: string[];
  label: string;
  description: string;
}

export const ACTION_SLASH_COMMANDS: ActionSlashCommand[] = [
  {
    action: 'image',
    command: 'image',
    aliases: ['img', 'imagine'],
    label: 'Generate Image',
    description: 'Generate an image using your configured local or cloud backend',
  },
];

export type SlashSuggestion<TSkill extends SlashSkillLike = SlashSkillLike> =
  | { kind: 'mode'; command: ModeSlashCommand; score: number }
  | { kind: 'tier'; command: WorkspaceTierSlashCommand; score: number }
  | { kind: 'action'; command: ActionSlashCommand; score: number }
  | { kind: 'skill'; skill: TSkill; score: number };

export interface RankedSlashResult<TSkill extends SlashSkillLike = SlashSkillLike> {
  items: SlashSuggestion<TSkill>[];
  totalMatches: number;
  remainingCount: number;
}

function scoreCommandMatch(
  entry: Pick<ModeSlashCommand, 'command' | 'aliases' | 'label' | 'description'>,
  q: string
): number {
  const cmd = entry.command.toLowerCase();
  const label = entry.label.toLowerCase();
  const desc = entry.description.toLowerCase();
  const aliases = entry.aliases.map((a) => a.toLowerCase());

  if (cmd === q) return 120;
  if (aliases.includes(q)) return 112;
  if (cmd.startsWith(q)) return 100;
  if (aliases.some((a) => a.startsWith(q))) return 92;
  if (label.startsWith(q)) return 82;
  if (cmd.includes(q)) return 72;
  if (aliases.some((a) => a.includes(q)) || label.includes(q)) return 64;
  if (desc.includes(q)) return 44;
  return 0;
}

function scoreSkillMatch(skill: SlashSkillLike, q: string): number {
  const slug = skill.slug.toLowerCase();
  const name = skill.name.toLowerCase();
  const desc = (skill.description || '').toLowerCase();

  if (slug === q) return 118;
  if (slug.startsWith(q)) return 98;
  if (name.startsWith(q)) return 86;
  if (slug.includes(q)) return 70;
  if (name.includes(q)) return 62;
  if (desc.includes(q)) return 42;
  return 0;
}

const SUGGESTION_KIND_PRIORITY: Record<SlashSuggestion['kind'], number> = {
  mode: 0,
  tier: 1,
  action: 2,
  skill: 3,
};

/**
 * Ranks matching mode slash commands, workspace tool-tier commands, action commands, and enabled skills
 * into a single compact list capped to the top `limit` (default 3) suggestions.
 */
export function rankSlashSuggestions<TSkill extends SlashSkillLike>(
  query: string,
  modes: ModeSlashCommand[],
  skills: TSkill[],
  limit = 3,
  tierCommands: WorkspaceTierSlashCommand[] = [],
  actionCommands: ActionSlashCommand[] = []
): RankedSlashResult<TSkill> {
  const q = (query || '').trim().toLowerCase();
  const enabledSkills = skills.filter((s) => s.enabled !== false);

  if (!q) {
    const all: SlashSuggestion<TSkill>[] = [
      ...modes.map((command, idx) => ({
        kind: 'mode' as const,
        command,
        score: 100 - idx,
      })),
      ...tierCommands.map((command, idx) => ({
        kind: 'tier' as const,
        command,
        score: 75 - idx,
      })),
      ...actionCommands.map((command, idx) => ({
        kind: 'action' as const,
        command,
        score: 65 - idx,
      })),
      ...enabledSkills.map((skill, idx) => ({
        kind: 'skill' as const,
        skill,
        score: 50 - idx,
      })),
    ];
    const items = all.slice(0, Math.max(0, limit));
    return {
      items,
      totalMatches: all.length,
      remainingCount: Math.max(0, all.length - items.length),
    };
  }

  const scored: Array<{ suggestion: SlashSuggestion<TSkill>; order: number }> = [];
  let order = 0;

  for (const command of modes) {
    const score = scoreCommandMatch(command, q);
    if (score > 0) {
      scored.push({ suggestion: { kind: 'mode', command, score }, order: order++ });
    }
  }

  for (const command of tierCommands) {
    const score = scoreCommandMatch(command, q);
    if (score > 0) {
      scored.push({ suggestion: { kind: 'tier', command, score }, order: order++ });
    }
  }

  for (const command of actionCommands) {
    const score = scoreCommandMatch(command, q);
    if (score > 0) {
      scored.push({ suggestion: { kind: 'action', command, score }, order: order++ });
    }
  }

  for (const skill of enabledSkills) {
    const score = scoreSkillMatch(skill, q);
    if (score > 0) {
      scored.push({ suggestion: { kind: 'skill', skill, score }, order: order++ });
    }
  }

  scored.sort((a, b) => {
    if (b.suggestion.score !== a.suggestion.score) {
      return b.suggestion.score - a.suggestion.score;
    }
    if (a.suggestion.kind !== b.suggestion.kind) {
      return SUGGESTION_KIND_PRIORITY[a.suggestion.kind] - SUGGESTION_KIND_PRIORITY[b.suggestion.kind];
    }
    return a.order - b.order;
  });

  const items = scored.slice(0, Math.max(0, limit)).map((entry) => entry.suggestion);
  return {
    items,
    totalMatches: scored.length,
    remainingCount: Math.max(0, scored.length - items.length),
  };
}

