/**
 * Pure scheduling & loop-protection helpers for the autonomous agent runner:
 * 1. Partitions a model turn's tool calls into parallel-safe read-only batches
 *    and sequential mutation/interactive barriers while preserving exact wire order.
 * 2. Detects stuck loops (repeated identical failing calls, redundant identical reads
 *    within the same mutation epoch, in-turn duplicate reads, and long error streaks).
 */

export const PARALLEL_READ_ONLY_TOOLS: ReadonlySet<string> = new Set([
  'get_current_time',
  'list_files',
  'find_files',
  'read_file',
  'read_artifact',
  'search_code',
  'semantic_search',
  'code_intel',
  'repo_map',
  'get_diagnostics',
  'find_definition',
  'find_references',
  'list_terminals',
  'read_terminal',
  'web_search',
  'fetch_url',
  'search_images',
  'memory_read',
  'routine_list',
  'read_skill',
  'load_tool',
  'render_chessboard',
]);

export const STATE_MUTATING_TOOLS: ReadonlySet<string> = new Set([
  'write_file',
  'write_artifact',
  'patch_file',
  'patch_artifact',
  'delete_file',
  'run_command',
  'terminal',
  'start_terminal',
  'write_terminal',
  'stop_terminal',
  'inspect_browser',
  'memory_write',
  'memory_delete',
  'routine_create',
  'routine_update',
  'routine_delete',
  'write_skill',
  'delete_skill',
  'compact_context',
  'spawn_subagents',
]);

const NEVER_BLOCK_REPEAT_TOOLS: ReadonlySet<string> = new Set([
  'get_current_time',
  'ask_user',
  'terminal',
  'list_terminals',
  'read_terminal',
]);

export function isParallelReadOnlyTool(name: string): boolean {
  return PARALLEL_READ_ONLY_TOOLS.has(name);
}

export function isStateMutatingTool(name: string): boolean {
  return STATE_MUTATING_TOOLS.has(name) || name.startsWith('mcp__');
}

export interface ToolCallBatch<T extends { name: string }> {
  parallel: boolean;
  calls: T[];
}

/**
 * Groups contiguous runs of 2+ parallel-safe read-only tool calls into concurrent
 * batches while keeping single calls and all mutating/interactive/MCP tools as
 * sequential barriers. Preserves exact call order.
 */
export function partitionToolCallBatches<T extends { name: string }>(
  calls: readonly T[]
): ToolCallBatch<T>[] {
  const batches: ToolCallBatch<T>[] = [];
  let readBuffer: T[] = [];

  const flushReadBuffer = () => {
    if (readBuffer.length === 0) return;
    batches.push({
      parallel: readBuffer.length >= 2,
      calls: readBuffer,
    });
    readBuffer = [];
  };

  for (const call of calls) {
    if (isParallelReadOnlyTool(call.name)) {
      readBuffer.push(call);
    } else {
      flushReadBuffer();
      batches.push({ parallel: false, calls: [call] });
    }
  }
  flushReadBuffer();

  return batches;
}

/**
 * Executes async work over `items` with a bounded concurrency limit while
 * returning results in the exact original input order.
 */
export async function runWithConcurrencyLimit<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  if (items.length === 0) return [];
  const limit = Math.max(1, Math.min(items.length, Math.floor(concurrency)));
  const results = new Array<R>(items.length);
  let nextIndex = 0;

  const runWorker = async () => {
    while (true) {
      const idx = nextIndex;
      nextIndex += 1;
      if (idx >= items.length) return;
      results[idx] = await worker(items[idx], idx);
    }
  };

  await Promise.all(Array.from({ length: limit }, () => runWorker()));
  return results;
}

export interface DisplayableToolStepLike {
  status: 'pending' | 'awaiting_approval' | 'running' | 'completed' | 'rejected' | 'error';
  durationMs?: number;
  parallelBatchId?: string;
  parallelBatchDurationMs?: number;
}

