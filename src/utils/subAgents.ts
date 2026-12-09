import type { AgentToolStep, SubAgentRunSummary, SubAgentStepTrace } from '../types/harness';
import { extractThinking } from './harnessParser';
import { truncateToolOutputSmart } from './contextBudget';

export const MAX_PARALLEL_SUBAGENTS = 3;
export const SUBAGENT_MAX_OUTPUT_CHARS = 2600;
export const SUBAGENT_DEFAULT_MAX_STEPS = 4;

export interface SubAgentTaskSpec {
  id: string;
  role: string;
  task: string;
  mode: 'readonly' | 'edit';
  model?: string;
}

export interface NormalizedSubAgentBatch {
  tasks: SubAgentTaskSpec[];
  cappedFrom?: number;
  error?: string;
}

/**
 * Normalizes and validates `spawn_subagents` arguments, supporting either a `tasks`
 * array (1 to 3 subtasks) or a single-task shorthand `{ role, task, mode?, model? }`.
 */
export function normalizeSubAgentTasks(
  args: Record<string, unknown>,
  options: { forceReadOnly?: boolean } = {}
): NormalizedSubAgentBatch {
  const rawList: unknown[] = Array.isArray(args.tasks)
    ? args.tasks
    : typeof args.task === 'string' && args.task.trim()
    ? [
        {
          role: args.role || 'Sub-Agent',
          task: args.task,
          mode: args.mode,
          model: args.model,
        },
      ]
    : [];

  if (rawList.length === 0) {
    return {
      tasks: [],
      error:
        'spawn_subagents requires a non-empty `tasks` array of 1 to 3 objects: [{ role, task, mode?: "readonly" | "edit", model?: string }].',
    };
  }

  const cappedFrom = rawList.length > MAX_PARALLEL_SUBAGENTS ? rawList.length : undefined;
  const sliced = rawList.slice(0, MAX_PARALLEL_SUBAGENTS);
  const tasks: SubAgentTaskSpec[] = [];

  for (let i = 0; i < sliced.length; i++) {
    const item = sliced[i];
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      return {
        tasks: [],
        error: `spawn_subagents task #${i + 1} must be an object with "role" and "task" strings.`,
      };
    }
    const rec = item as Record<string, unknown>;
    const task = typeof rec.task === 'string' ? rec.task.trim() : '';
    if (!task) {
      return {
        tasks: [],
        error: `spawn_subagents task #${i + 1} is missing a non-empty "task" description.`,
      };
    }
    const role =
      (typeof rec.role === 'string' && rec.role.trim()) ||
      `Sub-Agent ${i + 1}`;
    const rawMode = typeof rec.mode === 'string' ? rec.mode.trim().toLowerCase() : 'readonly';
    const requestedMode: 'readonly' | 'edit' = rawMode === 'edit' ? 'edit' : 'readonly';
    const mode: 'readonly' | 'edit' = options.forceReadOnly ? 'readonly' : requestedMode;
    const model =
      typeof rec.model === 'string' && rec.model.trim() ? rec.model.trim() : undefined;

    tasks.push({
      id: `sub-${Date.now()}-${i + 1}-${Math.random().toString(36).slice(2, 6)}`,
      role,
      task,
      mode,
      model,
    });
  }

  return { tasks, cappedFrom };
}

/**
 * Builds the isolated turn directive given to each spawned sub-agent so it stays
 * focused, respects its read-only/edit mode, and returns a concise summary.
 */
export function buildSubAgentDirective(spec: SubAgentTaskSpec): string {
  const modeRule =
    spec.mode === 'edit'
      ? 'You may inspect and edit workspace files directly as needed for your assigned subtask. Avoid touching unrelated files.'
      : 'You are in READ-ONLY mode. Do not attempt to edit files or run destructive commands.';
  return `<subagent_assignment role="${spec.role.replace(/"/g, '')}" mode="${spec.mode}">
You are an isolated Foundry sub-agent running in your own context window to assist the parent agent.
- ${modeRule}
- Do NOT try to spawn additional sub-agents.
- Complete your subtask thoroughly using available tools, then return a concise, high-signal final report (under ~350 words) with exact file paths, line numbers, findings, or edits made so the parent agent can synthesize your work without wasting context tokens.
</subagent_assignment>`;
}

/**
 * Extracts a concise human-readable target label from a sub-agent tool call's arguments.
 */
export function formatSubAgentToolTarget(
  _name: string,
  args: Record<string, unknown> | undefined
): string | undefined {
  if (!args) return undefined;
  const candidateKeys = [
    'path',
    'pattern',
    'query',
    'url',
    'command',
    'id',
    'name',
    'target',
    'source',
    'directory',
    'title',
  ];
  for (const key of candidateKeys) {
    const val = args[key];
    if (typeof val === 'string' && val.trim()) {
      const clean = val.trim().replace(/\s+/g, ' ');
      return clean.length > 56 ? `${clean.slice(0, 53)}...` : clean;
    }
  }
  return undefined;
}

