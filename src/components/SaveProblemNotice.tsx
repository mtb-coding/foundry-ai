import { AlertTriangle, X } from 'lucide-react';
import type { DiskMirrorFailure } from '../utils/diskMirror';
import type { SessionSaveProblem } from '../utils/sessionSaver';

interface SaveProblemNoticeProps {
  sessionProblem: SessionSaveProblem | null;
  diskFailures: DiskMirrorFailure[];
  message: string | null;
  onDismissDiskFailures: () => void;
  onDismissMessage: () => void;
}

function listNames(names: string[]): string {
  const shown = names.slice(0, 3).join(', ');
  return names.length > 3 ? `${shown} and ${names.length - 3} more` : shown;
}

export function describeSessionProblem(problem: SessionSaveProblem): string {
  const titles = listNames(problem.sessionTitles.map((t) => `"${t}"`));
  if (problem.reason === 'too_large') {
    return `${titles} is too large to save. Export it from Backup before you close this tab.`;
  }
  const subject = titles ? `Changes to ${titles} aren't saved` : "Your latest changes aren't saved";
  const cause =
    problem.reason === 'unreachable'
      ? "Foundry's server can't be reached"
      : problem.detail || 'the server reported an error';
  return `${subject}: ${cause}. Foundry keeps retrying while this tab is open.`;
}

export function describeDiskFailures(failures: DiskMirrorFailure[]): string {
  const names = listNames(failures.map((f) => f.path));
  const verb = failures.every((f) => f.action === 'delete') ? 'deleted from' : 'saved to';
  return `${names} couldn't be ${verb} the linked folder: ${failures[0].error}`;
}

export function SaveProblemNotice({
  sessionProblem,
  diskFailures,
  message,
  onDismissDiskFailures,
  onDismissMessage,
}: SaveProblemNoticeProps) {
  const rows: Array<{ id: string; text: string; onDismiss?: () => void }> = [];
  if (sessionProblem) {
    rows.push({ id: 'session', text: describeSessionProblem(sessionProblem) });
  }
  if (diskFailures.length > 0) {
    rows.push({
      id: 'disk',
      text: describeDiskFailures(diskFailures),
      onDismiss: onDismissDiskFailures,
    });
  }
  if (message) {
    rows.push({ id: 'message', text: message, onDismiss: onDismissMessage });
  }
  if (rows.length === 0) return null;

  return (
    <div
      role="alert"
      data-testid="save-problem-notice"
      className="fixed top-14 right-4 z-50 flex w-[min(24rem,calc(100vw-2rem))] flex-col gap-2"
    >
      {rows.map((row) => (
        <div
          key={row.id}
          data-testid={`save-problem-${row.id}`}
          className="flex items-start gap-2.5 rounded-xl border border-amber-500/40 bg-[var(--surface-panel)] px-3.5 py-2.5 text-xs text-zinc-800 shadow-2xl shadow-black/20 dark:text-zinc-100 dark:shadow-black/60"
        >
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-500" />
          <span className="min-w-0 flex-1 break-words leading-relaxed">{row.text}</span>
          {row.onDismiss && (
            <button
              type="button"
              aria-label="Dismiss notification"
              onClick={row.onDismiss}
              className="shrink-0 cursor-pointer rounded p-0.5 text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      ))}
    </div>
  );
}
