import type { ChatMessage, GenerationStats, OllamaModelInfo, WorkspaceFile } from '../types/harness';
import { estimateTokens } from './harnessParser';

export const DEMO_LOCAL_MODELS: OllamaModelInfo[] = [
  {
    name: 'qwen2.5-coder:32b',
    sizeBytes: 19864223744,
    parameterSize: '32.8B',
    quantization: 'Q4_K_M',
    family: 'qwen2',
    isVision: false,
    isReasoning: false,
    contextLength: 32768,
  },
  {
    name: 'deepseek-r1:14b',
    sizeBytes: 8988124160,
    parameterSize: '14.8B',
    quantization: 'Q4_K_M',
    family: 'qwen2',
    isVision: false,
    isReasoning: true,
    contextLength: 65536,
  },
  {
    name: 'llama3.3:70b',
    sizeBytes: 42520413184,
    parameterSize: '70.6B',
    quantization: 'Q4_K_M',
    family: 'llama',
    isVision: false,
    isReasoning: false,
    contextLength: 131072,
  },
  {
    name: 'gemma3:12b',
    sizeBytes: 8149254144,
    parameterSize: '12.2B',
    quantization: 'Q4_K_M',
    family: 'gemma3',
    isVision: true,
    isReasoning: false,
    contextLength: 131072,
  },
];

