import type { StudioSession } from '../types/harness';
import { repairSessions } from './sessionRepair';

export const DEFAULT_SPLIT_PERCENT = 44;
export const MIN_SPLIT_PERCENT = 24;
export const MAX_SPLIT_PERCENT = 76;

export function clampSplitPercent(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_SPLIT_PERCENT;
  const clamped = Math.min(MAX_SPLIT_PERCENT, Math.max(MIN_SPLIT_PERCENT, value));
  return Math.round(clamped * 10) / 10;
}

export function computeSplitPercentFromPointer(
  clientX: number,
  containerLeft: number,
  containerWidth: number
): number | null {
  if (
    !Number.isFinite(clientX) ||
    !Number.isFinite(containerLeft) ||
    !Number.isFinite(containerWidth) ||
    containerWidth <= 0
  ) {
    return null;
  }
  const pct = ((clientX - containerLeft) / containerWidth) * 100;
  return clampSplitPercent(pct);
}

export function stepSplitPercent(current: number, deltaPercent: number): number {
  const base = Number.isFinite(current) ? current : DEFAULT_SPLIT_PERCENT;
  const delta = Number.isFinite(deltaPercent) ? deltaPercent : 0;
  return clampSplitPercent(base + delta);
}

export type LayoutMode = 'split' | 'chat' | 'studio';
export type MobileTab = 'chat' | 'studio';

export function getWorkspacePaneClasses(
  layoutMode: LayoutMode,
  mobileTab: MobileTab
): { chatClass: string; studioClass: string } {
  const chatMobile = mobileTab === 'chat' ? 'flex' : 'hidden';
  const chatDesktop =
    layoutMode === 'studio'
      ? 'lg:hidden'
      : layoutMode === 'split'
      ? 'lg:flex lg:w-[var(--split-pct)] lg:shrink-0'
      : 'lg:flex lg:w-full';

  const studioMobile = mobileTab === 'studio' ? 'flex' : 'hidden';
  const studioDesktop =
    layoutMode === 'chat'
      ? 'lg:hidden'
      : layoutMode === 'split'
      ? 'lg:flex lg:w-auto lg:flex-1 lg:border-l'
      : 'lg:flex lg:w-full';

  return {
    chatClass: `${chatMobile} ${chatDesktop} w-full`,
    studioClass: `${studioMobile} ${studioDesktop} w-full`,
  };
}

/**
 * Normalizes any interrupted in-flight agent steps persisted in localStorage
 * so reloaded sessions never display stuck spinners or dead approval buttons.
 * Also repairs malformed sessions, because every load path goes through here.
 */
export function sanitizeInterruptedAgentSteps(sessions: StudioSession[]): StudioSession[] {
  return repairSessions(sessions).map((sess) => {
    let sessionChanged = false;
    const nextMessages = sess.messages.map((msg) => {
      if (!Array.isArray(msg.agentSteps) || msg.agentSteps.length === 0) return msg;
      let stepsChanged = false;
      const nextSteps = msg.agentSteps.map((step) => {
        if (step.status === 'awaiting_approval') {
          stepsChanged = true;
          return {
            ...step,
            status: 'rejected' as const,
            output: step.output || 'Session ended before user confirmation.',
          };
        }
        if (step.status === 'running') {
          stepsChanged = true;
          return {
            ...step,
            status: 'error' as const,
            output: step.output || 'Session ended before tool completed.',
          };
        }
        return step;
      });
      if (!stepsChanged) return msg;
      sessionChanged = true;
      return {
        ...msg,
        isThinking: false,
        agentSteps: nextSteps,
      };
    });
    return sessionChanged ? { ...sess, messages: nextMessages } : sess;
  });
}
