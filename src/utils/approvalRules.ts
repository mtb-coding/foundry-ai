import type {
  ApprovalRuleAction,
  ApprovalRuleScope,
  ApprovalRuleTool,
  ToolApprovalRule,
} from '../types/harness';

export interface ApprovalTargetInfo {
  tool: ApprovalRuleTool;
  target: string;
  suggestedPattern: string;
  label: string;
}

export interface ApprovalRuleEvaluation {
  decision: 'allow' | 'deny' | 'ask';
  matchedRule?: ToolApprovalRule;
}

/** A single `&` also starts another command. `>&`, as in `2>&1`, does not. */
const SHELL_CHAIN_RE = /(?<!>)&|[;|`\r\n]|\$\(/;

const TWO_TOKEN_CLI_BINARIES = new Set([
  'git',
  'npm',
  'npx',
  'pnpm',
  'yarn',
  'bun',
  'cargo',
  'docker',
  'kubectl',
  'uv',
  'gh',
  'go',
  'dotnet',
  'pip',
  'pip3',
  'poetry',
  'composer',
  'brew',
  'apt',
  'systemctl',
  'ollama',
]);

/**
 * Suggests a safe prefix glob pattern for a shell command (e.g. `npm test -- --run` -> `npm test*`).
 * Strips anything after shell chaining operators so suggested allow rules stay narrowly scoped.
 */
export function suggestCommandPattern(command: string): string {
  const firstSegment = command.split(/(?<!>)&|[;|\r\n]/)[0]?.trim() || command.trim();
  if (!firstSegment) return '';
  const tokens = firstSegment.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return '';
  const bin = tokens[0];
  const second = tokens[1];
  if (
    tokens.length >= 2 &&
    TWO_TOKEN_CLI_BINARIES.has(bin.toLowerCase()) &&
    second &&
    !second.startsWith('-') &&
    /^[a-zA-Z0-9._:@/-]+$/.test(second)
  ) {
    return `${bin} ${second}*`;
  }
  return `${bin}*`;
}

/**
 * Suggests a scoped path/glob pattern for file patches or deletions.
 */
export function suggestPathPattern(filePath: string, tool: 'patch' | 'delete'): string {
  const cleaned = filePath.trim().replace(/^\/+/, '');
  if (!cleaned) return '';
  // Deletions default to exact path for safety; patches default to directory glob when nested.
  if (tool === 'delete') return cleaned;
  const slashIdx = cleaned.lastIndexOf('/');
  if (slashIdx > 0) {
    return `${cleaned.slice(0, slashIdx)}/*`;
  }
  return cleaned;
}

/**
 * Suggests an origin-scoped URL pattern for browser inspections.
 */
export function suggestBrowserPattern(url: string): string {
  const trimmed = url.trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    return `${parsed.origin}/*`;
  } catch {
    return trimmed;
  }
}

/**
 * Extracts normalized approval rule metadata for any gated agent tool step.
 */
export function extractApprovalTarget(
  stepName: string,
  args: Record<string, unknown> = {}
): ApprovalTargetInfo | null {
  if (stepName === 'run_command' || stepName === 'auto_verify') {
    const cmd = String(args.command || '').trim();
    if (!cmd) return null;
    const suggested = suggestCommandPattern(cmd);
    return {
      tool: 'command',
      target: cmd,
      suggestedPattern: suggested || cmd,
      label: cmd,
    };
  }
  if (
    stepName === 'start_terminal' ||
    (stepName === 'terminal' && String(args.action || '').trim() === 'start')
  ) {
    const cmd = String(args.command || 'interactive shell').trim();
    const suggested = cmd === 'interactive shell' ? 'interactive shell' : suggestCommandPattern(cmd);
    return {
      tool: 'command',
      target: cmd,
      suggestedPattern: suggested || cmd,
      label: cmd,
    };
  }
  if (stepName === 'inspect_browser') {
    const url = String(args.url || '').trim();
    if (!url) return null;
    return {
      tool: 'browser',
      target: url,
      suggestedPattern: suggestBrowserPattern(url),
      label: url,
    };
  }
  if (stepName === 'patch_file' || stepName === 'patch_artifact') {
    const target = String(args.path || args.id || '').trim();
    if (!target) return null;
    return {
      tool: 'patch',
      target,
      suggestedPattern: stepName === 'patch_artifact' ? target : suggestPathPattern(target, 'patch'),
      label: target,
    };
  }
  if (stepName === 'delete_file') {
    const target = String(args.path || '').trim();
    if (!target) return null;
    return {
      tool: 'delete',
      target,
      suggestedPattern: suggestPathPattern(target, 'delete'),
      label: target,
    };
  }
  if (stepName.startsWith('mcp__')) {
    return {
      tool: 'mcp',
      target: stepName,
      suggestedPattern: stepName,
      label: stepName,
    };
  }
  return null;
}