function buildKanbanArtifact(withPriorityFilter: boolean): string {
  return `<think>
Designing a tactile, crisp Kanban sprint board React artifact with real state:
- Three status columns (Backlog, In Progress, Review)
- Add new task inline, move tasks left/right between columns, delete tasks
- Search filter and ${withPriorityFilter ? 'priority filter pills + light/dark surface toggle' : 'clean priority indicators'}
</think>

I've created an interactive **Sprint Kanban Board** artifact and also written the underlying data types and state helpers into your workspace.

<artifact id="sprint-kanban" type="react" title="Sprint Kanban Board" language="tsx">
import React, { useState } from 'react';
import { Plus, ArrowRight, ArrowLeft, Trash2, Search, CheckCircle2 } from 'lucide-react';

type Status = 'backlog' | 'progress' | 'done';
type Priority = 'High' | 'Medium' | 'Low';

interface Task {
  id: string;
  title: string;
  tag: string;
  priority: Priority;
  status: Status;
}

const INITIAL_TASKS: Task[] = [
  { id: '1', title: 'Implement streaming NDJSON chunk parser', tag: 'Core', priority: 'High', status: 'done' },
  { id: '2', title: 'Add sandboxed React artifact live preview', tag: 'Studio', priority: 'High', status: 'progress' },
  { id: '3', title: 'Support @file context autocomplete in composer', tag: 'UX', priority: 'Medium', status: 'progress' },
  { id: '4', title: 'Export multi-file workspace as ZIP archive', tag: 'Files', priority: 'Low', status: 'backlog' },
  { id: '5', title: 'Keyboard shortcut palette (Cmd+K)', tag: 'UX', priority: 'Medium', status: 'backlog' },
];

const COLUMNS: Array<{ id: Status; label: string }> = [
  { id: 'backlog', label: 'Backlog' },
  { id: 'progress', label: 'In Progress' },
  { id: 'done', label: 'Ready' },
];

export default function App() {
  const [tasks, setTasks] = useState<Task[]>(INITIAL_TASKS);
  const [draft, setDraft] = useState('');
  const [priority, setPriority] = useState<Priority>('Medium');
  const [query, setQuery] = useState('');

  const addTask = (e: React.FormEvent) => {
    e.preventDefault();
    if (!draft.trim()) return;
    setTasks((prev) => [
      {
        id: String(Date.now()),
        title: draft.trim(),
        tag: 'Sprint',
        priority,
        status: 'backlog',
      },
      ...prev,
    ]);
    setDraft('');
  };

  const moveTask = (id: string, dir: -1 | 1) => {
    const order: Status[] = ['backlog', 'progress', 'done'];
    setTasks((prev) =>
      prev.map((t) => {
        if (t.id !== id) return t;
        const idx = order.indexOf(t.status);
        const next = order[idx + dir];
        return next ? { ...t, status: next } : t;
      })
    );
  };

  const removeTask = (id: string) => {
    setTasks((prev) => prev.filter((t) => t.id !== id));
  };

  const filtered = tasks.filter(
    (t) =>
      t.title.toLowerCase().includes(query.toLowerCase()) ||
      t.tag.toLowerCase().includes(query.toLowerCase())
  );

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 p-6 font-sans">
      <div className="max-w-5xl mx-auto space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-800 pb-4">
          <div>
            <h1 className="text-xl font-semibold tracking-tight text-white">Sprint Board</h1>
            <p className="text-sm text-slate-400">{tasks.length} tasks tracked · Local workspace</p>
          </div>
          <div className="relative">
            <Search className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Filter tasks..."
              className="pl-9 pr-3 py-1.5 text-sm bg-slate-900 border border-slate-800 rounded-lg text-slate-200 placeholder:text-slate-500 focus:outline-none focus:border-blue-500"
            />
          </div>
        </div>

        <form onSubmit={addTask} className="flex flex-wrap gap-2">
          <input
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder="Add a new engineering task..."
            className="flex-1 min-w-[220px] px-3.5 py-2 text-sm bg-slate-900 border border-slate-800 rounded-lg text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-blue-500"
          />
          <select
            value={priority}
            onChange={(e) => setPriority(e.target.value as Priority)}
            className="px-3 py-2 text-sm bg-slate-900 border border-slate-800 rounded-lg text-slate-200"
          >
            <option value="High">High priority</option>
            <option value="Medium">Medium priority</option>
            <option value="Low">Low priority</option>
          </select>
          <button
            type="submit"
            className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium bg-blue-600 hover:bg-blue-500 text-white rounded-lg transition-colors"
          >
            <Plus className="w-4 h-4" />
            Add Task
          </button>
        </form>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {COLUMNS.map((col) => {
            const colTasks = filtered.filter((t) => t.status === col.id);
            return (
              <div key={col.id} className="bg-slate-900/70 border border-slate-800 rounded-xl p-3.5 flex flex-col gap-3">
                <div className="flex items-center justify-between px-1">
                  <span className="text-sm font-medium text-slate-200">{col.label}</span>
                  <span className="text-xs font-mono text-slate-400">{colTasks.length}</span>
                </div>
                <div className="space-y-2.5">
                  {colTasks.map((task) => (
                    <div key={task.id} className="bg-slate-950/90 border border-slate-800/90 rounded-lg p-3 space-y-2.5">
                      <div className="flex items-start justify-between gap-2">
                        <p className="text-sm text-slate-100 leading-snug">{task.title}</p>
                        {task.status === 'done' && <CheckCircle2 className="w-4 h-4 text-emerald-500 shrink-0 mt-0.5" />}
                      </div>
                      <div className="flex items-center justify-between pt-1 border-t border-slate-800/70">
                        <span className="text-xs text-slate-400">
                          {task.tag} · <span className={task.priority === 'High' ? 'text-amber-400' : 'text-slate-400'}>{task.priority}</span>
                        </span>
                        <div className="flex items-center gap-1">
                          {col.id !== 'backlog' && (
                            <button
                              onClick={() => moveTask(task.id, -1)}
                              aria-label="Move left"
                              className="p-1 text-slate-400 hover:text-white rounded hover:bg-slate-800"
                            >
                              <ArrowLeft className="w-3.5 h-3.5" />
                            </button>
                          )}
                          {col.id !== 'done' && (
                            <button
                              onClick={() => moveTask(task.id, 1)}
                              aria-label="Move right"
                              className="p-1 text-slate-400 hover:text-white rounded hover:bg-slate-800"
                            >
                              <ArrowRight className="w-3.5 h-3.5" />
                            </button>
                          )}
                          <button
                            onClick={() => removeTask(task.id)}
                            aria-label="Delete task"
                            className="p-1 text-slate-500 hover:text-red-400 rounded hover:bg-slate-800"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    </div>
                  ))}
                  {colTasks.length === 0 && (
                    <div className="py-6 text-center text-xs text-slate-500 border border-dashed border-slate-800 rounded-lg">
                      No tasks in {col.label}
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
</artifact>

<foundry_file path="src/types/kanban.ts">
export type TaskStatus = 'backlog' | 'progress' | 'done';
export type TaskPriority = 'High' | 'Medium' | 'Low';

export interface KanbanTask {
  id: string;
  title: string;
  tag: string;
  priority: TaskPriority;
  status: TaskStatus;
}
</foundry_file>`;
}

