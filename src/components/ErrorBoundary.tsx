import React, { Suspense, useState } from 'react';
import { AlertTriangle, RotateCcw } from 'lucide-react';

interface ErrorBoundaryProps {
  /** Shown to the user, for example "This message". */
  name: string;
  /** Rendering is tried again when this changes. */
  resetKey?: unknown;
  className?: string;
  /** Hides the notice, for a panel that failed and is now closed. */
  hidden?: boolean;
  onClose?: () => void;
  children: React.ReactNode;
}

interface ErrorBoundaryState {
  error: Error | null;
  resetKey: unknown;
}

/** True when a lazy-loaded file is gone, usually because Foundry was updated while the tab was open. */
export function isMissingChunkError(error: Error): boolean {
  return /dynamically imported module|importing a module script|preload CSS/i.test(error.message);
}

export class ErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  declare props: Readonly<ErrorBoundaryProps>;
  state: ErrorBoundaryState = { error: null, resetKey: this.props.resetKey };

  static getDerivedStateFromError(error: unknown): Partial<ErrorBoundaryState> {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }

  static getDerivedStateFromProps(
    props: ErrorBoundaryProps,
    state: ErrorBoundaryState
  ): Partial<ErrorBoundaryState> | null {
    return Object.is(props.resetKey, state.resetKey)
      ? null
      : { error: null, resetKey: props.resetKey };
  }

  componentDidCatch(error: unknown, info: React.ErrorInfo) {
    console.error(`${this.props.name} failed to render`, error, info.componentStack);
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    if (this.props.hidden) return null;
    const { name, className = '', onClose } = this.props;
    return (
      <div
        role="alert"
        data-testid="error-boundary"
        className={`rounded-xl border border-amber-500/30 bg-[var(--surface-elevated)] px-4 py-3 text-xs text-zinc-700 dark:text-zinc-200 space-y-2 ${className}`}
      >
        <div className="flex items-center gap-2 font-medium">
          <AlertTriangle className="w-4 h-4 text-amber-500 shrink-0" />
          {isMissingChunkError(error)
            ? `${name} could not be loaded. Foundry may have been updated or stopped. Reload to continue.`
            : `${name} could not be displayed.`}
        </div>
        <pre className="font-mono text-[11px] text-zinc-500 dark:text-zinc-400 whitespace-pre-wrap break-words max-h-32 overflow-y-auto">
          {error.message}
        </pre>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg font-medium bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-950 hover:opacity-90"
          >
            <RotateCcw className="w-3 h-3" />
            Reload
          </button>
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              className="px-2.5 py-1 rounded-lg font-medium hover:bg-zinc-100 dark:hover:bg-white/[0.06]"
            >
              Close
            </button>
          )}
        </div>
      </div>
    );
  }
}

interface LazyPanelProps {
  name: string;
  /** Loads on the first `true` and then stays mounted, so the panel keeps its state when hidden. */
  open: boolean;
  resetKey?: unknown;
  onClose?: () => void;
  modal?: boolean;
  /** Wraps a non-modal panel in an element with this class. */
  className?: string;
  children: React.ReactNode;
}

/** Loads a panel's code when it is first shown and contains any failure to that panel. */
export function LazyPanel({
  name,
  open,
  resetKey,
  onClose,
  modal,
  className,
  children,
}: LazyPanelProps) {
  const [opened, setOpened] = useState(open);
  if (open && !opened) setOpened(true);
  const panel = opened && (
    <ErrorBoundary
      name={name}
      resetKey={modal ? open : resetKey}
      hidden={modal && !open}
      onClose={onClose}
      className={modal ? 'fixed inset-x-4 top-20 z-50 mx-auto max-w-md shadow-2xl' : 'm-4'}
    >
      <Suspense
        fallback={
          modal ? null : (
            <div role="status" className="p-4 text-xs text-zinc-400">
              Loading…
            </div>
          )
        }
      >
        {children}
      </Suspense>
    </ErrorBoundary>
  );
  return className ? <div className={className}>{panel}</div> : panel;
}
