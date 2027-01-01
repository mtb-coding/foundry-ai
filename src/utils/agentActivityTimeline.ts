import type {
  AgentRound,
  AgentToolStep,
  AskUserQuestionItem,
  ChatMessage,
} from '../types/harness';
import { parseAssistantResponse } from './harnessParser';

export type ActivityStepCategory =
  | 'command'
  | 'read'
  | 'edit'
  | 'write'
  | 'delete'
  | 'search'
  | 'memory'
  | 'web'
  | 'attach'
  | 'skill'
  | 'routine'
  | 'subagent'
  | 'verify'
  | 'question'
  | 'steering'
  | 'other';

export interface ActivityThinkingEntry {
  kind: 'thinking';
  id: string;
  text: string;
  headline: string;
  isExpandable: boolean;
  isLive: boolean;
}

export interface ActivityNoteEntry {
  kind: 'note';
  id: string;
  text: string;
}

export interface ActivityStepEntry {
  kind: 'step';
  id: string;
  step: AgentToolStep;
  category: ActivityStepCategory;
  label: string;
  detail: string;
  liveProgress: string;
  filePathTarget?: string;
  artifactIdTarget?: string;
}

export type AgentActivityEntry =
  | ActivityThinkingEntry
  | ActivityNoteEntry
  | ActivityStepEntry;

export interface BuildAgentActivityParams {
  rounds?: AgentRound[];
  steps: AgentToolStep[];
  liveThinking?: string;
  isThinkingNow?: boolean;
  isStreaming?: boolean;
}

export interface AgentActivityHeaderSummary {
  title: string;
  isActive: boolean;
  stepCount: number;
  totalDurationMs: number;
  verifyStatus: 'passed' | 'failed' | 'running' | null;
  subAgentCount: number;
  hasPendingApproval: boolean;
  hasPendingClarification: boolean;
}

function joinThinkingParts(...parts: Array<string | null | undefined>): string {
  const seen: string[] = [];
  for (const part of parts) {
    const trimmed = part?.trim();
    if (!trimmed) continue;
    if (!seen.includes(trimmed)) {
      seen.push(trimmed);
    }
  }
  return seen.join('\n\n');
}