export type ToolStepDisplayGroup<T extends DisplayableToolStepLike> =
  | {
      kind: 'single';
      step: T;
    }
  | {
      kind: 'parallel';
      batchId: string;
      steps: T[];
      wallDurationMs?: number;
      sumDurationMs: number;
      runningCount: number;
      completedCount: number;
      errorCount: number;
    };

/**
 * Groups contiguous runs of 2+ tool steps that share the same non-empty
 * `parallelBatchId` into a single parallel display group while preserving
 * singletons and sequential steps in exact chronological order.
 */
export function groupToolStepsForDisplay<T extends DisplayableToolStepLike>(
  steps: readonly T[]
): ToolStepDisplayGroup<T>[] {
  const groups: ToolStepDisplayGroup<T>[] = [];
  let idx = 0;

  while (idx < steps.length) {
    const current = steps[idx];
    const batchId = current.parallelBatchId?.trim();
    if (!batchId) {
      groups.push({ kind: 'single', step: current });
      idx += 1;
      continue;
    }

    let end = idx + 1;
    while (end < steps.length && steps[end].parallelBatchId?.trim() === batchId) {
      end += 1;
    }

    const slice = steps.slice(idx, end);
    if (slice.length < 2) {
      groups.push({ kind: 'single', step: current });
      idx = end;
      continue;
    }

    let runningCount = 0;
    let completedCount = 0;
    let errorCount = 0;
    let sumDurationMs = 0;
    let wallDurationMs: number | undefined;

    for (const s of slice) {
      if (s.status === 'running' || s.status === 'pending' || s.status === 'awaiting_approval') {
        runningCount += 1;
      } else if (s.status === 'completed') {
        completedCount += 1;
      } else if (s.status === 'error' || s.status === 'rejected') {
        errorCount += 1;
      }
      if (typeof s.durationMs === 'number' && Number.isFinite(s.durationMs)) {
        sumDurationMs += s.durationMs;
      }
      if (
        wallDurationMs === undefined &&
        typeof s.parallelBatchDurationMs === 'number' &&
        Number.isFinite(s.parallelBatchDurationMs)
      ) {
        wallDurationMs = s.parallelBatchDurationMs;
      }
    }

    groups.push({
      kind: 'parallel',
      batchId,
      steps: slice,
      wallDurationMs: runningCount === 0 ? wallDurationMs : undefined,
      sumDurationMs,
      runningCount,
      completedCount,
      errorCount,
    });
    idx = end;
  }

  return groups;
}

function canonicalizeValue(value: unknown, depth = 0): unknown {
  if (depth > 8 || value === null || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => canonicalizeValue(item, depth + 1));
  }
  const sorted: Record<string, unknown> = {};
  for (const key of Object.keys(value as Record<string, unknown>).sort()) {
    const v = (value as Record<string, unknown>)[key];
    if (v !== undefined) {
      sorted[key] = canonicalizeValue(v, depth + 1);
    }
  }
  return sorted;
}

export function buildToolCallSignature(
  name: string,
  args: Record<string, unknown>
): string {
  try {
    return `${name}:${JSON.stringify(canonicalizeValue(args || {}))}`;
  } catch {
    return `${name}:[unserializable]`;
  }
}

export interface LoopGuardDecision {
  action: 'allow' | 'block';
  reason?: string;
}

export interface LoopGuardRecordOutcome {
  hint?: string;
  mutated: boolean;
}

interface SignatureStats {
  failures: number;
  successes: number;
  rejections: number;
}

/**
 * Tracks per-turn & per-mutation-epoch tool execution patterns to catch stuck
 * models without blocking legitimate retries after workspace edits.
 */
export class ToolLoopGuard {
  private mutationEpoch = 0;
  private consecutiveErrors = 0;
  private epochStats = new Map<string, SignatureStats>();

  get currentMutationEpoch(): number {
    return this.mutationEpoch;
  }

  get currentConsecutiveErrors(): number {
    return this.consecutiveErrors;
  }

  bumpMutationEpoch(): void {
    this.mutationEpoch += 1;
    this.epochStats.clear();
  }

