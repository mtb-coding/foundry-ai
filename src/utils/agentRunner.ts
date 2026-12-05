import type {
  AgentToolStep,
  ChatMessage,
  GenerationStats,
  InferenceSettings,
  WorkspaceFile,
} from '../types/harness';
import { inferLanguageFromPath } from './harnessParser';
import { applySurgicalPatch } from './surgicalPatch';
import { normalizeFilePath } from './workspaceTree';
import {
  buildOllamaMessagesPayload,
  streamOllamaWireTurn,
  type NativeToolCall,
  type OllamaWireMessage,
} from './ollamaClient';

export const AGENT_TOOL_DEFINITIONS = [
  {
    type: 'function',
    function: {
      name: 'list_files',
      description: 'List all files currently in the workspace, optionally filtered by directory prefix.',
      parameters: {
        type: 'object',
        properties: {
          directory: { type: 'string', description: 'Optional folder prefix e.g. "src"' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'read_file',
      description: 'Read a file from the workspace with line numbers.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Workspace-relative file path' },
          start_line: { type: 'number', description: 'Optional 1-indexed start line' },
          end_line: { type: 'number', description: 'Optional 1-indexed end line' },
        },
        required: ['path'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'search_code',
      description: 'Search across workspace files for a text pattern or symbol.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Search substring or regex pattern' },
        },
        required: ['query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'write_file',
      description: 'Create a new file or replace a small file in the workspace.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Workspace-relative file path' },
          content: { type: 'string', description: 'Complete file content' },
        },
        required: ['path', 'content'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'patch_file',
      description: 'Surgically edit an existing file by replacing an exact search snippet with new code.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Workspace-relative file path' },
          search: { type: 'string', description: 'Exact lines to match inside the file' },
          replace: { type: 'string', description: 'Replacement lines' },
        },
        required: ['path', 'search', 'replace'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'run_command',
      description: 'Run a shell command (e.g. tests, linter, python script) in the workspace directory.',
      parameters: {
        type: 'object',
        properties: {
          command: { type: 'string', description: 'Command string to execute' },
        },
        required: ['command'],
      },
    },
  },
];

export function parseXmlToolCalls(text: string): Array<{ name: string; arguments: Record<string, unknown> }> {
  const calls: Array<{ name: string; arguments: Record<string, unknown> }> = [];
  const regex = /<tool_call>\s*([\s\S]*?)\s*<\/tool_call>/g;
  let m: RegExpExecArray | null;
  while ((m = regex.exec(text)) !== null) {
    try {
      const parsed = JSON.parse(m[1]);
      if (parsed && typeof parsed.name === 'string') {
        calls.push({
          name: parsed.name,
          arguments:
            typeof parsed.arguments === 'object' && parsed.arguments !== null
              ? parsed.arguments
              : {},
        });
      }
    } catch {
      // Ignore malformed XML tool_call
    }
  }
  return calls;
}

export function normalizeNativeToolCall(raw: NativeToolCall): {
  name: string;
  arguments: Record<string, unknown>;
} {
  let args: Record<string, unknown> = {};
  if (typeof raw.function.arguments === 'string') {
    try {
      args = JSON.parse(raw.function.arguments);
    } catch {
      args = {};
    }
  } else if (raw.function.arguments && typeof raw.function.arguments === 'object') {
    args = raw.function.arguments;
  }
  return { name: raw.function.name, arguments: args };
}

export interface ToolExecutionContext {
  files: Record<string, WorkspaceFile>;
  diskRoot?: string;
  onUpsertFile: (path: string, content: string, previousContent?: string) => void;
  execCommand?: (command: string, files: Record<string, WorkspaceFile>, diskRoot?: string) => Promise<{
    exitCode: number;
    stdout: string;
    stderr: string;
  }>;
  requestCommandApproval?: (command: string) => Promise<boolean>;
}

