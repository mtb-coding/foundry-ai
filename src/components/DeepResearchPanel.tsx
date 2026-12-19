import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Check,
  ChevronDown,
  ChevronUp,
  Clock,
  Compass,
  ExternalLink,
  FileText,
  Globe,
  List,
  Loader2,
  Maximize2,
  Minimize2,
  Search,
  Sparkles,
  Terminal,
  Users,
} from 'lucide-react';
import type { AgentRound, AgentToolStep } from '../types/harness';
import {
  buildDeepResearchTimeline,
  type ResearchEvent,
  type ResearchWebResult,
} from '../utils/deepResearchTimeline';

interface DeepResearchPanelProps {
  rounds?: AgentRound[];
  steps: AgentToolStep[];
  liveThinking?: string;
  liveContent?: string;
  isThinkingNow?: boolean;
  isStreaming: boolean;
  hasFinalContent: boolean;
}

const BADGE_PALETTES = [
  'bg-cyan-500/15 text-cyan-700 dark:text-cyan-300 border-cyan-500/25',
  'bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 border-indigo-500/25',
  'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/25',
  'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/25',
  'bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/25',
  'bg-violet-500/15 text-violet-700 dark:text-violet-300 border-violet-500/25',
];

function hashDomain(domain: string): number {
  let h = 0;
  for (let i = 0; i < domain.length; i++) {
    h = (h * 31 + domain.charCodeAt(i)) | 0;
  }
  return Math.abs(h);
}

const DomainBadge: React.FC<{ domain: string; size?: 'sm' | 'md'; stacked?: boolean }> = ({
  domain,
  size = 'sm',
  stacked = false,
}) => {
  const clean = (domain || 'web').toLowerCase();
  const parts = clean.split('.').filter(Boolean);
  const labelChar = (parts.length >= 2 ? parts[parts.length - 2][0] : clean[0] || 'W').toUpperCase();
  const palette = BADGE_PALETTES[hashDomain(clean) % BADGE_PALETTES.length];
  const dims = size === 'md' ? 'w-5 h-5 text-[10px]' : 'w-4 h-4 text-[9px]';

  return (
    <span
      aria-hidden="true"
      className={`inline-flex items-center justify-center rounded-full border font-semibold font-mono shrink-0 select-none ${dims} ${palette} ${
        stacked ? 'ring-2 ring-white dark:ring-[#0D0D0F]' : ''
      }`}
    >
      {labelChar}
    </span>
  );
};

function formatElapsed(seconds: number): string {
  if (seconds < 1) return '<1s';
  if (seconds < 60) return `${Math.round(seconds)}s`;
  const mins = Math.floor(seconds / 60);
  const rem = Math.round(seconds % 60);
  return `${mins}m ${rem}s`;
}

const SearchResultRows: React.FC<{
  eventId: string;
  results: ResearchWebResult[];
}> = ({ eventId, results }) => {
  const [expanded, setExpanded] = useState(false);
  const visibleLimit = 4;
  const visible = expanded ? results : results.slice(0, visibleLimit);
  const hiddenCount = Math.max(0, results.length - visibleLimit);

  if (results.length === 0) return null;

  return (
    <div className="pl-5 space-y-1.5">
      {visible.map((res, idx) => (
        <a
          key={`${eventId}-${res.url}-${idx}`}
          href={res.url}
          target="_blank"
          rel="noopener noreferrer"
          className="group/link flex items-center gap-2 text-[12.5px] leading-snug rounded-md py-0.5 -mx-1 px-1 hover:bg-zinc-200/50 dark:hover:bg-white/[0.04] transition-colors min-w-0"
        >
          <DomainBadge domain={res.domain} />
          <span className="text-zinc-800 dark:text-zinc-200 group-hover/link:text-cyan-700 dark:group-hover/link:text-cyan-300 truncate transition-colors">
            {res.title}
          </span>
          <span className="text-[11px] text-zinc-400 dark:text-zinc-500 shrink-0 max-w-[115px] sm:max-w-[200px] truncate font-mono">
            {res.domain}
          </span>
        </a>
      ))}
      {hiddenCount > 0 && (
        <button
          type="button"
          data-testid={`research-see-more-${eventId}`}
          onClick={() => setExpanded((prev) => !prev)}
          className="text-[11.5px] font-medium text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 transition-colors pt-0.5 cursor-pointer"
        >
          {expanded ? 'Show less' : `See more (${hiddenCount})`}
        </button>
      )}
    </div>
  );
};

