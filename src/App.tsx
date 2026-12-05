import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Columns2,
  FileCode2,
  Layers,
  MessageSquare,
  Moon,
  PanelLeft,
  Plus,
  Server,
  SlidersHorizontal,
  Sun,
  Trash2,
} from 'lucide-react';
import type {
  ArtifactVersion,
  ChatMessage,
  InferenceSettings,
  OllamaModelInfo,
  ParsedArtifact,
  ParsedFileOp,
  StudioSession,
  UploadedAttachment,
  WorkspaceFile,
} from './types/harness';
import { inferLanguageFromPath, parseAssistantResponse } from './utils/harnessParser';
import { normalizeFilePath } from './utils/workspaceTree';
import { checkOllamaHealth, streamOllamaChat } from './utils/ollamaClient';
import { DEMO_LOCAL_MODELS, streamDemoResponse } from './utils/demoResponder';
import { ChatMessageCard } from './components/ChatMessageCard';
import { ArtifactStudio } from './components/ArtifactStudio';
import { WorkspaceExplorer } from './components/WorkspaceExplorer';
import { VibeComposer } from './components/VibeComposer';
import { SettingsModal } from './components/SettingsModal';

const STORAGE_SESSIONS_KEY = 'foundry_sessions_v1';
const STORAGE_ACTIVE_ID_KEY = 'foundry_active_session_v1';
const STORAGE_SETTINGS_KEY = 'foundry_settings_v1';
const STORAGE_THEME_KEY = 'foundry_theme_v1';

const DEFAULT_SETTINGS: InferenceSettings = {
  endpoint: 'http://127.0.0.1:11434',
  transport: 'proxy',
  demoMode: true,
  temperature: 0.4,
  topP: 0.9,
  topK: 40,
  numCtx: 32768,
  maxTokens: 4096,
  systemPreset: 'vibe_coder',
  customSystemPrompt: '',
  autoApplyFiles: true,
  autoOpenArtifact: true,
};

const STARTER_CARDS = [
  {
    title: 'Sprint Kanban Board',
    subtitle: 'Interactive columns, inline task creation, and search filter',
    prompt: 'Build an interactive Sprint Kanban Board app in React with columns, task creation, and search.',
  },
  {
    title: '16-Step Audio Sequencer',
    subtitle: 'Web Audio drum & bass matrix with live BPM tempo control',
    prompt: 'Create a 16-step Web Audio synthesizer and drum sequencer with live BPM control.',
  },
  {
    title: 'Compute Cost Ledger',
    subtitle: 'Clean tabular ledger with live totals and line-item controls',
    prompt: 'Build a sleek interactive cloud compute cost ledger with live totals.',
  },
];