export async function executeWorkspaceTool(
  name: string,
  args: Record<string, unknown>,
  ctx: ToolExecutionContext
): Promise<{ status: AgentToolStep['status']; output: string }> {
  try {
    if (name === 'list_files') {
      const dir = typeof args.directory === 'string' ? normalizeFilePath(args.directory) : '';
      const keys = Object.keys(ctx.files)
        .filter((p) => !dir || p.startsWith(dir))
        .sort();
      if (keys.length === 0) {
        return { status: 'completed', output: 'Workspace is empty (0 files).' };
      }
      const lines = keys.map((k) => `${k} (${ctx.files[k].content.split('\n').length} lines)`);
      return { status: 'completed', output: lines.join('\n') };
    }

    if (name === 'read_file') {
      const target = normalizeFilePath(String(args.path || ''));
      const file = ctx.files[target];
      if (!file) {
        return { status: 'error', output: `File not found: ${target}` };
      }
      const allLines = file.content.split('\n');
      const start = Math.max(1, Number(args.start_line || 1));
      const end = Math.min(allLines.length, Number(args.end_line || allLines.length));
      const numbered = allLines
        .slice(start - 1, end)
        .map((line, i) => `${start + i}: ${line}`)
        .join('\n');
      return { status: 'completed', output: numbered };
    }

    if (name === 'search_code') {
      const query = String(args.query || '').trim();
      if (!query) return { status: 'error', output: 'Empty search query.' };
      const matches: string[] = [];
      const queryLower = query.toLowerCase();
      let regex: RegExp | null = null;
      try {
        regex = new RegExp(query, 'i');
      } catch {
        regex = null;
      }

      for (const path of Object.keys(ctx.files).sort()) {
        const lines = ctx.files[path].content.split('\n');
        lines.forEach((line, idx) => {
          const hit = line.toLowerCase().includes(queryLower) || (regex ? regex.test(line) : false);
          if (hit && matches.length < 40) {
            matches.push(`${path}:${idx + 1}: ${line.trim()}`);
          }
        });
      }
      return {
        status: 'completed',
        output: matches.length > 0 ? matches.join('\n') : `No matches found for "${query}".`,
      };
    }

    if (name === 'write_file') {
      const path = normalizeFilePath(String(args.path || ''));
      const content = String(args.content ?? '');
      if (!path) return { status: 'error', output: 'Missing file path.' };
      const prev = ctx.files[path]?.content;
      ctx.files[path] = {
        path,
        content,
        language: inferLanguageFromPath(path),
        updatedAt: Date.now(),
        createdBy: 'model',
        previousContent: prev !== content ? prev : undefined,
      };
      ctx.onUpsertFile(path, content, prev);
      return {
        status: 'completed',
        output: `Wrote ${path} (${content.split('\n').length} lines).`,
      };
    }

    if (name === 'patch_file') {
      const path = normalizeFilePath(String(args.path || ''));
      const search = String(args.search ?? '');
      const replace = String(args.replace ?? '');
      const existing = ctx.files[path];
      if (!existing) {
        return { status: 'error', output: `Cannot patch missing file: ${path}` };
      }
      const res = applySurgicalPatch(existing.content, [{ search, replace }]);
      if (!res.success) {
        return {
          status: 'error',
          output: `Patch failed on ${path}: ${res.hunkResults[0]?.error || 'No match found.'}`,
        };
      }
      ctx.files[path] = {
        ...existing,
        content: res.patchedContent,
        updatedAt: Date.now(),
        createdBy: 'model',
        previousContent: existing.content,
      };
      ctx.onUpsertFile(path, res.patchedContent, existing.content);
      return {
        status: 'completed',
        output: `Patched ${path} at line ${res.hunkResults[0]?.lineStart || 1} (${res.hunkResults[0]?.matchType}).`,
      };
    }

    if (name === 'run_command') {
      const command = String(args.command || '').trim();
      if (!command) return { status: 'error', output: 'Empty command.' };
      if (ctx.requestCommandApproval) {
        const approved = await ctx.requestCommandApproval(command);
        if (!approved) {
          return { status: 'rejected', output: 'Command rejected by user.' };
        }
      }
      if (!ctx.execCommand) {
        return { status: 'error', output: 'No backend command runner available.' };
      }
      const res = await ctx.execCommand(command, ctx.files, ctx.diskRoot);
      const combined = [
        `Exit code: ${res.exitCode}`,
        res.stdout ? `STDOUT:\n${res.stdout}` : '',
        res.stderr ? `STDERR:\n${res.stderr}` : '',
      ]
        .filter(Boolean)
        .join('\n\n');
      return {
        status: res.exitCode === 0 ? 'completed' : 'error',
        output: combined,
      };
    }

    return { status: 'error', output: `Unknown tool: ${name}` };
  } catch (err) {
    return {
      status: 'error',
      output: err instanceof Error ? err.message : 'Tool execution error',
    };
  }
}

