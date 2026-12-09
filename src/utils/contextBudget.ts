import type { AgentToolStep, ChatMessage } from '../types/harness';
import { estimateTokens } from './harnessParser';
import { sliceActiveMessagesForModel } from './contextCompaction';

export interface ContextBudgetCategories {
  system: number;
  tools: number;
  memoryAndSkills: number;
  history: number;
  attachments: number;
  toolOutputs: number;
}

export interface ContextBudgetSnapshot {
  categories: ContextBudgetCategories;
  totalUsed: number;
  numCtx: number;
  remaining: number;
  percentUsed: number;
  status: 'healthy' | 'warning' | 'critical';
}

export interface ContextBudgetInput {
  systemPrompt: string;
  tools?: unknown[];
  messages: ChatMessage[];
  compactedMessageCount?: number;
  compactedSummary?: string;
  numCtx: number;
}

function extractTagCharCount(text: string, tagName: string): number {
  const re = new RegExp(`<${tagName}\\b[^>]*>[\\s\\S]*?<\\/${tagName}>`, 'g');
  let chars = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    chars += m[0].length;
  }
  return chars;
}

/**
 * Computes a per-category token breakdown against the active `numCtx` window so users
 * and agents can inspect exactly where context budget is spent.
 */
export function computeContextBudget(input: ContextBudgetInput): ContextBudgetSnapshot {
  const {
    systemPrompt,
    tools,
    messages,
    compactedMessageCount = 0,
    compactedSummary,
    numCtx,
  } = input;

  const memoryChars = extractTagCharCount(systemPrompt, 'persistent_memory');
  const activeSkillsChars = extractTagCharCount(systemPrompt, 'active_skills');
  const availableSkillsChars = extractTagCharCount(systemPrompt, 'available_skills');
  const compactionInSysChars = extractTagCharCount(systemPrompt, 'compacted_history_summary');

  const memoryAndSkillsChars = memoryChars + activeSkillsChars + availableSkillsChars;
  const coreSystemChars = Math.max(
    0,
    systemPrompt.length - memoryAndSkillsChars - compactionInSysChars
  );

  const systemTokens = coreSystemChars > 0 ? Math.ceil(coreSystemChars / 3.8) : 0;
  const memoryAndSkillsTokens =
    memoryAndSkillsChars > 0 ? Math.ceil(memoryAndSkillsChars / 3.8) : 0;
  const toolsTokens =
    tools && tools.length > 0 ? estimateTokens(JSON.stringify(tools)) : 0;

  let historyTokens = compactedSummary
    ? estimateTokens(compactedSummary) + 40
    : compactionInSysChars > 0
    ? Math.ceil(compactionInSysChars / 3.8)
    : 0;
  let attachmentsTokens = 0;
  let toolOutputsTokens = 0;

  const activeMessages = sliceActiveMessagesForModel(messages, compactedMessageCount);
  for (const msg of activeMessages) {
    if (msg.role === 'system') continue;
    historyTokens += estimateTokens(msg.content) + 12;
    if (msg.quotes && msg.quotes.length > 0) {
      for (const q of msg.quotes) {
        historyTokens += estimateTokens(q.text) + 8;
      }
    }
    if (msg.attachments && msg.attachments.length > 0) {
      for (const att of msg.attachments) {
        if (att.kind === 'text' && att.textContent) {
          attachmentsTokens += estimateTokens(att.textContent) + 12;
        } else if (att.kind === 'image') {
          attachmentsTokens += 512;
        }
      }
    }
    if (msg.agentSteps && msg.agentSteps.length > 0) {
      for (const step of msg.agentSteps) {
        toolOutputsTokens += estimateTokens(step.output || '') + 16;
      }
    }
  }

  const safeNumCtx = Math.max(1024, numCtx || 8192);
  const totalUsed =
    systemTokens +
    toolsTokens +
    memoryAndSkillsTokens +
    historyTokens +
    attachmentsTokens +
    toolOutputsTokens;
  const remaining = Math.max(0, safeNumCtx - totalUsed);
  const percentUsed = Math.min(100, Math.round((totalUsed / safeNumCtx) * 100));
  const status: ContextBudgetSnapshot['status'] =
    percentUsed >= 85 ? 'critical' : percentUsed >= 65 ? 'warning' : 'healthy';

  return {
    categories: {
      system: systemTokens,
      tools: toolsTokens,
      memoryAndSkills: memoryAndSkillsTokens,
      history: historyTokens,
      attachments: attachmentsTokens,
      toolOutputs: toolOutputsTokens,
    },
    totalUsed,
    numCtx: safeNumCtx,
    remaining,
    percentUsed,
    status,
  };
}