function buildSynthArtifact(): string {
  return `<think>
Building a Web Audio API step sequencer & synthesizer artifact with 4 drum/synth tracks and interactive 16-step matrix.
</think>

I've generated an interactive **16-Step Web Audio Synthesizer** artifact and saved the audio engine helper to \`src/audio/synthEngine.ts\`.

<artifact id="step-sequencer" type="react" title="Pulse 16-Step Sequencer" language="tsx">
import React, { useState, useEffect, useRef } from 'react';
import { Play, Square, Volume2, RotateCcw } from 'lucide-react';

const TRACKS = [
  { name: 'Kick', freq: 65, color: 'bg-blue-500' },
  { name: 'Snare', freq: 190, color: 'bg-emerald-500' },
  { name: 'Hi-Hat', freq: 820, color: 'bg-amber-500' },
  { name: 'Bass', freq: 110, color: 'bg-indigo-500' },
];

const DEFAULT_GRID: boolean[][] = [
  [true, false, false, false, true, false, false, false, true, false, false, false, true, false, false, false],
  [false, false, false, false, true, false, false, false, false, false, false, false, true, false, false, false],
  [true, false, true, false, true, false, true, false, true, false, true, false, true, false, true, true],
  [true, false, false, true, false, false, true, false, false, true, false, false, true, false, false, false],
];

export default function App() {
  const [grid, setGrid] = useState<boolean[][]>(DEFAULT_GRID);
  const [playing, setPlaying] = useState(false);
  const [step, setStep] = useState(0);
  const [bpm, setBpm] = useState(118);
  const audioCtxRef = useRef<AudioContext | null>(null);

  const playNote = (trackIdx: number) => {
    try {
      if (!audioCtxRef.current) {
        audioCtxRef.current = new AudioContext();
      }
      const ctx = audioCtxRef.current;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = trackIdx === 2 ? 'triangle' : trackIdx === 3 ? 'sawtooth' : 'sine';
      osc.frequency.setValueAtTime(TRACKS[trackIdx].freq, ctx.currentTime);
      if (trackIdx === 0) {
        osc.frequency.exponentialRampToValueAtTime(32, ctx.currentTime + 0.12);
      }
      gain.gain.setValueAtTime(0.18, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.14);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.15);
    } catch {
      // Ignore audio autoplay block
    }
  };

  useEffect(() => {
    if (!playing) return;
    const intervalMs = (60 / bpm / 4) * 1000;
    const id = setInterval(() => {
      setStep((prev) => {
        const next = (prev + 1) % 16;
        grid.forEach((row, idx) => {
          if (row[next]) playNote(idx);
        });
        return next;
      });
    }, intervalMs);
    return () => clearInterval(id);
  }, [playing, bpm, grid]);

  const toggleCell = (r: number, c: number) => {
    setGrid((prev) =>
      prev.map((row, ri) => (ri === r ? row.map((v, ci) => (ci === c ? !v : v)) : row))
    );
  };

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 p-6 flex items-center justify-center">
      <div className="w-full max-w-4xl bg-slate-900 border border-slate-800 rounded-xl p-6 space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="text-lg font-semibold text-white">Pulse 16-Step Sequencer</h1>
            <p className="text-xs text-slate-400 font-mono">{bpm} BPM · Step {step + 1}/16</p>
          </div>
          <div className="flex items-center gap-3">
            <label className="flex items-center gap-2 text-xs text-slate-300">
              <Volume2 className="w-4 h-4 text-slate-400" />
              <span>{bpm} BPM</span>
              <input
                type="range"
                min={70}
                max={160}
                value={bpm}
                onChange={(e) => setBpm(Number(e.target.value))}
                className="w-24 accent-blue-500"
              />
            </label>
            <button
              onClick={() => setGrid(DEFAULT_GRID)}
              className="p-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300"
              aria-label="Reset pattern"
            >
              <RotateCcw className="w-4 h-4" />
            </button>
            <button
              onClick={() => setPlaying((p) => !p)}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-sm font-medium"
            >
              {playing ? <Square className="w-4 h-4" /> : <Play className="w-4 h-4" />}
              {playing ? 'Stop' : 'Play'}
            </button>
          </div>
        </div>

        <div className="space-y-2.5 overflow-x-auto">
          {TRACKS.map((track, rIdx) => (
            <div key={track.name} className="flex items-center gap-3">
              <span className="w-16 text-xs font-medium text-slate-300 shrink-0">{track.name}</span>
              <div className="grid grid-cols-16 gap-1.5 flex-1 min-w-[480px]">
                {grid[rIdx].map((active, cIdx) => {
                  const isCurrent = playing && step === cIdx;
                  return (
                    <button
                      key={cIdx}
                      onClick={() => toggleCell(rIdx, cIdx)}
                      aria-label={\`\${track.name} step \${cIdx + 1}\`}
                      className={\`h-9 rounded-md border transition-all \${
                        active
                          ? \`\${track.color} border-transparent\`
                          : cIdx % 4 === 0
                          ? 'bg-slate-800/80 border-slate-700'
                          : 'bg-slate-950 border-slate-800'
                      } \${isCurrent ? 'ring-2 ring-white/80 scale-105' : ''}\`}
                    />
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
</artifact>

<foundry_file path="src/audio/synthEngine.ts">
export function midiToFreq(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}
</foundry_file>`;
}