/**
 * Converts a sub-agent's live tool steps into a compact trace list and identifies
 * the currently active tool (if any) for real-time UI visibility.
 */
export function extractSubAgentTrace(steps: readonly AgentToolStep[]): {
  activeTool?: string;
  steps: SubAgentStepTrace[];
} {
  const trace: SubAgentStepTrace[] = steps.map((s) => {
    const target = formatSubAgentToolTarget(s.name, s.arguments);
    return {
      id: s.id,
      name: s.name,
      ...(target ? { target } : {}),
      status: s.status,
      ...(s.durationMs !== undefined ? { durationMs: s.durationMs } : {}),
      ...(s.parallelBatchId ? { parallelBatchId: s.parallelBatchId } : {}),
      ...(s.parallelBatchDurationMs !== undefined
        ? { parallelBatchDurationMs: s.parallelBatchDurationMs }
        : {}),
    };
  });

  const activeSteps = trace.filter(
    (t) => t.status === 'running' || t.status === 'awaiting_approval'
  );
  const running = activeSteps[activeSteps.length - 1];
  const activeTool =
    activeSteps.length >= 2
      ? `Running ${activeSteps.length} tools in parallel`
      : running
      ? running.target
        ? `${running.name} · ${running.target}`
        : running.name
      : undefined;

  return { activeTool, steps: trace };
}

/**
 * Detects file paths modified by multiple parallel sub-agents in the same batch so
 * both the UI cards and parent agent report surface potential concurrent edit overlaps.
 */
export function detectSubAgentFileConflicts(
  summaries: readonly SubAgentRunSummary[]
): Map<string, string[]> {
  const pathToRoles = new Map<string, string[]>();
  for (const sub of summaries) {
    const uniquePaths = new Set(sub.modifiedFiles || []);
    for (const filePath of uniquePaths) {
      const list = pathToRoles.get(filePath) || [];
      list.push(sub.role);
      pathToRoles.set(filePath, list);
    }
  }
  const conflicts = new Map<string, string[]>();
  for (const [filePath, roles] of pathToRoles.entries()) {
    if (roles.length > 1) {
      conflicts.set(filePath, roles);
    }
  }
  return conflicts;
}

/**
 * Extracts clean final prose from a sub-agent reply and caps length to protect parent `num_ctx`.
 */
export function summarizeSubAgentOutput(
  rawText: string,
  maxChars = SUBAGENT_MAX_OUTPUT_CHARS
): string {
  const { body } = extractThinking(rawText || '', { isFinal: true });
  const cleaned = body.trim();
  if (!cleaned) return '(Sub-agent returned no text output.)';
  return truncateToolOutputSmart(cleaned, {
    maxChars,
    headRatio: 0.72,
    hint: 'Sub-agent summary truncated to conserve parent context.',
  });
}

/**
 * Formats parallel sub-agent outcomes into a compact structured report returned to the parent agent.
 */
export function formatSubAgentBatchReport(
  summaries: SubAgentRunSummary[],
  cappedFrom?: number
): string {
  const header = cappedFrom
    ? `Executed ${summaries.length} parallel sub-agents (capped from ${cappedFrom} to max ${MAX_PARALLEL_SUBAGENTS}):`
    : `Executed ${summaries.length} parallel sub-agent${summaries.length === 1 ? '' : 's'}:`;

  const conflicts = detectSubAgentFileConflicts(summaries);
  const conflictBanner =
    conflicts.size > 0
      ? `\n\n[Parallel Edit Overlap Warning: multiple sub-agents modified ${Array.from(conflicts.entries())
          .map(([filePath, roles]) => `"${filePath}" (${roles.join(', ')})`)
          .join('; ')}. Inspect the final file content before continuing.]`
      : '';

  const sections = summaries.map((sub, idx) => {
    const statusLabel = sub.status === 'completed' ? 'COMPLETED' : 'ERROR';
    const meta = [
      sub.mode,
      sub.model ? `model: ${sub.model}` : '',
      `${sub.toolCount} tool call${sub.toolCount === 1 ? '' : 's'}`,
      sub.modifiedFiles && sub.modifiedFiles.length > 0
        ? `edited: ${sub.modifiedFiles.join(', ')}`
        : '',
      sub.durationMs !== undefined ? `${(sub.durationMs / 1000).toFixed(1)}s` : '',
    ]
      .filter(Boolean)
      .join(' · ');
    return `### ${idx + 1}. ${sub.role} [${statusLabel}] (${meta})\n${sub.summary || '(no output)'}`;
  });

  return `${header}${conflictBanner}\n\n${sections.join('\n\n')}`;
}