function globToRegExp(pattern: string): RegExp {
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  const regexStr = escaped.replace(/\*/g, '.*').replace(/\?/g, '.');
  return new RegExp(`^${regexStr}$`, 'is');
}

/**
 * Matches a rule pattern against an execution target.
 * Security invariant: shell `allow` rules NEVER match chained/subshell commands
 * (`&&`, `||`, `&`, `;`, `|`, backticks, `$(`, newlines) unless the pattern explicitly contains them.
 */
export function matchesApprovalPattern(
  pattern: string,
  target: string,
  tool: ApprovalRuleTool,
  action: ApprovalRuleAction
): boolean {
  const cleanPattern = pattern.trim();
  const cleanTarget = target.trim();
  if (!cleanPattern || !cleanTarget) return false;

  if (tool === 'command' && action === 'allow') {
    if (SHELL_CHAIN_RE.test(cleanTarget) && !SHELL_CHAIN_RE.test(cleanPattern)) {
      return false;
    }
  }

  const hasWildcard = cleanPattern.includes('*') || cleanPattern.includes('?');
  if (!hasWildcard) {
    const pLower = cleanPattern.toLowerCase();
    const tLower = cleanTarget.toLowerCase();
    if (tLower === pLower) return true;
    // For command rules without trailing `*`, allow matching arguments separated by whitespace
    // (e.g. `npm test` matches `npm test -- --run`, not `npm test2`).
    if (tool === 'command' && tLower.startsWith(`${pLower} `)) {
      return true;
    }
    return false;
  }

  // Handle trailing ` *` or `*` on command prefixes cleanly so `npm test*` matches `npm test` too.
  if (tool === 'command' && cleanPattern.endsWith('*') && !cleanPattern.endsWith(' *')) {
    const base = cleanPattern.slice(0, -1).trim();
    if (base && !base.includes('*') && !base.includes('?')) {
      const bLower = base.toLowerCase();
      const tLower = cleanTarget.toLowerCase();
      return tLower === bLower || tLower.startsWith(`${bLower} `);
    }
  }

  return globToRegExp(cleanPattern).test(cleanTarget);
}

/**
 * Evaluates persistent + session approval rules against a gated tool target.
 * Deny rules ALWAYS win over allow rules.
 */
export function evaluateApprovalRules(
  rules: readonly ToolApprovalRule[] | undefined,
  tool: ApprovalRuleTool,
  target: string
): ApprovalRuleEvaluation {
  if (!rules || rules.length === 0 || !target.trim()) {
    return { decision: 'ask' };
  }
  const relevant = rules.filter((r) => r.tool === tool && r.pattern.trim().length > 0);
  // 1. Always check DENY rules first so an explicit deny cannot be bypassed by a broad allow rule.
  for (const rule of relevant) {
    if (rule.action === 'deny' && matchesApprovalPattern(rule.pattern, target, tool, 'deny')) {
      return { decision: 'deny', matchedRule: rule };
    }
  }
  // 2. Check ALLOW rules.
  for (const rule of relevant) {
    if (rule.action === 'allow' && matchesApprovalPattern(rule.pattern, target, tool, 'allow')) {
      return { decision: 'allow', matchedRule: rule };
    }
  }
  return { decision: 'ask' };
}

export function upsertApprovalRule(
  rules: readonly ToolApprovalRule[],
  input: {
    tool: ApprovalRuleTool;
    pattern: string;
    action: ApprovalRuleAction;
    scope: ApprovalRuleScope;
  }
): ToolApprovalRule[] {
  const cleanPattern = input.pattern.trim();
  if (!cleanPattern) return [...rules];
  const normalizedKey = cleanPattern.toLowerCase();
  const existingIdx = rules.findIndex(
    (r) =>
      r.tool === input.tool &&
      r.scope === input.scope &&
      r.pattern.trim().toLowerCase() === normalizedKey
  );
  if (existingIdx >= 0) {
    const next = [...rules];
    next[existingIdx] = {
      ...next[existingIdx],
      pattern: cleanPattern,
      action: input.action,
      createdAt: Date.now(),
    };
    return next;
  }
  const created: ToolApprovalRule = {
    id: `apr-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    tool: input.tool,
    pattern: cleanPattern,
    action: input.action,
    scope: input.scope,
    createdAt: Date.now(),
  };
  return [created, ...rules];
}

export function removeApprovalRule(
  rules: readonly ToolApprovalRule[],
  ruleId: string
): ToolApprovalRule[] {
  return rules.filter((r) => r.id !== ruleId);
}

export function formatApprovalToolLabel(tool: ApprovalRuleTool): string {
  switch (tool) {
    case 'command':
      return 'Command';
    case 'patch':
      return 'Patch';
    case 'delete':
      return 'Delete';
    case 'mcp':
      return 'MCP';
    case 'browser':
      return 'Browser';
  }
}