function buildFinanceOrGenericResponse(prompt: string, attachmentsSummary: string): string {
  const cleanTitle = prompt.length > 42 ? `${prompt.slice(0, 42).trim()}...` : prompt;
  return `<think>
Analyzing request: "${prompt}"
${attachmentsSummary ? `Incorporating uploaded context:\n${attachmentsSummary}` : 'Creating a clean interactive React workspace app + supporting TypeScript module.'}
</think>

Here is a complete implementation tailored to your prompt, rendered as a live interactive React artifact and synced to your workspace files.

<artifact id="vibe-app" type="react" title="${cleanTitle.replace(/"/g, '')}" language="tsx">
import React, { useState, useMemo } from 'react';
import { Plus, Trash2, ArrowUpRight, Layers } from 'lucide-react';

interface Entry {
  id: string;
  label: string;
  category: string;
  amount: number;
}

const SEED_ENTRIES: Entry[] = [
  { id: '1', label: 'Compute & GPU Cluster', category: 'Infrastructure', amount: 420 },
  { id: '2', label: 'Model Weights Storage', category: 'Storage', amount: 115 },
  { id: '3', label: 'API Gateway Bandwidth', category: 'Network', amount: 85 },
];

export default function App() {
  const [entries, setEntries] = useState<Entry[]>(SEED_ENTRIES);
  const [label, setLabel] = useState('');
  const [amount, setAmount] = useState('');
  const [category, setCategory] = useState('Infrastructure');

  const total = useMemo(() => entries.reduce((acc, item) => acc + item.amount, 0), [entries]);

  const handleAdd = (e: React.FormEvent) => {
    e.preventDefault();
    const numeric = Number(amount);
    if (!label.trim() || !Number.isFinite(numeric) || numeric <= 0) return;
    setEntries((prev) => [
      { id: String(Date.now()), label: label.trim(), category, amount: numeric },
      ...prev,
    ]);
    setLabel('');
    setAmount('');
  };

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 p-6 font-sans">
      <div className="max-w-3xl mx-auto space-y-6">
        <div className="flex items-center justify-between border-b border-slate-800 pb-4">
          <div className="flex items-center gap-2.5">
            <Layers className="w-5 h-5 text-blue-400" />
            <div>
              <h1 className="text-lg font-semibold text-white">Interactive Resource Ledger</h1>
              <p className="text-xs text-slate-400">Generated in Foundry Studio · Live React Artifact</p>
            </div>
          </div>
          <div className="text-right">
            <div className="text-xs text-slate-400">Monthly Total</div>
            <div className="text-xl font-semibold font-mono text-white">\${total.toLocaleString()}</div>
          </div>
        </div>

        <form onSubmit={handleAdd} className="grid grid-cols-1 sm:grid-cols-4 gap-2.5">
          <input
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            placeholder="Line item name..."
            className="sm:col-span-2 px-3 py-2 text-sm bg-slate-900 border border-slate-800 rounded-lg text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-blue-500"
          />
          <input
            type="number"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            placeholder="Amount ($)"
            className="px-3 py-2 text-sm bg-slate-900 border border-slate-800 rounded-lg text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-blue-500 font-mono"
          />
          <button
            type="submit"
            className="inline-flex items-center justify-center gap-1.5 px-4 py-2 text-sm font-medium bg-blue-600 hover:bg-blue-500 text-white rounded-lg"
          >
            <Plus className="w-4 h-4" />
            Add Item
          </button>
        </form>

        <div className="border border-slate-800 rounded-xl overflow-hidden divide-y divide-slate-800 bg-slate-900/60">
          {entries.map((item) => (
            <div key={item.id} className="flex items-center justify-between px-4 py-3 hover:bg-slate-900">
              <div>
                <div className="text-sm font-medium text-slate-100">{item.label}</div>
                <div className="text-xs text-slate-400">{item.category}</div>
              </div>
              <div className="flex items-center gap-4">
                <span className="text-sm font-mono text-slate-200">\${item.amount.toLocaleString()}</span>
                <button
                  onClick={() => setEntries((prev) => prev.filter((x) => x.id !== item.id))}
                  aria-label={\`Delete \${item.label}\`}
                  className="p-1.5 text-slate-500 hover:text-red-400 rounded hover:bg-slate-800"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
</artifact>

<foundry_file path="src/utils/ledgerSummary.ts">
export interface LedgerItem {
  id: string;
  label: string;
  amount: number;
}

export function sumLedger(items: LedgerItem[]): number {
  return items.reduce((sum, item) => sum + item.amount, 0);
}
</foundry_file>`;
}

