import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  Bell,
  BellOff,
  CalendarClock,
  CheckCheck,
  CheckCircle2,
  Clock,
  Loader2,
  MessageSquarePlus,
  Pause,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Slash,
  Trash2,
  X,
} from 'lucide-react';
import type {
  OllamaModelInfo,
  Routine,
  RoutineCadence,
  RoutineOfflinePolicy,
  RoutineRun,
  RoutineWorkspaceScope,
} from '../types/harness';
import {
  computeNextRunAt,
  DAY_OF_WEEK_FULL_LABELS,
  formatRelativeTime,
  formatRoutineSchedule,
  formatRoutineWorkspaceScope,
  isRoutineRunUnread,
  pad2,
  type RoutineInput,
} from '../utils/routineStore';
import { MarkdownRenderer } from './MarkdownRenderer';

export interface RoutineSessionOption {
  id: string;
  title: string;
  fileCount: number;
}

interface RoutinesViewProps {
  routines: Routine[];
  runs: RoutineRun[];
  runningRoutineIds: string[];
  models: OllamaModelInfo[];
  activeModel: string;
  sessions: RoutineSessionOption[];
  activeSessionId: string;
  demoMode: boolean;
  ollamaOnline: boolean;
  checkingConnection: boolean;
  onCheckConnection: () => void;
  onOpenSettings: () => void;
  onBackToChat: () => void;
  onSaveRoutine: (input: RoutineInput) => Routine | null;
  onToggleRoutine: (routineId: string, enabled: boolean) => void;
  onDeleteRoutine: (routineId: string) => void;
  onRunNow: (routineId: string) => void;
  onCancelQueued: (routineId: string) => void;
  onClearRuns: (routineId?: string) => void;
  onContinueInChat: (run: RoutineRun) => void;
  unreadRunCount: number;
  lastSeenAt: number;
  notificationsEnabled: boolean;
  onToggleNotifications: () => void;
  onMarkAllRead: () => void;
}

type RoutineFilter = 'all' | 'active' | 'paused' | 'queued';

