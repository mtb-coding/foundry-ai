import React, { useEffect, useMemo, useState } from 'react';
import {
  Archive,
  BookMarked,
  Bot,
  Brain,
  Cpu,
  FileCode2,
  Layers,
  MessageSquare,
  Moon,
  Plus,
  Search,
  SlidersHorizontal,
  Sun,
} from 'lucide-react';
import type {
  OllamaModelInfo,
  ParsedArtifact,
  StudioSession,
  WorkspaceFile,
} from '../types/harness';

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
  theme: 'dark' | 'light';
  onNewSession: () => void;
  onSelectSession: (id: string) => void;
  onSelectModel: (name: string) => void;
  onOpenFile: (path: string) => void;
  onOpenArtifact: (art: ParsedArtifact) => void;
  onToggleAgentMode: () => void;
  onToggleTheme: () => void;
  onOpenSettings: () => void;
  onOpenMemory?: () => void;
  onOpenSkills?: () => void;
  onCompactContext?: () => void;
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
  theme,
  onNewSession,
  onSelectSession,
  onSelectModel,
  onOpenFile,
  onOpenArtifact,
  onToggleAgentMode,
  onToggleTheme,
  onOpenSettings,
  onOpenMemory,
  onOpenSkills,
  onCompactContext,
}) => {
  const [query, setQuery] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);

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
      {
        id: 'act-toggle-agent',
        category: 'Actions',
        label: agentMode ? 'Disable Agent Tool Mode' : 'Enable Agent Tool Mode',
        hint: agentMode ? 'Currently On' : 'Currently Off',
        onSelect: onToggleAgentMode,
      },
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
      {
        id: 'act-settings',
        category: 'Actions',
        label: 'Open Engine & Agent Settings',
        hint: 'Ollama · VRAM · Prompts',
        onSelect: onOpenSettings,
      },
      {
        id: 'act-theme',
        category: 'Actions',
        label: theme === 'dark' ? 'Switch to Light Appearance' : 'Switch to Dark Appearance',
        hint: 'Theme',
        onSelect: onToggleTheme,
      },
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
    theme,
    onNewSession,
    onToggleAgentMode,
    onOpenMemory,
    onOpenSkills,
    onCompactContext,
    onOpenSettings,
    onToggleTheme,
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
    if (item.id === 'act-toggle-agent') return <Bot className="w-3.5 h-3.5 text-emerald-500" />;
    if (item.id === 'act-memory') return <Brain className="w-3.5 h-3.5 text-blue-500" />;
    if (item.id === 'act-skills') return <BookMarked className="w-3.5 h-3.5 text-blue-500" />;
    if (item.id === 'act-compact') return <Archive className="w-3.5 h-3.5 text-amber-500" />;
    if (item.id === 'act-settings') return <SlidersHorizontal className="w-3.5 h-3.5 text-slate-400" />;
    if (item.id === 'act-theme') {
      return theme === 'dark' ? (
        <Sun className="w-3.5 h-3.5 text-amber-400" />
      ) : (
        <Moon className="w-3.5 h-3.5 text-slate-500" />
      );
    }
    if (item.category === 'Models') return <Cpu className="w-3.5 h-3.5 text-indigo-400" />;
    if (item.category === 'Artifacts') return <Layers className="w-3.5 h-3.5 text-blue-500" />;
    if (item.category === 'Files') return <FileCode2 className="w-3.5 h-3.5 text-slate-400" />;
    return <MessageSquare className="w-3.5 h-3.5 text-slate-400" />;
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
      className="fixed inset-0 z-50 flex items-start justify-center pt-[14vh] px-4 bg-black/55 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Command palette"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={handleKeyDown}
        className="w-full max-w-xl rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#11141C] shadow-2xl overflow-hidden"
      >
        <div className="flex items-center gap-3 px-4 py-3 border-b border-slate-200 dark:border-slate-800">
          <Search className="w-4 h-4 text-slate-400 shrink-0" />
          <input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search files, models, artifacts, sessions, or actions..."
            aria-label="Command palette search"
            className="flex-1 bg-transparent text-sm text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none"
          />
          <span className="text-[11px] font-mono text-slate-400">ESC</span>
        </div>

        <div className="max-h-80 overflow-y-auto py-2">
          {filtered.length === 0 ? (
            <div className="px-4 py-8 text-center text-xs text-slate-500">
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
                  className={`w-full px-4 py-2 flex items-center justify-between gap-3 text-left transition-colors ${
                    active
                      ? 'bg-blue-500/12 text-blue-600 dark:text-blue-400'
                      : 'text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800/60'
                  }`}
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    {getIcon(item)}
                    <span className="text-xs font-medium truncate">{item.label}</span>
                  </div>
                  <span className="text-[11px] font-mono text-slate-400 shrink-0">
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