export async function streamDemoResponse(params: {
  messages: ChatMessage[];
  workspaceFiles: Record<string, WorkspaceFile>;
  signal: AbortSignal;
  onChunk: (accumulatedText: string, stats?: GenerationStats) => void;
}): Promise<{ text: string; stats: GenerationStats }> {
  const { messages, signal, onChunk } = params;
  const lastUserMsg = [...messages].reverse().find((m) => m.role === 'user');
  const prompt = (lastUserMsg?.content || '').trim();
  const lower = prompt.toLowerCase();

  const attachmentsSummary = (lastUserMsg?.attachments || [])
    .map((a) => `- ${a.name} (${a.kind})`)
    .join('\n');

  let fullResponse: string;

  const hasKanbanContext = messages.some((m) => m.content.includes('sprint-kanban'));
  const hasSynthContext = messages.some((m) => m.content.includes('step-sequencer'));
  const isBuildOrRefineIntent =
    /\b(build|create|make|generate|design|app|component|ui|page|dashboard|kanban|sprint|board|synth|sequencer|audio|ledger|cost|chart|table|refine|spacing|filter|shortcut|mobile|fix|review|refactor)\b/i.test(
      lower
    );

  if (lower.includes('kanban') || lower.includes('sprint') || lower.includes('board')) {
    fullResponse = buildKanbanArtifact(
      lower.includes('priority') || lower.includes('filter') || lower.includes('spacing') || lower.includes('theme')
    );
  } else if (lower.includes('synth') || lower.includes('sequencer') || lower.includes('audio')) {
    fullResponse = buildSynthArtifact();
  } else if (lastUserMsg?.attachments && lastUserMsg.attachments.length > 0 && lower.includes('review')) {
    const firstFile = lastUserMsg.attachments[0];
    fullResponse = `<think>
Inspecting uploaded file ${firstFile.name} for structure, types, and potential edge cases.
</think>

I've reviewed **${firstFile.name}** and created a clean summary report artifact plus a refactored helper in your workspace.

<artifact id="code-review-report" type="markdown" title="Review: ${firstFile.name}" language="markdown">
# Code Review Summary — ${firstFile.name}

## Observations
- File parsed cleanly (${firstFile.lineCount || 1} lines).
- Recommended extracting pure calculations into a testable module and adding explicit input guards.

## Next Steps
1. Use the generated \`src/utils/validatedHelper.ts\` file in your project.
2. Ask me to convert this logic into an interactive React preview anytime.
</artifact>

<foundry_file path="src/utils/validatedHelper.ts">
export function sanitizeInput(value: string): string {
  return value.trim().replace(/[<>]/g, '');
}
</foundry_file>`;
  } else if (hasKanbanContext && isBuildOrRefineIntent) {
    fullResponse = buildKanbanArtifact(true);
  } else if (hasSynthContext && isBuildOrRefineIntent) {
    fullResponse = buildSynthArtifact();
  } else if (isBuildOrRefineIntent || (lastUserMsg?.attachments && lastUserMsg.attachments.length > 0)) {
    fullResponse = buildFinanceOrGenericResponse(prompt || 'Interactive Workspace App', attachmentsSummary);
  } else {
    fullResponse = `**Demo Mode is currently active** because no local Ollama server was detected from this browser session.

I'm running deterministic offline demo responses right now rather than a live model. To run your actual local Ollama models:
1. Download the app and launch \`start.bat\` (or \`python backend.py\`) locally while \`ollama serve\` is running.
2. Or open **Engine Settings** and switch **Runtime Backend** to **Local Ollama**.

To test the artifact preview and file creation UI right here in Demo Mode, click a starter prompt or ask me to build a **Kanban board**, **16-step audio sequencer**, or **compute cost ledger**.`;
  }

  const startedAt = performance.now();
  const chunkSize = 68;
  let cursor = 0;

  while (cursor < fullResponse.length) {
    if (signal.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }
    cursor = Math.min(fullResponse.length, cursor + chunkSize);
    onChunk(fullResponse.slice(0, cursor));
    await new Promise((r) => setTimeout(r, 12));
  }

  const durationMs = Math.max(120, Math.round(performance.now() - startedAt));
  const evalCount = estimateTokens(fullResponse);
  const stats: GenerationStats = {
    evalCount,
    durationMs,
  };
  onChunk(fullResponse, stats);
  return { text: fullResponse, stats };
}