  /**
   * Evaluates whether a tool call should proceed or be short-circuited with a
   * corrective message back to the model.
   */
  checkBeforeExecution(
    name: string,
    args: Record<string, unknown>,
    turnSeenReadSignatures?: Set<string>
  ): LoopGuardDecision {
    if (NEVER_BLOCK_REPEAT_TOOLS.has(name)) {
      return { action: 'allow' };
    }

    const sig = buildToolCallSignature(name, args);
    const readOnly = isParallelReadOnlyTool(name);

    // 1. Deduplicate identical read-only calls emitted multiple times in the SAME turn
    if (readOnly && turnSeenReadSignatures) {
      if (turnSeenReadSignatures.has(sig)) {
        return {
          action: 'block',
          reason: `[Loop guard] Duplicate "${name}" call with identical arguments in the same turn was skipped. Use the result already returned in this turn.`,
        };
      }
      turnSeenReadSignatures.add(sig);
    }

    const stats = this.epochStats.get(sig);
    if (!stats) {
      return { action: 'allow' };
    }

    // 2. Identical call already failed 2+ times with no workspace mutation in between
    if (stats.failures >= 2) {
      return {
        action: 'block',
        reason: `[Loop guard] Tool "${name}" already failed ${stats.failures} times with identical arguments and no state changes in between. Do not repeat the exact same call — inspect the error/file carefully, change your arguments or approach, or explain the blocker to the user.`,
      };
    }

    // 3. Identical call already rejected by the user 2+ times in this epoch
    if (stats.rejections >= 2) {
      return {
        action: 'block',
        reason: `[Loop guard] Tool "${name}" with identical arguments was already rejected ${stats.rejections} times by the user. Respect the rejection and choose a different approach or respond to the user.`,
      };
    }

    // 4. Redundant read-only call repeated 3+ times with zero mutations in between
    if (readOnly && stats.successes >= 2) {
      return {
        action: 'block',
        reason: `[Loop guard] Read-only tool "${name}" already succeeded ${stats.successes} times with identical arguments and no workspace edits since. Reuse the earlier output or narrow/change your query instead of repeating the same read.`,
      };
    }

    return { action: 'allow' };
  }

  /**
   * Records a completed tool outcome, invalidating epoch duplicate caches after
   * successful state mutations and emitting corrective nudges on error streaks.
   */
  recordResult(
    name: string,
    args: Record<string, unknown>,
    status: 'completed' | 'error' | 'rejected' | 'pending' | 'running' | 'awaiting_approval',
    options?: { didMutate?: boolean }
  ): LoopGuardRecordOutcome {
    const sig = buildToolCallSignature(name, args);
    const stats = this.epochStats.get(sig) || { failures: 0, successes: 0, rejections: 0 };

    if (status === 'completed') {
      this.consecutiveErrors = 0;
      const mutated = options?.didMutate ?? isStateMutatingTool(name);
      if (mutated) {
        this.bumpMutationEpoch();
        return { mutated: true };
      }
      stats.successes += 1;
      this.epochStats.set(sig, stats);
      return { mutated: false };
    }

    if (status === 'rejected') {
      this.consecutiveErrors = 0;
      stats.rejections += 1;
      this.epochStats.set(sig, stats);
      return { mutated: false };
    }

    if (status !== 'error') {
      return { mutated: false };
    }

    // status === 'error'
    this.consecutiveErrors += 1;
    stats.failures += 1;
    this.epochStats.set(sig, stats);

    if (stats.failures === 2) {
      return {
        mutated: false,
        hint: `\n\n[Loop guard hint: "${name}" has now failed twice with the exact same arguments. Change your arguments or inspect the current file/state before retrying.]`,
      };
    }

    if (this.consecutiveErrors >= 4) {
      return {
        mutated: false,
        hint: `\n\n[Loop guard hint: ${this.consecutiveErrors} consecutive tool calls have failed. Step back, re-read the error messages and target files, or ask the user for clarification instead of guessing.]`,
      };
    }

    return { mutated: false };
  }
}