function truncateText(text: string, maxLen: number): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, Math.max(1, maxLen - 1)).trimEnd()}…`;
}

export function extractThinkingHeadline(text: string): {
  headline: string;
  isExpandable: boolean;
} {
  const normalized = text.replace(/\r\n/g, '\n').trim();
  if (!normalized) {
    return { headline: 'Thinking', isExpandable: false };
  }

  const lines = normalized
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);

  const firstRawLine = lines[0] || normalized;
  const cleanedLine = firstRawLine
    .replace(/^#{1,6}\s+/, '')
    .replace(/^[-*+•]\s+/, '')
    .replace(/^\d+\.\s+/, '')
    .replace(/^\*\*(.+?)\*\*[:.]?\s*$/, '$1')
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .trim();

  // If the first line is a long paragraph, take its first sentence for a crisp summary
  let candidate = cleanedLine || firstRawLine;
  if (candidate.length > 105) {
    const sentenceMatch = candidate.match(/^(.{20,105}?[.!?])(?:\s|$)/);
    if (sentenceMatch?.[1]) {
      candidate = sentenceMatch[1].trim();
    } else {
      candidate = truncateText(candidate, 100);
    }
  }

  const hasMultipleLines = lines.length > 1;
  const isLongerThanHeadline = normalized.replace(/\s+/g, ' ').length > candidate.length + 12;
  const isExpandable = hasMultipleLines || isLongerThanHeadline;

  return {
    headline: candidate,
    isExpandable,
  };
}

function extractHostname(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return truncateText(url, 48);
  }
}

function extractArtifactIdFromStep(step: AgentToolStep): string | undefined {
  const outputId = step.output?.match(/\(id:\s*([^,)]+)/)?.[1]?.trim();
  if (outputId) return outputId;
  const args = step.arguments || {};
  const candidates = [args.id, args.artifact, args.artifact_id, args.title];
  for (const c of candidates) {
    if (typeof c === 'string' && c.trim() && c.trim() !== '*') {
      return c.trim();
    }
  }
  return undefined;
}

export function describeToolStep(step: AgentToolStep): {
  category: ActivityStepCategory;
  label: string;
  detail: string;
  liveProgress: string;
  filePathTarget?: string;
  artifactIdTarget?: string;
} {
  const args = step.arguments || {};
  const isRunning = step.status === 'running';
  const isError = step.status === 'error';
  const isRejected = step.status === 'rejected';
  const isAwaiting = step.status === 'awaiting_approval';
  const liveProgress =
    isRunning && typeof args._liveProgress === 'string' ? args._liveProgress.trim() : '';

  const strArg = (...keys: string[]): string => {
    for (const k of keys) {
      const val = args[k];
      if (typeof val === 'string' && val.trim()) return val.trim();
    }
    return '';
  };

  switch (step.name) {
    case 'run_command': {
      const cmd = strArg('command');
      return {
        category: 'command',
        label: isRunning
          ? 'Running command'
          : isAwaiting
          ? 'Confirm command'
          : isRejected
          ? 'Rejected command'
          : isError
          ? 'Command failed'
          : 'Ran a command',
        detail: cmd ? truncateText(cmd, 68) : '',
        liveProgress,
      };
    }

    case 'run_python': {
      const title = strArg('title');
      const firstLine = strArg('code')
        .split('\n')
        .map((l) => l.trim())
        .find((l) => l && !l.startsWith('#'));
      return {
        category: 'command',
        label: isRunning
          ? 'Running Python'
          : isError
          ? 'Python failed'
          : 'Ran Python',
        detail: title ? truncateText(title, 68) : firstLine ? truncateText(firstLine, 68) : 'Computation',
        liveProgress,
      };
    }

    case 'read_file': {
      const path = strArg('path');
      return {
        category: 'read',
        label: isRunning ? 'Reading' : isError ? 'Failed to read' : 'Read',
        detail: path,
        liveProgress,
        filePathTarget: path || undefined,
      };
    }

    case 'list_files':
    case 'find_files': {
      const target = strArg('directory', 'pattern', 'path');
      return {
        category: 'read',
        label: isRunning ? 'Listing files' : 'Listed files',
        detail: target ? (step.name === 'list_files' && !target.endsWith('/') ? `${target}/` : target) : '',
        liveProgress,
      };
    }

    case 'write_file': {
      const path = strArg('path');
      return {
        category: 'write',
        label: isRunning ? 'Writing' : isError ? 'Failed writing' : 'Wrote',
        detail: path,
        liveProgress,
        filePathTarget: path || undefined,
      };
    }

    case 'patch_file': {
      const path = strArg('path');
      return {
        category: 'edit',
        label: isRunning
          ? 'Editing'
          : isAwaiting
          ? 'Confirm edit'
          : isRejected
          ? 'Rejected edit'
          : isError
          ? 'Edit failed'
          : 'Edited',
        detail: path,
        liveProgress,
        filePathTarget: path || undefined,
      };
    }

    case 'delete_file': {
      const path = strArg('path');
      return {
        category: 'delete',
        label: isRunning
          ? 'Deleting'
          : isAwaiting
          ? 'Confirm delete'
          : isRejected
          ? 'Rejected delete'
          : isError
          ? 'Delete failed'
          : 'Deleted',
        detail: path,
        liveProgress,
      };
    }

    case 'write_artifact': {
      const title = strArg('title', 'id', 'artifact');
      return {
        category: 'write',
        label: isRunning ? 'Writing artifact' : isError ? 'Artifact write failed' : 'Created artifact',
        detail: title,
        liveProgress,
        artifactIdTarget: extractArtifactIdFromStep(step),
      };
    }

    case 'patch_artifact': {
      const id = strArg('id', 'artifact', 'artifact_id', 'title');
      return {
        category: 'edit',
        label: isRunning
          ? 'Updating artifact'
          : isAwaiting
          ? 'Confirm artifact edit'
          : isError
          ? 'Artifact edit failed'
          : 'Updated artifact',
        detail: id,
        liveProgress,
        artifactIdTarget: extractArtifactIdFromStep(step),
      };
    }

    case 'read_artifact': {
      const id = strArg('id', 'artifact', 'artifact_id');
      return {
        category: 'read',
        label: isRunning ? 'Reading artifact' : id && id !== '*' ? 'Read artifact' : 'Listed artifacts',
        detail: id && id !== '*' ? id : '',
        liveProgress,
        artifactIdTarget: id && id !== '*' ? id : undefined,
      };
    }

    case 'search_code':
    case 'semantic_search':
    case 'grep_search': {
      const query = strArg('query', 'pattern');
      return {
        category: 'search',
        label: isRunning ? 'Searching code' : 'Searched code',
        detail: query ? `"${truncateText(query, 56)}"` : '',
        liveProgress,
      };
    }

    case 'memory_read':
    case 'read_memory':
    case 'list_memory': {
      const target = strArg('key', 'title', 'path', 'query', 'target');
      return {
        category: 'memory',
        label: isRunning ? 'Recalling memory' : 'Recalled memory',
        detail: target,
        liveProgress,
      };
    }

    case 'memory_write':
    case 'save_memory': {
      const target = strArg('title', 'key', 'path');
      return {
        category: 'memory',
        label: isRunning ? 'Saving memory' : 'Saved memory',
        detail: target,
        liveProgress,
      };
    }

    case 'memory_delete': {
      const target = strArg('target', 'title', 'key', 'id');
      return {
        category: 'memory',
        label: isRunning ? 'Removing memory' : 'Removed memory',
        detail: target,
        liveProgress,
      };
    }

    case 'web_search': {
      const query = strArg('query');
      return {
        category: 'web',
        label: isRunning ? 'Searching the web' : 'Searched the web',
        detail: query ? `"${truncateText(query, 56)}"` : '',
        liveProgress,
      };
    }

    case 'fetch_url': {
      const url = strArg('url');
      return {
        category: 'web',
        label: isRunning ? 'Reading page' : 'Read page',
        detail: url ? extractHostname(url) : '',
        liveProgress,
      };
    }

    case 'search_images': {
      const query = strArg('query');
      return {
        category: 'web',
        label: isRunning ? 'Searching images' : 'Searched images',
        detail: query ? `"${truncateText(query, 50)}"` : '',
        liveProgress,
      };
    }

    case 'read_image': {
      const target = strArg('source', 'path', 'url');
      return {
        category: 'read',
        label: isRunning ? 'Inspecting image' : 'Inspected image',
        detail: truncateText(target, 56),
        liveProgress,
      };
    }

    case 'attach_file': {
      const target = strArg('name', 'filename', 'path', 'artifact_id');
      return {
        category: 'attach',
        label: isRunning ? 'Sharing file' : 'Shared file',
        detail: target,
        liveProgress,
        filePathTarget: typeof args.path === 'string' && args.path.trim() ? args.path.trim() : undefined,
      };
    }

    case 'auto_verify': {
      const cmd = strArg('command');
      const attempt = typeof args.attempt === 'number' ? args.attempt : null;
      const maxAttempts = typeof args.maxAttempts === 'number' ? args.maxAttempts : null;
      const detail = cmd
        ? attempt && maxAttempts
          ? `${truncateText(cmd, 48)} (${attempt}/${maxAttempts})`
          : truncateText(cmd, 56)
        : '';
      return {
        category: 'verify',
        label: isRunning
          ? 'Verifying workspace'
          : isError
          ? 'Verification failed'
          : 'Verified workspace',
        detail,
        liveProgress,
      };
    }

    case 'spawn_subagents': {
      const count = step.subAgents?.length ?? (Array.isArray(args.tasks) ? args.tasks.length : 0);
      const roles =
        step.subAgents && step.subAgents.length > 0
          ? step.subAgents.map((s) => s.role).join(', ')
          : strArg('role');
      return {
        category: 'subagent',
        label: isRunning
          ? count > 0
            ? `Running ${count} sub-agent${count === 1 ? '' : 's'}`
            : 'Running sub-agents'
          : count > 0
          ? `Ran ${count} sub-agent${count === 1 ? '' : 's'}`
          : 'Ran sub-agents',
        detail: roles ? truncateText(roles, 56) : '',
        liveProgress,
      };
    }

    case 'ask_user': {
      const title = strArg('title');
      const rawQuestions = Array.isArray(args.questions) ? args.questions : [];
      const qCount = step.askUserQuestions?.length || rawQuestions.length;
      const askLabel =
        qCount === 1
          ? 'Asked a question'
          : qCount > 1
          ? `Asked ${qCount} questions`
          : 'Asked clarifying questions';

      if (isAwaiting) {
        return {
          category: 'question',
          label: askLabel,
          detail: 'waiting for your response',
          liveProgress,
        };
      }

      if (isRejected) {
        return {
          category: 'question',
          label: askLabel,
          detail: 'skipped',
          liveProgress,
        };
      }

      const answeredCount = step.askUserAnswers
        ? Object.values(step.askUserAnswers).filter((v) => typeof v === 'string' && v.trim().length > 0).length
        : 0;

      const detail =
        answeredCount > 0
          ? answeredCount === 1
            ? 'received 1 answer'
            : `received ${answeredCount} answers`
          : step.askUserAnswers
          ? 'skipped'
          : title || 'received answers';

      return {
        category: 'question',
        label: askLabel,
        detail,
        liveProgress,
      };
    }

    case 'load_tool': {
      const target = strArg('name', 'tool', 'tool_name');
      return {
        category: 'other',
        label: isRunning ? 'Loading tool' : 'Loaded tool',
        detail: target === '*' ? 'optional tools' : truncateText(target, 56),
        liveProgress,
      };
    }

    case 'render_chessboard': {
      const title = strArg('title');
      const plyCount = step.chessboard?.history ? step.chessboard.history.length - 1 : 0;
      const status = step.chessboard?.statusLabel || '';
      const summaryDetail = title
        ? truncateText(title, 56)
        : plyCount > 0
        ? `${plyCount} ${plyCount === 1 ? 'ply' : 'plies'}${status ? ` · ${status}` : ''}`
        : status || '';
      return {
        category: 'attach',
        label: isRunning ? 'Rendering chessboard' : 'Rendered chessboard',
        detail: summaryDetail,
        liveProgress,
      };
    }

    case 'read_skill': {
      const name = strArg('name');
      return {
        category: 'skill',
        label: isRunning ? 'Loading skill' : name && name !== '*' ? 'Loaded skill' : 'Listed skills',
        detail: name && name !== '*' ? `/${name.replace(/^\/+/, '')}` : '',
        liveProgress,
      };
    }

    case 'write_skill': {
      const slug = strArg('slug', 'target', 'name');
      return {
        category: 'skill',
        label: isRunning ? 'Saving skill' : 'Saved skill',
        detail: slug ? (slug.startsWith('/') ? slug : `/${slug}`) : '',
        liveProgress,
      };
    }

    case 'delete_skill': {
      const target = strArg('target');
      return {
        category: 'skill',
        label: isRunning ? 'Deleting skill' : 'Deleted skill',
        detail: target ? `/${target.replace(/^\/+/, '')}` : '',
        liveProgress,
      };
    }

    case 'routine_list':
    case 'routine_create':
    case 'routine_update':
    case 'routine_delete': {
      const target = strArg('name', 'target');
      const verbMap: Record<string, string> = {
        routine_list: isRunning ? 'Listing routines' : 'Listed routines',
        routine_create: isRunning ? 'Creating routine' : 'Created routine',
        routine_update: isRunning ? 'Updating routine' : 'Updated routine',
        routine_delete: isRunning ? 'Deleting routine' : 'Deleted routine',
      };
      return {
        category: 'routine',
        label: verbMap[step.name] || 'Updated routine',
        detail: target,
        liveProgress,
      };
    }

    case 'user_steering': {
      const note = strArg('note');
      return {
        category: 'steering',
        label: 'Steering note',
        detail: truncateText(note, 84),
        liveProgress,
      };
    }

    case 'synthesize_now': {
      return {
        category: 'steering',
        label: 'Synthesizing early',
        detail: 'Stopped research on user request',
        liveProgress,
      };
    }

    case 'preparing_tool_call': {
      return {
        category: 'other',
        label: 'Preparing tool call',
        detail: '',
        liveProgress,
      };
    }

    case 'inspect_browser': {
      const url = strArg('url');
      return {
        category: 'web',
        label: isRunning ? 'Inspecting browser' : isAwaiting ? 'Confirm browser inspect' : 'Inspected browser',
        detail: url ? truncateText(url, 56) : '',
        liveProgress,
      };
    }

    case 'get_current_time': {
      return {
        category: 'other',
        label: 'Checked current time',
        detail: '',
        liveProgress,
      };
    }

    default: {
      const humanized = step.name
        .replace(/^mcp__/, '')
        .replace(/__/g, ' ')
        .replace(/_/g, ' ')
        .trim();
      const target = strArg('path', 'url', 'query', 'command', 'target', 'name', 'id');
      return {
        category: 'other',
        label: isRunning
          ? `Running ${humanized}`
          : isAwaiting
          ? `Confirm ${humanized}`
          : `Ran ${humanized}`,
        detail: target ? truncateText(target, 56) : '',
        liveProgress,
      };
    }
  }
}

function makeStepEntry(step: AgentToolStep): ActivityStepEntry {
  const described = describeToolStep(step);
  return {
    kind: 'step',
    id: `step-${step.id}`,
    step,
    ...described,
  };
}

export function buildAgentActivityTimeline(
  params: BuildAgentActivityParams
): AgentActivityEntry[] {
  const { rounds = [], steps, liveThinking, isThinkingNow = false } = params;
  const entries: AgentActivityEntry[] = [];
  const stepById = new Map<string, AgentToolStep>();
  for (const s of steps) {
    stepById.set(s.id, s);
  }

  const seenStepIds = new Set<string>();
  let lastRoundThinking = '';

  rounds.forEach((round, roundIdx) => {
    const roundParsed = round.text
      ? parseAssistantResponse(round.text, { isFinal: true })
      : null;
    const roundThinking = joinThinkingParts(round.thinking, roundParsed?.thinking);

    if (roundThinking) {
      lastRoundThinking = roundThinking;
      const { headline, isExpandable } = extractThinkingHeadline(roundThinking);
      entries.push({
        kind: 'thinking',
        id: `round-${roundIdx}-thinking`,
        text: roundThinking,
        headline,
        isExpandable,
        isLive: false,
      });
    }

    if (roundParsed) {
      const noteText = roundParsed.segments
        .filter((seg): seg is { kind: 'text'; text: string } => seg.kind === 'text')
        .map((seg) => seg.text.trim())
        .filter(Boolean)
        .join('\n\n')
        .trim();
      if (noteText) {
        entries.push({
          kind: 'note',
          id: `round-${roundIdx}-note`,
          text: noteText,
        });
      }
    }

    for (const sid of round.stepIds) {
      if (seenStepIds.has(sid)) continue;
      const step = stepById.get(sid);
      if (!step) continue;
      seenStepIds.add(sid);
      entries.push(makeStepEntry(step));
    }
  });

  const cleanLiveThinking = liveThinking?.trim() || '';
  const unassignedSteps = steps.filter((s) => !seenStepIds.has(s.id));

  // Avoid duplicating liveThinking if the exact same text was just pushed into the last round
  const isDuplicateOfLastRound =
    Boolean(cleanLiveThinking) &&
    cleanLiveThinking === lastRoundThinking &&
    !isThinkingNow;

  if (cleanLiveThinking && !isDuplicateOfLastRound) {
    const { headline, isExpandable } = extractThinkingHeadline(cleanLiveThinking);
    entries.push({
      kind: 'thinking',
      id: 'live-thinking',
      text: cleanLiveThinking,
      headline,
      isExpandable,
      isLive: Boolean(isThinkingNow),
    });
  } else if (isThinkingNow && !cleanLiveThinking) {
    entries.push({
      kind: 'thinking',
      id: 'live-thinking-empty',
      text: '',
      headline: 'Thinking...',
      isExpandable: false,
      isLive: true,
    });
  }

  for (const step of unassignedSteps) {
    entries.push(makeStepEntry(step));
  }

  return entries;
}

export interface AgentActivityBlock {
  kind: 'activity';
  id: string;
  entries: AgentActivityEntry[];
  isActiveGroup: boolean;
}

export interface AgentContentBlock {
  kind: 'content';
  id: string;
  text: string;
  isCurrent: boolean;
}

export type AgentTurnBlock = AgentActivityBlock | AgentContentBlock;

export interface BuildAgentTurnBlocksParams {
  rounds?: AgentRound[];
  steps: AgentToolStep[];
  currentContent: string;
  liveThinking?: string;
  isThinkingNow?: boolean;
  isStreaming?: boolean;
}

function hasVisibleParsedContent(rawText: string, isFinal: boolean): {
  hasVisible: boolean;
  hasStructuredTags: boolean;
} {
  if (!rawText.trim()) {
    return { hasVisible: false, hasStructuredTags: false };
  }
  const parsed = parseAssistantResponse(rawText, { isFinal });
  let hasVisible = false;
  let hasStructuredTags = false;
  for (const seg of parsed.segments) {
    if (seg.kind === 'text') {
      if (seg.text.trim().length > 0) hasVisible = true;
    } else {
      hasVisible = true;
      hasStructuredTags = true;
    }
  }
  return { hasVisible, hasStructuredTags };
}

/**
 * Segments an assistant turn into alternating unified activity boxes (contiguous
 * thinking + tool steps) and regular user-facing markdown/content blocks.
 *
 * - When a model does all reasoning & tool calls before answering, this produces
 *   a single unified activity block followed by the final content block.
 * - When a model outputs regular text between tool/reasoning loops, each piece of
 *   regular text stays directly visible in the chat stream (never hidden inside a
 *   collapsed box), while contiguous reasoning/tools around it stay unified.
 */
export function buildAgentTurnBlocks(
  params: BuildAgentTurnBlocksParams
): AgentTurnBlock[] {
  const {
    rounds = [],
    steps,
    currentContent,
    liveThinking,
    isThinkingNow = false,
    isStreaming = false,
  } = params;

  const blocks: AgentTurnBlock[] = [];
  const stepById = new Map<string, AgentToolStep>();
  for (const s of steps) {
    stepById.set(s.id, s);
  }

  const seenStepIds = new Set<string>();
  let pendingEntries: AgentActivityEntry[] = [];
  let activityGroupIndex = 0;
  let lastRoundThinking = '';
  let lastRoundVisibleText = '';

  const flushActivity = (isActiveGroup: boolean) => {
    if (pendingEntries.length === 0) return;
    blocks.push({
      kind: 'activity',
      id: `activity-group-${activityGroupIndex++}`,
      entries: pendingEntries,
      isActiveGroup,
    });
    pendingEntries = [];
  };

  rounds.forEach((round, roundIdx) => {
    const roundParsed = round.text
      ? parseAssistantResponse(round.text, { isFinal: true })
      : null;
    const roundThinking = joinThinkingParts(round.thinking, roundParsed?.thinking);

    if (roundThinking) {
      lastRoundThinking = roundThinking;
      const { headline, isExpandable } = extractThinkingHeadline(roundThinking);
      pendingEntries.push({
        kind: 'thinking',
        id: `round-${roundIdx}-thinking`,
        text: roundThinking,
        headline,
        isExpandable,
        isLive: false,
      });
    }

    const roundVisibility = hasVisibleParsedContent(round.text || '', true);
    if (roundVisibility.hasVisible) {
      flushActivity(false);
      lastRoundVisibleText = (round.text || '').trim();
      blocks.push({
        kind: 'content',
        id: `round-${roundIdx}-content`,
        text: round.text,
        isCurrent: false,
      });
    }

    for (const sid of round.stepIds) {
      if (seenStepIds.has(sid)) continue;
      const step = stepById.get(sid);
      if (!step) continue;
      seenStepIds.add(sid);
      pendingEntries.push(makeStepEntry(step));
    }
  });

  const cleanLiveThinking = liveThinking?.trim() || '';
  const unassignedSteps = steps.filter((s) => !seenStepIds.has(s.id));

  const isDuplicateOfLastRoundThinking =
    Boolean(cleanLiveThinking) &&
    cleanLiveThinking === lastRoundThinking &&
    !isThinkingNow;

  if (cleanLiveThinking && !isDuplicateOfLastRoundThinking) {
    const { headline, isExpandable } = extractThinkingHeadline(cleanLiveThinking);
    pendingEntries.push({
      kind: 'thinking',
      id: 'live-thinking',
      text: cleanLiveThinking,
      headline,
      isExpandable,
      isLive: Boolean(isThinkingNow),
    });
  } else if (isThinkingNow && !cleanLiveThinking) {
    pendingEntries.push({
      kind: 'thinking',
      id: 'live-thinking-empty',
      text: '',
      headline: 'Thinking...',
      isExpandable: false,
      isLive: true,
    });
  }

  const currentVisibility = hasVisibleParsedContent(currentContent, !isStreaming);
  const isDuplicateOfLastRoundText =
    Boolean(lastRoundVisibleText) &&
    currentContent.trim() === lastRoundVisibleText;
  const showCurrentContent =
    currentVisibility.hasVisible && !isDuplicateOfLastRoundText;

  // If the current round already streamed regular prose (without XML artifact/file tags)
  // and is now actively executing a tool call, keep that prose above the new tool call
  // so nothing jumps when the round completes and is pushed into `rounds`.
  const hasActiveToolAfterCurrentProse =
    showCurrentContent &&
    !currentVisibility.hasStructuredTags &&
    unassignedSteps.some(
      (s) => s.status === 'running' || s.status === 'awaiting_approval'
    );

  if (hasActiveToolAfterCurrentProse) {
    flushActivity(false);
    blocks.push({
      kind: 'content',
      id: 'current-content',
      text: currentContent,
      isCurrent: true,
    });
    for (const step of unassignedSteps) {
      pendingEntries.push(makeStepEntry(step));
    }
    flushActivity(Boolean(isStreaming));
  } else {
    for (const step of unassignedSteps) {
      pendingEntries.push(makeStepEntry(step));
    }
    const isLastActivityActive =
      Boolean(isStreaming) &&
      (Boolean(isThinkingNow) ||
        unassignedSteps.some(
          (s) => s.status === 'running' || s.status === 'awaiting_approval'
        ) ||
        !showCurrentContent);
    flushActivity(isLastActivityActive);

    if (showCurrentContent) {
      blocks.push({
        kind: 'content',
        id: 'current-content',
        text: currentContent,
        isCurrent: true,
      });
    }
  }

  return blocks;
}

function pluralize(count: number, singular: string, plural?: string): string {
  return count === 1 ? singular : plural || `${singular}s`;
}

function buildNaturalStepSummary(stepEntries: ActivityStepEntry[]): string {
  const counts: Record<ActivityStepCategory, number> = {
    command: 0,
    read: 0,
    edit: 0,
    write: 0,
    delete: 0,
    search: 0,
    memory: 0,
    web: 0,
    attach: 0,
    skill: 0,
    routine: 0,
    subagent: 0,
    verify: 0,
    question: 0,
    steering: 0,
    other: 0,
  };

  let subAgentTotal = 0;
  let pythonCount = 0;

  for (const entry of stepEntries) {
    if (entry.step.name === 'preparing_tool_call') continue;
    if (entry.step.name === 'run_python') {
      pythonCount += 1;
      continue;
    }
    counts[entry.category] += 1;
    if (entry.category === 'subagent') {
      subAgentTotal += entry.step.subAgents?.length || 1;
    }
  }

  const clauses: string[] = [];

  if (pythonCount > 0) {
    clauses.push(
      pythonCount === 1 ? 'ran Python' : `ran ${pythonCount} Python scripts`
    );
  }
  if (counts.command > 0) {
    clauses.push(
      counts.command === 1 ? 'ran a command' : `ran ${counts.command} commands`
    );
  }
  const writeAndEdit = counts.write + counts.edit;
  if (writeAndEdit > 0) {
    if (counts.edit === 0 && counts.write > 0) {
      clauses.push(
        counts.write === 1 ? 'wrote a file' : `wrote ${counts.write} files`
      );
    } else {
      clauses.push(
        writeAndEdit === 1 ? 'edited a file' : `edited ${writeAndEdit} files`
      );
    }
  }
  if (counts.memory > 0) {
    clauses.push(counts.memory === 1 ? 'read memory' : `used memory (${counts.memory})`);
  }
  if (counts.attach > 0) {
    clauses.push(counts.attach === 1 ? 'shared a file' : 'shared files');
  }
  if (counts.read > 0) {
    clauses.push(counts.read === 1 ? 'read a file' : `read ${counts.read} files`);
  }
  if (counts.search > 0) {
    clauses.push(
      counts.search === 1 ? 'searched code' : `ran ${counts.search} searches`
    );
  }
  if (counts.delete > 0) {
    clauses.push(
      counts.delete === 1 ? 'deleted a file' : `deleted ${counts.delete} files`
    );
  }
  if (counts.web > 0) {
    clauses.push(counts.web === 1 ? 'checked the web' : `checked ${counts.web} web sources`);
  }
  if (counts.subagent > 0) {
    clauses.push(
      `ran ${subAgentTotal} ${pluralize(subAgentTotal, 'sub-agent')}`
    );
  }
  if (counts.skill > 0) {
    clauses.push(counts.skill === 1 ? 'used a skill' : `used ${counts.skill} skills`);
  }
  if (counts.routine > 0) {
    clauses.push(counts.routine === 1 ? 'updated a routine' : 'updated routines');
  }
  if (counts.verify > 0 && clauses.length === 0) {
    clauses.push('verified workspace');
  }
  if (counts.question > 0 && clauses.length < 3) {
    clauses.push(counts.question === 1 ? 'asked clarifying questions' : `asked ${counts.question} sets of questions`);
  }
  if (counts.other > 0 && clauses.length < 3) {
    clauses.push(counts.other === 1 ? 'ran a tool' : `ran ${counts.other} tools`);
  }

  if (clauses.length === 0) {
    return '';
  }

  const visible = clauses.slice(0, 3);
  const overflow = clauses.length - visible.length;
  const joined = overflow > 0 ? `${visible.join(', ')}, +${overflow} more` : visible.join(', ');
  return joined.charAt(0).toUpperCase() + joined.slice(1);
}

export function summarizeAgentActivityHeader(
  entries: AgentActivityEntry[],
  options: { isStreaming?: boolean; isThinkingNow?: boolean } = {}
): AgentActivityHeaderSummary {
  const { isStreaming = false, isThinkingNow = false } = options;
  const stepEntries = entries.filter(
    (e): e is ActivityStepEntry => e.kind === 'step'
  );
  const meaningfulSteps = stepEntries.filter(
    (e) => e.step.name !== 'preparing_tool_call'
  );
  const runningSteps = stepEntries.filter((e) => e.step.status === 'running');
  const awaitingSteps = stepEntries.filter(
    (e) => e.step.status === 'awaiting_approval'
  );
  const hasPendingClarification = awaitingSteps.some(
    (e) => e.step.name === 'ask_user'
  );
  const hasPendingApproval = awaitingSteps.length > 0;

  const lastVerify = [...stepEntries]
    .reverse()
    .find((e) => e.step.name === 'auto_verify');
  const verifyStatus: 'passed' | 'failed' | 'running' | null = lastVerify
    ? lastVerify.step.status === 'completed'
      ? 'passed'
      : lastVerify.step.status === 'error'
      ? 'failed'
      : lastVerify.step.status === 'running'
      ? 'running'
      : null
    : null;

  const subAgentCount = stepEntries.reduce(
    (acc, e) => acc + (e.step.subAgents?.length || 0),
    0
  );

  const totalDurationMs = meaningfulSteps.reduce(
    (acc, e) => acc + (typeof e.step.durationMs === 'number' ? e.step.durationMs : 0),
    0
  );

  const isActive =
    Boolean(isStreaming) ||
    Boolean(isThinkingNow) ||
    runningSteps.length > 0 ||
    hasPendingApproval;

  let title = '';

  if (hasPendingClarification) {
    title = 'Waiting for your input';
  } else if (hasPendingApproval) {
    title = 'Awaiting approval';
  } else if (isThinkingNow) {
    title =
      meaningfulSteps.length > 0
        ? `Thinking · ${meaningfulSteps.length} ${pluralize(meaningfulSteps.length, 'step')}`
        : 'Thinking...';
  } else if (runningSteps.length >= 2) {
    title = `Running ${runningSteps.length} tools in parallel...`;
  } else if (runningSteps.length === 1) {
    const active = runningSteps[0];
    const detail = active.detail ? ` ${truncateText(active.detail, 36)}` : '';
    const progress = active.liveProgress ? ` (${active.liveProgress})` : '';
    title = `${active.label}${detail}${progress}...`;
  } else if (isStreaming) {
    const summary = buildNaturalStepSummary(stepEntries);
    title = summary ? `${summary} · Working...` : 'Thinking...';
  } else {
    const summary = buildNaturalStepSummary(stepEntries);
    if (summary) {
      title = summary;
    } else {
      const thinkingEntries = entries.filter(
        (e): e is ActivityThinkingEntry => e.kind === 'thinking'
      );
      if (thinkingEntries.length > 0) {
        title = 'Thought process';
      } else {
        title = 'Agent activity';
      }
    }
  }

  return {
    title,
    isActive,
    stepCount: meaningfulSteps.length,
    totalDurationMs,
    verifyStatus,
    subAgentCount,
    hasPendingApproval,
    hasPendingClarification,
  };
}

export interface ActiveClarificationPrompt {
  stepId: string;
  title?: string;
  questions: AskUserQuestionItem[];
}

/**
 * Finds the active awaiting `ask_user` clarification step on the currently
 * streaming assistant message so the floating Clarification Dock can render
 * cleanly above the composer instead of inside the tool trace box.
 */
export function findActiveClarificationStep(
  messages: ChatMessage[],
  isStreaming: boolean
): ActiveClarificationPrompt | null {
  if (!isStreaming || messages.length === 0) return null;
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i];
    if (msg.role !== 'assistant' || !msg.agentSteps || msg.agentSteps.length === 0) {
      continue;
    }
    for (let j = msg.agentSteps.length - 1; j >= 0; j--) {
      const step = msg.agentSteps[j];
      if (
        step.name === 'ask_user' &&
        step.status === 'awaiting_approval' &&
        step.askUserQuestions &&
        step.askUserQuestions.length > 0
      ) {
        return {
          stepId: step.id,
          title: typeof step.arguments?.title === 'string' ? step.arguments.title : undefined,
          questions: step.askUserQuestions,
        };
      }
    }
  }
  return null;
}