export const RoutinesView: React.FC<RoutinesViewProps> = ({
  routines,
  runs,
  runningRoutineIds,
  models,
  activeModel,
  sessions,
  activeSessionId,
  demoMode,
  ollamaOnline,
  checkingConnection,
  onCheckConnection,
  onOpenSettings,
  onBackToChat,
  onSaveRoutine,
  onToggleRoutine,
  onDeleteRoutine,
  onRunNow,
  onCancelQueued,
  onClearRuns,
  onContinueInChat,
  unreadRunCount,
  lastSeenAt,
  notificationsEnabled,
  onToggleNotifications,
  onMarkAllRead,
}) => {
  const [filter, setFilter] = useState<RoutineFilter>('all');
  const [selectedId, setSelectedId] = useState<string | null>(() => routines[0]?.id ?? null);
  const [formOpen, setFormOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | undefined>(undefined);
  const [historyScope, setHistoryScope] = useState<'selected' | 'all'>('selected');

  // Form state
  const [name, setName] = useState('');
  const [prompt, setPrompt] = useState('');
  const [cadence, setCadence] = useState<RoutineCadence>('daily');
  const [hour, setHour] = useState(9);
  const [minute, setMinute] = useState(0);
  const [dayOfWeek, setDayOfWeek] = useState(1);
  const [model, setModel] = useState('');
  const [offlinePolicy, setOfflinePolicy] = useState<RoutineOfflinePolicy>('queue');
  const [workspaceScope, setWorkspaceScope] = useState<RoutineWorkspaceScope>('none');
  const [workspaceSessionId, setWorkspaceSessionId] = useState<string>(activeSessionId);
  const [formError, setFormError] = useState<string | null>(null);

  // Keep selectedId valid when routines change
  useEffect(() => {
    if (selectedId && routines.some((r) => r.id === selectedId)) return;
    setSelectedId(routines[0]?.id ?? null);
  }, [routines, selectedId]);

  // Ensure any remaining unread runs clear when inspecting Routines
  useEffect(() => {
    if (unreadRunCount > 0) {
      onMarkAllRead();
    }
  }, [unreadRunCount, onMarkAllRead]);

  const filteredRoutines = useMemo(() => {
    if (filter === 'active') return routines.filter((r) => r.enabled);
    if (filter === 'paused') return routines.filter((r) => !r.enabled);
    if (filter === 'queued') return routines.filter((r) => typeof r.queuedAt === 'number');
    return routines;
  }, [routines, filter]);

  const selectedRoutine = useMemo(
    () => routines.find((r) => r.id === selectedId) ?? null,
    [routines, selectedId]
  );

  const visibleRuns = useMemo(() => {
    if (historyScope === 'all' || !selectedRoutine) return runs;
    return runs.filter((r) => r.routineId === selectedRoutine.id);
  }, [runs, historyScope, selectedRoutine]);

  const queuedCount = useMemo(
    () => routines.filter((r) => typeof r.queuedAt === 'number').length,
    [routines]
  );

  const openCreateForm = () => {
    setEditingId(undefined);
    setName('');
    setPrompt('');
    setCadence('daily');
    setHour(9);
    setMinute(0);
    setDayOfWeek(1);
    setModel('');
    setOfflinePolicy('queue');
    setWorkspaceScope('none');
    setWorkspaceSessionId(activeSessionId || sessions[0]?.id || '');
    setFormError(null);
    setFormOpen(true);
  };

  const openEditForm = (routine: Routine) => {
    setEditingId(routine.id);
    setName(routine.name);
    setPrompt(routine.prompt);
    setCadence(routine.cadence);
    setHour(routine.hour);
    setMinute(routine.minute);
    setDayOfWeek(routine.dayOfWeek);
    setModel(routine.model || '');
    setOfflinePolicy(routine.offlinePolicy);
    setWorkspaceScope(routine.workspaceScope || 'none');
    setWorkspaceSessionId(routine.workspaceSessionId || activeSessionId || sessions[0]?.id || '');
    setFormError(null);
    setFormOpen(true);
  };

  const handleTimeChange = (value: string) => {
    const parts = value.split(':');
    if (parts.length !== 2) return;
    const h = Number(parts[0]);
    const m = Number(parts[1]);
    if (Number.isFinite(h)) setHour(Math.min(23, Math.max(0, Math.trunc(h))));
    if (Number.isFinite(m)) setMinute(Math.min(59, Math.max(0, Math.trunc(m))));
  };

  const handleSubmitForm = (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setFormError('Please enter a routine name.');
      return;
    }
    if (!prompt.trim()) {
      setFormError('Please enter the prompt this routine should run.');
      return;
    }
    if (workspaceScope === 'session' && !workspaceSessionId) {
      setFormError('Please select a session to link this routine to.');
      return;
    }
    const saved = onSaveRoutine({
      id: editingId,
      name: name.trim(),
      prompt: prompt.trim(),
      cadence,
      hour,
      minute,
      dayOfWeek,
      model: model || undefined,
      offlinePolicy,
      workspaceScope,
      workspaceSessionId: workspaceScope === 'session' ? workspaceSessionId : undefined,
      source: 'user',
    });
    if (saved) {
      setSelectedId(saved.id);
      setFormOpen(false);
      setFormError(null);
    }
  };

  const previewNextRun = useMemo(
    () => computeNextRunAt({ cadence, hour, minute, dayOfWeek }),
    [cadence, hour, minute, dayOfWeek]
  );

  const renderRunStatus = (run: RoutineRun) => {
    if (run.status === 'running') {
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-blue-600 dark:text-blue-400">
          <Loader2 className="w-3.5 h-3.5 animate-spin" />
          Running
        </span>
      );
    }
    if (run.status === 'completed') {
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-600 dark:text-emerald-400">
          <CheckCircle2 className="w-3.5 h-3.5" />
          Completed
        </span>
      );
    }
    if (run.status === 'queued') {
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-600 dark:text-amber-400">
          <Clock className="w-3.5 h-3.5" />
          Queued
        </span>
      );
    }
    if (run.status === 'skipped') {
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-zinc-500 dark:text-zinc-400">
          <Slash className="w-3.5 h-3.5" />
          Skipped
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-red-600 dark:text-red-400">
        <AlertCircle className="w-3.5 h-3.5" />
        Error
      </span>
    );
  };

  const statusIndicator = (routine: Routine) => {
    const isRunning = runningRoutineIds.includes(routine.id);
    if (isRunning) {
      return { dot: 'bg-blue-500 animate-pulse', label: 'Running', textClass: 'text-blue-600 dark:text-blue-400' };
    }
    if (typeof routine.queuedAt === 'number') {
      return { dot: 'bg-amber-500', label: 'Queued', textClass: 'text-amber-600 dark:text-amber-400' };
    }
    if (routine.enabled) {
      return { dot: 'bg-emerald-500', label: 'Active', textClass: 'text-emerald-600 dark:text-emerald-400' };
    }
    return { dot: 'bg-zinc-400 dark:bg-zinc-600', label: 'Paused', textClass: 'text-zinc-500 dark:text-zinc-400' };
  };

  const canExecuteNow = demoMode || ollamaOnline;

  const filterItems: { key: RoutineFilter; label: string; count: number }[] = [
    { key: 'all', label: 'All', count: routines.length },
    { key: 'active', label: 'Active', count: routines.filter((r) => r.enabled).length },
    { key: 'paused', label: 'Paused', count: routines.filter((r) => !r.enabled).length },
    ...(queuedCount > 0 ? [{ key: 'queued' as RoutineFilter, label: 'Queued', count: queuedCount }] : []),
  ];

  const inputClass =
    'w-full px-3.5 py-2.5 rounded-xl bg-zinc-50 dark:bg-[#111113] border border-zinc-200 dark:border-white/[0.1] text-sm text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 dark:placeholder:text-zinc-500 focus:outline-none focus:border-zinc-400 dark:focus:border-white/[0.24] transition-colors';

  return (
    <div
      data-testid="routines-view"
      className="flex-1 flex flex-col min-w-0 min-h-0 bg-[#FAFAFA] dark:bg-[#111113] text-zinc-900 dark:text-zinc-100"
    >
      {/* Top Bar */}
      <header className="h-14 px-4 sm:px-6 border-b border-zinc-200/80 dark:border-white/[0.07] bg-[#FAFAFA]/90 dark:bg-[#111113]/90 backdrop-blur-md flex items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            onClick={onBackToChat}
            aria-label="Back to chat"
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-200/60 dark:hover:bg-white/[0.06] transition-colors shrink-0"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Chat</span>
          </button>

          <span className="h-4 w-px bg-zinc-200 dark:bg-white/[0.08] shrink-0" />

          <h1 className="text-sm font-semibold tracking-tight text-zinc-900 dark:text-zinc-100 truncate">
            Routines
          </h1>

          {/* Quiet inline runtime status */}
          <div
            data-testid="routines-ollama-status"
            className="hidden md:flex items-center gap-2 text-xs text-zinc-500 dark:text-zinc-400 pl-1"
          >
            <span
              className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                demoMode
                  ? 'bg-zinc-400 dark:bg-zinc-500'
                  : ollamaOnline
                    ? 'bg-emerald-500'
                    : 'bg-amber-500'
              }`}
            />
            <span>
              {demoMode ? 'Demo mode' : ollamaOnline ? 'Ollama online' : 'Ollama offline'}
            </span>
            {!demoMode && !ollamaOnline && (
              <>
                <span className="text-zinc-300 dark:text-zinc-700">·</span>
                <button
                  type="button"
                  onClick={onCheckConnection}
                  disabled={checkingConnection}
                  className="inline-flex items-center gap-1 text-zinc-700 dark:text-zinc-300 hover:text-zinc-950 dark:hover:text-white transition-colors"
                >
                  <RefreshCw className={`w-3 h-3 ${checkingConnection ? 'animate-spin' : ''}`} />
                  Retry
                </button>
                <span className="text-zinc-300 dark:text-zinc-700">·</span>
                <button
                  type="button"
                  onClick={onOpenSettings}
                  className="text-zinc-700 dark:text-zinc-300 hover:text-zinc-950 dark:hover:text-white transition-colors"
                >
                  Settings
                </button>
              </>
            )}
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {unreadRunCount > 0 && (
            <button
              type="button"
              onClick={onMarkAllRead}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium text-blue-600 dark:text-blue-400 hover:bg-blue-500/10 transition-colors"
            >
              <CheckCheck className="w-3.5 h-3.5" />
              Mark read
            </button>
          )}

          <button
            type="button"
            data-testid="routines-notify-toggle"
            onClick={onToggleNotifications}
            aria-label={notificationsEnabled ? 'Disable routine alerts' : 'Enable routine alerts'}
            title={
              notificationsEnabled
                ? 'Routine completion alerts enabled'
                : 'Enable routine completion alerts'
            }
            className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium transition-colors ${
              notificationsEnabled
                ? 'text-zinc-900 dark:text-zinc-100 bg-zinc-200/70 dark:bg-white/[0.08]'
                : 'text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-200/50 dark:hover:bg-white/[0.05]'
            }`}
          >
            {notificationsEnabled ? (
              <Bell className="w-3.5 h-3.5" />
            ) : (
              <BellOff className="w-3.5 h-3.5" />
            )}
            <span className="hidden sm:inline">{notificationsEnabled ? 'Alerts on' : 'Alerts'}</span>
          </button>

          <button
            type="button"
            data-testid="new-routine-btn"
            onClick={openCreateForm}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 dark:bg-zinc-100 dark:hover:bg-white text-white dark:text-zinc-950 text-xs font-medium transition-colors"
          >
            <Plus className="w-3.5 h-3.5" />
            New Routine
          </button>
        </div>
      </header>

      {/* Main Split Workspace */}
      <div className="flex-1 flex flex-col lg:flex-row min-h-0 overflow-hidden">
        {/* Left List Rail */}
        <aside className="lg:w-[330px] xl:w-[360px] shrink-0 border-b lg:border-b-0 lg:border-r border-zinc-200/80 dark:border-white/[0.07] bg-[#F4F4F5] dark:bg-[#0E0E11] flex flex-col min-h-0 max-h-[38vh] lg:max-h-none">
          {/* Segmented Filter Row */}
          <div className="px-3.5 py-3 border-b border-zinc-200/70 dark:border-white/[0.06] flex items-center gap-1 overflow-x-auto shrink-0">
            {filterItems.map((item) => {
              const active = filter === item.key;
              return (
                <button
                  key={item.key}
                  type="button"
                  onClick={() => setFilter(item.key)}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium transition-colors whitespace-nowrap ${
                    active
                      ? 'bg-white dark:bg-white/[0.09] text-zinc-950 dark:text-white shadow-2xs dark:shadow-none'
                      : 'text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200 hover:bg-zinc-200/50 dark:hover:bg-white/[0.04]'
                  }`}
                >
                  <span>{item.label}</span>
                  <span className="text-[11px] font-mono text-zinc-400 dark:text-zinc-500 tabular-nums">
                    {item.count}
                  </span>
                </button>
              );
            })}
          </div>

          {/* Routines List */}
          <div className="flex-1 overflow-y-auto p-2.5 space-y-1">
            {filteredRoutines.length === 0 ? (
              <div className="px-4 py-12 text-center space-y-3">
                <div className="w-10 h-10 mx-auto rounded-xl bg-zinc-200/70 dark:bg-white/[0.05] flex items-center justify-center text-zinc-400 dark:text-zinc-500">
                  <CalendarClock className="w-5 h-5" />
                </div>
                <div className="space-y-1">
                  <p className="text-sm font-medium text-zinc-800 dark:text-zinc-200">
                    {routines.length === 0 ? 'No routines yet' : `No ${filter} routines`}
                  </p>
                  <p className="text-xs text-zinc-500 dark:text-zinc-400 leading-relaxed max-w-[240px] mx-auto">
                    {routines.length === 0
                      ? 'Schedule recurring prompts that run automatically on your local model.'
                      : 'Try another filter or create a new routine.'}
                  </p>
                </div>
                {routines.length === 0 && (
                  <button
                    type="button"
                    onClick={openCreateForm}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 dark:bg-zinc-100 dark:hover:bg-white text-white dark:text-zinc-950 text-xs font-medium transition-colors"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    Create Routine
                  </button>
                )}
              </div>
            ) : (
              filteredRoutines.map((routine) => {
                const isSelected = !formOpen && selectedId === routine.id;
                const isRunning = runningRoutineIds.includes(routine.id);
                const status = statusIndicator(routine);
                const routineRunsCount = runs.filter((r) => r.routineId === routine.id).length;

                return (
                  <div
                    key={routine.id}
                    data-testid={`routine-card-${routine.id}`}
                    className={`group rounded-xl transition-colors ${
                      isSelected
                        ? 'bg-white dark:bg-[#17171C] ring-1 ring-zinc-200/90 dark:ring-white/[0.09]'
                        : 'hover:bg-zinc-200/50 dark:hover:bg-white/[0.035]'
                    }`}
                  >
                    <div className="flex items-start gap-2 px-3 py-2.5">
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedId(routine.id);
                          setFormOpen(false);
                          onMarkAllRead();
                        }}
                        className="flex-1 min-w-0 text-left"
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${status.dot}`} />
                          <span
                            className={`text-[13px] font-medium truncate ${
                              isSelected
                                ? 'text-zinc-950 dark:text-white'
                                : 'text-zinc-800 dark:text-zinc-200'
                            }`}
                          >
                            {routine.name}
                          </span>
                        </div>
                        <p className="mt-1 pl-3.5 text-xs text-zinc-500 dark:text-zinc-400 line-clamp-1">
                          {routine.prompt}
                        </p>
                        <div className="mt-1.5 pl-3.5 flex items-center flex-wrap gap-x-1.5 gap-y-0.5 text-[11px] text-zinc-400 dark:text-zinc-500 tabular-nums">
                          <span>{formatRoutineSchedule(routine)}</span>
                          <span>·</span>
                          <span>
                            {routine.enabled
                              ? `Next ${formatRelativeTime(routine.nextRunAt)}`
                              : 'Paused'}
                          </span>
                          {routineRunsCount > 0 && (
                            <>
                              <span>·</span>
                              <span>
                                {routineRunsCount} {routineRunsCount === 1 ? 'run' : 'runs'}
                              </span>
                            </>
                          )}
                        </div>
                      </button>

                      {/* Quiet hover quick actions */}
                      <div className="flex items-center gap-0.5 pt-0.5 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100 focus-within:opacity-100 transition-opacity shrink-0">
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedId(routine.id);
                            setFormOpen(false);
                            onRunNow(routine.id);
                          }}
                          disabled={isRunning || !canExecuteNow}
                          aria-label={`Run ${routine.name} now`}
                          title={canExecuteNow ? 'Run now' : 'Ollama offline'}
                          className="p-1.5 rounded-lg text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100 hover:bg-zinc-200/70 dark:hover:bg-white/[0.08] disabled:opacity-40 transition-colors"
                        >
                          {isRunning ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <Play className="w-3.5 h-3.5" />
                          )}
                        </button>
                        <button
                          type="button"
                          onClick={() => onToggleRoutine(routine.id, !routine.enabled)}
                          aria-label={
                            routine.enabled ? `Pause ${routine.name}` : `Resume ${routine.name}`
                          }
                          title={routine.enabled ? 'Pause routine' : 'Resume routine'}
                          className="p-1.5 rounded-lg text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100 hover:bg-zinc-200/70 dark:hover:bg-white/[0.08] transition-colors"
                        >
                          {routine.enabled ? (
                            <Pause className="w-3.5 h-3.5" />
                          ) : (
                            <Play className="w-3.5 h-3.5" />
                          )}
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </aside>

        {/* Right Detail / Editor Canvas */}
        <main className="flex-1 min-w-0 overflow-y-auto">
          {formOpen ? (
            <form
              data-testid="routine-form"
              onSubmit={handleSubmitForm}
              className="max-w-2xl mx-auto px-5 sm:px-8 py-7 space-y-6"
            >
              <div className="flex items-start justify-between gap-4">
                <div>
                  <h2 className="text-lg font-semibold tracking-tight text-zinc-900 dark:text-zinc-100">
                    {editingId ? 'Edit Routine' : 'New Routine'}
                  </h2>
                  <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
                    Runs automatically on schedule while Foundry is open.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setFormOpen(false)}
                  aria-label="Close routine form"
                  className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-200/60 dark:hover:bg-white/[0.06] transition-colors"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {formError && (
                <div className="px-4 py-3 rounded-xl bg-red-500/[0.08] border border-red-500/25 text-xs text-red-600 dark:text-red-400">
                  {formError}
                </div>
              )}

              <div className="space-y-5">
                {/* Name */}
                <div>
                  <label
                    htmlFor="routine-name-input"
                    className="block text-xs font-medium text-zinc-700 dark:text-zinc-300 mb-1.5"
                  >
                    Name
                  </label>
                  <input
                    id="routine-name-input"
                    data-testid="routine-name-input"
                    type="text"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="Morning engineering digest"
                    className={inputClass}
                  />
                </div>

                {/* Cadence + Time */}
                <div className="p-4 rounded-2xl bg-white dark:bg-[#16161A] border border-zinc-200/80 dark:border-white/[0.07] space-y-4">
                  <div className="flex items-center justify-between gap-3">
                    <span className="text-xs font-medium text-zinc-700 dark:text-zinc-300">
                      Schedule
                    </span>
                    <span className="text-xs text-zinc-500 dark:text-zinc-400 tabular-nums">
                      Next run: {new Date(previewNextRun).toLocaleString()}
                    </span>
                  </div>

                  <div className="grid grid-cols-3 gap-1.5 p-1 rounded-xl bg-zinc-100 dark:bg-[#111113] border border-zinc-200/70 dark:border-white/[0.06]">
                    {(['hourly', 'daily', 'weekly'] as RoutineCadence[]).map((c) => (
                      <button
                        key={c}
                        type="button"
                        data-testid={`cadence-${c}`}
                        onClick={() => setCadence(c)}
                        className={`px-3 py-2 rounded-lg text-xs font-medium capitalize transition-colors ${
                          cadence === c
                            ? 'bg-white dark:bg-[#1D1D23] text-zinc-950 dark:text-white shadow-2xs dark:shadow-none'
                            : 'text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200'
                        }`}
                      >
                        {c}
                      </button>
                    ))}
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    {cadence === 'hourly' ? (
                      <div>
                        <label
                          htmlFor="routine-minute-input"
                          className="block text-xs text-zinc-500 dark:text-zinc-400 mb-1.5"
                        >
                          Minute past the hour
                        </label>
                        <input
                          id="routine-minute-input"
                          data-testid="routine-minute-input"
                          type="number"
                          min={0}
                          max={59}
                          value={minute}
                          onChange={(e) =>
                            setMinute(Math.min(59, Math.max(0, Number(e.target.value) || 0)))
                          }
                          className={`${inputClass} font-mono tabular-nums`}
                        />
                      </div>
                    ) : (
                      <>
                        {cadence === 'weekly' && (
                          <div>
                            <label
                              htmlFor="routine-day-select"
                              className="block text-xs text-zinc-500 dark:text-zinc-400 mb-1.5"
                            >
                              Day of week
                            </label>
                            <select
                              id="routine-day-select"
                              data-testid="routine-day-select"
                              value={dayOfWeek}
                              onChange={(e) => setDayOfWeek(Number(e.target.value))}
                              className={inputClass}
                            >
                              {DAY_OF_WEEK_FULL_LABELS.map((label, idx) => (
                                <option key={label} value={idx}>
                                  {label}
                                </option>
                              ))}
                            </select>
                          </div>
                        )}
                        <div>
                          <label
                            htmlFor="routine-time-input"
                            className="block text-xs text-zinc-500 dark:text-zinc-400 mb-1.5"
                          >
                            Local time
                          </label>
                          <input
                            id="routine-time-input"
                            data-testid="routine-time-input"
                            type="time"
                            value={`${pad2(hour)}:${pad2(minute)}`}
                            onChange={(e) => handleTimeChange(e.target.value)}
                            className={`${inputClass} font-mono tabular-nums`}
                          />
                        </div>
                      </>
                    )}
                  </div>
                </div>

                {/* Model & Offline Behavior */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label
                      htmlFor="routine-model-select"
                      className="block text-xs font-medium text-zinc-700 dark:text-zinc-300 mb-1.5"
                    >
                      Model
                    </label>
                    <select
                      id="routine-model-select"
                      data-testid="routine-model-select"
                      value={model}
                      onChange={(e) => setModel(e.target.value)}
                      className={inputClass}
                    >
                      <option value="">Active model ({activeModel})</option>
                      {models.map((m) => (
                        <option key={m.name} value={m.name}>
                          {m.name}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label
                      htmlFor="routine-offline-select"
                      className="block text-xs font-medium text-zinc-700 dark:text-zinc-300 mb-1.5"
                    >
                      If Ollama is offline
                    </label>
                    <select
                      id="routine-offline-select"
                      data-testid="routine-offline-select"
                      value={offlinePolicy}
                      onChange={(e) => setOfflinePolicy(e.target.value as RoutineOfflinePolicy)}
                      className={inputClass}
                    >
                      <option value="queue">Queue until reconnected</option>
                      <option value="skip">Skip missed run</option>
                    </select>
                  </div>
                </div>

                {/* Workspace Scope */}
                <div className="space-y-2.5">
                  <span className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                    Workspace access
                  </span>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    {(
                      [
                        {
                          value: 'none' as RoutineWorkspaceScope,
                          title: 'None',
                          desc: 'Prompt & web only',
                        },
                        {
                          value: 'session' as RoutineWorkspaceScope,
                          title: 'Linked session',
                          desc: 'Read & update files',
                        },
                        {
                          value: 'all_readonly' as RoutineWorkspaceScope,
                          title: 'All sessions',
                          desc: 'Read-only across chats',
                        },
                      ] as const
                    ).map((opt) => {
                      const active = workspaceScope === opt.value;
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          data-testid={`workspace-scope-${opt.value}`}
                          onClick={() => setWorkspaceScope(opt.value)}
                          className={`px-3.5 py-2.5 rounded-xl border text-left transition-colors ${
                            active
                              ? 'bg-zinc-900/[0.04] dark:bg-white/[0.07] border-zinc-400 dark:border-white/[0.22]'
                              : 'bg-white dark:bg-[#16161A] border-zinc-200/80 dark:border-white/[0.07] hover:border-zinc-300 dark:hover:border-white/[0.14]'
                          }`}
                        >
                          <div className="text-xs font-medium text-zinc-900 dark:text-zinc-100">
                            {opt.title}
                          </div>
                          <div className="text-[11px] text-zinc-500 dark:text-zinc-400 mt-0.5">
                            {opt.desc}
                          </div>
                        </button>
                      );
                    })}
                  </div>

                  {workspaceScope === 'session' && (
                    <div className="pt-1">
                      <label
                        htmlFor="routine-session-select"
                        className="block text-xs text-zinc-500 dark:text-zinc-400 mb-1.5"
                      >
                        Linked chat session
                      </label>
                      <select
                        id="routine-session-select"
                        data-testid="routine-session-select"
                        value={workspaceSessionId}
                        onChange={(e) => setWorkspaceSessionId(e.target.value)}
                        className={inputClass}
                      >
                        {sessions.map((s) => (
                          <option key={s.id} value={s.id}>
                            {s.title} ({s.fileCount} {s.fileCount === 1 ? 'file' : 'files'})
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                </div>

                {/* Prompt */}
                <div>
                  <label
                    htmlFor="routine-prompt-input"
                    className="block text-xs font-medium text-zinc-700 dark:text-zinc-300 mb-1.5"
                  >
                    Prompt
                  </label>
                  <textarea
                    id="routine-prompt-input"
                    data-testid="routine-prompt-input"
                    rows={5}
                    value={prompt}
                    onChange={(e) => setPrompt(e.target.value)}
                    placeholder="Summarize the top technical updates I should pay attention to today with 3 concise takeaways."
                    className={`${inputClass} resize-y leading-relaxed`}
                  />
                </div>
              </div>

              <div className="flex items-center justify-end gap-2.5 pt-3 border-t border-zinc-200/80 dark:border-white/[0.07]">
                <button
                  type="button"
                  onClick={() => setFormOpen(false)}
                  className="px-4 py-2 rounded-xl text-xs font-medium text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-200/60 dark:hover:bg-white/[0.06] transition-colors"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  data-testid="routine-save-btn"
                  className="px-4 py-2 rounded-xl bg-zinc-900 hover:bg-zinc-800 dark:bg-zinc-100 dark:hover:bg-white text-white dark:text-zinc-950 text-xs font-medium transition-colors"
                >
                  {editingId ? 'Save Changes' : 'Create Routine'}
                </button>
              </div>
            </form>
          ) : selectedRoutine ? (
            <div className="max-w-3xl mx-auto px-5 sm:px-8 py-7 space-y-8">
              {/* Routine Hero Header */}
              <div className="space-y-5">
                <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
                  <div className="min-w-0 space-y-1.5">
                    <div className="flex items-center gap-2.5">
                      <span
                        className={`w-2 h-2 rounded-full shrink-0 ${statusIndicator(selectedRoutine).dot}`}
                      />
                      <span
                        className={`text-xs font-medium ${statusIndicator(selectedRoutine).textClass}`}
                      >
                        {statusIndicator(selectedRoutine).label}
                      </span>
                      {selectedRoutine.source === 'model' && (
                        <>
                          <span className="text-zinc-300 dark:text-zinc-700">·</span>
                          <span className="text-xs text-zinc-500 dark:text-zinc-400">
                            Created by assistant
                          </span>
                        </>
                      )}
                    </div>
                    <h2 className="text-xl font-semibold tracking-tight text-zinc-950 dark:text-white truncate">
                      {selectedRoutine.name}
                    </h2>
                  </div>

                  {/* Clean Action Row */}
                  <div className="flex items-center flex-wrap gap-1.5 shrink-0">
                    <button
                      type="button"
                      data-testid="routine-run-now-btn"
                      onClick={() => onRunNow(selectedRoutine.id)}
                      disabled={
                        runningRoutineIds.includes(selectedRoutine.id) || !canExecuteNow
                      }
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-zinc-900 hover:bg-zinc-800 dark:bg-zinc-100 dark:hover:bg-white text-white dark:text-zinc-950 text-xs font-medium disabled:opacity-45 transition-colors"
                    >
                      {runningRoutineIds.includes(selectedRoutine.id) ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Play className="w-3.5 h-3.5" />
                      )}
                      Run Now
                    </button>

                    <button
                      type="button"
                      onClick={() => openEditForm(selectedRoutine)}
                      className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-zinc-200/90 dark:border-white/[0.09] text-xs font-medium text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-white/[0.06] transition-colors"
                    >
                      <Pencil className="w-3.5 h-3.5" />
                      Edit
                    </button>

                    <button
                      type="button"
                      onClick={() =>
                        onToggleRoutine(selectedRoutine.id, !selectedRoutine.enabled)
                      }
                      className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-zinc-200/90 dark:border-white/[0.09] text-xs font-medium text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-white/[0.06] transition-colors"
                    >
                      {selectedRoutine.enabled ? (
                        <>
                          <Pause className="w-3.5 h-3.5" />
                          Pause
                        </>
                      ) : (
                        <>
                          <Play className="w-3.5 h-3.5" />
                          Resume
                        </>
                      )}
                    </button>

                    <button
                      type="button"
                      onClick={() => onDeleteRoutine(selectedRoutine.id)}
                      aria-label={`Delete ${selectedRoutine.name}`}
                      title="Delete routine"
                      className="p-2 rounded-xl text-zinc-400 hover:text-red-600 dark:hover:text-red-400 hover:bg-red-500/[0.08] transition-colors"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>

                {/* Clean 4-Column Hairline Spec Row (No pill boxes) */}
                <dl className="grid grid-cols-2 sm:grid-cols-4 gap-x-6 gap-y-4 py-4 border-y border-zinc-200/80 dark:border-white/[0.07]">
                  <div>
                    <dt className="text-[11px] font-medium text-zinc-400 dark:text-zinc-500">
                      Schedule
                    </dt>
                    <dd className="mt-1 text-xs font-medium text-zinc-900 dark:text-zinc-100 tabular-nums">
                      {formatRoutineSchedule(selectedRoutine)}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-[11px] font-medium text-zinc-400 dark:text-zinc-500">
                      Next run
                    </dt>
                    <dd className="mt-1 text-xs font-medium text-zinc-900 dark:text-zinc-100 tabular-nums">
                      {selectedRoutine.enabled
                        ? formatRelativeTime(selectedRoutine.nextRunAt)
                        : 'Paused'}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-[11px] font-medium text-zinc-400 dark:text-zinc-500">
                      Model
                    </dt>
                    <dd className="mt-1 text-xs font-mono text-zinc-900 dark:text-zinc-100 truncate">
                      {selectedRoutine.model || activeModel}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-[11px] font-medium text-zinc-400 dark:text-zinc-500">
                      Workspace
                    </dt>
                    <dd
                      data-testid="routine-detail-workspace-scope"
                      className="mt-1 text-xs font-medium text-zinc-900 dark:text-zinc-100 truncate"
                    >
                      {formatRoutineWorkspaceScope(selectedRoutine, sessions)}
                    </dd>
                  </div>
                </dl>

                {/* Queued notice */}
                {typeof selectedRoutine.queuedAt === 'number' && (
                  <div
                    data-testid="routine-queued-banner"
                    className="flex items-center justify-between gap-3 px-4 py-3 rounded-xl bg-amber-500/[0.07] border border-amber-500/20 text-xs text-amber-800 dark:text-amber-300"
                  >
                    <span className="flex items-center gap-2">
                      <Clock className="w-3.5 h-3.5 shrink-0" />
                      Queued from {new Date(selectedRoutine.queuedAt).toLocaleTimeString()} — will
                      run when Ollama reconnects.
                    </span>
                    <button
                      type="button"
                      data-testid="cancel-queued-btn"
                      onClick={() => onCancelQueued(selectedRoutine.id)}
                      className="text-xs font-medium underline underline-offset-2 hover:opacity-80 shrink-0"
                    >
                      Cancel
                    </button>
                  </div>
                )}

                {/* Prompt Block */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-medium uppercase tracking-wider text-zinc-400 dark:text-zinc-500">
                      Prompt
                    </span>
                    <span className="text-[11px] text-zinc-400 dark:text-zinc-500">
                      Offline policy:{' '}
                      {selectedRoutine.offlinePolicy === 'queue'
                        ? 'Queue until online'
                        : 'Skip missed'}
                    </span>
                  </div>
                  <div className="px-4 py-3.5 rounded-xl bg-white dark:bg-[#16161A] border border-zinc-200/80 dark:border-white/[0.07] text-sm text-zinc-800 dark:text-zinc-200 leading-relaxed whitespace-pre-wrap">
                    {selectedRoutine.prompt}
                  </div>
                </div>
              </div>

              {/* Run History */}
              <section data-testid="routine-run-history" className="space-y-4">
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-center gap-3">
                    <h3 className="text-sm font-semibold tracking-tight text-zinc-900 dark:text-zinc-100">
                      Run History
                    </h3>
                    <div className="inline-flex items-center p-0.5 rounded-lg bg-zinc-200/60 dark:bg-white/[0.05]">
                      <button
                        type="button"
                        onClick={() => {
                          setHistoryScope('selected');
                          onMarkAllRead();
                        }}
                        className={`px-2.5 py-1 rounded-md text-[11px] font-medium transition-colors ${
                          historyScope === 'selected'
                            ? 'bg-white dark:bg-[#1D1D23] text-zinc-900 dark:text-zinc-100 shadow-2xs dark:shadow-none'
                            : 'text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200'
                        }`}
                      >
                        This routine
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setHistoryScope('all');
                          onMarkAllRead();
                        }}
                        className={`px-2.5 py-1 rounded-md text-[11px] font-medium transition-colors ${
                          historyScope === 'all'
                            ? 'bg-white dark:bg-[#1D1D23] text-zinc-900 dark:text-zinc-100 shadow-2xs dark:shadow-none'
                            : 'text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200'
                        }`}
                      >
                        All runs
                      </button>
                    </div>
                  </div>

                  {visibleRuns.length > 0 && (
                    <button
                      type="button"
                      onClick={() =>
                        onClearRuns(historyScope === 'selected' ? selectedRoutine.id : undefined)
                      }
                      className="text-xs text-zinc-400 hover:text-red-600 dark:hover:text-red-400 transition-colors"
                    >
                      Clear history
                    </button>
                  )}
                </div>

                {visibleRuns.length === 0 ? (
                  <div className="px-6 py-12 rounded-2xl border border-dashed border-zinc-200 dark:border-white/[0.09] text-center space-y-2">
                    <p className="text-sm font-medium text-zinc-700 dark:text-zinc-300">
                      No runs recorded yet
                    </p>
                    <p className="text-xs text-zinc-500 dark:text-zinc-400">
                      Click Run Now to test this routine immediately, or wait for its next scheduled
                      execution.
                    </p>
                  </div>
                ) : (
                  <div className="space-y-3">
                    {visibleRuns.map((run) => {
                      const unread = isRoutineRunUnread(run, lastSeenAt);
                      return (
                        <article
                          key={run.id}
                          data-testid={`routine-run-${run.id}`}
                          className="rounded-2xl bg-white dark:bg-[#16161A] border border-zinc-200/80 dark:border-white/[0.07] overflow-hidden"
                        >
                          <div className="px-4 sm:px-5 py-3 border-b border-zinc-100 dark:border-white/[0.05] flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center flex-wrap gap-x-2 gap-y-1 text-xs">
                              {renderRunStatus(run)}
                              {historyScope === 'all' && (
                                <>
                                  <span className="text-zinc-300 dark:text-zinc-700">·</span>
                                  <span className="font-medium text-zinc-800 dark:text-zinc-200">
                                    {run.routineName}
                                  </span>
                                </>
                              )}
                              <span className="text-zinc-300 dark:text-zinc-700">·</span>
                              <span className="text-zinc-500 dark:text-zinc-400 capitalize">
                                {run.trigger.replace('_', ' ')}
                              </span>
                              <span className="text-zinc-300 dark:text-zinc-700">·</span>
                              <span className="font-mono text-[11px] text-zinc-500 dark:text-zinc-400">
                                {run.model}
                              </span>
                              <span className="text-zinc-300 dark:text-zinc-700">·</span>
                              <span className="text-zinc-400 dark:text-zinc-500 tabular-nums">
                                {new Date(run.completedAt ?? run.startedAt).toLocaleString([], {
                                  month: 'short',
                                  day: 'numeric',
                                  hour: '2-digit',
                                  minute: '2-digit',
                                })}
                              </span>
                              {unread && (
                                <>
                                  <span className="text-zinc-300 dark:text-zinc-700">·</span>
                                  <span className="text-[11px] font-medium text-blue-600 dark:text-blue-400">
                                    New
                                  </span>
                                </>
                              )}
                            </div>

                            {run.status === 'completed' && run.output && (
                              <button
                                type="button"
                                data-testid="routine-continue-chat-btn"
                                onClick={() => {
                                  onMarkAllRead();
                                  onContinueInChat(run);
                                }}
                                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium text-zinc-700 dark:text-zinc-300 hover:text-zinc-950 dark:hover:text-white hover:bg-zinc-100 dark:hover:bg-white/[0.07] transition-colors"
                              >
                                <MessageSquarePlus className="w-3.5 h-3.5" />
                                Continue in Chat
                              </button>
                            )}
                          </div>

                          <div className="px-4 sm:px-5 py-4 text-sm">
                            {run.status === 'running' ? (
                              <div className="flex items-center gap-2 text-xs text-zinc-500 dark:text-zinc-400">
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                Generating routine output…
                              </div>
                            ) : run.output ? (
                              <div className="prose-sm max-w-none">
                                <MarkdownRenderer text={run.output} />
                              </div>
                            ) : (
                              <p className="text-xs text-zinc-500 dark:text-zinc-400">
                                {run.reason || 'No output recorded.'}
                              </p>
                            )}
                          </div>
                        </article>
                      );
                    })}
                  </div>
                )}
              </section>
            </div>
          ) : (
            /* Empty State when no routines exist */
            <div className="h-full flex flex-col items-center justify-center px-6 py-16 text-center">
              <div className="max-w-sm space-y-4">
                <div className="w-11 h-11 mx-auto rounded-2xl bg-zinc-200/70 dark:bg-white/[0.05] flex items-center justify-center text-zinc-500 dark:text-zinc-400">
                  <CalendarClock className="w-5 h-5" />
                </div>
                <div className="space-y-1.5">
                  <h2 className="text-base font-semibold tracking-tight text-zinc-900 dark:text-zinc-100">
                    Automate recurring prompts
                  </h2>
                  <p className="text-xs text-zinc-500 dark:text-zinc-400 leading-relaxed">
                    Create hourly, daily, or weekly routines that run automatically on your local
                    Ollama model and save their results for you to continue in chat.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={openCreateForm}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-zinc-900 hover:bg-zinc-800 dark:bg-zinc-100 dark:hover:bg-white text-white dark:text-zinc-950 text-xs font-medium transition-colors"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Create your first routine
                </button>
              </div>
            </div>
          )}
        </main>
      </div>
    </div>
  );
};
