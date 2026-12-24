import type { WorkspaceFile } from '../types/harness';
import { foundryAuthHeaders } from './foundryAuth';
import type { DiskTextResult } from './workspaceDisk';

export async function bindLocalDirectory(directory: string): Promise<{
  ok: boolean;
  directory?: string;
  files?: Record<string, string>;
  stamps?: Record<string, string>;
  omitted?: number;
  error?: string;
}> {
  try {
    const res = await fetch('/api/workspace/bind', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...foundryAuthHeaders() },
      body: JSON.stringify({ directory }),
    });
    return await res.json();
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Bind failed' };
  }
}

/** Returns null when the folder can't be read, so callers keep what they have. */
export async function syncDiskWorkspace(
  directory: string,
  known: Record<string, string>
): Promise<{
  changed: Record<string, string>;
  stamps: Record<string, string>;
  removed: string[];
  omitted: number;
} | null> {
  try {
    const res = await fetch('/api/workspace/sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...foundryAuthHeaders() },
      body: JSON.stringify({ directory, known }),
    });
    return res.ok ? await res.json() : null;
  } catch {
    return null;
  }
}

export async function readDiskText(directory: string, path: string): Promise<DiskTextResult> {
  try {
    const res = await fetch('/api/workspace/read-text', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...foundryAuthHeaders() },
      body: JSON.stringify({ directory, path }),
    });
    const body = await res.json();
    if (typeof body?.status === 'string') return body as DiskTextResult;
    return { status: 'unreadable', error: body?.error || `HTTP ${res.status}` };
  } catch (err) {
    return { status: 'unreadable', error: err instanceof Error ? err.message : 'Read failed.' };
  }
}

export async function writeDiskFile(
  directory: string,
  path: string,
  content: string
): Promise<{ ok: boolean; error?: string }> {
  try {
    const res = await fetch('/api/workspace/write', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...foundryAuthHeaders() },
      body: JSON.stringify({ directory, path, content }),
    });
    return await res.json();
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Write failed' };
  }
}

export async function deleteDiskFile(
  directory: string,
  path: string
): Promise<{ ok: boolean; error?: string }> {
  try {
    const res = await fetch('/api/workspace/delete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...foundryAuthHeaders() },
      body: JSON.stringify({ directory, path }),
    });
    const result = (await res.json()) as { ok: boolean; error?: string };
    return res.status === 404 && result.error === 'File not found.' ? { ok: true } : result;
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Delete failed' };
  }
}

export interface ReadDiskFileResult {
  ok: boolean;
  name?: string;
  path?: string;
  mimeType?: string;
  size?: number;
  kind?: 'text' | 'image' | 'file';
  textContent?: string;
  base64?: string;
  error?: string;
}

export async function readWorkspaceDiskFile(
  directory: string,
  path: string
): Promise<ReadDiskFileResult> {
  try {
    const res = await fetch('/api/workspace/read-file', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...foundryAuthHeaders() },
      body: JSON.stringify({ directory, path }),
    });
    return await res.json();
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Read failed' };
  }
}

const UNKNOWN_COMMAND_OUTCOME =
  'It may have run fully, partly, or not at all. Check its effects before you run it again.';

