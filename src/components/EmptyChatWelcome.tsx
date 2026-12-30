import React, { useMemo } from 'react';
import {
  ArrowRight,
  BarChart3,
  Bot,
  ClipboardList,
  Compass,
  Feather,
  GitBranch,
  Layers,
  ShieldCheck,
  Sliders,
  Sparkles,
  Table2,
  Wrench,
} from 'lucide-react';
import type { StudioProject, StudioSession } from '../types/harness';
import { collectLibraryArtifacts, type LibraryArtifactItem } from '../utils/artifactVersions';
import { collectLibraryImages, type LibraryImageItem } from '../utils/imageGen';
import { getEmptyStateContent, type EmptyStateCard } from '../utils/emptyStateContent';
import { getTimeOfDayGreeting } from '../utils/studioTheme';
import { ArtifactPreviewThumbnail } from './ArtifactPreviewThumbnail';

interface EmptyChatWelcomeProps {
  incognito?: boolean;
  activeProject?: StudioProject | null;
  projectDotClass?: string;
  agentMode: boolean;
  planMode: boolean;
  deepResearchMode: boolean;
  workspaceToolsEnabled: boolean;
  sessions: StudioSession[];
  onSelectPrompt: (prompt: string) => void;
  onOpenArtifact: (sessionId: string, artifactId: string) => void;
  onOpenLibrary: () => void;
}

type StarterVisual = {
  icon: React.FC<{ className?: string }>;
  toneClass: string;
};

function getStarterCardVisual(card: EmptyStateCard, idx: number): StarterVisual {
  const hay = `${card.title} ${card.subtitle}`.toLowerCase();
  if (/chart|math|compound|plot/.test(hay)) {
    return {
      icon: BarChart3,
      toneClass:
        'bg-amber-500/12 text-amber-700 dark:bg-amber-400/14 dark:text-amber-300',
    };
  }
  if (/dataset|csv|table|oltp|olap|migration/.test(hay)) {
    return {
      icon: Table2,
      toneClass:
        'bg-sky-500/12 text-sky-700 dark:bg-sky-400/14 dark:text-sky-300',
    };
  }
  if (/research|compare|runtime|architecture|diagram/.test(hay)) {
    return {
      icon: Compass,
      toneClass:
        'bg-emerald-500/12 text-emerald-700 dark:bg-emerald-400/14 dark:text-emerald-300',
    };
  }
  if (/write|refine|brief|clarify|scope/.test(hay)) {
    return {
      icon: Feather,
      toneClass:
        'bg-rose-500/12 text-rose-700 dark:bg-rose-400/14 dark:text-rose-300',
    };
  }
  if (/auth|security|sandbox/.test(hay)) {
    return {
      icon: ShieldCheck,
      toneClass:
        'bg-indigo-500/12 text-indigo-700 dark:bg-indigo-400/14 dark:text-indigo-300',
    };
  }
  if (/audit|fix|refactor|performance/.test(hay)) {
    return {
      icon: Wrench,
      toneClass:
        'bg-amber-500/12 text-amber-700 dark:bg-amber-400/14 dark:text-amber-300',
    };
  }
  if (/audio|sequencer|bpm/.test(hay)) {
    return {
      icon: Sliders,
      toneClass:
        'bg-violet-500/12 text-violet-700 dark:bg-violet-400/14 dark:text-violet-300',
    };
  }
  if (/kanban|board|mermaid|git/.test(hay)) {
    return {
      icon: GitBranch,
      toneClass:
        'bg-sky-500/12 text-sky-700 dark:bg-sky-400/14 dark:text-sky-300',
    };
  }

  const fallbacks: StarterVisual[] = [
    { icon: BarChart3, toneClass: 'bg-amber-500/12 text-amber-700 dark:bg-amber-400/14 dark:text-amber-300' },
    { icon: Table2, toneClass: 'bg-sky-500/12 text-sky-700 dark:bg-sky-400/14 dark:text-sky-300' },
    { icon: Compass, toneClass: 'bg-emerald-500/12 text-emerald-700 dark:bg-emerald-400/14 dark:text-emerald-300' },
    { icon: Feather, toneClass: 'bg-rose-500/12 text-rose-700 dark:bg-rose-400/14 dark:text-rose-300' },
  ];
  return fallbacks[idx % fallbacks.length];
}

type RecentLibraryEntry =
  | { kind: 'artifact'; timestamp: number; item: LibraryArtifactItem }
  | { kind: 'image'; timestamp: number; item: LibraryImageItem };

