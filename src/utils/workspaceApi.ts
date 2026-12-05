import type { WorkspaceFile } from '../types/harness';
import { foundryAuthHeaders } from './foundryAuth';

export async function bindLocalDirectory(directory: string): Promise<{
  ok: boolean;
  directory?: string;
  files?: Record<string, string>;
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
    return await res.json();
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Delete failed' };
  }
}

export async function execWorkspaceCommand(
  command: string,
  workspaceFiles: Record<string, WorkspaceFile>,
  diskRoot?: string
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  const flatFiles: Record<string, string> = {};
  if (!diskRoot) {
    for (const [k, v] of Object.entries(workspaceFiles)) {
      flatFiles[k] = v.content;
    }
  }
  const res = await fetch('/api/workspace/exec', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...foundryAuthHeaders() },
    body: JSON.stringify({ command, directory: diskRoot || '', files: flatFiles }),
  });
  return await res.json();
}