export async function runLiveOllamaAgentLoop(params: {
  model: string;
  messages: ChatMessage[];
  settings: InferenceSettings;
  workspaceFiles: Record<string, WorkspaceFile>;
  diskRoot?: string;
  signal: AbortSignal;
  onUpdate: (text: string, steps: AgentToolStep[], stats?: GenerationStats) => void;
  onUpsertFile: (path: string, content: string, previousContent?: string) => void;
  execCommand: ToolExecutionContext['execCommand'];
  requestCommandApproval?: (command: string, stepId: string) => Promise<boolean>;
}): Promise<{ text: string; steps: AgentToolStep[]; stats: GenerationStats }> {
  const {
    model,
    messages,
    settings,
    workspaceFiles,
    diskRoot,
    signal,
    onUpdate,
    onUpsertFile,
    execCommand,
    requestCommandApproval,
  } = params;

  const localFiles: Record<string, WorkspaceFile> = { ...workspaceFiles };
  const wireMessages: OllamaWireMessage[] = buildOllamaMessagesPayload(
    messages,
    settings,
    localFiles
  );

  const steps: AgentToolStep[] = [];
  let finalText = '';
  let lastStats: GenerationStats = {};
  const maxSteps = Math.max(1, Math.min(10, settings.maxAgentSteps || 6));

  for (let turn = 0; turn < maxSteps; turn++) {
    if (signal.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }

    const turnResult = await streamOllamaWireTurn({
      model,
      wireMessages,
      settings,
      tools: AGENT_TOOL_DEFINITIONS,
      signal,
      onChunk: (accumulated, stats) => {
        if (stats) lastStats = stats;
        onUpdate(accumulated, [...steps], stats);
      },
    });

    lastStats = turnResult.stats;
    const nativeCalls = turnResult.toolCalls.map(normalizeNativeToolCall);
    const xmlCalls = nativeCalls.length === 0 ? parseXmlToolCalls(turnResult.text) : [];
    const calls = [...nativeCalls, ...xmlCalls];

    if (calls.length === 0) {
      finalText = turnResult.text;
      onUpdate(finalText, [...steps], lastStats);
      break;
    }

    wireMessages.push({
      role: 'assistant',
      content: turnResult.text,
      ...(turnResult.toolCalls.length > 0 ? { tool_calls: turnResult.toolCalls } : {}),
    });

    for (const call of calls) {
      const stepId = `tool-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const step: AgentToolStep = {
        id: stepId,
        name: call.name,
        arguments: call.arguments,
        status:
          call.name === 'run_command' && settings.requireCommandApproval
            ? 'awaiting_approval'
            : 'running',
      };
      steps.push(step);
      onUpdate(turnResult.text, [...steps], lastStats);

      const started = performance.now();
      const result = await executeWorkspaceTool(call.name, call.arguments, {
        files: localFiles,
        diskRoot,
        onUpsertFile,
        execCommand,
        requestCommandApproval:
          call.name === 'run_command' && settings.requireCommandApproval && requestCommandApproval
            ? (cmd) => requestCommandApproval(cmd, stepId)
            : undefined,
      });

      step.status = result.status;
      step.output = result.output;
      step.durationMs = Math.round(performance.now() - started);
      onUpdate(turnResult.text, [...steps], lastStats);

      wireMessages.push({
        role: 'tool',
        content: result.output,
      });
    }

    finalText = turnResult.text;
  }

  return { text: finalText, steps, stats: lastStats };
}
