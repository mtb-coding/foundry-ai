import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Archive,
  AudioLines,
  BookMarked,
  Bot,
  Brain,
  Compass,
  Cpu,
  FileCode2,
  History,
  Layers,
  MessageSquare,
  Moon,
  Plus,
  Search,
  SlidersHorizontal,
  Sun,
  Volume2,
} from 'lucide-react';
import type {
  OllamaModelInfo,
  ParsedArtifact,
  StudioSession,
  WorkspaceFile,
} from '../types/harness';
import { useModalFocusTrap } from '../utils/useModalFocusTrap';

export interface PaletteItem {
  id: string;
  category: 'Actions' | 'Models' | 'Files' | 'Artifacts' | 'Sessions';
  label: string;
  hint?: string;
  onSelect: () => void;
}

interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  models: OllamaModelInfo[];
  activeModel: string;
  files: Record<string, WorkspaceFile>;
  artifacts: ParsedArtifact[];
  sessions: StudioSession[];
  activeSessionId: string;
  agentMode: boolean;
  deepResearchMode?: boolean;
  activeView?: 'chat' | 'routines' | 'voice' | 'artifacts';
  ttsAutoRead?: boolean;
  theme: 'dark' | 'light';
  onNewSession: () => void;
  onSelectSession: (id: string) => void;
  onSelectModel: (name: string) => void;
  onOpenFile: (path: string) => void;
  onOpenArtifact: (art: ParsedArtifact) => void;
  onToggleAgentMode: () => void;
  onToggleDeepResearchMode?: () => void;
  onToggleVoiceChat?: () => void;
  onNewVoiceChat?: () => void;
  onOpenVoiceSettings?: () => void;
  onToggleTtsAutoRead?: () => void;
  onToggleTheme: () => void;
  onOpenSettings: () => void;
  onOpenMemory?: () => void;
  onOpenSkills?: () => void;
  onCompactContext?: () => void;
  onOpenTerminal?: () => void;
  onOpenGit?: () => void;
  onOpenCodeIntel?: () => void;
  onOpenBrowserInspector?: () => void;
  onImportMemory?: () => void;
  onOpenChangelog?: () => void;
  appVersion?: string;
  updateAvailable?: boolean;
}

