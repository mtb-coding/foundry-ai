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
  Wifi,
  WifiOff,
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

  // Keep selectedId valid when routines change (e.g. via model tool call or delete)
  useEffect(() => {
    if (selectedId && routines.some((r) => r.id === selectedId)) return;
    setSelectedId(routines[0]?.id ?? null);
  }, [routines, selectedId]);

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

  const statusPill = (run: RoutineRun) => {
    if (run.status === 'running') {
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-blue-500/12 text-blue-600 dark:text-blue-400 text-[11px] font-medium">
          <Loader2 className="w-3 h-3 animate-spin" />
          Running
        </span>
      );
    }
    if (run.status === 'completed') {
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-500/12 text-emerald-700 dark:text-emerald-400 text-[11px] font-medium">
          <CheckCircle2 className="w-3 h-3" />
          Completed
        </span>
      );
    }
    if (run.status === 'queued') {
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-amber-500/12 text-amber-700 dark:text-amber-300 text-[11px] font-medium">
          <Clock className="w-3 h-3" />
          Queued (Offline)
        </span>
      );
    }
    if (run.status === 'skipped') {
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-slate-200 dark:bg-slate-800 text-slate-600 dark:text-slate-300 text-[11px] font-medium">
          <Slash className="w-3 h-3" />
          Cancelled (Offline)
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-red-500/12 text-red-600 dark:text-red-400 text-[11px] font-medium">
        <AlertCircle className="w-3 h-3" />
        Error
      </span>
    );
  };

  return (
    <div
      data-testid="routines-view"
      className="flex-1 min-h-0 flex flex-col bg-[#F8FAFC] dark:bg-[#0B0D11]"
    >
      {/* Top Status & Primary Action Bar */}
      <div className="shrink-0 px-6 py-4 border-b border-slate-200 dark:border-slate-800/90 bg-white dark:bg-[#0E1118] flex flex-wrap lg:flex-nowrap items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0 flex-1">
          <button
            type="button"
            onClick={onBackToChat}
            aria-label="Back to chat"
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-800 text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800/70 transition-colors shrink-0"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            Chat
          </button>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <CalendarClock className="w-4 h-4 text-blue-500 shrink-0" />
              <h1 className="text-base font-semibold tracking-tight text-slate-900 dark:text-white truncate">
                Routines
              </h1>
              <span className="text-[11px] font-mono text-slate-400 tabular-nums">
                {routines.length}
              </span>
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
              Scheduled hourly, daily, or weekly prompts — also editable via model tools.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {demoMode ? (
            <div
              data-testid="routines-ollama-status"
              className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg border border-amber-500/30 bg-amber-500/8 text-xs text-amber-700 dark:text-amber-300 whitespace-nowrap"
            >
              <WifiOff className="w-3.5 h-3.5 shrink-0" />
              <span>Demo Mode</span>
              <button
                type="button"
                onClick={onOpenSettings}
                className="underline underline-offset-2 font-medium hover:opacity-80"
              >
                Connect Ollama
              </button>
            </div>
          ) : ollamaOnline ? (
            <div
              data-testid="routines-ollama-status"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-emerald-500/25 bg-emerald-500/8 text-xs text-emerald-700 dark:text-emerald-300"
            >
              <Wifi className="w-3.5 h-3.5 shrink-0" />
              <span>Ollama Online</span>
            </div>
          ) : (
            <div
              data-testid="routines-ollama-status"
              className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg border border-amber-500/30 bg-amber-500/10 text-xs text-amber-700 dark:text-amber-300"
            >
              <WifiOff className="w-3.5 h-3.5 shrink-0" />
              <span>
                Ollama Offline{queuedCount > 0 ? ` · ${queuedCount} queued` : ''}
              </span>
              <button
                type="button"
                disabled={checkingConnection}
                onClick={onCheckConnection}
                className="inline-flex items-center gap-1 font-medium underline underline-offset-2 hover:opacity-80 disabled:opacity-50"
              >
                <RefreshCw className={`w-3 h-3 ${checkingConnection ? 'animate-spin' : ''}`} />
                Retry
              </button>
            </div>
          )}

          <button
            type="button"
            data-testid="routines-notify-toggle"
            onClick={onToggleNotifications}
            aria-pressed={notificationsEnabled}
            title={
              notificationsEnabled
                ? 'Desktop notifications enabled for completed or failed routines'
                : 'Enable desktop browser notifications when routines finish'
            }
            className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-xs font-medium shrink-0 ${
              notificationsEnabled
                ? 'border-blue-500/40 bg-blue-500/10 text-blue-600 dark:text-blue-400'
                : 'border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800/70'
            }`}
          >
            {notificationsEnabled ? (
              <Bell className="w-3.5 h-3.5" />
            ) : (
              <BellOff className="w-3.5 h-3.5" />
            )}
            <span>{notificationsEnabled ? 'Alerts On' : 'Alerts Off'}</span>
          </button>

          {unreadRunCount > 0 && (
            <button
              type="button"
              data-testid="routines-mark-read-btn"
              onClick={onMarkAllRead}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-800 text-xs font-medium text-slate-600 dark:text-slate-300 hover:text-blue-600 dark:hover:text-blue-400 shrink-0"
            >
              <CheckCheck className="w-3.5 h-3.5" />
              Mark Read ({unreadRunCount})
            </button>
          )}

          <button
            type="button"
            data-testid="new-routine-btn"
            onClick={openCreateForm}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold transition-colors shrink-0"
          >
            <Plus className="w-3.5 h-3.5" />
            New Routine
          </button>
        </div>
      </div>

      {/* Main Two-Column Content */}
      <div className="flex-1 min-h-0 flex flex-col lg:flex-row overflow-hidden">
        {/* Left Pane: Routines List */}
        <section className="w-full lg:w-[370px] xl:w-[410px] shrink-0 border-b lg:border-b-0 lg:border-r border-slate-200 dark:border-slate-800/90 bg-white/70 dark:bg-[#0D1017] flex flex-col min-h-0 max-h-[42vh] lg:max-h-none">
          <div className="px-4 py-3 border-b border-slate-200/80 dark:border-slate-800/80 flex items-center justify-between gap-2">
            <div className="inline-flex p-0.5 rounded-lg bg-slate-100 dark:bg-[#161B26]">
              {(
                [
                  { id: 'all', label: 'All' },
                  { id: 'active', label: 'Active' },
                  { id: 'paused', label: 'Paused' },
                  { id: 'queued', label: queuedCount > 0 ? `Queued (${queuedCount})` : 'Queued' },
                ] as Array<{ id: RoutineFilter; label: string }>
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setFilter(tab.id)}
                  className={`px-2.5 py-1 rounded-md text-xs font-medium transition-colors ${
                    filter === tab.id
                      ? 'bg-white dark:bg-[#232938] text-slate-900 dark:text-white shadow-xs'
                      : 'text-slate-500 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>

          <div className="flex-1 overflow-y-auto p-3 space-y-2">
            {filteredRoutines.length === 0 ? (
              <div className="p-6 text-center rounded-xl border border-dashed border-slate-200 dark:border-slate-800 space-y-2.5">
                <CalendarClock className="w-6 h-6 text-slate-400 mx-auto" />
                <p className="text-xs font-medium text-slate-700 dark:text-slate-300">
                  {routines.length === 0
                    ? 'No routines scheduled yet'
                    : `No ${filter} routines`}
                </p>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
                  Create one here, or ask the model in chat to set up, edit, or delete a routine for you.
                </p>
                {routines.length === 0 && (
                  <button
                    type="button"
                    onClick={openCreateForm}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-medium"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    Create First Routine
                  </button>
                )}
              </div>
            ) : (
              filteredRoutines.map((routine) => {
                const isSelected = !formOpen && selectedRoutine?.id === routine.id;
                const isRunning = runningRoutineIds.includes(routine.id);
                const isQueued = typeof routine.queuedAt === 'number';
                return (
                  <div
                    key={routine.id}
                    data-testid={`routine-card-${routine.id}`}
                    className={`rounded-xl border transition-colors ${
                      isSelected
                        ? 'border-blue-500/60 bg-blue-500/5 dark:bg-blue-500/10'
                        : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-[#131720] hover:border-slate-300 dark:hover:border-slate-700'
                    }`}
                  >
                    <div className="p-3.5 flex items-start justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedId(routine.id);
                          setFormOpen(false);
                        }}
                        className="flex-1 min-w-0 text-left space-y-1.5"
                      >
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="text-xs font-semibold text-slate-900 dark:text-white truncate">
                            {routine.name}
                          </span>
                          {isRunning ? (
                            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-blue-500/15 text-blue-600 dark:text-blue-400 text-[10px] font-mono">
                              <Loader2 className="w-2.5 h-2.5 animate-spin" />
                              running
                            </span>
                          ) : isQueued ? (
                            <span className="px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-700 dark:text-amber-300 text-[10px] font-mono">
                              queued
                            </span>
                          ) : !routine.enabled ? (
                            <span className="px-1.5 py-0.5 rounded bg-slate-200 dark:bg-slate-800 text-slate-500 text-[10px] font-mono">
                              paused
                            </span>
                          ) : null}
                        </div>

                        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-slate-500 dark:text-slate-400 font-mono">
                          <span>{formatRoutineSchedule(routine)}</span>
                          <span>·</span>
                          <span>
                            {routine.offlinePolicy === 'queue' ? 'Queue offline' : 'Skip offline'}
                          </span>
                          {routine.workspaceScope && routine.workspaceScope !== 'none' && (
                            <>
                              <span>·</span>
                              <span className="text-blue-600 dark:text-blue-400">
                                {formatRoutineWorkspaceScope(routine, sessions)}
                              </span>
                            </>
                          )}
                        </div>

                        <p className="text-xs text-slate-600 dark:text-slate-300 line-clamp-2 leading-relaxed">
                          {routine.prompt}
                        </p>

                        <div className="text-[11px] text-slate-400 dark:text-slate-500 font-mono tabular-nums">
                          {routine.enabled
                            ? `Next ${formatRelativeTime(routine.nextRunAt)}`
                            : 'Schedule paused'}
                          {routine.model ? ` · ${routine.model}` : ''}
                        </div>
                      </button>

                      <div className="flex flex-col items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => onToggleRoutine(routine.id, !routine.enabled)}
                          aria-label={
                            routine.enabled ? `Pause ${routine.name}` : `Resume ${routine.name}`
                          }
                          title={routine.enabled ? 'Pause routine' : 'Resume routine'}
                          className="p-1.5 rounded-md text-slate-400 hover:text-blue-500 hover:bg-slate-100 dark:hover:bg-slate-800"
                        >
                          {routine.enabled ? (
                            <Pause className="w-3.5 h-3.5" />
                          ) : (
                            <Play className="w-3.5 h-3.5" />
                          )}
                        </button>
                        <button
                          type="button"
                          onClick={() => openEditForm(routine)}
                          aria-label={`Edit ${routine.name}`}
                          title="Edit routine"
                          className="p-1.5 rounded-md text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800"
                        >
                          <Pencil className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => onDeleteRoutine(routine.id)}
                          aria-label={`Delete ${routine.name}`}
                          title="Delete routine"
                          className="p-1.5 rounded-md text-slate-400 hover:text-red-500 hover:bg-slate-100 dark:hover:bg-slate-800"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </section>

        {/* Right Pane: Create/Edit Form OR Selected Routine Details & Run History */}
        <section className="flex-1 min-w-0 min-h-0 overflow-y-auto p-6">
          {formOpen ? (
            <form
              data-testid="routine-form"
              onSubmit={handleSubmitForm}
              className="max-w-2xl mx-auto rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#11151E] p-6 space-y-5 shadow-xs"
            >
              <div className="flex items-center justify-between gap-2 pb-3 border-b border-slate-200 dark:border-slate-800">
                <div>
                  <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                    {editingId ? 'Edit Routine' : 'New Scheduled Routine'}
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Runs independently on schedule and saves each response to Run History.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setFormOpen(false)}
                  aria-label="Close routine form"
                  className="p-1.5 rounded-lg text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {formError && (
                <div className="px-3 py-2 rounded-lg bg-red-500/10 border border-red-500/30 text-xs text-red-600 dark:text-red-400">
                  {formError}
                </div>
              )}

              <div className="space-y-1.5">
                <label
                  htmlFor="routine-name-input"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300"
                >
                  Routine Name
                </label>
                <input
                  id="routine-name-input"
                  data-testid="routine-name-input"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="e.g. Morning AI Digest"
                  className="w-full px-3 py-2 text-sm bg-slate-50 dark:bg-[#0B0E14] border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-white focus:outline-none focus:border-blue-500"
                />
              </div>

              {/* Schedule Controls */}
              <div className="space-y-3">
                <span className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Schedule
                </span>
                <div className="inline-flex p-1 rounded-lg bg-slate-100 dark:bg-[#181D29]">
                  {(['hourly', 'daily', 'weekly'] as RoutineCadence[]).map((c) => (
                    <button
                      key={c}
                      type="button"
                      data-testid={`cadence-${c}`}
                      onClick={() => setCadence(c)}
                      className={`px-3.5 py-1.5 rounded-md text-xs font-medium capitalize transition-colors ${
                        cadence === c
                          ? 'bg-white dark:bg-[#252C3D] text-slate-900 dark:text-white shadow-xs'
                          : 'text-slate-500 hover:text-slate-900 dark:hover:text-white'
                      }`}
                    >
                      {c}
                    </button>
                  ))}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {cadence === 'hourly' ? (
                    <div className="space-y-1.5 sm:col-span-2">
                      <label
                        htmlFor="routine-minute-input"
                        className="block text-xs text-slate-600 dark:text-slate-400"
                      >
                        Minute past each hour (0–59)
                      </label>
                      <div className="flex flex-wrap items-center gap-2">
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
                          className="w-24 px-3 py-2 text-xs font-mono bg-slate-50 dark:bg-[#0B0E14] border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-white"
                        />
                        {[0, 15, 30, 45].map((m) => (
                          <button
                            key={m}
                            type="button"
                            onClick={() => setMinute(m)}
                            className={`px-2.5 py-1.5 rounded-md text-xs font-mono border transition-colors ${
                              minute === m
                                ? 'border-blue-500 bg-blue-500/10 text-blue-600 dark:text-blue-400'
                                : 'border-slate-200 dark:border-slate-700 text-slate-500 hover:text-slate-900 dark:hover:text-white'
                            }`}
                          >
                            :{pad2(m)}
                          </button>
                        ))}
                      </div>
                    </div>
                  ) : (
                    <>
                      {cadence === 'weekly' && (
                        <div className="space-y-1.5">
                          <label
                            htmlFor="routine-day-select"
                            className="block text-xs text-slate-600 dark:text-slate-400"
                          >
                            Day of week
                          </label>
                          <select
                            id="routine-day-select"
                            data-testid="routine-day-select"
                            value={dayOfWeek}
                            onChange={(e) => setDayOfWeek(Number(e.target.value))}
                            className="w-full px-3 py-2 text-xs bg-slate-50 dark:bg-[#0B0E14] border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-white"
                          >
                            {DAY_OF_WEEK_FULL_LABELS.map((label, idx) => (
                              <option
                                key={label}
                                value={idx}
                                className="bg-white dark:bg-[#11151E] text-slate-900 dark:text-slate-100"
                              >
                                {label}
                              </option>
                            ))}
                          </select>
                        </div>
                      )}

                      <div className="space-y-1.5">
                        <label
                          htmlFor="routine-time-input"
                          className="block text-xs text-slate-600 dark:text-slate-400"
                        >
                          Time of day
                        </label>
                        <input
                          id="routine-time-input"
                          data-testid="routine-time-input"
                          type="time"
                          value={`${pad2(hour)}:${pad2(minute)}`}
                          onChange={(e) => handleTimeChange(e.target.value)}
                          className="w-full px-3 py-2 text-xs font-mono bg-slate-50 dark:bg-[#0B0E14] border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-white"
                        />
                      </div>
                    </>
                  )}
                </div>

                <p className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                  {formatRoutineSchedule({ cadence, hour, minute, dayOfWeek })} · Next run:{' '}
                  {new Date(previewNextRun).toLocaleString()}
                </p>
              </div>

              {/* Model & Offline Policy */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <label
                    htmlFor="routine-model-select"
                    className="block text-xs font-medium text-slate-700 dark:text-slate-300"
                  >
                    Model
                  </label>
                  <select
                    id="routine-model-select"
                    data-testid="routine-model-select"
                    value={model}
                    onChange={(e) => setModel(e.target.value)}
                    className="w-full px-3 py-2 text-xs font-mono bg-slate-50 dark:bg-[#0B0E14] border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-white"
                  >
                    <option
                      value=""
                      className="bg-white dark:bg-[#11151E] text-slate-900 dark:text-slate-100"
                    >
                      Use active model ({activeModel})
                    </option>
                    {models.map((m) => (
                      <option
                        key={m.name}
                        value={m.name}
                        className="bg-white dark:bg-[#11151E] text-slate-900 dark:text-slate-100"
                      >
                        {m.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1.5">
                  <label
                    htmlFor="routine-offline-select"
                    className="block text-xs font-medium text-slate-700 dark:text-slate-300"
                  >
                    If Ollama is offline
                  </label>
                  <select
                    id="routine-offline-select"
                    data-testid="routine-offline-select"
                    value={offlinePolicy}
                    onChange={(e) => setOfflinePolicy(e.target.value as RoutineOfflinePolicy)}
                    className="w-full px-3 py-2 text-xs bg-slate-50 dark:bg-[#0B0E14] border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-white"
                  >
                    <option
                      value="queue"
                      className="bg-white dark:bg-[#11151E] text-slate-900 dark:text-slate-100"
                    >
                      Queue & run when Ollama reconnects
                    </option>
                    <option
                      value="skip"
                      className="bg-white dark:bg-[#11151E] text-slate-900 dark:text-slate-100"
                    >
                      Cancel / skip missed run
                    </option>
                  </select>
                </div>
              </div>

              {/* Workspace Access Scope */}
              <div className="space-y-2.5">
                <span className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Workspace Access
                </span>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  {(
                    [
                      {
                        id: 'none',
                        label: 'None',
                        hint: 'Isolated from chat files',
                        testId: 'workspace-scope-none',
                      },
                      {
                        id: 'session',
                        label: 'Specific Session',
                        hint: 'Link to one session workspace',
                        testId: 'workspace-scope-session',
                      },
                      {
                        id: 'all_readonly',
                        label: 'All Sessions (Read-only)',
                        hint: 'Search & read all sessions',
                        testId: 'workspace-scope-all',
                      },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      data-testid={opt.testId}
                      aria-pressed={workspaceScope === opt.id}
                      onClick={() => {
                        setWorkspaceScope(opt.id);
                        if (opt.id === 'session' && !workspaceSessionId) {
                          setWorkspaceSessionId(activeSessionId || sessions[0]?.id || '');
                        }
                      }}
                      className={`text-left px-3 py-2 rounded-lg border ${
                        workspaceScope === opt.id
                          ? 'border-blue-500 bg-blue-500/10 text-slate-900 dark:text-white'
                          : 'border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#0B0E14] text-slate-600 dark:text-slate-300 hover:border-slate-300 dark:hover:border-slate-700'
                      }`}
                    >
                      <div className="text-xs font-medium">{opt.label}</div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                        {opt.hint}
                      </div>
                    </button>
                  ))}
                </div>

                {workspaceScope === 'session' && (
                  <div className="space-y-1.5">
                    <label
                      htmlFor="routine-session-select"
                      className="block text-xs text-slate-600 dark:text-slate-400"
                    >
                      Linked chat session
                    </label>
                    <select
                      id="routine-session-select"
                      data-testid="routine-session-select"
                      value={workspaceSessionId}
                      onChange={(e) => setWorkspaceSessionId(e.target.value)}
                      className="w-full px-3 py-2 text-xs bg-slate-50 dark:bg-[#0B0E14] border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-white"
                    >
                      {sessions.map((s) => (
                        <option
                          key={s.id}
                          value={s.id}
                          className="bg-white dark:bg-[#11151E] text-slate-900 dark:text-slate-100"
                        >
                          {s.title} ({s.fileCount} {s.fileCount === 1 ? 'file' : 'files'})
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  {workspaceScope === 'none'
                    ? 'Routine runs without access to session workspace files (Memory and Web tools still work if enabled).'
                    : workspaceScope === 'session'
                    ? 'Model can browse, search (find_files, search_code), read, and edit files in the linked session workspace.'
                    : 'Model gets read-only list_files, find_files, search_code, and read_file tools across every session workspace (writes disabled).'}
                </p>
              </div>

              {/* Prompt */}
              <div className="space-y-1.5">
                <label
                  htmlFor="routine-prompt-input"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300"
                >
                  Prompt
                </label>
                <textarea
                  id="routine-prompt-input"
                  data-testid="routine-prompt-input"
                  rows={4}
                  value={prompt}
                  onChange={(e) => setPrompt(e.target.value)}
                  placeholder="Write the exact instructions to send to your local Ollama model when this routine runs..."
                  className="w-full px-3 py-2 text-sm bg-slate-50 dark:bg-[#0B0E14] border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-white focus:outline-none focus:border-blue-500 resize-y"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-200 dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => setFormOpen(false)}
                  className="px-3.5 py-2 rounded-lg text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  data-testid="routine-save-btn"
                  className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold"
                >
                  {editingId ? 'Save Changes' : 'Create Routine'}
                </button>
              </div>
            </form>
          ) : selectedRoutine ? (
            <div className="max-w-3xl mx-auto space-y-6">
              {/* Selected Routine Overview Card */}
              <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#11151E] p-5 space-y-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="space-y-1 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <h2 className="text-lg font-semibold text-slate-900 dark:text-white">
                        {selectedRoutine.name}
                      </h2>
                      <span
                        className={`px-2 py-0.5 rounded-md text-[11px] font-medium ${
                          selectedRoutine.enabled
                            ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-400'
                            : 'bg-slate-200 dark:bg-slate-800 text-slate-500'
                        }`}
                      >
                        {selectedRoutine.enabled ? 'Active' : 'Paused'}
                      </span>
                      {selectedRoutine.source === 'model' && (
                        <span className="px-2 py-0.5 rounded-md bg-blue-500/10 text-blue-600 dark:text-blue-400 text-[10px] font-mono">
                          created via tool
                        </span>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs font-mono text-slate-500 dark:text-slate-400">
                      <span>{formatRoutineSchedule(selectedRoutine)}</span>
                      <span>·</span>
                      <span>Model: {selectedRoutine.model || activeModel}</span>
                      <span>·</span>
                      <span>
                        Offline:{' '}
                        {selectedRoutine.offlinePolicy === 'queue'
                          ? 'Queue until online'
                          : 'Cancel missed run'}
                      </span>
                      <span>·</span>
                      <span data-testid="routine-detail-workspace-scope">
                        Workspace: {formatRoutineWorkspaceScope(selectedRoutine, sessions)}
                      </span>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      data-testid="routine-run-now-btn"
                      disabled={runningRoutineIds.includes(selectedRoutine.id)}
                      onClick={() => onRunNow(selectedRoutine.id)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white text-xs font-semibold transition-colors"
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
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
                    >
                      <Pencil className="w-3.5 h-3.5" />
                      Edit
                    </button>
                  </div>
                </div>

                {typeof selectedRoutine.queuedAt === 'number' && (
                  <div
                    data-testid="routine-queued-banner"
                    className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 rounded-xl border border-amber-500/30 bg-amber-500/10 text-xs text-amber-800 dark:text-amber-200"
                  >
                    <span>
                      Queued since {new Date(selectedRoutine.queuedAt).toLocaleTimeString()} while Ollama was offline. It will run automatically as soon as Ollama is back online.
                    </span>
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        data-testid="cancel-queued-btn"
                        onClick={() => onCancelQueued(selectedRoutine.id)}
                        className="px-2.5 py-1 rounded-md border border-amber-500/40 hover:bg-amber-500/15 font-medium"
                      >
                        Cancel Queued
                      </button>
                    </div>
                  </div>
                )}

                <div className="rounded-xl bg-slate-50 dark:bg-[#0B0E14] border border-slate-200/80 dark:border-slate-800/80 p-3.5 space-y-1">
                  <div className="text-[11px] font-mono uppercase tracking-wider text-slate-400">
                    Prompt
                  </div>
                  <p className="text-sm text-slate-800 dark:text-slate-200 whitespace-pre-wrap leading-relaxed">
                    {selectedRoutine.prompt}
                  </p>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono text-slate-400">
                  <span>
                    Next scheduled:{' '}
                    {selectedRoutine.enabled
                      ? new Date(selectedRoutine.nextRunAt).toLocaleString()
                      : 'Paused'}
                  </span>
                  <span>
                    Last run:{' '}
                    {selectedRoutine.lastRunAt
                      ? new Date(selectedRoutine.lastRunAt).toLocaleString()
                      : 'Never'}
                  </span>
                </div>
              </div>

              {/* Run History */}
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                      Run History
                    </h3>
                    <div className="inline-flex p-0.5 rounded-lg bg-slate-200/70 dark:bg-[#161B26]">
                      <button
                        type="button"
                        onClick={() => setHistoryScope('selected')}
                        className={`px-2.5 py-0.5 rounded-md text-xs font-medium ${
                          historyScope === 'selected'
                            ? 'bg-white dark:bg-[#232938] text-slate-900 dark:text-white shadow-xs'
                            : 'text-slate-500'
                        }`}
                      >
                        This Routine
                      </button>
                      <button
                        type="button"
                        onClick={() => setHistoryScope('all')}
                        className={`px-2.5 py-0.5 rounded-md text-xs font-medium ${
                          historyScope === 'all'
                            ? 'bg-white dark:bg-[#232938] text-slate-900 dark:text-white shadow-xs'
                            : 'text-slate-500'
                        }`}
                      >
                        All Runs ({runs.length})
                      </button>
                    </div>
                  </div>
                  {visibleRuns.length > 0 && (
                    <button
                      type="button"
                      onClick={() =>
                        onClearRuns(historyScope === 'selected' ? selectedRoutine.id : undefined)
                      }
                      className="text-xs text-slate-400 hover:text-red-500"
                    >
                      Clear History
                    </button>
                  )}
                </div>

                {visibleRuns.length === 0 ? (
                  <div className="p-8 text-center rounded-2xl border border-dashed border-slate-200 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400">
                    No runs recorded yet. Click <strong className="text-slate-700 dark:text-slate-200">Run Now</strong> to test this routine immediately, or wait for its scheduled time.
                  </div>
                ) : (
                  <div className="space-y-3" data-testid="routine-run-history">
                    {visibleRuns.map((run) => {
                      const isUnread = isRoutineRunUnread(run, lastSeenAt);
                      return (
                      <article
                        key={run.id}
                        data-testid={`routine-run-${run.status}`}
                        className={`rounded-2xl border bg-white dark:bg-[#11151E] p-4 space-y-3 ${
                          isUnread
                            ? 'border-blue-500/45 shadow-xs'
                            : 'border-slate-200 dark:border-slate-800'
                        }`}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2">
                            {isUnread && (
                              <span
                                data-testid="routine-run-unread-dot"
                                title="Unread run"
                                className="w-2 h-2 rounded-full bg-blue-500 shrink-0"
                              />
                            )}
                            {statusPill(run)}
                            {historyScope === 'all' && (
                              <span className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                                {run.routineName}
                              </span>
                            )}
                            <span className="text-[11px] font-mono text-slate-400">
                              {run.model} · {run.trigger.replace('_', ' ')} ·{' '}
                              {new Date(run.startedAt).toLocaleString()}
                            </span>
                          </div>

                          {(run.status === 'completed' || (run.status === 'error' && run.output)) && run.output && (
                            <button
                              type="button"
                              data-testid="routine-continue-chat-btn"
                              onClick={() => onContinueInChat(run)}
                              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-blue-500/30 bg-blue-500/8 text-[11px] font-medium text-blue-600 dark:text-blue-400 hover:bg-blue-500/15"
                            >
                              <MessageSquarePlus className="w-3 h-3" />
                              Continue in Chat
                            </button>
                          )}
                        </div>

                        {run.reason && (
                          <p className="text-xs text-slate-600 dark:text-slate-300 bg-slate-50 dark:bg-[#0B0E14] border border-slate-200/70 dark:border-slate-800/80 rounded-lg px-3 py-2">
                            {run.reason}
                          </p>
                        )}

                        {run.output && (
                          <div className="pt-1 border-t border-slate-100 dark:border-slate-800/80">
                            <MarkdownRenderer text={run.output} />
                          </div>
                        )}
                      </article>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          ) : (
            <div className="h-full max-w-lg mx-auto flex flex-col items-center justify-center text-center space-y-4">
              <div className="w-11 h-11 rounded-2xl bg-blue-500/10 border border-blue-500/20 flex items-center justify-center">
                <CalendarClock className="w-5 h-5 text-blue-500" />
              </div>
              <div className="space-y-1.5">
                <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                  Automate recurring local prompts
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                  Schedule hourly, daily, or weekly prompts that run against your local Ollama models separately from your active chats. If Ollama is offline, missed runs can automatically queue until it reconnects or be skipped cleanly.
                </p>
              </div>
              <button
                type="button"
                onClick={openCreateForm}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold"
              >
                <Plus className="w-3.5 h-3.5" />
                New Routine
              </button>
            </div>
          )}
        </section>
      </div>
    </div>
  );
};