export const EmptyChatWelcome: React.FC<EmptyChatWelcomeProps> = ({
  incognito = false,
  activeProject,
  projectDotClass,
  agentMode,
  planMode,
  deepResearchMode,
  workspaceToolsEnabled,
  sessions,
  onSelectPrompt,
  onOpenArtifact,
  onOpenLibrary,
}) => {
  const modeEmpty = useMemo(
    () =>
      getEmptyStateContent({
        agentMode,
        planMode,
        deepResearchMode,
        workspaceToolsEnabled,
      }),
    [agentMode, planMode, deepResearchMode, workspaceToolsEnabled]
  );

  const isEverydayEmpty = !deepResearchMode && !planMode && !workspaceToolsEnabled;
  const greeting = useMemo(() => getTimeOfDayGreeting(), []);

  const recentLibrary = useMemo<RecentLibraryEntry[]>(() => {
    if (incognito) return [];
    const artifacts = collectLibraryArtifacts(sessions).map(
      (item): RecentLibraryEntry => ({
        kind: 'artifact',
        timestamp: item.updatedAt || 0,
        item,
      })
    );
    const images = collectLibraryImages(sessions).map(
      (item): RecentLibraryEntry => ({
        kind: 'image',
        timestamp: item.createdAt || 0,
        item,
      })
    );
    return [...artifacts, ...images]
      .sort((a, b) => b.timestamp - a.timestamp)
      .slice(0, 3);
  }, [sessions, incognito]);

  return (
    <div
      data-testid="empty-state-hero"
      className="min-h-full max-w-[760px] mx-auto flex flex-col justify-center space-y-5 py-4 animate-msg-enter"
    >
      <div className="space-y-2 text-center sm:text-left">
        {incognito ? (
          <>
            <div className="text-[12.5px] font-medium tracking-[-0.01em] text-violet-600 dark:text-violet-400">
              Incognito
            </div>
            <h1 className="font-display text-3xl sm:text-[38px] font-medium tracking-[-0.02em] text-zinc-900 dark:text-zinc-50 text-balance leading-[1.15]">
              Temporary Chat
            </h1>
            <p className="text-sm sm:text-[15px] text-zinc-500 dark:text-zinc-400 leading-relaxed max-w-xl">
              This session stays in memory only and is excluded from local history, backups, and saved Memory.
            </p>
          </>
        ) : (
          <>
            <div className="flex flex-wrap items-center justify-center sm:justify-start gap-2.5">
              {activeProject && (
                <div className="inline-flex items-center gap-2 text-xs font-medium text-zinc-600 dark:text-zinc-300">
                  <span
                    className={`w-2.5 h-2.5 rounded-full ${projectDotClass || 'bg-blue-500'}`}
                  />
                  <span>{activeProject.name}</span>
                  {Object.keys(activeProject.files).length > 0 && (
                    <span className="text-[11px] font-mono text-zinc-400 dark:text-zinc-500 tabular-nums">
                      · {Object.keys(activeProject.files).length} shared files
                    </span>
                  )}
                </div>
              )}
              <div
                data-testid="empty-state-mode-badge"
                className={`inline-flex items-center gap-1.5 text-[12px] font-medium tracking-[-0.01em] ${
                  deepResearchMode
                    ? 'text-cyan-600 dark:text-cyan-400'
                    : planMode
                    ? 'text-amber-600 dark:text-amber-400'
                    : isEverydayEmpty
                    ? 'text-zinc-500 dark:text-zinc-400'
                    : agentMode
                    ? 'text-emerald-600 dark:text-emerald-400'
                    : 'text-zinc-500 dark:text-zinc-400'
                }`}
              >
                {deepResearchMode ? (
                  <Compass className="w-3.5 h-3.5" />
                ) : planMode ? (
                  <ClipboardList className="w-3.5 h-3.5" />
                ) : isEverydayEmpty ? (
                  <Sparkles className="w-3.5 h-3.5" style={{ color: 'var(--accent-hex)' }} />
                ) : agentMode ? (
                  <Bot className="w-3.5 h-3.5" />
                ) : (
                  <Sparkles className="w-3.5 h-3.5" style={{ color: 'var(--accent-hex)' }} />
                )}
                <span>{modeEmpty.eyebrow}</span>
              </div>
            </div>
            <h1
              data-testid="empty-state-headline"
              className="font-display text-[28px] sm:text-[34px] font-medium tracking-[-0.02em] text-zinc-900 dark:text-zinc-50 text-balance leading-[1.16]"
            >
              {isEverydayEmpty ? (
                <>
                  <span>{greeting.salutation}</span>
                  <span className="text-zinc-400 dark:text-zinc-500 font-normal"> — </span>
                  <span>{greeting.promptLine}</span>
                </>
              ) : (
                modeEmpty.headline
              )}
            </h1>
            <p className="text-sm sm:text-[15px] text-zinc-500 dark:text-zinc-400 leading-relaxed max-w-xl">
              {modeEmpty.description}
            </p>
          </>
        )}
      </div>

      {/* Upgraded Visual Starter Cards */}
      <div
        className={`grid grid-cols-1 gap-3 ${
          modeEmpty.gridCols === 2 ? 'sm:grid-cols-2' : 'sm:grid-cols-3'
        }`}
      >
        {modeEmpty.cards.map((card, idx) => {
          const visual = getStarterCardVisual(card, idx);
          const Icon = visual.icon;
          return (
            <button
              key={card.title}
              type="button"
              data-testid="empty-starter-card"
              onClick={() => onSelectPrompt(card.prompt)}
              className="group text-left p-3.5 rounded-2xl border border-zinc-200/80 dark:border-white/[0.08] bg-[var(--surface-panel)] hover:border-zinc-300 dark:hover:border-white/[0.16] hover:-translate-y-0.5 transition-all duration-150 flex items-start gap-3 cursor-pointer"
            >
              <span
                aria-hidden="true"
                className={`w-8 h-8 rounded-xl flex items-center justify-center shrink-0 mt-0.5 transition-transform duration-150 group-hover:scale-105 ${visual.toneClass}`}
              >
                <Icon className="w-4 h-4" />
              </span>
              <span className="min-w-0 flex-1 space-y-1">
                <span className="block text-[13.5px] font-semibold text-zinc-900 dark:text-zinc-100 group-hover:text-zinc-950 dark:group-hover:text-white leading-snug">
                  {card.title}
                </span>
                <span className="block text-xs text-zinc-500 dark:text-zinc-400 leading-relaxed">
                  {card.subtitle}
                </span>
              </span>
            </button>
          );
        })}
      </div>

      {/* Jump Back In: Recent Library Strip */}
      {recentLibrary.length > 0 && (
        <div data-testid="empty-recent-library" className="space-y-2.5 pt-1">
          <div className="flex items-center justify-between gap-2 px-0.5">
            <div className="flex items-center gap-1.5 text-xs font-medium text-zinc-500 dark:text-zinc-400">
              <Layers className="w-3.5 h-3.5 shrink-0" />
              <span>Jump back in</span>
            </div>
            <button
              type="button"
              onClick={onOpenLibrary}
              className="inline-flex items-center gap-1 text-xs font-medium text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              <span>Open Library</span>
              <ArrowRight className="w-3 h-3" />
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            {recentLibrary.map((entry) => {
              if (entry.kind === 'artifact') {
                const art = entry.item;
                return (
                  <button
                    key={`art-${art.sessionId}-${art.id}`}
                    type="button"
                    data-testid={`empty-recent-artifact-${art.id}`}
                    onClick={() => onOpenArtifact(art.sessionId, art.id)}
                    className="group rounded-xl border border-zinc-200/80 dark:border-white/[0.08] bg-[var(--surface-panel)] hover:border-zinc-300 dark:hover:border-white/[0.16] hover:-translate-y-0.5 transition-all duration-150 overflow-hidden text-left cursor-pointer flex flex-col"
                  >
                    <div className="h-[78px] w-full overflow-hidden border-b border-zinc-200/60 dark:border-white/[0.06]">
                      <ArtifactPreviewThumbnail item={art} compact />
                    </div>
                    <div className="px-3 py-2 min-w-0">
                      <div className="text-xs font-medium text-zinc-900 dark:text-zinc-100 truncate">
                        {art.title}
                      </div>
                      <div className="text-[10.5px] font-mono text-zinc-500 dark:text-zinc-400 truncate mt-0.5">
                        {art.type.toUpperCase()}
                        <span aria-hidden="true"> · </span>
                        {art.sessionTitle}
                      </div>
                    </div>
                  </button>
                );
              }

              const img = entry.item;
              return (
                <button
                  key={`img-${img.id}`}
                  type="button"
                  data-testid={`empty-recent-image-${img.attachmentId}`}
                  onClick={onOpenLibrary}
                  className="group rounded-xl border border-zinc-200/80 dark:border-white/[0.08] bg-[var(--surface-panel)] hover:border-zinc-300 dark:hover:border-white/[0.16] hover:-translate-y-0.5 transition-all duration-150 overflow-hidden text-left cursor-pointer flex flex-col"
                >
                  <div className="h-[78px] w-full overflow-hidden bg-zinc-100 dark:bg-[#0D0D10] border-b border-zinc-200/60 dark:border-white/[0.06]">
                    <img
                      src={img.dataUrl}
                      alt={img.promptSnippet || img.name}
                      referrerPolicy="no-referrer"
                      className="w-full h-full object-cover group-hover:scale-[1.03] transition-transform duration-200"
                    />
                  </div>
                  <div className="px-3 py-2 min-w-0">
                    <div className="text-xs font-medium text-zinc-900 dark:text-zinc-100 truncate">
                      {img.promptSnippet || img.name}
                    </div>
                    <div className="text-[10.5px] font-mono text-zinc-500 dark:text-zinc-400 truncate mt-0.5">
                      {img.origin === 'generated' ? 'Generated' : 'Uploaded'}
                      <span aria-hidden="true"> · </span>
                      {img.sessionTitle}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
};