function createEmptySession(model: string): StudioSession {
  return {
    id: `sess-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    title: 'New Vibe Session',
    updatedAt: Date.now(),
    model,
    messages: [],
    files: {},
    artifactVersions: {},
  };
}

function loadInitialSettings(): InferenceSettings {
  try {
    const raw = localStorage.getItem(STORAGE_SETTINGS_KEY);
    if (raw) {
      return { ...DEFAULT_SETTINGS, ...JSON.parse(raw) };
    }
  } catch {
    // ignore
  }
  return DEFAULT_SETTINGS;
}

function loadInitialSessions(fallbackModel: string): StudioSession[] {
  try {
    const raw = localStorage.getItem(STORAGE_SESSIONS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) {
        return parsed;
      }
    }
  } catch {
    // ignore
  }
  return [createEmptySession(fallbackModel)];
}

export default function App() {
  const [theme, setTheme] = useState<'dark' | 'light'>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_THEME_KEY);
      return saved === 'light' ? 'light' : 'dark';
    } catch {
      return 'dark';
    }
  });

  const [settings, setSettings] = useState<InferenceSettings>(loadInitialSettings);
  const [liveModels, setLiveModels] = useState<OllamaModelInfo[]>([]);
  const [connectionStatus, setConnectionStatus] = useState<{
    ok: boolean;
    version: string | null;
    error?: string;
    checking: boolean;
  }>({ ok: false, version: null, checking: false });

  const availableModels = useMemo(
    () => (settings.demoMode || liveModels.length === 0 ? DEMO_LOCAL_MODELS : liveModels),
    [settings.demoMode, liveModels]
  );

  const [sessions, setSessions] = useState<StudioSession[]>(() =>
    loadInitialSessions(DEMO_LOCAL_MODELS[0].name)
  );
  const [activeSessionId, setActiveSessionId] = useState<string>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_ACTIVE_ID_KEY);
      return saved || sessions[0]?.id || '';
    } catch {
      return sessions[0]?.id || '';
    }
  });

  const activeSession = useMemo(
    () => sessions.find((s) => s.id === activeSessionId) || sessions[0],
    [sessions, activeSessionId]
  );

  const [sidebarOpen, setSidebarOpen] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 1024 : true
  );
  const [studioTab, setStudioTab] = useState<'artifact' | 'files'>('artifact');
  const [layoutMode, setLayoutMode] = useState<'split' | 'chat' | 'studio'>('split');
  const [mobileTab, setMobileTab] = useState<'chat' | 'studio'>('chat');
  const [splitPercent, setSplitPercent] = useState(44);
  const [settingsOpen, setSettingsOpen] = useState(false);

  const [prompt, setPrompt] = useState('');
  const [attachments, setAttachments] = useState<UploadedAttachment[]>([]);
  const [isStreaming, setIsStreaming] = useState(false);

  const [activeArtifactId, setActiveArtifactId] = useState<string | null>(null);
  const [selectedVersionMap, setSelectedVersionMap] = useState<Record<string, number>>({});
  const [selectedFilePath, setSelectedFilePath] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const chatEndRef = useRef<HTMLDivElement | null>(null);
  const workspaceRef = useRef<HTMLDivElement | null>(null);
  const isResizingRef = useRef(false);

  // Sync theme class on <html>
  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'dark') {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
    try {
      localStorage.setItem(STORAGE_THEME_KEY, theme);
    } catch {
      // ignore
    }
  }, [theme]);

  // Persist settings & sessions
  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_SETTINGS_KEY, JSON.stringify(settings));
    } catch {
      // ignore
    }
  }, [settings]);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_SESSIONS_KEY, JSON.stringify(sessions));
      localStorage.setItem(STORAGE_ACTIVE_ID_KEY, activeSession.id);
    } catch {
      // ignore storage quota errors
    }
  }, [sessions, activeSession.id]);

  // Check local Ollama daemon health on mount
  const testOllamaConnection = useCallback(
    async (autoSwitchToLive = false) => {
      setConnectionStatus((prev) => ({ ...prev, checking: true }));
      const result = await checkOllamaHealth(settings.endpoint, settings.transport);
      setConnectionStatus({
        ok: result.ok,
        version: result.version,
        error: result.error,
        checking: false,
      });
      if (result.ok && result.models.length > 0) {
        setLiveModels(result.models);
        if (autoSwitchToLive) {
          setSettings((prev) => ({ ...prev, demoMode: false }));
        }
      }
    },
    [settings.endpoint, settings.transport]
  );

  useEffect(() => {
    testOllamaConnection(true);
    // Run once on initial mount
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Re-test Ollama daemon whenever user switches from Demo Mode to Local Ollama
  useEffect(() => {
    if (!settings.demoMode) {
      testOllamaConnection(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settings.demoMode]);

  useEffect(() => {
    const onResize = () => {
      if (window.innerWidth < 1024) {
        setSidebarOpen(false);
      }
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // Resizable split drag handlers
  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      if (!isResizingRef.current || !workspaceRef.current) return;
      const rect = workspaceRef.current.getBoundingClientRect();
      const pct = ((e.clientX - rect.left) / rect.width) * 100;
      setSplitPercent(Math.min(68, Math.max(28, pct)));
    };
    const onUp = () => {
      isResizingRef.current = false;
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, []);

  const updateActiveSession = useCallback(
    (updater: (prev: StudioSession) => StudioSession) => {
      setSessions((prevList) =>
        prevList.map((s) => (s.id === activeSession.id ? updater(s) : s))
      );
    },
    [activeSession.id]
  );

  // Derive all artifacts from session artifactVersions (plus live streaming artifact)
  const allArtifacts = useMemo(() => {
    const map = new Map<string, ParsedArtifact>();
    for (const [id, list] of Object.entries(activeSession.artifactVersions)) {
      if (list.length > 0) {
        map.set(id, list[list.length - 1].artifact);
      }
    }
    return Array.from(map.values());
  }, [activeSession.artifactVersions]);

  const currentArtifact = useMemo(() => {
    if (allArtifacts.length === 0) return null;
    const targetId = activeArtifactId && activeSession.artifactVersions[activeArtifactId]
      ? activeArtifactId
      : allArtifacts[allArtifacts.length - 1].id;
    const versions = activeSession.artifactVersions[targetId] || [];
    if (versions.length === 0) return null;
    const idx = selectedVersionMap[targetId] ?? versions.length - 1;
    return versions[Math.min(idx, versions.length - 1)]?.artifact || null;
  }, [allArtifacts, activeArtifactId, activeSession.artifactVersions, selectedVersionMap]);

  const currentArtifactVersions: ArtifactVersion[] = useMemo(() => {
    if (!currentArtifact) return [];
    return activeSession.artifactVersions[currentArtifact.id] || [];
  }, [currentArtifact, activeSession.artifactVersions]);

  const currentVersionIdx = currentArtifact
    ? selectedVersionMap[currentArtifact.id] ?? Math.max(0, currentArtifactVersions.length - 1)
    : 0;

  // Ensure selected model is valid for availableModels
  const activeModel = useMemo(() => {
    if (availableModels.some((m) => m.name === activeSession.model)) {
      return activeSession.model;
    }
    return availableModels[0]?.name || DEMO_LOCAL_MODELS[0].name;
  }, [availableModels, activeSession.model]);

  const handleUpsertFile = useCallback(
    (rawPath: string, content: string, createdBy: WorkspaceFile['createdBy'] = 'user') => {
      const path = normalizeFilePath(rawPath);
      if (!path) return;
      updateActiveSession((sess) => {
        const prev = sess.files[path];
        const nextFile: WorkspaceFile = {
          path,
          content,
          language: inferLanguageFromPath(path),
          updatedAt: Date.now(),
          createdBy,
          previousContent:
            prev && prev.content !== content && createdBy === 'model'
              ? prev.content
              : prev?.previousContent,
        };
        return {
          ...sess,
          updatedAt: Date.now(),
          files: { ...sess.files, [path]: nextFile },
        };
      });
    },
    [updateActiveSession]
  );

  const handleDeleteFile = useCallback(
    (path: string) => {
      updateActiveSession((sess) => {
        const nextFiles = { ...sess.files };
        delete nextFiles[path];
        return { ...sess, updatedAt: Date.now(), files: nextFiles };
      });
      if (selectedFilePath === path) {
        setSelectedFilePath(null);
      }
    },
    [updateActiveSession, selectedFilePath]
  );

  const handleUploadFiles = useCallback(
    async (fileList: FileList) => {
      const items = Array.from(fileList);
      const newAttachments: UploadedAttachment[] = [];

      for (const file of items) {
        if (file.type.startsWith('image/')) {
          const dataUrl = await new Promise<string>((resolve) => {
            const reader = new FileReader();
            reader.onload = () => resolve(String(reader.result || ''));
            reader.readAsDataURL(file);
          });
          const base64 = dataUrl.includes(',') ? dataUrl.split(',')[1] : '';
          newAttachments.push({
            id: `att-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            name: file.name,
            size: file.size,
            mimeType: file.type,
            kind: 'image',
            dataUrl,
            base64,
          });
        } else {
          // Read text/code file
          const textContent = await file.text();
          const relativePath =
            (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name;
          const cleanPath = normalizeFilePath(relativePath);
          newAttachments.push({
            id: `att-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            name: cleanPath,
            size: file.size,
            mimeType: file.type || 'text/plain',
            kind: 'text',
            textContent,
            lineCount: textContent.split('\n').length,
          });
          // Also add uploaded text/code file directly into workspace files
          handleUpsertFile(cleanPath, textContent, 'upload');
          setSelectedFilePath(cleanPath);
        }
      }

      if (newAttachments.length > 0) {
        setAttachments((prev) => [...prev, ...newAttachments]);
      }
    },
    [handleUpsertFile]
  );

  const handleAttachWorkspaceFile = useCallback((file: WorkspaceFile) => {
    setAttachments((prev) => {
      if (prev.some((a) => a.name === file.path && a.kind === 'text')) return prev;
      return [
        ...prev,
        {
          id: `ws-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          name: file.path,
          size: new Blob([file.content]).size,
          mimeType: 'text/plain',
          kind: 'text',
          textContent: file.content,
          lineCount: file.content.split('\n').length,
        },
      ];
    });
  }, []);

  const syncParsedOutputToSession = useCallback(
    (assistantMsgId: string, content: string, isFinal: boolean) => {
      const parsed = parseAssistantResponse(content);

      updateActiveSession((sess) => {
        const nextFiles = { ...sess.files };
        if (settings.autoApplyFiles || isFinal) {
          for (const f of parsed.files) {
            if (!f.isStreaming || isFinal) {
              const p = normalizeFilePath(f.path);
              const existing = nextFiles[p];
              nextFiles[p] = {
                path: p,
                content: f.content,
                language: f.language || inferLanguageFromPath(p),
                updatedAt: Date.now(),
                createdBy: 'model',
                previousContent:
                  existing && existing.content !== f.content
                    ? existing.content
                    : existing?.previousContent,
              };
            }
          }
        }

        const nextArtifactVersions = { ...sess.artifactVersions };
        for (const art of parsed.artifacts) {
          const list = [...(nextArtifactVersions[art.id] || [])];
          const existingIdx = list.findIndex((v) => v.messageId === assistantMsgId);
          if (existingIdx >= 0) {
            list[existingIdx] = {
              ...list[existingIdx],
              timestamp: Date.now(),
              artifact: art,
            };
          } else {
            list.push({
              version: list.length + 1,
              timestamp: Date.now(),
              messageId: assistantMsgId,
              artifact: art,
            });
          }
          nextArtifactVersions[art.id] = list;
        }

        return {
          ...sess,
          updatedAt: Date.now(),
          files: nextFiles,
          artifactVersions: nextArtifactVersions,
        };
      });

      if (parsed.artifacts.length > 0 && settings.autoOpenArtifact) {
        const latest = parsed.artifacts[parsed.artifacts.length - 1];
        setActiveArtifactId(latest.id);
        setStudioTab('artifact');
        setSelectedVersionMap((prev) => {
          const copy = { ...prev };
          delete copy[latest.id];
          return copy;
        });
      } else if (isFinal && parsed.files.length > 0 && parsed.artifacts.length === 0) {
        setSelectedFilePath(normalizeFilePath(parsed.files[0].path));
        setStudioTab('files');
      }
    },
    [settings.autoApplyFiles, settings.autoOpenArtifact, updateActiveSession]
  );

  const handleSubmit = useCallback(
    async (overridePrompt?: string) => {
      const text = (overridePrompt ?? prompt).trim();
      if ((!text && attachments.length === 0) || isStreaming) return;

      const userMsg: ChatMessage = {
        id: `msg-u-${Date.now()}`,
        role: 'user',
        content: text || 'Please review the attached files.',
        attachments: attachments.length > 0 ? [...attachments] : undefined,
        createdAt: Date.now(),
      };

      const assistantMsgId = `msg-a-${Date.now() + 1}`;
      const assistantPlaceholder: ChatMessage = {
        id: assistantMsgId,
        role: 'assistant',
        content: '',
        createdAt: Date.now(),
        model: activeModel,
      };

      const nextTitle =
        activeSession.messages.length === 0
          ? text.slice(0, 36) || attachments[0]?.name || 'New Vibe Session'
          : activeSession.title;

      const historyForModel = [...activeSession.messages, userMsg];

      updateActiveSession((sess) => ({
        ...sess,
        title: nextTitle,
        updatedAt: Date.now(),
        messages: [...sess.messages, userMsg, assistantPlaceholder],
      }));

      if (!overridePrompt) setPrompt('');
      setAttachments([]);
      setIsStreaming(true);

      const controller = new AbortController();
      abortRef.current = controller;

      setTimeout(() => chatEndRef.current?.scrollIntoView({ behavior: 'smooth' }), 40);

      try {
        const runner = settings.demoMode ? streamDemoResponse : streamOllamaChat;
        const result = await runner({
          model: activeModel,
          messages: historyForModel,
          settings,
          workspaceFiles: activeSession.files,
          signal: controller.signal,
          onChunk: (accumulated, stats) => {
            updateActiveSession((sess) => ({
              ...sess,
              messages: sess.messages.map((m) =>
                m.id === assistantMsgId ? { ...m, content: accumulated, stats } : m
              ),
            }));
            syncParsedOutputToSession(assistantMsgId, accumulated, false);
          },
        });

        updateActiveSession((sess) => ({
          ...sess,
          messages: sess.messages.map((m) =>
            m.id === assistantMsgId ? { ...m, content: result.text, stats: result.stats } : m
          ),
        }));
        syncParsedOutputToSession(assistantMsgId, result.text, true);
      } catch (err) {
        if ((err as Error)?.name !== 'AbortError') {
          const message = err instanceof Error ? err.message : 'Request failed';
          updateActiveSession((sess) => ({
            ...sess,
            messages: sess.messages.map((m) =>
              m.id === assistantMsgId ? { ...m, error: message } : m
            ),
          }));
        }
      } finally {
        setIsStreaming(false);
        abortRef.current = null;
      }
    },
    [
      prompt,
      attachments,
      isStreaming,
      activeModel,
      activeSession.messages,
      activeSession.title,
      activeSession.files,
      settings,
      updateActiveSession,
      syncParsedOutputToSession,
    ]
  );

  const handleStop = () => {
    abortRef.current?.abort();
    setIsStreaming(false);
  };

  const handleNewSession = () => {
    const fresh = createEmptySession(activeModel);
    setSessions((prev) => [fresh, ...prev]);
    setActiveSessionId(fresh.id);
    setActiveArtifactId(null);
    setSelectedFilePath(null);
    setPrompt('');
    setAttachments([]);
  };

  const handleDeleteSession = (id: string) => {
    setSessions((prev) => {
      const remaining = prev.filter((s) => s.id !== id);
      if (remaining.length === 0) {
        const fresh = createEmptySession(activeModel);
        setActiveSessionId(fresh.id);
        return [fresh];
      }
      if (activeSession.id === id) {
        setActiveSessionId(remaining[0].id);
      }
      return remaining;
    });
  };

  const handleOpenArtifact = (art: ParsedArtifact) => {
    setActiveArtifactId(art.id);
    setStudioTab('artifact');
    setMobileTab('studio');
    if (layoutMode === 'chat') setLayoutMode('split');
  };

  const handleOpenFileOp = (fileOp: ParsedFileOp) => {
    const clean = normalizeFilePath(fileOp.path);
    if (!activeSession.files[clean]) {
      handleUpsertFile(clean, fileOp.content, 'model');
    }
    setSelectedFilePath(clean);
    setStudioTab('files');
    setMobileTab('studio');
    if (layoutMode === 'chat') setLayoutMode('split');
  };

  const handleSaveArtifactToWorkspace = (art: ParsedArtifact) => {
    const ext =
      art.type === 'react'
        ? 'tsx'
        : art.type === 'html'
        ? 'html'
        : art.type === 'svg'
        ? 'svg'
        : art.type === 'markdown'
        ? 'md'
        : art.language || 'txt';
    const path = `src/artifacts/${art.id}.${ext}`;
    handleUpsertFile(path, art.content, 'model');
    setSelectedFilePath(path);
  };

  const handleFixErrorInChat = (art: ParsedArtifact, errorMessage: string) => {
    const repairPrompt = `The artifact "${art.title}" (${art.id}) threw a runtime error in preview:\n\n\`\`\`\n${errorMessage}\n\`\`\`\n\nPlease fix this bug and emit the updated complete artifact.`;
    handleSubmit(repairPrompt);
  };

  const workspaceFileCount = Object.keys(activeSession.files).length;

  return (
    <div className="h-screen w-screen overflow-hidden flex bg-[#F8FAFC] dark:bg-[#0B0D11] text-slate-900 dark:text-[#F4F5F7]">
      {/* Mobile backdrop when sidebar drawer is open */}
      {sidebarOpen && (
        <div
          aria-hidden="true"
          onClick={() => setSidebarOpen(false)}
          className="fixed inset-0 z-30 bg-black/50 lg:hidden"
        />
      )}

      {/* Left Collapsible Sessions Sidebar */}
      {sidebarOpen && (
        <aside className="fixed inset-y-0 left-0 z-40 lg:static w-64 shrink-0 border-r border-slate-200 dark:border-slate-800/90 bg-white dark:bg-[#0F1218] flex flex-col">
          <div className="h-14 px-4 flex items-center justify-between border-b border-slate-200 dark:border-slate-800/90">
            <span className="text-base font-bold tracking-tight text-slate-900 dark:text-white whitespace-nowrap shrink-0">
              Foundry
            </span>
            <button
              type="button"
              onClick={handleNewSession}
              aria-label="New session"
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-medium transition-colors whitespace-nowrap shrink-0"
            >
              <Plus className="w-3.5 h-3.5" />
              New
            </button>
          </div>

          <div className="flex-1 overflow-y-auto p-2.5 space-y-1">
            <div className="px-2 py-1 text-[11px] font-medium text-slate-400 dark:text-slate-500">
              Sessions
            </div>
            {sessions.map((sess) => {
              const isSelected = sess.id === activeSession.id;
              const fCount = Object.keys(sess.files).length;
              return (
                <div
                  key={sess.id}
                  className={`group flex items-center justify-between gap-1 rounded-lg px-2.5 py-2 transition-colors ${
                    isSelected
                      ? 'bg-slate-100 dark:bg-[#191E28] text-slate-900 dark:text-white'
                      : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100/70 dark:hover:bg-[#151922]'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => {
                      setActiveSessionId(sess.id);
                      setActiveArtifactId(null);
                      setSelectedFilePath(null);
                    }}
                    className="flex-1 min-w-0 text-left"
                  >
                    <div className="text-xs font-medium truncate">{sess.title}</div>
                    <div className="text-[11px] text-slate-400 dark:text-slate-500 font-mono tabular-nums mt-0.5">
                      {sess.messages.length} msgs · {fCount} files
                    </div>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDeleteSession(sess.id)}
                    aria-label={`Delete ${sess.title}`}
                    className="opacity-0 group-hover:opacity-100 p-1 text-slate-400 hover:text-red-500 rounded transition-opacity"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              );
            })}
          </div>

          <div className="p-3 border-t border-slate-200 dark:border-slate-800/90 space-y-1.5">
            <button
              type="button"
              onClick={() => setSettingsOpen(true)}
              className="w-full flex items-center justify-between px-3 py-2 rounded-lg text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-[#181C26] transition-colors"
            >
              <span className="inline-flex items-center gap-2">
                <Server className="w-3.5 h-3.5 text-slate-500" />
                {settings.demoMode
                  ? 'Demo Mode'
                  : connectionStatus.ok
                  ? 'Ollama Connected'
                  : 'Ollama Offline'}
              </span>
              <SlidersHorizontal className="w-3.5 h-3.5 text-slate-400" />
            </button>

            <button
              type="button"
              onClick={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
              aria-label="Toggle theme"
              className="w-full flex items-center justify-between px-3 py-2 rounded-lg text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-[#181C26] transition-colors"
            >
              <span className="inline-flex items-center gap-2">
                {theme === 'dark' ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
                {theme === 'dark' ? 'Light Appearance' : 'Dark Appearance'}
              </span>
            </button>
          </div>
        </aside>
      )}

      {/* Main Content Area */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Top Bar (3-zone, single-line controls) */}
        <header className="h-14 shrink-0 px-4 border-b border-slate-200 dark:border-slate-800/90 bg-white dark:bg-[#0D1016] flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setSidebarOpen((v) => !v)}
              aria-label="Toggle sessions sidebar"
              className="p-1.5 rounded-lg text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
            >
              <PanelLeft className="w-4 h-4" />
            </button>
            {!sidebarOpen && (
              <span className="text-base font-bold tracking-tight text-slate-900 dark:text-white whitespace-nowrap shrink-0">
                Foundry
              </span>
            )}
            <span className="text-sm font-medium text-slate-700 dark:text-slate-200 truncate max-w-[140px] sm:max-w-[260px]">
              {activeSession.title}
            </span>
          </div>

          {/* Center: Layout Mode Switcher (Desktop) & Mobile View Switcher */}
          <div className="flex items-center gap-2 shrink-0">
            <div className="hidden lg:inline-flex items-center p-0.5 rounded-lg bg-slate-100 dark:bg-[#161A23]">
              <button
                type="button"
                onClick={() => setLayoutMode('chat')}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
                  layoutMode === 'chat'
                    ? 'bg-white dark:bg-[#232836] text-slate-900 dark:text-white shadow-xs'
                    : 'text-slate-500 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                <MessageSquare className="w-3.5 h-3.5" />
                Chat
              </button>
              <button
                type="button"
                onClick={() => setLayoutMode('split')}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
                  layoutMode === 'split'
                    ? 'bg-white dark:bg-[#232836] text-slate-900 dark:text-white shadow-xs'
                    : 'text-slate-500 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                <Columns2 className="w-3.5 h-3.5" />
                Split
              </button>
              <button
                type="button"
                onClick={() => setLayoutMode('studio')}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
                  layoutMode === 'studio'
                    ? 'bg-white dark:bg-[#232836] text-slate-900 dark:text-white shadow-xs'
                    : 'text-slate-500 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                <Layers className="w-3.5 h-3.5" />
                Studio
              </button>
            </div>

            <div className="inline-flex lg:hidden items-center p-0.5 rounded-lg bg-slate-100 dark:bg-[#161A23]">
              <button
                type="button"
                onClick={() => setMobileTab('chat')}
                className={`px-2.5 py-1 rounded-md text-xs font-medium whitespace-nowrap shrink-0 ${
                  mobileTab === 'chat'
                    ? 'bg-white dark:bg-[#232836] text-slate-900 dark:text-white'
                    : 'text-slate-500'
                }`}
              >
                Chat
              </button>
              <button
                type="button"
                onClick={() => setMobileTab('studio')}
                className={`px-2.5 py-1 rounded-md text-xs font-medium whitespace-nowrap shrink-0 ${
                  mobileTab === 'studio'
                    ? 'bg-white dark:bg-[#232836] text-slate-900 dark:text-white'
                    : 'text-slate-500'
                }`}
              >
                Studio
              </button>
            </div>
          </div>

          {/* Right: Single Primary Action */}
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setSettingsOpen(true)}
              className="inline-flex items-center gap-1.5 px-2.5 sm:px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#151922] hover:border-slate-300 dark:hover:border-slate-600 text-xs font-medium text-slate-800 dark:text-slate-200 whitespace-nowrap shrink-0 transition-colors"
            >
              <SlidersHorizontal className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Engine Settings</span>
            </button>
          </div>
        </header>

        {/* Split Workbench Body */}
        <div ref={workspaceRef} className="flex-1 min-h-0 flex relative">
          {/* Chat Pane */}
          <main
            style={{
              width:
                layoutMode === 'split'
                  ? `${splitPercent}%`
                  : layoutMode === 'chat'
                  ? '100%'
                  : '0%',
            }}
            className={`h-full flex flex-col min-w-0 ${
              layoutMode === 'studio' ? 'hidden' : 'flex'
            } ${mobileTab === 'studio' ? 'hidden lg:flex' : 'flex'} ${
              layoutMode !== 'split' ? '!w-full' : 'max-lg:!w-full'
            }`}
          >
            <div className="flex-1 overflow-y-auto px-4 sm:px-6 py-6">
              {activeSession.messages.length === 0 ? (
                <div className="h-full max-w-2xl mx-auto flex flex-col justify-center space-y-6">
                  <div className="space-y-2">
                    <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-slate-900 dark:text-white text-balance">
                      Build locally with Ollama
                    </h1>
                    <p className="text-sm sm:text-[15px] text-slate-600 dark:text-slate-400 leading-relaxed max-w-xl">
                      Prompt any local model, generate live interactive React and HTML artifacts, create multi-file projects, or drop files and folders straight into context.
                    </p>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    {STARTER_CARDS.map((card) => (
                      <button
                        key={card.title}
                        type="button"
                        onClick={() => handleSubmit(card.prompt)}
                        className="text-left p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#12151D] hover:border-blue-500/60 transition-colors space-y-1.5"
                      >
                        <div className="text-sm font-semibold text-slate-900 dark:text-white">
                          {card.title}
                        </div>
                        <div className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                          {card.subtitle}
                        </div>
                      </button>
                    ))}
                  </div>
                </div>
              ) : (
                <div className="max-w-3xl mx-auto space-y-6">
                  {activeSession.messages.map((msg, idx) => {
                    const isLastStreaming =
                      isStreaming && idx === activeSession.messages.length - 1;
                    return (
                      <ChatMessageCard
                        key={msg.id}
                        message={msg}
                        isStreaming={isLastStreaming}
                        activeArtifactId={currentArtifact?.id || null}
                        appliedFiles={activeSession.files}
                        onOpenArtifact={handleOpenArtifact}
                        onOpenFile={handleOpenFileOp}
                        onApplyFile={(fileOp) => {
                          handleUpsertFile(fileOp.path, fileOp.content, 'model');
                          setSelectedFilePath(normalizeFilePath(fileOp.path));
                        }}
                      />
                    );
                  })}
                  <div ref={chatEndRef} />
                </div>
              )}
            </div>

            <div className="shrink-0 px-4 sm:px-6 pb-4 pt-2 border-t border-slate-200/70 dark:border-slate-800/70 bg-[#F8FAFC] dark:bg-[#0B0D11]">
              <div className="max-w-3xl mx-auto space-y-2">
                {settings.demoMode && (
                  <div className="flex items-center justify-between gap-2 px-3 py-1.5 rounded-lg border border-amber-500/25 bg-amber-500/8 text-xs text-amber-700 dark:text-amber-300">
                    <span className="truncate">
                      Simulated Demo Mode active (no local Ollama connected)
                    </span>
                    <button
                      type="button"
                      onClick={() => setSettingsOpen(true)}
                      className="font-medium underline underline-offset-2 hover:opacity-80 whitespace-nowrap shrink-0"
                    >
                      Connect Ollama
                    </button>
                  </div>
                )}
                <VibeComposer
                  prompt={prompt}
                  onPromptChange={setPrompt}
                  attachments={attachments}
                  onRemoveAttachment={(id) =>
                    setAttachments((prev) => prev.filter((a) => a.id !== id))
                  }
                  onUploadFiles={handleUploadFiles}
                  workspaceFiles={activeSession.files}
                  onAttachWorkspaceFile={handleAttachWorkspaceFile}
                  models={availableModels}
                  selectedModel={activeModel}
                  onSelectModel={(model) =>
                    updateActiveSession((sess) => ({ ...sess, model }))
                  }
                  isStreaming={isStreaming}
                  onSubmit={handleSubmit}
                  onStop={handleStop}
                  numCtx={settings.numCtx}
                  hasActiveArtifact={Boolean(currentArtifact)}
                  demoMode={settings.demoMode}
                />
              </div>
            </div>
          </main>

          {/* Draggable Splitter (Desktop Split Mode) */}
          {layoutMode === 'split' && (
            <div
              role="separator"
              aria-orientation="vertical"
              aria-label="Resize studio pane"
              onMouseDown={() => {
                isResizingRef.current = true;
              }}
              className="hidden lg:block w-1.5 cursor-col-resize bg-slate-200/80 dark:bg-slate-800/80 hover:bg-blue-500 transition-colors shrink-0"
            />
          )}

          {/* Right Studio Pane (Artifact Preview + Workspace Files) */}
          <section
            style={{
              width:
                layoutMode === 'split'
                  ? `${100 - splitPercent}%`
                  : layoutMode === 'studio'
                  ? '100%'
                  : '0%',
            }}
            className={`h-full flex flex-col min-w-0 border-l border-slate-200 dark:border-slate-800/80 ${
              layoutMode === 'chat' ? 'hidden' : 'flex'
            } ${mobileTab === 'chat' ? 'hidden lg:flex' : 'flex'} ${
              layoutMode !== 'split' ? '!w-full' : 'max-lg:!w-full'
            }`}
          >
            {/* Studio Tab Switcher */}
            <div className="shrink-0 px-4 py-2 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#10131B] flex items-center justify-between">
              <div className="inline-flex items-center p-0.5 rounded-lg bg-slate-200/70 dark:bg-[#181C26]">
                <button
                  type="button"
                  onClick={() => setStudioTab('artifact')}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
                    studioTab === 'artifact'
                      ? 'bg-white dark:bg-[#242A38] text-slate-900 dark:text-white shadow-xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  <Layers className="w-3.5 h-3.5" />
                  Artifact Studio
                </button>
                <button
                  type="button"
                  onClick={() => setStudioTab('files')}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
                    studioTab === 'files'
                      ? 'bg-white dark:bg-[#242A38] text-slate-900 dark:text-white shadow-xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  <FileCode2 className="w-3.5 h-3.5" />
                  Files ({workspaceFileCount})
                </button>
              </div>

              <span className="text-[11px] font-mono text-slate-400 tabular-nums hidden sm:inline">
                {activeModel}
              </span>
            </div>

            <div className="flex-1 min-h-0">
              {studioTab === 'artifact' ? (
                <ArtifactStudio
                  artifact={currentArtifact}
                  versions={currentArtifactVersions}
                  selectedVersionIndex={currentVersionIdx}
                  onSelectVersion={(idx) => {
                    if (!currentArtifact) return;
                    setSelectedVersionMap((prev) => ({
                      ...prev,
                      [currentArtifact.id]: idx,
                    }));
                  }}
                  allArtifacts={allArtifacts}
                  onSelectArtifact={(id) => setActiveArtifactId(id)}
                  onSaveToWorkspace={handleSaveArtifactToWorkspace}
                  onFixErrorInChat={handleFixErrorInChat}
                  activeModel={activeModel}
                />
              ) : (
                <WorkspaceExplorer
                  files={activeSession.files}
                  selectedPath={
                    selectedFilePath || Object.keys(activeSession.files)[0] || null
                  }
                  onSelectPath={(p) => setSelectedFilePath(p)}
                  onUpsertFile={handleUpsertFile}
                  onDeleteFile={handleDeleteFile}
                  onAttachFileToChat={handleAttachWorkspaceFile}
                  onUploadFiles={handleUploadFiles}
                />
              )}
            </div>
          </section>
        </div>
      </div>

      <SettingsModal
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        settings={settings}
        onChange={setSettings}
        connectionStatus={connectionStatus}
        onTestConnection={() => testOllamaConnection(false)}
      />
    </div>
  );
}