export async function execWorkspaceCommand(
  command: string,
  workspaceFiles: Record<string, WorkspaceFile>,
  diskRoot?: string,
  options?: {
    timeoutSec?: number;
    sandboxMode?: 'off' | 'workspace-write' | 'read-only';
    sandboxAllowNetwork?: boolean;
    onChunk?: (stream: 'stdout' | 'stderr', chunk: string) => void;
    signal?: AbortSignal;
  }
): Promise<{
  exitCode: number;
  stdout: string;
  stderr: string;
  timedOut?: boolean;
  sandboxBackend?: string;
}> {
  const flatFiles: Record<string, string> = {};
  if (!diskRoot) {
    for (const [k, v] of Object.entries(workspaceFiles)) {
      flatFiles[k] = v.content;
    }
  }
  const payload = JSON.stringify({
    command,
    directory: diskRoot || '',
    files: flatFiles,
    timeoutSec: options?.timeoutSec,
    sandboxMode: options?.sandboxMode || 'off',
    sandboxAllowNetwork: Boolean(options?.sandboxAllowNetwork),
  });

  if (options?.onChunk) {
    try {
      const res = await fetch('/api/workspace/exec/stream', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...foundryAuthHeaders() },
        body: payload,
        signal: options.signal,
      });

      if (res.ok && res.body) {
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        let stdout = '';
        let stderr = '';
        let exitCode: number | null = null;
        let timedOut = false;
        let connectionError = '';

        const processLine = (line: string) => {
          const trimmed = line.trim();
          if (!trimmed) return;
          try {
            const event = JSON.parse(trimmed) as {
              type?: string;
              chunk?: string;
              exitCode?: number;
              stdout?: string;
              stderr?: string;
              timedOut?: boolean;
              error?: string;
            };
            if (event.type === 'stdout' && typeof event.chunk === 'string') {
              stdout += event.chunk;
              options.onChunk?.('stdout', event.chunk);
            } else if (event.type === 'stderr' && typeof event.chunk === 'string') {
              stderr += event.chunk;
              options.onChunk?.('stderr', event.chunk);
            } else if (event.type === 'exit') {
              exitCode = typeof event.exitCode === 'number' ? event.exitCode : 1;
              if (typeof event.stdout === 'string') stdout = event.stdout;
              if (typeof event.stderr === 'string') stderr = event.stderr;
              if (event.timedOut) timedOut = true;
            } else if (event.type === 'error') {
              exitCode = 1;
              if (typeof event.error === 'string') {
                stderr = stderr ? `${stderr}\n${event.error}` : event.error;
              }
            }
          } catch {
            // ignore malformed NDJSON line
          }
        };

        try {
          while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            let nlIdx = buffer.indexOf('\n');
            while (nlIdx !== -1) {
              const line = buffer.slice(0, nlIdx);
              buffer = buffer.slice(nlIdx + 1);
              processLine(line);
              nlIdx = buffer.indexOf('\n');
            }
          }
        } catch (err) {
          if (options.signal?.aborted) {
            return { exitCode: 130, stdout, stderr: `${stderr}\nCommand aborted.`.trim() };
          }
          connectionError = err instanceof Error ? err.message : String(err);
        }
        if (buffer.trim()) {
          processLine(buffer);
        }
        if (exitCode === null) {
          const note = `The connection closed before the command finished${
            connectionError ? ` (${connectionError})` : ''
          }. ${UNKNOWN_COMMAND_OUTCOME}`;
          return { exitCode: 1, stdout, stderr: stderr ? `${stderr}\n${note}` : note, timedOut };
        }
        return { exitCode, stdout, stderr, timedOut };
      }
      // The command can't have started only when the server doesn't have this endpoint.
      if (res.status !== 404) {
        const body = (await res.json().catch(() => null)) as {
          exitCode?: number;
          stdout?: string;
          stderr?: string;
          error?: string;
        } | null;
        return {
          exitCode: body?.exitCode || 1,
          stdout: body?.stdout || '',
          stderr: body?.stderr || body?.error || `Foundry server returned HTTP ${res.status}.`,
        };
      }
    } catch (err) {
      if (options.signal?.aborted) {
        return { exitCode: 130, stdout: '', stderr: 'Command aborted.' };
      }
      return {
        exitCode: 1,
        stdout: '',
        stderr: `Lost contact with the Foundry server (${
          err instanceof Error ? err.message : String(err)
        }). ${UNKNOWN_COMMAND_OUTCOME}`,
      };
    }
  }

  const res = await fetch('/api/workspace/exec', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...foundryAuthHeaders() },
    body: payload,
    signal: options?.signal,
  });
  return await res.json();
}

export interface PythonOutputFileClient {
  name: string;
  mimeType: string;
  kind: 'image' | 'text';
  size: number;
  base64?: string;
  textContent?: string;
}

export interface PythonRunResponse {
  ok: boolean;
  exitCode: number;
  stdout: string;
  stderr: string;
  timedOut?: boolean;
  durationMs?: number;
  files: PythonOutputFileClient[];
  stagedFiles?: string[];
  pythonVersion?: string;
  sandboxBackend?: string;
  blockedReason?: string;
}

export interface PythonRuntimeStatus {
  ok: boolean;
  available: boolean;
  version: string;
  packages: string[];
  error?: string;
}

export async function getPythonRuntimeStatus(options?: {
  refresh?: boolean;
}): Promise<PythonRuntimeStatus> {
  try {
    const url = options?.refresh ? '/api/python/status?refresh=1' : '/api/python/status';
    const res = await fetch(url, {
      headers: { ...foundryAuthHeaders() },
    });
    if (!res.ok) {
      return { ok: false, available: false, version: '', packages: [], error: `HTTP ${res.status}` };
    }
    return await res.json();
  } catch (err) {
    return {
      ok: false,
      available: false,
      version: '',
      packages: [],
      error: err instanceof Error ? err.message : 'Could not check Python status.',
    };
  }
}

export async function runPythonCode(
  code: string,
  options?: {
    timeoutSec?: number;
    files?: Record<string, string>;
    signal?: AbortSignal;
  }
): Promise<PythonRunResponse> {
  try {
    const res = await fetch('/api/python/run', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...foundryAuthHeaders() },
      body: JSON.stringify({
        code,
        timeoutSec: options?.timeoutSec,
        files: options?.files,
      }),
      signal: options?.signal,
    });
    const body = (await res.json().catch(() => null)) as PythonRunResponse | null;
    if (body && typeof body.exitCode === 'number') {
      return {
        ...body,
        files: Array.isArray(body.files) ? body.files : [],
      };
    }
    return {
      ok: false,
      exitCode: 1,
      stdout: '',
      stderr: `Foundry server returned HTTP ${res.status}.`,
      files: [],
    };
  } catch (err) {
    if (options?.signal?.aborted) {
      return { ok: false, exitCode: 130, stdout: '', stderr: 'Python script aborted.', files: [] };
    }
    return {
      ok: false,
      exitCode: 1,
      stdout: '',
      stderr: err instanceof Error ? err.message : 'Python execution failed.',
      files: [],
    };
  }
}

