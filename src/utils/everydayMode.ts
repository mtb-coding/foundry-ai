import type { SystemPreset } from '../types/harness';

export interface SessionWorkspaceTierInput {
  /** Global setting: when false, workspace tools are always exposed in every chat. Defaults to true. */
  autoLeanEverydayMode?: boolean;
  /** Session has a linked local directory on disk. */
  diskRoot?: string | null;
  /** Files present in the current session workspace. */
  sessionFiles?: Record<string, unknown> | null;
  /** Shared reference files attached to the session's Project. */
  projectFiles?: Record<string, unknown> | null;
  /** Explicit per-session opt-in (e.g., user enabled Workspace tools or opened the Workspace panel). */
  workspaceToolsForced?: boolean;
  /** Explicit per-session tool-tier override set via /everyday or /developer slash commands. */
  workspaceToolsOverride?: 'everyday' | 'developer';
  /** Coding-centric system presets always keep workspace tools active. */
  systemPreset?: SystemPreset;
  /** Plan Mode always exposes read-only workspace inspection tools. */
  planMode?: boolean;
}

const CODING_SYSTEM_PRESETS = new Set<SystemPreset>(['vibe_coder', 'architect', 'reviewer']);

/**
 * Determines whether full workspace/coding/shell tools should be exposed for a chat session.
 *
 * Returns `false` ("Lean Everyday Mode") for fresh general-purpose chats that have no linked
 * folder, no session/project files, and no coding preset—saving ~2,000+ startup tokens and
 * keeping small local models focused on everyday tools (Python, web search, artifacts, memory).
 * Once a workspace is attached or opted in, returns `true` cleanly without per-turn KV churn.
 */
export function resolveSessionWorkspaceToolsEnabled(input: SessionWorkspaceTierInput): boolean {
  if (input.workspaceToolsOverride === 'everyday') return false;
  if (input.workspaceToolsOverride === 'developer') return true;
  if (input.autoLeanEverydayMode === false) return true;
  if (input.workspaceToolsForced) return true;
  if (input.planMode) return true;
  if (input.systemPreset && CODING_SYSTEM_PRESETS.has(input.systemPreset)) return true;
  if (typeof input.diskRoot === 'string' && input.diskRoot.trim().length > 0) return true;
  if (input.sessionFiles && Object.keys(input.sessionFiles).length > 0) return true;
  if (input.projectFiles && Object.keys(input.projectFiles).length > 0) return true;
  return false;
}