export interface PaginateLinesOptions {
  startLine?: number;
  endLine?: number;
  defaultPageLines?: number;
  maxChars?: number;
  toolCallHintPrefix?: string;
}

/**
 * Formats line-numbered file/artifact slices with automatic pagination when large
 * files are read without an explicit narrow range, preventing single tool calls from
 * exhausting `num_ctx`.
 */
export function paginateNumberedLines(
  content: string,
  options: PaginateLinesOptions = {}
): {
  output: string;
  start: number;
  end: number;
  totalLines: number;
  truncated: boolean;
} {
  const allLines = content.split('\n');
  const totalLines = allLines.length;
  const defaultPageLines = options.defaultPageLines ?? 250;
  const maxChars = options.maxChars ?? 14_000;

  const hasExplicitStart = typeof options.startLine === 'number' && Number.isFinite(options.startLine);
  const hasExplicitEnd = typeof options.endLine === 'number' && Number.isFinite(options.endLine);

  const start = Math.max(1, Math.min(totalLines, Math.floor(hasExplicitStart ? options.startLine! : 1)));
  let requestedEnd = hasExplicitEnd
    ? Math.min(totalLines, Math.max(start, Math.floor(options.endLine!)))
    : Math.min(totalLines, start + defaultPageLines - 1);

  if (requestedEnd - start + 1 > 500) {
    requestedEnd = start + 499;
  }

  const numbered: string[] = [];
  let charCount = 0;
  let actualEnd = start - 1;
  let hitCharCap = false;

  for (let lineNum = start; lineNum <= requestedEnd; lineNum++) {
    const lineText = `${lineNum}: ${allLines[lineNum - 1]}`;
    if (numbered.length > 0 && charCount + lineText.length + 1 > maxChars) {
      hitCharCap = true;
      break;
    }
    numbered.push(lineText);
    charCount += lineText.length + 1;
    actualEnd = lineNum;
  }

  const truncated = actualEnd < totalLines || start > 1 || hitCharCap;
  let output = numbered.join('\n');

  if (actualEnd < totalLines) {
    const nextStart = actualEnd + 1;
    const nextEnd = Math.min(totalLines, nextStart + defaultPageLines - 1);
    const hint = options.toolCallHintPrefix
      ? ` Call ${options.toolCallHintPrefix}, start_line=${nextStart}, end_line=${nextEnd}) to read more.`
      : ` Request start_line=${nextStart}, end_line=${nextEnd} to continue.`;
    output += `\n\n[Showing lines ${start}-${actualEnd} of ${totalLines} total.${hint}]`;
  }

  return {
    output,
    start,
    end: actualEnd,
    totalLines,
    truncated,
  };
}

/**
 * Truncates oversized tool outputs (shell stdout/stderr, search hits, listings) by keeping
 * both head and tail context so summaries and trailing errors stay visible.
 */
export function truncateToolOutputSmart(
  output: string,
  options: { maxChars?: number; headRatio?: number; hint?: string } = {}
): string {
  const maxChars = options.maxChars ?? 12_000;
  if (!output || output.length <= maxChars) return output;

  const headRatio = Math.max(0.2, Math.min(0.85, options.headRatio ?? 0.65));
  const headChars = Math.floor(maxChars * headRatio);
  const tailChars = Math.max(200, maxChars - headChars - 220);

  const head = output.slice(0, headChars).trimEnd();
  const tail = output.slice(output.length - tailChars).trimStart();
  const omittedChars = output.length - head.length - tail.length;
  const omittedLines = output.slice(head.length, output.length - tail.length).split('\n').length;
  const hintSuffix = options.hint ? ` ${options.hint}` : '';

  return `${head}\n\n... [truncated ${omittedChars.toLocaleString()} chars / ~${omittedLines} lines to protect context budget.${hintSuffix}] ...\n\n${tail}`;
}

export interface ToolSchemaDefinition {
  type: string;
  function: {
    name: string;
    description?: string;
    parameters?: {
      type?: string;
      properties?: Record<
        string,
        | {
            type?: string;
            enum?: readonly unknown[];
            description?: string;
            items?: Record<string, unknown>;
          }
        | undefined
      >;
      required?: readonly string[];
    };
  };
}

export interface ToolValidationResult {
  valid: boolean;
  error?: string;
  coercedArgs?: Record<string, unknown>;
}

const ALLOW_EMPTY_STRING_PARAMS = new Set(['content', 'replace']);

/**
 * Validates parsed tool arguments against the active tool JSON schema so malformed JSON,
 * unknown tools, missing required parameters, or wrong argument types produce a clear,
 * structured tool error the model can immediately self-correct from. Also performs safe
 * schema-aware coercion for stringified booleans/numbers/arrays/objects (e.g. from XML
 * `<parameter=...>` fallbacks) without ever modifying string-typed fields.
 */
