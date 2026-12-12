import type { WorkspaceFile } from '../types/harness';
import { foundryAuthHeaders } from './foundryAuth';

export interface SandboxCapabilitiesDto {
  platform: string;
  recommendedBackend: 'bwrap' | 'sandbox-exec' | 'unshare' | 'restricted-env';
  availableBackends: string[];
  supportsNetworkIsolation: boolean;
  supportsFilesystemIsolation: boolean;
  notes: string;
}

export interface TerminalSessionDto {
  id: string;
  name: string;
  command: string;
  cwd: string;
  status: 'running' | 'exited';
  exitCode: number | null;
  pid: number | null;
  pty: boolean;
  sandboxMode: 'off' | 'workspace-write' | 'read-only';
  sandboxBackend: string;
  startedAt: number;
  exitedAt?: number;
  outputLength: number;
}

export interface CodeSymbolDto {
  name: string;
  kind: string;
  path: string;
  line: number;
  signature: string;
  exported: boolean;
}

export interface RepoMapResponseDto {
  ok: boolean;
  fileCount: number;
  symbolCount: number;
  files: Array<{
    path: string;
    language: string;
    lineCount: number;
    symbols: CodeSymbolDto[];
  }>;
  text: string;
  error?: string;
}

export interface CodeDiagnosticDto {
  path: string;
  line: number;
  column: number;
  severity: 'error' | 'warning';
  code?: string;
  message: string;
  source: 'esbuild' | 'tsc' | 'json';
}

export interface DiagnosticsResponseDto {
  ok: boolean;
  engines: string[];
  durationMs: number;
  errorCount: number;
  warningCount: number;
  diagnostics: CodeDiagnosticDto[];
  error?: string;
}

export interface SymbolDefinitionDto {
  name: string;
  kind: string;
  path: string;
  line: number;
  signature: string;
  exported: boolean;
  preview: string;
}

export interface SymbolReferenceDto {
  path: string;
  line: number;
  column: number;
  snippet: string;
  isDefinition: boolean;
}

export interface BrowserInspectResponseDto {
  ok: boolean;
  url: string;
  title?: string;
  viewport: { width: number; height: number };
  consoleErrors: string[];
  consoleWarnings: string[];
  failedRequests: string[];
  domSummary: string;
  screenshotBase64?: string;
  durationMs: number;
  error?: string;
}

function flattenWorkspace(files: Record<string, WorkspaceFile>): Record<string, string> {
  const flat: Record<string, string> = {};
  for (const [k, v] of Object.entries(files)) {
    flat[k] = v.content;
  }
  return flat;
}

export async function fetchSandboxStatus(): Promise<SandboxCapabilitiesDto | null> {
  try {
    const res = await fetch('/api/sandbox/status', {
      method: 'GET',
      headers: foundryAuthHeaders(),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { ok?: boolean; capabilities?: SandboxCapabilitiesDto };
    return data.ok && data.capabilities ? data.capabilities : null;
  } catch {
    return null;
  }
}

export async function listTerminalsApi(): Promise<TerminalSessionDto[]> {
  try {
    const res = await fetch('/api/terminal/list', {
      method: 'GET',
      headers: foundryAuthHeaders(),
    });
    if (!res.ok) return [];
    const data = (await res.json()) as { ok?: boolean; sessions?: TerminalSessionDto[] };
    return Array.isArray(data.sessions) ? data.sessions : [];
  } catch {
    return [];
  }
}

export async function startTerminalApi(params: {
  command?: string;
  name?: string;
  workspaceFiles?: Record<string, WorkspaceFile>;
  diskRoot?: string;
  sandboxMode?: 'off' | 'workspace-write' | 'read-only';
  sandboxAllowNetwork?: boolean;
  usePty?: boolean;
}): Promise<{ ok: boolean; session?: TerminalSessionDto; error?: string }> {
  try {
    const res = await fetch('/api/terminal/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...foundryAuthHeaders() },
      body: JSON.stringify({
        command: params.command || '',
        name: params.name || '',
        directory: params.diskRoot || '',
        files: !params.diskRoot && params.workspaceFiles ? flattenWorkspace(params.workspaceFiles) : {},
        sandboxMode: params.sandboxMode || 'off',
        sandboxAllowNetwork: Boolean(params.sandboxAllowNetwork),
        usePty: params.usePty !== false,
      }),
    });
    return await res.json();
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Failed to start terminal' };
  }
}

export async function readTerminalApi(
  id: string,
  options?: { sinceOffset?: number; tailLines?: number }
): Promise<{
  ok: boolean;
  session?: TerminalSessionDto;
  output?: string;
  nextOffset?: number;
  truncated?: boolean;
  error?: string;
}> {
  try {
    const params = new URLSearchParams();
    if (options?.sinceOffset !== undefined) params.set('sinceOffset', String(options.sinceOffset));
    if (options?.tailLines !== undefined) params.set('tailLines', String(options.tailLines));
    const qs = params.toString() ? `?${params.toString()}` : '';
    const res = await fetch(`/api/terminal/${encodeURIComponent(id)}/read${qs}`, {
      method: 'GET',
      headers: foundryAuthHeaders(),
    });
    return await res.json();
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Failed to read terminal' };
  }
}

export async function writeTerminalApi(
  id: string,
  input: string
): Promise<{ ok: boolean; error?: string }> {
  try {
    const res = await fetch(`/api/terminal/${encodeURIComponent(id)}/write`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...foundryAuthHeaders() },
      body: JSON.stringify({ input }),
    });
    return await res.json();
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Write failed' };
  }
}