export const CommandPalette: React.FC<CommandPaletteProps> = ({
  open,
  onClose,
  models,
  activeModel,
  files,
  artifacts,
  sessions,
  activeSessionId,
  agentMode,
  deepResearchMode = false,
  activeView = 'chat',
  ttsAutoRead = false,
  theme,
  onNewSession,
  onSelectSession,
  onSelectModel,
  onOpenFile,
  onOpenArtifact,
  onToggleAgentMode,
  onToggleDeepResearchMode,
  onToggleVoiceChat,
  onNewVoiceChat,
  onOpenVoiceSettings,
  onToggleTtsAutoRead,
  onToggleTheme,
  onOpenSettings,
  onOpenMemory,
  onOpenSkills,
  onCompactContext,
  onOpenTerminal,
  onOpenGit,
  onOpenCodeIntel,
  onOpenBrowserInspector,
  onImportMemory,
  onOpenChangelog,
  appVersion,
  updateAvailable = false,
}) => {
  const [query, setQuery] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  useModalFocusTrap({
    open,
    containerRef: dialogRef,
    onClose,
    initialFocusRef: searchInputRef,
  });

  useEffect(() => {
    if (open) {
      setQuery('');
      setSelectedIndex(0);
    }
  }, [open]);

  const allItems = useMemo<PaletteItem[]>(() => {
    const items: PaletteItem[] = [
      {
        id: 'act-new-session',
        category: 'Actions',
        label: 'New Session',
        hint: 'Workspace',
        onSelect: onNewSession,
      },
      ...(onToggleVoiceChat
        ? [
            {
              id: 'act-voice-chat',
              category: 'Actions' as const,
              label: activeView === 'voice' ? 'Exit Live Voice Chat' : 'Open Live Voice Chat',
              hint: activeView === 'voice' ? 'Return to text chat' : 'Hands-free audio',
              onSelect: onToggleVoiceChat,
            },
          ]
        : []),
      ...(onNewVoiceChat
        ? [
            {
              id: 'act-new-voice-chat',
              category: 'Actions' as const,
              label: 'New Voice Chat',
              hint: 'Fresh voice session',
              onSelect: onNewVoiceChat,
            },
          ]
        : []),
      ...(onToggleTtsAutoRead
        ? [
            {
              id: 'act-toggle-tts',
              category: 'Actions' as const,
              label: ttsAutoRead ? 'Disable Read Aloud (TTS)' : 'Enable Read Aloud (TTS)',
              hint: ttsAutoRead ? 'Auto-read ON' : 'Read replies aloud',
              onSelect: onToggleTtsAutoRead,
            },
          ]
        : []),
      ...(onOpenVoiceSettings
        ? [
            {
              id: 'act-voice-settings',
              category: 'Actions' as const,
              label: 'Open Voice & Audio Settings',
              hint: 'TTS · STT · VAD · Barge-in',
              onSelect: onOpenVoiceSettings,
            },
          ]
        : []),
      {
        id: 'act-toggle-agent',
        category: 'Actions',
        label: agentMode ? 'Disable Agent Tool Mode' : 'Enable Agent Tool Mode',
        hint: agentMode ? 'Currently On' : 'Currently Off',
        onSelect: onToggleAgentMode,
      },
      ...(onToggleDeepResearchMode
        ? [
            {
              id: 'act-toggle-research',
              category: 'Actions' as const,
              label: deepResearchMode ? 'Disable Deep Research Mode' : 'Enable Deep Research Mode',
              hint: deepResearchMode ? 'Multi-source search ON' : 'Multi-source search & citations',
              onSelect: onToggleDeepResearchMode,
            },
          ]
        : []),
      ...(onOpenMemory
        ? [
            {
              id: 'act-memory',
              category: 'Actions' as const,
              label: 'Open Persistent Model Memory',
              hint: 'Cross-session facts',
              onSelect: onOpenMemory,
            },
          ]
        : []),
      ...(onImportMemory
        ? [
            {
              id: 'act-import-memory',
              category: 'Actions' as const,
              label: 'Import Memory from Another AI',
              hint: 'ChatGPT · Claude · Gemini',
              onSelect: onImportMemory,
            },
          ]
        : []),
      ...(onOpenSkills
        ? [
            {
              id: 'act-skills',
              category: 'Actions' as const,
              label: 'Manage Agent Skills',
              hint: 'SKILL.md playbooks · /slug',
              onSelect: onOpenSkills,
            },
          ]
        : []),
      ...(onCompactContext
        ? [
            {
              id: 'act-compact',
              category: 'Actions' as const,
              label: 'Compact Conversation Context',
              hint: 'Summarize older turns',
              onSelect: onCompactContext,
            },
          ]
        : []),
      ...(onOpenTerminal
        ? [
            {
              id: 'act-terminal',
              category: 'Actions' as const,
              label: 'Open Persistent Terminal (PTY)',
              hint: 'Studio · Shell & background servers',
              onSelect: onOpenTerminal,
            },
          ]
        : []),
      ...(onOpenGit
        ? [
            {
              id: 'act-git',
              category: 'Actions' as const,
              label: 'Open Git Panel & Diffs',
              hint: 'Status · Stage · Commit · Branches',
              onSelect: onOpenGit,
            },
          ]
        : []),
      ...(onOpenCodeIntel
        ? [
            {
              id: 'act-code-intel',
              category: 'Actions' as const,
              label: 'Open Code Intel & Diagnostics',
              hint: 'Symbols · References · esbuild + tsc',
              onSelect: onOpenCodeIntel,
            },
          ]
        : []),
      ...(onOpenBrowserInspector
        ? [
            {
              id: 'act-browser-inspector',
              category: 'Actions' as const,
              label: 'Open Headless Browser Inspector',
              hint: 'Inspect localhost or HTTPS URLs',
              onSelect: onOpenBrowserInspector,
            },
          ]
        : []),
      {
        id: 'act-settings',
        category: 'Actions',
        label: 'Open Engine & Agent Settings',
        hint: 'Ollama · Sandbox · Cloud',
        onSelect: onOpenSettings,
      },
      {
        id: 'act-theme',
        category: 'Actions',
        label: theme === 'dark' ? 'Switch to Light Appearance' : 'Switch to Dark Appearance',
        hint: 'Theme',
        onSelect: onToggleTheme,
      },
      ...(onOpenChangelog
        ? [
            {
              id: 'act-changelog',
              category: 'Actions' as const,
              label: 'Version & Changelog',
              hint: updateAvailable
                ? 'Update available'
                : appVersion
                ? `${appVersion} · Releases`
                : 'Releases & updates',
              onSelect: onOpenChangelog,
            },
          ]
        : []),
    ];

    for (const m of models) {
      items.push({
        id: `model-${m.name}`,
        category: 'Models',
        label: `Switch model: ${m.name}`,
        hint: m.name === activeModel ? 'Active' : m.parameterSize,
        onSelect: () => onSelectModel(m.name),
      });
    }

    for (const art of artifacts) {
      items.push({
        id: `art-${art.id}`,
        category: 'Artifacts',
        label: art.title,
        hint: art.type.toUpperCase(),
        onSelect: () => onOpenArtifact(art),
      });
    }

    for (const file of Object.values(files)) {
      items.push({
        id: `file-${file.path}`,
        category: 'Files',
        label: file.path,
        hint: `${file.content.split('\n').length} lines`,
        onSelect: () => onOpenFile(file.path),
      });
    }

    for (const sess of sessions) {
      items.push({
        id: `sess-${sess.id}`,
        category: 'Sessions',
        label: sess.title,
        hint: sess.id === activeSessionId ? 'Active' : `${sess.messages.length} msgs`,
        onSelect: () => onSelectSession(sess.id),
      });
    }

    return items;
  }, [
    models,
    activeModel,
    files,
    artifacts,
    sessions,
    activeSessionId,
    agentMode,
    deepResearchMode,
    activeView,
    ttsAutoRead,
    theme,
    onNewSession,
    onToggleVoiceChat,
    onNewVoiceChat,
    onToggleTtsAutoRead,
    onOpenVoiceSettings,
    onToggleAgentMode,
    onToggleDeepResearchMode,
    onOpenMemory,
    onImportMemory,
    onOpenSkills,
    onCompactContext,
    onOpenTerminal,
    onOpenGit,
    onOpenCodeIntel,
    onOpenBrowserInspector,
    onOpenSettings,
    onToggleTheme,
    onOpenChangelog,
    appVersion,
    updateAvailable,
    onSelectModel,
    onOpenArtifact,
    onOpenFile,
    onSelectSession,
  ]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return allItems.slice(0, 14);
    return allItems
      .filter(
        (item) =>
          item.label.toLowerCase().includes(q) ||
          item.category.toLowerCase().includes(q) ||
          (item.hint && item.hint.toLowerCase().includes(q))
      )
      .slice(0, 16);
  }, [allItems, query]);

  useEffect(() => {
    setSelectedIndex(0);
  }, [query]);

  if (!open) return null;

  const getIcon = (item: PaletteItem) => {
    if (item.id === 'act-new-session') return <Plus className="w-3.5 h-3.5 text-blue-500" />;
    if (item.id === 'act-voice-chat' || item.id === 'act-new-voice-chat') {
      return <AudioLines className="w-3.5 h-3.5 text-sky-500" />;
    }
    if (item.id === 'act-toggle-tts') return <Volume2 className="w-3.5 h-3.5 text-sky-500" />;
    if (item.id === 'act-voice-settings') {
      return <SlidersHorizontal className="w-3.5 h-3.5 text-sky-500" />;
    }
    if (item.id === 'act-toggle-agent') return <Bot className="w-3.5 h-3.5 text-emerald-500" />;
    if (item.id === 'act-toggle-research') return <Compass className="w-3.5 h-3.5 text-cyan-500" />;
    if (item.id === 'act-memory') return <Brain className="w-3.5 h-3.5 text-blue-500" />;
    if (item.id === 'act-skills') return <BookMarked className="w-3.5 h-3.5 text-blue-500" />;
    if (item.id === 'act-compact') return <Archive className="w-3.5 h-3.5 text-amber-500" />;
    if (item.id === 'act-settings') return <SlidersHorizontal className="w-3.5 h-3.5 text-zinc-400" />;
    if (item.id === 'act-changelog') return <History className="w-3.5 h-3.5 text-zinc-400" />;
    if (item.id === 'act-theme') {
      return theme === 'dark' ? (
        <Sun className="w-3.5 h-3.5 text-amber-400" />
      ) : (
        <Moon className="w-3.5 h-3.5 text-zinc-500" />
      );
    }
    if (item.category === 'Models') return <Cpu className="w-3.5 h-3.5 text-indigo-400" />;
    if (item.category === 'Artifacts') return <Layers className="w-3.5 h-3.5 text-blue-500" />;
    if (item.category === 'Files') return <FileCode2 className="w-3.5 h-3.5 text-zinc-400" />;
    return <MessageSquare className="w-3.5 h-3.5 text-zinc-400" />;
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setSelectedIndex((idx) => (filtered.length > 0 ? (idx + 1) % filtered.length : 0));
      return;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      setSelectedIndex((idx) =>
        filtered.length > 0 ? (idx - 1 + filtered.length) % filtered.length : 0
      );
      return;
    }
    if (e.key === 'Enter' && filtered[selectedIndex]) {
      e.preventDefault();
      filtered[selectedIndex].onSelect();
      onClose();
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center pt-[14vh] px-4 bg-black/60 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label="Command palette"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={handleKeyDown}
        className="w-full max-w-xl rounded-2xl border border-zinc-200 dark:border-white/[0.1] bg-[var(--surface-panel)] shadow-2xl overflow-hidden"
      >
        <div className="flex items-center gap-3 px-4 py-3 border-b border-zinc-200/80 dark:border-white/[0.07]">
          <Search className="w-4 h-4 text-zinc-400 shrink-0" />
          <input
            ref={searchInputRef}
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search files, models, artifacts, sessions, voice, or actions..."
            aria-label="Command palette search"
            className="flex-1 bg-transparent text-sm text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 dark:placeholder:text-zinc-500 focus:outline-none"
          />
          <span className="text-[11px] font-mono text-zinc-400">ESC</span>
        </div>

        <div className="max-h-80 overflow-y-auto p-1.5">
          {filtered.length === 0 ? (
            <div className="px-4 py-8 text-center text-xs text-zinc-500">
              No matching commands or workspace items.
            </div>
          ) : (
            filtered.map((item, idx) => {
              const active = idx === selectedIndex;
              return (
                <button
                  key={item.id}
                  type="button"
                  onMouseEnter={() => setSelectedIndex(idx)}
                  onClick={() => {
                    item.onSelect();
                    onClose();
                  }}
                  className={`w-full px-3 py-2 rounded-xl flex items-center justify-between gap-3 text-left transition-colors ${
                    active
                      ? 'bg-zinc-100 dark:bg-white/[0.08] text-zinc-900 dark:text-zinc-50'
                      : 'text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100/70 dark:hover:bg-white/[0.04]'
                  }`}
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    {getIcon(item)}
                    <span className="text-xs font-medium truncate">{item.label}</span>
                  </div>
                  <span className="text-[11px] font-mono text-zinc-400 dark:text-zinc-500 shrink-0">
                    {item.hint || item.category}
                  </span>
                </button>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
};