export function validateToolCallArguments(
  name: string,
  args: Record<string, unknown>,
  parseError: string | undefined,
  activeTools: readonly ToolSchemaDefinition[]
): ToolValidationResult {
  const toolDef = activeTools.find((t) => t.function.name === name);
  if (!toolDef) {
    const available = activeTools.map((t) => t.function.name).join(', ');
    return {
      valid: false,
      error: `Invalid tool call: unknown or unavailable tool "${name}". Available tools: ${available || 'none'}.`,
    };
  }

  const schema = toolDef.function.parameters;
  const props = schema?.properties || {};
  const required = schema?.required || [];

  if (parseError) {
    const expectedKeys = Object.keys(props).filter((k) => Boolean(props[k]));
    return {
      valid: false,
      error: `Invalid JSON arguments for tool "${name}": ${parseError}. Expected a valid JSON object${
        expectedKeys.length > 0 ? ` with keys: ${expectedKeys.join(', ')}` : ''
      }${required.length > 0 ? ` (required: ${required.join(', ')})` : ''}. Please retry with valid JSON.`,
    };
  }

  const issues: string[] = [];
  const coercedArgs: Record<string, unknown> = { ...args };

  for (const reqKey of required) {
    const val = coercedArgs[reqKey];
    if (
      val === undefined ||
      val === null ||
      (typeof val === 'string' && val.trim() === '' && !ALLOW_EMPTY_STRING_PARAMS.has(reqKey))
    ) {
      issues.push(`missing required parameter "${reqKey}"`);
    }
  }

  for (const [key, propSchema] of Object.entries(props)) {
    if (!propSchema) continue;
    let val = coercedArgs[key];
    if (val === undefined || val === null) continue;
    const expectedType = propSchema.type;
    if (expectedType === 'string' && typeof val !== 'string') {
      if (key === 'day_of_week' && typeof val === 'number' && Number.isFinite(val)) {
        // Runtime parseDayOfWeek accepts both weekday names and 0-6 numbers
      } else {
        issues.push(`parameter "${key}" must be a string (got ${typeof val})`);
      }
    } else if (expectedType === 'number' && (typeof val !== 'number' || !Number.isFinite(val))) {
      if (typeof val === 'string' && val.trim() !== '' && Number.isFinite(Number(val))) {
        val = Number(val);
        coercedArgs[key] = val;
      } else {
        issues.push(`parameter "${key}" must be a number (got ${typeof val})`);
      }
    } else if (expectedType === 'boolean' && typeof val !== 'boolean') {
      if (typeof val === 'string' && /^(?:true|false)$/i.test(val.trim())) {
        val = val.trim().toLowerCase() === 'true';
        coercedArgs[key] = val;
      } else {
        issues.push(`parameter "${key}" must be a boolean (got ${typeof val})`);
      }
    } else if (expectedType === 'array' && !Array.isArray(val)) {
      let parsedArray: unknown = undefined;
      if (typeof val === 'string' && val.trim().startsWith('[')) {
        try {
          const parsed = JSON.parse(val);
          if (Array.isArray(parsed)) parsedArray = parsed;
        } catch {
          // fall through to type error
        }
      }
      if (Array.isArray(parsedArray)) {
        val = parsedArray;
        coercedArgs[key] = val;
      } else {
        issues.push(`parameter "${key}" must be an array (got ${typeof val})`);
      }
    } else if (expectedType === 'object' && (typeof val !== 'object' || Array.isArray(val))) {
      let parsedObj: unknown = undefined;
      if (typeof val === 'string' && val.trim().startsWith('{')) {
        try {
          const parsed = JSON.parse(val);
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) parsedObj = parsed;
        } catch {
          // fall through to type error
        }
      }
      if (parsedObj && typeof parsedObj === 'object' && !Array.isArray(parsedObj)) {
        val = parsedObj;
        coercedArgs[key] = val;
      } else {
        issues.push(`parameter "${key}" must be an object (got ${Array.isArray(val) ? 'array' : typeof val})`);
      }
    }
    if (propSchema.enum && propSchema.enum.length > 0 && !propSchema.enum.includes(val)) {
      issues.push(
        `parameter "${key}" must be one of [${propSchema.enum.map((v) => JSON.stringify(v)).join(', ')}] (got ${JSON.stringify(val)})`
      );
    }
  }

  if (issues.length > 0) {
    return {
      valid: false,
      error: `Invalid arguments for tool "${name}": ${issues.join('; ')}. Please correct the arguments and retry.`,
    };
  }

  return { valid: true, coercedArgs };
}

export function formatToolCountSummary(steps: AgentToolStep[] | undefined): number {
  return steps ? steps.length : 0;
}