export async function signalTerminalApi(
  id: string,
  signal: 'SIGINT' | 'SIGTERM' | 'SIGKILL' = 'SIGINT'
): Promise<{ ok: boolean; error?: string }> {
  try {
    const res = await fetch(`/api/terminal/${encodeURIComponent(id)}/signal`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...foundryAuthHeaders() },
      body: JSON.stringify({ signal }),
    });
    return await res.json();
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Signal failed' };
  }
}

export async function closeTerminalApi(id: string): Promise<{ ok: boolean; error?: string }> {
  try {
    const res = await fetch(`/api/terminal/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      headers: foundryAuthHeaders(),
    });
    return await res.json();
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Close failed' };
  }
}

export async function fetchRepoMapApi(params: {
  workspaceFiles: Record<string, WorkspaceFile>;
  pathFilter?: string;
  maxFiles?: number;
}): Promise<RepoMapResponseDto> {
  try {
    const res = await fetch('/api/code-intel/repo-map', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...foundryAuthHeaders() },
      body: JSON.stringify({
        files: flattenWorkspace(params.workspaceFiles),
        pathFilter: params.pathFilter,
        maxFiles: params.maxFiles,
      }),
    });
    return await res.json();
  } catch (err) {
    return {
      ok: false,
      fileCount: 0,
      symbolCount: 0,
      files: [],
      text: '',
      error: err instanceof Error ? err.message : 'Repo map failed',
    };
  }
}

export async function runDiagnosticsApi(params: {
  workspaceFiles: Record<string, WorkspaceFile>;
  diskRoot?: string;
  runTsc?: boolean;
}): Promise<DiagnosticsResponseDto> {
  try {
    const res = await fetch('/api/code-intel/diagnostics', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...foundryAuthHeaders() },
      body: JSON.stringify({
        files: flattenWorkspace(params.workspaceFiles),
        directory: params.diskRoot || '',
        runTsc: params.runTsc !== false,
      }),
    });
    return await res.json();
  } catch (err) {
    return {
      ok: false,
      engines: [],
      durationMs: 0,
      errorCount: 0,
      warningCount: 0,
      diagnostics: [],
      error: err instanceof Error ? err.message : 'Diagnostics failed',
    };
  }
}

export async function findDefinitionApi(params: {
  workspaceFiles: Record<string, WorkspaceFile>;
  symbol: string;
  pathHint?: string;
}): Promise<{ ok: boolean; matches: SymbolDefinitionDto[]; error?: string }> {
  try {
    const res = await fetch('/api/code-intel/definition', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...foundryAuthHeaders() },
      body: JSON.stringify({
        files: flattenWorkspace(params.workspaceFiles),
        symbol: params.symbol,
        pathHint: params.pathHint,
      }),
    });
    return await res.json();
  } catch (err) {
    return { ok: false, matches: [], error: err instanceof Error ? err.message : 'Lookup failed' };
  }
}

export async function findReferencesApi(params: {
  workspaceFiles: Record<string, WorkspaceFile>;
  symbol: string;
  maxResults?: number;
}): Promise<{ ok: boolean; matches: SymbolReferenceDto[]; error?: string }> {
  try {
    const res = await fetch('/api/code-intel/references', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...foundryAuthHeaders() },
      body: JSON.stringify({
        files: flattenWorkspace(params.workspaceFiles),
        symbol: params.symbol,
        maxResults: params.maxResults,
      }),
    });
    return await res.json();
  } catch (err) {
    return { ok: false, matches: [], error: err instanceof Error ? err.message : 'Lookup failed' };
  }
}

export async function inspectBrowserApi(params: {
  url: string;
  viewport?: { width: number; height: number };
  waitMs?: number;
  actions?: Array<{
    type: 'click' | 'fill' | 'press' | 'wait';
    selector?: string;
    value?: string;
    key?: string;
    ms?: number;
  }>;
  captureScreenshot?: boolean;
  signal?: AbortSignal;
}): Promise<BrowserInspectResponseDto> {
  try {
    const res = await fetch('/api/browser/inspect', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...foundryAuthHeaders() },
      body: JSON.stringify({
        url: params.url,
        viewport: params.viewport,
        waitMs: params.waitMs,
        actions: params.actions,
        captureScreenshot: params.captureScreenshot !== false,
      }),
      signal: params.signal,
    });
    return await res.json();
  } catch (err) {
    return {
      ok: false,
      url: params.url,
      viewport: params.viewport || { width: 1280, height: 800 },
      consoleErrors: [],
      consoleWarnings: [],
      failedRequests: [],
      domSummary: '',
      durationMs: 0,
      error: err instanceof Error ? err.message : 'Browser inspection request failed',
    };
  }
}

/**
 * Streams real-time PTY output and exit events over Server-Sent Events (SSE)
 * using the authenticated X-Foundry-Token header.
 */
export async function streamTerminalApi(
  id: string,
  callbacks: {
    onSnapshot?: (data: { session: TerminalSessionDto; output: string; nextOffset: number }) => void;
    onOutput?: (chunk: string, offset: number) => void;
    onExit?: (exitCode: number | null, exitedAt: number) => void;
    onError?: (message: string) => void;
    signal?: AbortSignal;
  }
): Promise<void> {
  try {
    const res = await fetch(`/api/terminal/${encodeURIComponent(id)}/stream`, {
      method: 'GET',
      headers: {
        Accept: 'text/event-stream',
        ...foundryAuthHeaders(),
      },
      signal: callbacks.signal,
    });
    if (!res.ok || !res.body) {
      callbacks.onError?.(`Stream failed (HTTP ${res.status})`);
      return;
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const frames = buffer.split('\n\n');
      buffer = frames.pop() ?? '';

      for (const frame of frames) {
        const dataLines = frame
          .split('\n')
          .filter((line) => line.startsWith('data:'))
          .map((line) => line.slice(5).trim());
        if (dataLines.length === 0) continue;
        try {
          const payload = JSON.parse(dataLines.join('\n')) as {
            type?: string;
            session?: TerminalSessionDto;
            output?: string;
            nextOffset?: number;
            chunk?: string;
            offset?: number;
            exitCode?: number | null;
            exitedAt?: number;
          };
          if (payload.type === 'snapshot' && payload.session) {
            callbacks.onSnapshot?.({
              session: payload.session,
              output: payload.output || '',
              nextOffset: payload.nextOffset || 0,
            });
          } else if (payload.type === 'output' && typeof payload.chunk === 'string') {
            callbacks.onOutput?.(payload.chunk, payload.offset || 0);
          } else if (payload.type === 'exit') {
            callbacks.onExit?.(payload.exitCode ?? 0, payload.exitedAt || Date.now());
          }
        } catch {
          // ignore malformed SSE comment or ping
        }
      }
    }
  } catch (err) {
    if ((err as Error)?.name !== 'AbortError') {
      callbacks.onError?.(err instanceof Error ? err.message : 'Terminal stream disconnected');
    }
  }
}

export interface GitStatusEntryDto {
  path: string;
  origPath?: string;
  indexStatus: string;
  workTreeStatus: string;
  staged: boolean;
  unstaged: boolean;
  untracked: boolean;
}

export interface GitCommitSummaryDto {
  hash: string;
  shortHash: string;
  subject: string;
  author: string;
  relativeDate: string;
}

export interface GitStatusResponseDto {
  ok: boolean;
  isRepo: boolean;
  repoRoot?: string;
  branch?: string;
  upstream?: string | null;
  ahead?: number;
  behind?: number;
  entries?: GitStatusEntryDto[];
  branches?: string[];
  recentCommits?: GitCommitSummaryDto[];
  error?: string;
}

export interface GitWorktreeDto {
  ok: boolean;
  worktreePath?: string;
  branchName?: string;
  error?: string;
}

export async function fetchGitStatusApi(directory: string): Promise<GitStatusResponseDto> {
  try {
    const res = await fetch('/api/git/status', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...foundryAuthHeaders() },
      body: JSON.stringify({ directory }),
    });
    return await res.json();
  } catch (err) {
    return { ok: false, isRepo: false, error: err instanceof Error ? err.message : 'Git status failed' };
  }
}

export async function fetchGitDiffApi(
  directory: string,
  options?: { filePath?: string; staged?: boolean }
): Promise<{ ok: boolean; diff: string; error?: string }> {
  try {
    const res = await fetch('/api/git/diff', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...foundryAuthHeaders() },
      body: JSON.stringify({
        directory,
        filePath: options?.filePath,
        staged: Boolean(options?.staged),
      }),
    });
    return await res.json();
  } catch (err) {
    return { ok: false, diff: '', error: err instanceof Error ? err.message : 'Git diff failed' };
  }
}

export async function stageGitApi(
  directory: string,
  paths: string[]
): Promise<{ ok: boolean; error?: string }> {
  try {
    const res = await fetch('/api/git/stage', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...foundryAuthHeaders() },
      body: JSON.stringify({ directory, paths }),
    });
    return await res.json();
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Stage failed' };
  }
}

export async function unstageGitApi(
  directory: string,
  paths: string[]
): Promise<{ ok: boolean; error?: string }> {
  try {
    const res = await fetch('/api/git/unstage', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...foundryAuthHeaders() },
      body: JSON.stringify({ directory, paths }),
    });
    return await res.json();
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Unstage failed' };
  }
}

export async function discardGitApi(
  directory: string,
  filePath: string
): Promise<{ ok: boolean; error?: string }> {
  try {
    const res = await fetch('/api/git/discard', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...foundryAuthHeaders() },
      body: JSON.stringify({ directory, filePath }),
    });
    return await res.json();
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Discard failed' };
  }
}

export async function commitGitApi(
  directory: string,
  message: string
): Promise<{ ok: boolean; hash?: string; error?: string }> {
  try {
    const res = await fetch('/api/git/commit', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...foundryAuthHeaders() },
      body: JSON.stringify({ directory, message }),
    });
    return await res.json();
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Commit failed' };
  }
}

export async function checkoutGitBranchApi(
  directory: string,
  branch: string,
  create = false
): Promise<{ ok: boolean; error?: string }> {
  try {
    const res = await fetch('/api/git/checkout', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...foundryAuthHeaders() },
      body: JSON.stringify({ directory, branch, create }),
    });
    return await res.json();
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Branch switch failed' };
  }
}

export async function createGitWorktreeApi(
  directory: string,
  label: string
): Promise<GitWorktreeDto> {
  try {
    const res = await fetch('/api/git/worktree/create', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...foundryAuthHeaders() },
      body: JSON.stringify({ directory, label }),
    });
    return await res.json();
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Worktree creation failed' };
  }
}

export async function cleanupGitWorktreeApi(
  directory: string,
  worktreePath: string,
  branchName?: string
): Promise<{ ok: boolean; error?: string }> {
  try {
    const res = await fetch('/api/git/worktree/cleanup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...foundryAuthHeaders() },
      body: JSON.stringify({ directory, worktreePath, branchName }),
    });
    return await res.json();
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Worktree cleanup failed' };
  }
}

export async function fetchDiskRepoRulesApi(
  directory: string
): Promise<{ ok: boolean; files: Record<string, string>; error?: string }> {
  try {
    const res = await fetch('/api/workspace/repo-rules', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...foundryAuthHeaders() },
      body: JSON.stringify({ directory }),
    });
    return await res.json();
  } catch (err) {
    return { ok: false, files: {}, error: err instanceof Error ? err.message : 'Failed to load repo rules' };
  }
}

