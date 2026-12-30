import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Image as ImageIcon,
  Layers,
  Pin,
  PinOff,
  Search,
  Wrench,
  X,
} from 'lucide-react';
import {
  findActiveOutlineMessageId,
  type ConversationOutlineEntry,
} from '../utils/conversationOutline';

interface ConversationOutlineRailProps {
  entries: readonly ConversationOutlineEntry[];
  scrollContainerRef: React.RefObject<HTMLDivElement | null>;
  pinned: boolean;
  docked?: boolean;
  onTogglePinned: () => void;
  onJumpToTurn: (messageId: string) => void;
}

export const ConversationOutlineRail: React.FC<ConversationOutlineRailProps> = ({
  entries,
  scrollContainerRef,
  pinned,
  docked = false,
  onTogglePinned,
  onJumpToTurn,
}) => {
  const [hovered, setHovered] = useState(false);
  const [filterQuery, setFilterQuery] = useState('');
  const [activeMessageId, setActiveMessageId] = useState<string | null>(
    entries[0]?.userMessageId ?? null
  );
  const rafRef = useRef<number | null>(null);
  const closeHoverTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (closeHoverTimerRef.current !== null) {
        window.clearTimeout(closeHoverTimerRef.current);
      }
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (entries.length < 2) return;
    const container = scrollContainerRef.current;
    if (!container) return;

    const recomputeActive = () => {
      rafRef.current = null;
      const containerRect = container.getBoundingClientRect();
      const offsets: Array<{ id: string; top: number }> = [];
      for (const entry of entries) {
        const el = document.getElementById(`chat-msg-${entry.userMessageId}`);
        if (!el) continue;
        const rect = el.getBoundingClientRect();
        offsets.push({
          id: entry.userMessageId,
          top: rect.top - containerRect.top + container.scrollTop,
        });
      }
      const next = findActiveOutlineMessageId(
        offsets,
        container.scrollTop,
        container.clientHeight
      );
      if (next) {
        setActiveMessageId((prev) => (prev === next ? prev : next));
      }
    };

    const scheduleRecompute = () => {
      if (rafRef.current !== null) return;
      rafRef.current = window.requestAnimationFrame(recomputeActive);
    };

    recomputeActive();
    container.addEventListener('scroll', scheduleRecompute, { passive: true });
    window.addEventListener('resize', scheduleRecompute);
    return () => {
      container.removeEventListener('scroll', scheduleRecompute);
      window.removeEventListener('resize', scheduleRecompute);
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, [entries, scrollContainerRef]);

  useEffect(() => {
    if (!pinned && !hovered) {
      setFilterQuery('');
    }
  }, [pinned, hovered]);

  const filteredEntries = useMemo(() => {
    const q = filterQuery.trim().toLowerCase();
    if (!q) return entries;
    return entries.filter((entry) => entry.promptPreview.toLowerCase().includes(q));
  }, [entries, filterQuery]);

  if (entries.length < 2) return null;

  const scheduleCloseHover = () => {
    if (closeHoverTimerRef.current !== null) {
      window.clearTimeout(closeHoverTimerRef.current);
    }
    closeHoverTimerRef.current = window.setTimeout(() => {
      setHovered(false);
    }, 140);
  };

  const cancelCloseHover = () => {
    if (closeHoverTimerRef.current !== null) {
      window.clearTimeout(closeHoverTimerRef.current);
      closeHoverTimerRef.current = null;
    }
  };

  const renderPanelContent = (isPinnedView: boolean, isDocked: boolean) => (
    <div
      className={
        isDocked
          ? 'flex flex-col max-h-[min(65vh,calc(100%-2rem))] lg:max-h-none lg:h-full min-h-0'
          : 'flex flex-col max-h-[min(65vh,calc(100%-2rem))] min-h-0'
      }
    >
      <div className="shrink-0 flex items-center justify-between gap-2 px-3 py-2.5 border-b border-zinc-200/75 dark:border-white/[0.07]">
        <div className="min-w-0 flex items-center gap-1.5">
          <span className="text-[11.5px] font-semibold text-zinc-800 dark:text-zinc-100">
            Outline
          </span>
          <span className="text-[10.5px] font-mono tabular-nums text-zinc-400 dark:text-zinc-500">
            {entries.length} turns
          </span>
        </div>
        <div className="flex items-center gap-0.5 shrink-0">
          <button
            type="button"
            data-testid="conversation-outline-pin-btn"
            aria-label={isPinnedView ? 'Unpin outline panel' : 'Pin outline panel'}
            title={isPinnedView ? 'Unpin outline' : 'Pin outline'}
            onClick={onTogglePinned}
            className="p-1 rounded-md text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-200/60 dark:hover:bg-white/[0.08] transition-colors cursor-pointer"
          >
            {isPinnedView ? <PinOff className="w-3.5 h-3.5" /> : <Pin className="w-3.5 h-3.5" />}
          </button>
          {isPinnedView && (
            <button
              type="button"
              aria-label="Close outline panel"
              onClick={onTogglePinned}
              className="p-1 rounded-md text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-200/60 dark:hover:bg-white/[0.08] transition-colors cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {entries.length >= 8 && (
        <div className="shrink-0 px-2.5 pt-2 pb-1">
          <div className="relative">
            <Search className="w-3 h-3 text-zinc-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={filterQuery}
              onChange={(e) => setFilterQuery(e.target.value)}
              placeholder="Filter turns…"
              aria-label="Filter outline turns"
              className="w-full pl-7 pr-2.5 py-1 text-[11.5px] rounded-lg border border-zinc-200/80 dark:border-white/[0.1] bg-[var(--surface-subtle)] text-zinc-800 dark:text-zinc-200 placeholder:text-zinc-400 focus:outline-none focus:border-[var(--accent-border)]"
            />
          </div>
        </div>
      )}

      <ul className="flex-1 min-h-0 overflow-y-auto p-1.5 space-y-0.5">
        {filteredEntries.length === 0 ? (
          <li className="px-2.5 py-4 text-center text-[11px] text-zinc-400">
            No matching turns
          </li>
        ) : (
          filteredEntries.map((entry) => {
            const isActive = entry.userMessageId === activeMessageId;
            return (
              <li key={entry.userMessageId}>
                <button
                  type="button"
                  data-testid="conversation-outline-item"
                  aria-current={isActive ? 'location' : undefined}
                  onClick={() => {
                    setActiveMessageId(entry.userMessageId);
                    onJumpToTurn(entry.userMessageId);
                    if (!isPinnedView) setHovered(false);
                  }}
                  className={`w-full text-left px-2 py-1.5 rounded-xl border transition-colors flex items-start gap-2 cursor-pointer ${
                    isActive
                      ? 'border-[var(--accent-border)] bg-[var(--accent-soft)] text-zinc-950 dark:text-zinc-50'
                      : 'border-transparent text-zinc-600 dark:text-zinc-300 hover:bg-zinc-200/55 dark:hover:bg-white/[0.06] hover:text-zinc-950 dark:hover:text-white'
                  }`}
                >
                  <span
                    className={`font-mono text-[10px] tabular-nums mt-0.5 shrink-0 w-4 text-right ${
                      isActive ? 'font-semibold' : 'text-zinc-400 dark:text-zinc-500'
                    }`}
                    style={isActive ? { color: 'var(--accent-hex)' } : undefined}
                  >
                    {entry.index}
                  </span>
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="text-[11.5px] leading-snug line-clamp-2">
                      {entry.promptPreview}
                    </div>
                    {(entry.artifactCount > 0 ||
                      entry.toolStepCount > 0 ||
                      entry.imageCount > 0 ||
                      entry.hasError) && (
                      <div className="flex flex-wrap items-center gap-1.5 text-[10px] font-mono text-zinc-500 dark:text-zinc-400">
                        {entry.artifactCount > 0 && (
                          <span className="inline-flex items-center gap-0.5 text-amber-600 dark:text-amber-400">
                            <Layers className="w-2.5 h-2.5" />
                            {entry.artifactCount}
                          </span>
                        )}
                        {entry.toolStepCount > 0 && (
                          <span className="inline-flex items-center gap-0.5">
                            <Wrench className="w-2.5 h-2.5" />
                            {entry.toolStepCount}
                          </span>
                        )}
                        {entry.imageCount > 0 && (
                          <span className="inline-flex items-center gap-0.5 text-sky-600 dark:text-sky-400">
                            <ImageIcon className="w-2.5 h-2.5" />
                            {entry.imageCount}
                          </span>
                        )}
                        {entry.hasError && (
                          <span className="inline-flex items-center gap-0.5 text-red-500 dark:text-red-400">
                            <AlertCircle className="w-2.5 h-2.5" />
                          </span>
                        )}
                      </div>
                    )}
                  </div>
                </button>
              </li>
            );
          })
        )}
      </ul>
    </div>
  );

  if (pinned) {
    return (
      <nav
        aria-label="Conversation outline"
        data-testid="conversation-outline-panel"
        data-docked={docked ? 'true' : 'false'}
        className={
          docked
            ? 'absolute right-3 top-4 z-20 w-64 max-w-[calc(100%-1.5rem)] max-h-[calc(100%-7rem)] flex flex-col rounded-2xl border border-zinc-200/85 dark:border-white/[0.11] bg-[var(--surface-elevated)]/95 backdrop-blur-md shadow-xl shadow-black/15 dark:shadow-black/50 overflow-hidden lg:static lg:right-auto lg:top-auto lg:z-auto lg:w-64 lg:max-w-none lg:max-h-none lg:h-full lg:shrink-0 lg:rounded-none lg:border-0 lg:border-l lg:border-zinc-200/80 dark:lg:border-white/[0.07] lg:bg-[var(--surface-sidebar)]/65 lg:backdrop-blur-none lg:shadow-none'
            : 'absolute right-3 top-4 z-20 w-60 max-w-[calc(100%-1.5rem)] max-h-[calc(100%-7rem)] flex flex-col rounded-2xl border border-zinc-200/85 dark:border-white/[0.11] bg-[var(--surface-elevated)]/95 backdrop-blur-md shadow-xl shadow-black/15 dark:shadow-black/50 overflow-hidden'
        }
      >
        {renderPanelContent(true, docked)}
      </nav>
    );
  }

  return (
    <nav
      aria-label="Conversation outline"
      onMouseEnter={() => {
        cancelCloseHover();
        setHovered(true);
      }}
      onMouseLeave={scheduleCloseHover}
      onFocus={() => {
        cancelCloseHover();
        setHovered(true);
      }}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
          setHovered(false);
        }
      }}
      className="hidden lg:flex items-center absolute right-2 top-[44%] -translate-y-1/2 max-h-[calc(100%-8rem)] z-20"
    >
      {hovered && (
        <div
          data-testid="conversation-outline-popover"
          className="mr-2 w-64 max-h-[calc(100vh-14rem)] flex flex-col rounded-2xl border border-zinc-200/85 dark:border-white/[0.11] bg-[var(--surface-elevated)]/95 backdrop-blur-md shadow-2xl shadow-black/20 dark:shadow-black/60 overflow-hidden"
        >
          {renderPanelContent(false, false)}
        </div>
      )}

      <div
        data-testid="conversation-outline-minimap"
        className="flex flex-col items-end gap-1 py-2 px-1.5 rounded-full bg-[var(--surface-panel)]/70 backdrop-blur-xs border border-zinc-200/50 dark:border-white/[0.06] max-h-[56vh] overflow-y-auto"
      >
        {entries.map((entry) => {
          const isActive = entry.userMessageId === activeMessageId;
          const hasMedia = entry.artifactCount > 0 || entry.imageCount > 0;
          return (
            <button
              key={entry.userMessageId}
              type="button"
              aria-label={`Jump to turn ${entry.index}: ${entry.promptPreview}`}
              aria-current={isActive ? 'location' : undefined}
              title={`Turn ${entry.index}: ${entry.promptPreview}`}
              onClick={() => {
                setActiveMessageId(entry.userMessageId);
                onJumpToTurn(entry.userMessageId);
              }}
              className="group relative flex items-center justify-end py-0.5 cursor-pointer"
            >
              {hasMedia && !isActive && (
                <span
                  aria-hidden="true"
                  className="w-1 h-1 rounded-full bg-amber-500/80 mr-1 shrink-0"
                />
              )}
              <span
                className={`block h-[3px] rounded-full transition-all duration-150 ${
                  isActive
                    ? 'w-4 opacity-100'
                    : entry.hasError
                    ? 'w-2.5 bg-red-500/70 group-hover:w-3.5'
                    : 'w-2.5 bg-zinc-400/55 dark:bg-zinc-500/55 group-hover:w-3.5 group-hover:bg-zinc-700 dark:group-hover:bg-zinc-300'
                }`}
                style={isActive ? { backgroundColor: 'var(--accent-hex)' } : undefined}
              />
            </button>
          );
        })}
      </div>
    </nav>
  );
};