export const DeepResearchPanel: React.FC<DeepResearchPanelProps> = ({
  rounds,
  steps,
  liveThinking,
  liveContent,
  isThinkingNow,
  isStreaming,
  hasFinalContent,
}) => {
  const [collapsed, setCollapsed] = useState(false);
  const [tallMode, setTallMode] = useState(false);
  const [pagesOpen, setPagesOpen] = useState(false);
  const [selectedPhaseId, setSelectedPhaseId] = useState<string | null>(null);
  const [elapsedSec, setElapsedSec] = useState(0);
  const startedAtRef = useRef<number | null>(null);
  const streamScrollRef = useRef<HTMLDivElement | null>(null);
  const autoFollowRef = useRef(true);
  const programmaticScrollRef = useRef(false);
  const wasStreamingRef = useRef(isStreaming);

  const timeline = useMemo(
    () =>
      buildDeepResearchTimeline({
        rounds,
        steps,
        liveThinking,
        liveContent,
        isThinkingNow,
        isStreaming,
        hasFinalContent,
      }),
    [rounds, steps, liveThinking, liveContent, isThinkingNow, isStreaming, hasFinalContent]
  );

  // Live elapsed timer while streaming
  useEffect(() => {
    if (!isStreaming) {
      startedAtRef.current = null;
      return;
    }
    if (startedAtRef.current === null) {
      startedAtRef.current = Date.now();
    }
    const timer = window.setInterval(() => {
      if (startedAtRef.current !== null) {
        setElapsedSec(Math.max(1, Math.floor((Date.now() - startedAtRef.current) / 1000)));
      }
    }, 500);
    return () => window.clearInterval(timer);
  }, [isStreaming]);

  useEffect(() => {
    if (isStreaming && !wasStreamingRef.current) {
      autoFollowRef.current = true;
    }
  }, [isStreaming]);

  const handleStreamScroll = () => {
    if (programmaticScrollRef.current) return;
    const el = streamScrollRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    autoFollowRef.current = distanceFromBottom <= 48;
  };

  // Auto-scroll right stream reliably as reasoning, searches, or browse findings stream in
  useEffect(() => {
    const justFinishedStreaming = wasStreamingRef.current && !isStreaming;
    wasStreamingRef.current = isStreaming;

    if (collapsed || !streamScrollRef.current) return;
    if (!isStreaming && !timeline.isActive && !justFinishedStreaming) return;
    if (!autoFollowRef.current) return;

    const el = streamScrollRef.current;
    programmaticScrollRef.current = true;
    el.scrollTop = el.scrollHeight;
    const raf = window.requestAnimationFrame(() => {
      if (streamScrollRef.current && autoFollowRef.current) {
        streamScrollRef.current.scrollTop = streamScrollRef.current.scrollHeight;
      }
      programmaticScrollRef.current = false;
    });
    return () => {
      window.cancelAnimationFrame(raf);
      programmaticScrollRef.current = false;
    };
  }, [timeline, liveThinking, isStreaming, collapsed, tallMode]);

  const displayedDuration = useMemo(() => {
    if (isStreaming) {
      return elapsedSec > 0 ? `${elapsedSec}s` : '0s';
    }
    if (timeline.totalDurationMs > 0) {
      return formatElapsed(timeline.totalDurationMs / 1000);
    }
    return elapsedSec > 0 ? `${elapsedSec}s` : '';
  }, [isStreaming, elapsedSec, timeline.totalDurationMs]);

  const uniqueDomains = useMemo(() => {
    const domains: string[] = [];
    const seen = new Set<string>();
    for (const p of timeline.uniquePages) {
      if (p.domain && !seen.has(p.domain)) {
        seen.add(p.domain);
        domains.push(p.domain);
      }
      if (domains.length >= 4) break;
    }
    return domains;
  }, [timeline.uniquePages]);

  const eventsByPhase = useMemo(() => {
    const map = new Map<string, ResearchEvent[]>();
    for (const evt of timeline.events) {
      const list = map.get(evt.phaseId) || [];
      list.push(evt);
      map.set(evt.phaseId, list);
    }
    return map;
  }, [timeline.events]);

  const handleSelectPhase = (phaseId: string) => {
    autoFollowRef.current = false;
    setSelectedPhaseId(phaseId);
    if (!streamScrollRef.current) return;
    const anchor = streamScrollRef.current.querySelector<HTMLElement>(
      `[data-phase-anchor="${phaseId}"]`
    );
    if (anchor) {
      anchor.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  };

  const renderEvent = (evt: ResearchEvent) => {
    if (evt.kind === 'reasoning') {
      return (
        <ul key={evt.id} className="space-y-1.5 text-[12.5px] leading-relaxed text-zinc-700 dark:text-zinc-300">
          {evt.bullets.map((bullet, idx) => (
            <li key={`${evt.id}-b-${idx}`} className="flex items-start gap-2">
              <span
                aria-hidden="true"
                className="w-1.5 h-1.5 rounded-full bg-zinc-400 dark:bg-zinc-500 mt-[7px] shrink-0"
              />
              <span>{bullet}</span>
            </li>
          ))}
        </ul>
      );
    }

    if (evt.kind === 'search') {
      const isRunning = evt.status === 'running';
      return (
        <div key={evt.id} className="space-y-1.5">
          <div className="flex items-center gap-2 text-[12.5px] text-zinc-600 dark:text-zinc-300">
            {isRunning ? (
              <Loader2 className="w-3.5 h-3.5 text-cyan-500 animate-spin shrink-0" />
            ) : (
              <Search className="w-3.5 h-3.5 text-zinc-400 dark:text-zinc-500 shrink-0" />
            )}
            <span className="truncate">
              Searching for{' '}
              <span className="font-semibold text-zinc-900 dark:text-zinc-100">
                &ldquo;{evt.query}&rdquo;
              </span>
            </span>
          </div>

          {evt.error ? (
            <div className="pl-5 flex items-center gap-1.5 text-[11.5px] text-red-600 dark:text-red-400">
              <AlertCircle className="w-3.5 h-3.5 shrink-0" />
              <span>{evt.error}</span>
            </div>
          ) : evt.totalCount > 0 ? (
            <>
              <div className="flex items-center gap-2 text-[12px] text-zinc-500 dark:text-zinc-400">
                <List className="w-3.5 h-3.5 text-zinc-400 dark:text-zinc-500 shrink-0" />
                <span className="tabular-nums">
                  {evt.totalCount} {evt.totalCount === 1 ? 'result' : 'results'} found
                </span>
              </div>
              <SearchResultRows eventId={evt.id} results={evt.results} />
            </>
          ) : null}
        </div>
      );
    }

    if (evt.kind === 'browse') {
      const isRunning = evt.status === 'running';
      return (
        <div key={evt.id} className="space-y-1.5">
          <div className="flex items-center gap-2 text-[12.5px] text-zinc-600 dark:text-zinc-300">
            {isRunning ? (
              <Loader2 className="w-3.5 h-3.5 text-cyan-500 animate-spin shrink-0" />
            ) : (
              <Globe className="w-3.5 h-3.5 text-zinc-400 dark:text-zinc-500 shrink-0" />
            )}
            <span>
              {isRunning
                ? `Reading ${evt.domain || 'primary source'}...`
                : 'Browsing results'}
            </span>
          </div>

          {evt.url && (
            <a
              href={evt.url}
              target="_blank"
              rel="noopener noreferrer"
              className="pl-5 group/link flex items-center gap-2 text-[12px] text-zinc-700 dark:text-zinc-200 hover:text-cyan-700 dark:hover:text-cyan-300 transition-colors min-w-0"
            >
              <DomainBadge domain={evt.domain} />
              <span className="truncate font-medium">{evt.title}</span>
              <span className="text-[11px] font-mono text-zinc-400 dark:text-zinc-500 shrink-0 max-w-[115px] sm:max-w-[200px] truncate">
                {evt.domain}
              </span>
            </a>
          )}

          {evt.error ? (
            <div className="pl-5 flex items-center gap-1.5 text-[11.5px] text-red-600 dark:text-red-400">
              <AlertCircle className="w-3.5 h-3.5 shrink-0" />
              <span>{evt.error}</span>
            </div>
          ) : evt.excerpt ? (
            <div className="pl-5 flex items-start gap-2 text-[12.5px] leading-relaxed text-zinc-700 dark:text-zinc-300">
              <span
                aria-hidden="true"
                className="w-1.5 h-1.5 rounded-full bg-zinc-400 dark:bg-zinc-500 mt-[7px] shrink-0"
              />
              <span>{evt.excerpt}</span>
            </div>
          ) : null}
        </div>
      );
    }

    if (evt.kind === 'subagents') {
      return (
        <div key={evt.id} className="space-y-1.5">
          <div className="flex items-center gap-2 text-[12.5px] text-zinc-600 dark:text-zinc-300">
            <Users className="w-3.5 h-3.5 text-cyan-500 shrink-0" />
            <span>Parallel research branches ({evt.branches.length})</span>
          </div>
          <div className="pl-5 grid grid-cols-1 sm:grid-cols-2 gap-1.5">
            {evt.branches.map((branch) => (
              <div
                key={branch.id}
                className="rounded-lg border border-zinc-200/80 dark:border-white/[0.07] bg-white/70 dark:bg-white/[0.02] px-2.5 py-1.5 text-[11.5px]"
              >
                <div className="flex items-center justify-between gap-1.5">
                  <span className="font-medium text-zinc-800 dark:text-zinc-100 truncate">
                    {branch.role}
                  </span>
                  {branch.status === 'running' ? (
                    <Loader2 className="w-3 h-3 text-cyan-500 animate-spin shrink-0" />
                  ) : (
                    <Check className="w-3 h-3 text-emerald-500 shrink-0" />
                  )}
                </div>
                <p className="text-[11px] text-zinc-500 dark:text-zinc-400 truncate mt-0.5">
                  {branch.activeTool || branch.task}
                </p>
              </div>
            ))}
          </div>
        </div>
      );
    }

    const isTimeTool = evt.name === 'get_current_time';
    const isSynthesizeNow = evt.name === 'synthesize_now';
    const isFileTool =
      evt.name === 'read_file' || evt.name === 'read_artifact' || evt.name === 'list_files' || evt.name === 'find_files';
    const ToolIcon = isSynthesizeNow
      ? Sparkles
      : isTimeTool
      ? Clock
      : isFileTool
      ? FileText
      : Terminal;
    const displayLabel = isSynthesizeNow
      ? 'Stopped research early — synthesizing from gathered findings'
      : isTimeTool
      ? evt.status === 'running'
        ? 'Checking current date & time...'
        : 'Checked current date & time'
      : evt.name === 'read_file' || evt.name === 'read_artifact'
      ? `Reading ${evt.summary || 'file'}`
      : evt.name;

    return (
      <div
        key={evt.id}
        className="flex items-center gap-2 text-[12px] text-zinc-500 dark:text-zinc-400"
      >
        {evt.status === 'running' ? (
          <Loader2 className="w-3.5 h-3.5 text-cyan-500 animate-spin shrink-0" />
        ) : (
          <ToolIcon
            className={`w-3.5 h-3.5 shrink-0 ${
              isSynthesizeNow ? 'text-cyan-500' : 'text-zinc-400 dark:text-zinc-500'
            }`}
          />
        )}
        <span
          className={
            isTimeTool || isSynthesizeNow
              ? 'text-zinc-600 dark:text-zinc-300'
              : 'font-mono text-zinc-700 dark:text-zinc-300'
          }
        >
          {displayLabel}
        </span>
        {!isTimeTool && !isSynthesizeNow && evt.name !== 'read_file' && evt.name !== 'read_artifact' && evt.summary && (
          <span className="truncate">{evt.summary}</span>
        )}
      </div>
    );
  };

  return (
    <div className="space-y-2" data-testid="deep-research-panel">
      {collapsed ? (
        <button
          type="button"
          data-testid="deep-research-expand-bar"
          onClick={() => setCollapsed(false)}
          className="w-full flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-2xl border border-zinc-200/90 dark:border-white/[0.08] bg-zinc-50/95 dark:bg-[#141418] hover:border-zinc-300 dark:hover:border-white/[0.15] text-xs transition-colors cursor-pointer"
        >
          <span className="inline-flex items-center gap-2 min-w-0">
            {isStreaming ? (
              <Loader2 className="w-3.5 h-3.5 text-cyan-500 animate-spin shrink-0" />
            ) : (
              <Compass className="w-3.5 h-3.5 text-cyan-600 dark:text-cyan-400 shrink-0" />
            )}
            <span className="font-semibold text-zinc-900 dark:text-zinc-100">Deep Research</span>
            <span className="text-zinc-500 dark:text-zinc-400 truncate">
              {timeline.phases.length} steps
              {timeline.uniquePages.length > 0
                ? ` · ${timeline.uniquePages.length} web ${timeline.uniquePages.length === 1 ? 'page' : 'pages'}`
                : ''}
              {displayedDuration ? ` · ${displayedDuration}` : ''}
            </span>
          </span>
          <ChevronDown className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
        </button>
      ) : (
        <div className="rounded-2xl border border-zinc-200/90 dark:border-white/[0.08] bg-zinc-50/95 dark:bg-[#141418] overflow-hidden">
          <div
            className={`flex flex-col md:flex-row transition-[height] duration-200 ${
              tallMode ? 'md:h-[640px]' : 'md:h-[460px]'
            }`}
          >
            {/* Left Vertical Stepper Rail */}
            <aside
              aria-label="Research stages"
              className="w-full md:w-[228px] md:h-full shrink-0 border-b md:border-b-0 md:border-r border-zinc-200/80 dark:border-white/[0.07] bg-zinc-100/60 dark:bg-[#111115] p-3.5 flex flex-col justify-between gap-3"
            >
              <div className="space-y-3.5 min-h-0 md:overflow-y-auto pr-0.5">
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-start gap-2 min-w-0">
                    <Compass className="w-4 h-4 text-cyan-600 dark:text-cyan-400 mt-0.5 shrink-0" />
                    <div className="min-w-0">
                      <div className="text-[13px] font-semibold text-zinc-900 dark:text-zinc-100 leading-tight">
                        Deep Research
                      </div>
                      {displayedDuration && (
                        <div className="text-[11px] font-mono tabular-nums text-zinc-500 dark:text-zinc-400 mt-0.5">
                          {displayedDuration}
                        </div>
                      )}
                    </div>
                  </div>
                </div>

                <ol className="space-y-0" data-testid="deep-research-phases">
                  {timeline.phases.map((phase, idx) => {
                    const isLast = idx === timeline.phases.length - 1;
                    const isActive = phase.status === 'active';
                    const isSelected = selectedPhaseId === phase.id;
                    return (
                      <li key={phase.id} className="relative flex items-start gap-2.5 pb-3 last:pb-0">
                        {!isLast && (
                          <span
                            aria-hidden="true"
                            className="absolute left-[7px] top-[18px] bottom-0 w-px bg-zinc-300/90 dark:bg-white/[0.1]"
                          />
                        )}
                        <span className="relative z-10 mt-0.5 shrink-0">
                          {isActive ? (
                            <Loader2 className="w-4 h-4 text-cyan-600 dark:text-cyan-400 animate-spin" />
                          ) : (
                            <span className="inline-flex items-center justify-center w-4 h-4 rounded-full bg-zinc-700 dark:bg-zinc-300 text-white dark:text-zinc-950">
                              <Check className="w-2.5 h-2.5 stroke-[3]" />
                            </span>
                          )}
                        </span>
                        <button
                          type="button"
                          onClick={() => handleSelectPhase(phase.id)}
                          className={`text-left text-[12.5px] leading-snug transition-colors cursor-pointer min-w-0 ${
                            isActive
                              ? 'font-semibold text-zinc-950 dark:text-white'
                              : isSelected
                              ? 'font-medium text-cyan-700 dark:text-cyan-300'
                              : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200'
                          }`}
                        >
                          {phase.title}
                        </button>
                      </li>
                    );
                  })}
                </ol>
              </div>

              <div className="flex items-center gap-1 pt-2 border-t border-zinc-200/70 dark:border-white/[0.06] shrink-0">
                <button
                  type="button"
                  data-testid="deep-research-height-toggle"
                  onClick={() => setTallMode((v) => !v)}
                  aria-label={tallMode ? 'Compact research height' : 'Expand research height'}
                  title={tallMode ? 'Compact view' : 'Expand view'}
                  className="inline-flex items-center justify-center w-7 h-7 rounded-lg text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-200/70 dark:hover:bg-white/[0.06] transition-colors cursor-pointer"
                >
                  {tallMode ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
                </button>
                <button
                  type="button"
                  data-testid="deep-research-collapse-btn"
                  onClick={() => setCollapsed(true)}
                  aria-label="Collapse research panel"
                  title="Collapse research panel"
                  className="inline-flex items-center justify-center w-7 h-7 rounded-lg text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-200/70 dark:hover:bg-white/[0.06] transition-colors cursor-pointer"
                >
                  <ChevronUp className="w-3.5 h-3.5" />
                </button>
              </div>
            </aside>

            {/* Right Research Stream */}
            <div
              ref={streamScrollRef}
              onScroll={handleStreamScroll}
              data-testid="deep-research-stream"
              className={`flex-1 min-w-0 overflow-y-auto px-4 py-4 space-y-4 transition-[height] duration-200 ${
                tallMode ? 'h-[520px] md:h-full' : 'h-[380px] md:h-full'
              }`}
            >
              {timeline.phases.map((phase) => {
                const phaseEvents = eventsByPhase.get(phase.id) || [];
                if (phaseEvents.length === 0) return null;
                const isSelected = selectedPhaseId === phase.id;
                return (
                  <div
                    key={phase.id}
                    data-phase-anchor={phase.id}
                    className={`space-y-2.5 rounded-xl transition-colors ${
                      isSelected ? 'bg-cyan-500/[0.05] -mx-2 px-2 py-1.5' : ''
                    }`}
                  >
                    {phaseEvents.map(renderEvent)}
                  </div>
                );
              })}

              {timeline.events.length === 0 && (
                <div className="flex items-center gap-2 text-xs text-zinc-500 dark:text-zinc-400 py-4">
                  <Loader2 className="w-3.5 h-3.5 text-cyan-500 animate-spin" />
                  <span>Planning multi-source research angles...</span>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Bottom Consulted Web Pages Pill */}
      {timeline.uniquePages.length > 0 && (
        <div className="space-y-2">
          <button
            type="button"
            data-testid="deep-research-pages-pill"
            onClick={() => setPagesOpen((v) => !v)}
            aria-expanded={pagesOpen}
            className="inline-flex items-center gap-2 px-2.5 py-1.5 rounded-full border border-zinc-200/90 dark:border-white/[0.1] bg-white dark:bg-[#18181D] hover:border-zinc-300 dark:hover:border-white/[0.18] text-xs text-zinc-700 dark:text-zinc-200 transition-colors cursor-pointer"
          >
            {uniqueDomains.length > 0 && (
              <span className="inline-flex items-center -space-x-1.5">
                {uniqueDomains.map((dom) => (
                  <DomainBadge key={dom} domain={dom} size="sm" stacked />
                ))}
              </span>
            )}
            <span className="font-medium tabular-nums">
              {timeline.uniquePages.length}{' '}
              {timeline.uniquePages.length === 1 ? 'web page' : 'web pages'}
            </span>
            {pagesOpen ? (
              <ChevronUp className="w-3.5 h-3.5 text-zinc-400" />
            ) : (
              <ChevronDown className="w-3.5 h-3.5 text-zinc-400" />
            )}
          </button>

          {pagesOpen && (
            <div
              data-testid="deep-research-pages-drawer"
              className="rounded-xl border border-zinc-200/80 dark:border-white/[0.08] bg-zinc-50/90 dark:bg-[#141418] p-3 grid grid-cols-1 sm:grid-cols-2 gap-1.5"
            >
              {timeline.uniquePages.map((page, idx) => (
                <a
                  key={`${page.url}-${idx}`}
                  href={page.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="group/link flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg border border-zinc-200/70 dark:border-white/[0.06] bg-white dark:bg-[#1A1A20] hover:border-zinc-300 dark:hover:border-white/[0.16] text-xs transition-colors min-w-0"
                >
                  <span className="flex items-center gap-2 min-w-0">
                    <DomainBadge domain={page.domain} />
                    <span className="min-w-0">
                      <span className="block text-zinc-800 dark:text-zinc-200 group-hover/link:text-cyan-700 dark:group-hover/link:text-cyan-300 truncate font-medium">
                        {page.title}
                      </span>
                      <span className="block text-[10.5px] font-mono text-zinc-400 dark:text-zinc-500 truncate">
                        {page.domain}
                      </span>
                    </span>
                  </span>
                  <ExternalLink className="w-3 h-3 text-zinc-400 group-hover/link:text-zinc-700 dark:group-hover/link:text-zinc-200 shrink-0" />
                </a>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
