import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Archive,
  AudioLines,
  BookMarked,
  Bot,
  Brain,
  CalendarClock,
  Compass,
  Cpu,
  EyeOff,
  FileCode2,
  FileDown,
  FileText,
  History,
  Keyboard,
  Layers,
  ListTree,
  MessageSquare,
  Monitor,
  Moon,
  Palette,
  PanelLeft,
  PanelRight,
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
import type { ConversationExportFormat } from '../utils/conversationExport';
import { detectIsMac, formatShortcutBadge } from '../utils/keyboardShortcuts';
import {
  STUDIO_THEME_PRESETS,
  type StudioThemePresetId,
  type ThemePreference,
} from '../utils/studioTheme';
import { useModalFocusTrap } from '../utils/useModalFocusTrap';

export interface PaletteItem {
  id: string;
  category: 'Actions' | 'Theme' | 'Models' | 'Files' | 'Artifacts' | 'Sessions';
  label: string;
  hint?: string;
  shortcut?: string;
  swatches?: [string, string, string];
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
  themePreference?: ThemePreference;
  themePreset?: StudioThemePresetId;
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
  onChangeThemePreference?: (preference: ThemePreference) => void;
  onChangeThemePreset?: (preset: StudioThemePresetId) => void;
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
  onOpenLibrary?: () => void;
  onOpenRoutines?: () => void;
  onToggleIncognito?: () => void;
  isIncognito?: boolean;
  onToggleSidebar?: () => void;
  onToggleStudio?: () => void;
  onToggleOutline?: () => void;
  outlinePinned?: boolean;
  onOpenInChatSearch?: () => void;
  onOpenShortcuts?: () => void;
  onExportConversation?: (format: ConversationExportFormat) => void;
  autoThink?: boolean;
  onToggleAutoThink?: () => void;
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
  themePreference,
  themePreset = 'warm',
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
  onChangeThemePreference,
  onChangeThemePreset,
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
  onOpenLibrary,
  onOpenRoutines,
  onToggleIncognito,
  isIncognito = false,
  onToggleSidebar,
  onToggleStudio,
  onToggleOutline,
  outlinePinned = false,
  onOpenInChatSearch,
  onOpenShortcuts,
  onExportConversation,
  autoThink = true,
  onToggleAutoThink,
  appVersion,
  updateAvailable = false,
}) => {
  const [query, setQuery] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const isMac = useMemo(() => detectIsMac(), []);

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
    const sc = (keys: readonly string[]) => formatShortcutBadge(keys, isMac);
    const items: PaletteItem[] = [
      {
        id: 'act-new-session',
        category: 'Actions',
        label: 'New Session',
        hint: 'Workspace',
        shortcut: sc(['Alt', 'N']),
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
      ...(onOpenLibrary
        ? [
            {
              id: 'act-library',
              category: 'Actions' as const,
              label: 'Open Artifacts & Image Library',
              hint: 'Gallery & versions',
              onSelect: onOpenLibrary,
            },
          ]
        : []),
      ...(onOpenRoutines
        ? [
            {
              id: 'act-routines',
              category: 'Actions' as const,
              label: 'Open Scheduled Routines',
              hint: 'Automated runs',
              onSelect: onOpenRoutines,
            },
          ]
        : []),
      ...(onToggleIncognito
        ? [
            {
              id: 'act-incognito',
              category: 'Actions' as const,
              label: isIncognito ? 'Exit Incognito Chat' : 'Start Incognito Chat',
              hint: isIncognito ? 'Currently private' : 'Not saved to history',
              onSelect: onToggleIncognito,
            },
          ]
        : []),
      ...(onOpenInChatSearch
        ? [
            {
              id: 'act-in-chat-search',
              category: 'Actions' as const,
              label: 'Search in Current Chat',
              hint: 'Find text',
              shortcut: sc(['Mod', 'Shift', 'F']),
              onSelect: onOpenInChatSearch,
            },
          ]
        : []),
      ...(onToggleOutline
        ? [
            {
              id: 'act-outline',
              category: 'Actions' as const,
              label: outlinePinned ? 'Unpin Conversation Outline' : 'Pin Conversation Outline',
              hint: 'Turn jump rail',
              shortcut: sc(['Mod', 'Shift', 'O']),
              onSelect: onToggleOutline,
            },
          ]
        : []),
      ...(onToggleSidebar
        ? [
            {
              id: 'act-sidebar',
              category: 'Actions' as const,
              label: 'Toggle Sessions Sidebar',
              hint: 'Layout',
              shortcut: sc(['Mod', 'B']),
              onSelect: onToggleSidebar,
            },
          ]
        : []),
      ...(onToggleStudio
        ? [
            {
              id: 'act-studio-toggle',
              category: 'Actions' as const,
              label: 'Toggle Studio Split Pane',
              hint: 'Layout',
              shortcut: sc(['Mod', 'J']),
              onSelect: onToggleStudio,
            },
          ]
        : []),
      ...(onToggleAutoThink
        ? [
            {
              id: 'act-toggle-autothink',
              category: 'Actions' as const,
              label: autoThink ? 'Disable Auto Think Mode' : 'Enable Auto Think Mode',
              hint: autoThink ? 'Auto ON · Manual fallback' : 'Adaptive depth per query',
              onSelect: onToggleAutoThink,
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
      ...(onExportConversation
        ? [
            {
              id: 'act-export-md',
              category: 'Actions' as const,
              label: 'Export Conversation as Markdown (.md)',
              hint: 'Active branch · .md',
              onSelect: () => onExportConversation('md'),
            },
            {
              id: 'act-export-txt',
              category: 'Actions' as const,
              label: 'Export Conversation as Plain Text (.txt)',
              hint: 'Active branch · .txt',
              onSelect: () => onExportConversation('txt'),
            },
            {
              id: 'act-export-pdf',
              category: 'Actions' as const,
              label: 'Export Conversation as PDF (.pdf)',
              hint: 'Active branch · .pdf',
              onSelect: () => onExportConversation('pdf'),
            },
          ]
        : []),
      {
        id: 'act-settings',
        category: 'Actions',
        label: 'Open Engine & Agent Settings',
        hint: 'Ollama · Sandbox · Cloud',
        shortcut: sc(['Mod', ',']),
        onSelect: onOpenSettings,
      },
      ...(onOpenShortcuts
        ? [
            {
              id: 'act-shortcuts',
              category: 'Actions' as const,
              label: 'Keyboard Shortcuts',
              hint: 'Cheatsheet',
              shortcut: sc(['Mod', '/']),
              onSelect: onOpenShortcuts,
            },
          ]
        : []),
      {
        id: 'act-theme',
        category: 'Theme',
        label: theme === 'dark' ? 'Switch to Light Appearance' : 'Switch to Dark Appearance',
        hint: 'Theme mode',
        onSelect: onToggleTheme,
      },
      ...(onChangeThemePreference
        ? [
            {
              id: 'act-theme-system',
              category: 'Theme' as const,
              label: 'Appearance: Auto (Follow System)',
              hint: themePreference === 'system' ? 'Active' : 'OS preference',
              onSelect: () => onChangeThemePreference('system'),
            },
          ]
        : []),
      ...(onChangeThemePreset
        ? STUDIO_THEME_PRESETS.map((p) => ({
            id: `act-preset-${p.id}`,
            category: 'Theme' as const,
            label: `Studio Theme: ${p.name}`,
            hint: themePreset === p.id ? 'Active' : p.tagline,
            swatches: theme === 'dark' ? p.darkSwatches : p.lightSwatches,
            onSelect: () => onChangeThemePreset(p.id),
          }))
        : []),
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
    isMac,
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
    themePreference,
    themePreset,
    isIncognito,
    outlinePinned,
    onNewSession,
    onToggleVoiceChat,
    onNewVoiceChat,
    onOpenLibrary,
    onOpenRoutines,
    onToggleIncognito,
    onOpenInChatSearch,
    onToggleOutline,
    onToggleSidebar,
    onToggleStudio,
    autoThink,
    onToggleAutoThink,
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
    onExportConversation,
    onOpenSettings,
    onOpenShortcuts,
    onToggleTheme,
    onChangeThemePreference,
    onChangeThemePreset,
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
    if (!q) return allItems.slice(0, 18);
    return allItems
      .filter(
        (item) =>
          item.label.toLowerCase().includes(q) ||
          item.category.toLowerCase().includes(q) ||
          (item.hint && item.hint.toLowerCase().includes(q)) ||
          (item.shortcut && item.shortcut.toLowerCase().includes(q))
      )
      .slice(0, 20);
  }, [allItems, query]);

  useEffect(() => {
    setSelectedIndex(0);
  }, [query]);

  if (!open) return null;

  const getIcon = (item: PaletteItem) => {
    if (item.swatches) {
      return (
        <span
          aria-hidden="true"
          className="inline-flex items-center shrink-0 rounded overflow-hidden border border-black/15 dark:border-white/[0.16] w-5 h-3.5"
        >
          <span className="w-1/3 h-full" style={{ backgroundColor: item.swatches[0] }} />
          <span className="w-1/3 h-full" style={{ backgroundColor: item.swatches[1] }} />
          <span className="w-1/3 h-full" style={{ backgroundColor: item.swatches[2] }} />
        </span>
      );
    }
    if (item.id === 'act-new-session') return <Plus className="w-3.5 h-3.5" style={{ color: 'var(--accent-hex)' }} />;
    if (item.id === 'act-voice-chat' || item.id === 'act-new-voice-chat') {
      return <AudioLines className="w-3.5 h-3.5 text-sky-500" />;
    }
    if (item.id === 'act-library') return <Layers className="w-3.5 h-3.5 text-amber-500" />;
    if (item.id === 'act-routines') return <CalendarClock className="w-3.5 h-3.5 text-blue-500" />;
    if (item.id === 'act-incognito') return <EyeOff className="w-3.5 h-3.5 text-violet-500" />;
    if (item.id === 'act-in-chat-search') return <Search className="w-3.5 h-3.5 text-zinc-400" />;
    if (item.id === 'act-outline') return <ListTree className="w-3.5 h-3.5 text-zinc-400" />;
    if (item.id === 'act-sidebar') return <PanelLeft className="w-3.5 h-3.5 text-zinc-400" />;
    if (item.id === 'act-studio-toggle') return <PanelRight className="w-3.5 h-3.5 text-zinc-400" />;
    if (item.id === 'act-shortcuts') return <Keyboard className="w-3.5 h-3.5 text-zinc-400" />;
    if (item.id === 'act-toggle-autothink') {
      return <Brain className="w-3.5 h-3.5" style={autoThink ? { color: 'var(--accent-hex)' } : undefined} />;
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
    if (item.id === 'act-export-md') return <FileCode2 className="w-3.5 h-3.5 text-zinc-400" />;
    if (item.id === 'act-export-txt') return <FileText className="w-3.5 h-3.5 text-zinc-400" />;
    if (item.id === 'act-export-pdf') return <FileDown className="w-3.5 h-3.5 text-zinc-400" />;
    if (item.id === 'act-settings') return <SlidersHorizontal className="w-3.5 h-3.5 text-zinc-400" />;
    if (item.id === 'act-changelog') return <History className="w-3.5 h-3.5 text-zinc-400" />;
    if (item.id === 'act-theme-system') return <Monitor className="w-3.5 h-3.5 text-zinc-400" />;
    if (item.id.startsWith('act-preset-')) return <Palette className="w-3.5 h-3.5 text-zinc-400" />;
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
            placeholder="Search actions, themes, shortcuts, models, files, or sessions..."
            aria-label="Command palette search"
            className="flex-1 bg-transparent text-sm text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 dark:placeholder:text-zinc-500 focus:outline-none"
          />
          <kbd className="px-1.5 py-0.5 rounded bg-[var(--surface-subtle)] border border-zinc-200/80 dark:border-white/[0.1] text-[10.5px] font-mono text-zinc-400">
            ESC
          </kbd>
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
                      ? 'bg-[var(--accent-soft)] text-zinc-950 dark:text-zinc-50'
                      : 'text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100/70 dark:hover:bg-white/[0.04]'
                  }`}
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    {getIcon(item)}
                    <span className="text-xs font-medium truncate">{item.label}</span>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    {item.hint && (
                      <span className="text-[11px] font-mono text-zinc-400 dark:text-zinc-500">
                        {item.hint}
                      </span>
                    )}
                    {item.shortcut && (
                      <kbd className="px-1.5 py-0.5 rounded-md bg-[var(--surface-subtle)] border border-zinc-200/80 dark:border-white/[0.1] text-[10px] font-mono text-zinc-500 dark:text-zinc-400">
                        {item.shortcut}
                      </kbd>
                    )}
                  </div>
                </button>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
};
