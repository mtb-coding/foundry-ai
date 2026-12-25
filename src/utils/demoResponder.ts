import type {
  AgentRound,
  AgentToolStep,
  ArtifactVersion,
  AskUserAnswerMap,
  AskUserQuestionItem,
  AskUserRequest,
  ChatMessage,
  GenerationStats,
  OllamaModelInfo,
  RagChunkHit,
  Routine,
  SkillEntry,
  UploadedAttachment,
  WorkspaceFile,
} from '../types/harness';
import {
  createModelBinaryAttachment,
  createModelTextAttachment,
  mergeMessageAttachments,
} from './chatAttachments';
import { estimateTokens, isPythonLanguage, parseAssistantResponse, inferLanguageFromPath } from './harnessParser';
import { extractInvokedSkills, findSkillByTarget } from './skillStore';
import {
  clipStreamingCodePreview,
  executeWorkspaceTool,
  formatAskUserAnswersForModel,
  resolveArtifactVersionEntry,
  type ToolExecutionContext,
} from './agentRunner';
import { applySurgicalPatch } from './surgicalPatch';
import { parseDayOfWeek } from './routineStore';
import { formatAutoVerifyStepOutput, verifyWorkspaceStatic } from './autoVerify';
import { normalizeFilePath } from './workspaceTree';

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
    supportsThinking: true,
    thinkingCapability: {
      mode: 'toggle',
      levels: [],
      defaultLevel: 'medium',
      canDisable: true,
    },
    contextLength: 65536,
  },
  {
    name: 'gpt-oss:20b',
    sizeBytes: 13780173824,
    parameterSize: '20.9B',
    quantization: 'MXFP4',
    family: 'gptoss',
    isVision: false,
    isReasoning: true,
    supportsThinking: true,
    thinkingCapability: {
      mode: 'levels',
      levels: ['low', 'medium', 'high'],
      defaultLevel: 'medium',
      canDisable: false,
    },
    contextLength: 131072,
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
  {
    name: 'nomic-embed-text:latest',
    sizeBytes: 274302450,
    parameterSize: '137M',
    quantization: 'F16',
    family: 'nomic-bert',
    isEmbedding: true,
    contextLength: 8192,
  },
  {
    name: 'mxbai-embed-large:latest',
    sizeBytes: 669615493,
    parameterSize: '335M',
    quantization: 'F16',
    family: 'bert',
    isEmbedding: true,
    contextLength: 512,
  },
  {
    name: 'bge-m3:latest',
    sizeBytes: 1157627904,
    parameterSize: '567M',
    quantization: 'F16',
    family: 'bert',
    isEmbedding: true,
    contextLength: 8192,
  },
];

function buildKanbanArtifact(refined: boolean): string {
  return `<think>
Designing a modular multi-file Sprint Kanban Board using a workspace utility module imported cleanly inside the React artifact.
</think>

I've created a modular **Sprint Kanban Board** artifact that imports \`src/types/kanban.ts\` directly from your workspace files.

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

export const SEED_KANBAN_TASKS: KanbanTask[] = [
  { id: '1', title: 'Implement streaming NDJSON chunk parser', tag: 'Core', priority: 'High', status: 'done' },
  { id: '2', title: 'Add multi-file React artifact live preview', tag: 'Studio', priority: 'High', status: 'progress' },
  { id: '3', title: 'Support @file context autocomplete in composer', tag: 'UX', priority: 'Medium', status: 'progress' },
  { id: '4', title: 'Add surgical search-and-replace patching', tag: 'Agent', priority: 'High', status: 'backlog' },
  { id: '5', title: 'Keyboard command palette (Ctrl+K)', tag: 'UX', priority: 'Medium', status: 'backlog' },
];
</foundry_file>

<artifact id="sprint-kanban" type="react" title="Sprint Kanban Board" language="tsx">
import React, { useState } from 'react';
import { Plus, ArrowRight, ArrowLeft, Trash2, Search, CheckCircle2 } from 'lucide-react';
import { SEED_KANBAN_TASKS, type KanbanTask, type TaskPriority, type TaskStatus } from './types/kanban';

const COLUMNS: Array<{ id: TaskStatus; label: string }> = [
  { id: 'backlog', label: 'Backlog' },
  { id: 'progress', label: 'In Progress' },
  { id: 'done', label: 'Ready' },
];

export default function App() {
  const [tasks, setTasks] = useState<KanbanTask[]>(SEED_KANBAN_TASKS);
  const [draft, setDraft] = useState('');
  const [priority, setPriority] = useState<TaskPriority>('Medium');
  const [priorityFilter, setPriorityFilter] = useState<'All' | TaskPriority>('All');
  const [query, setQuery] = useState('');

  const addTask = (e: React.FormEvent) => {
    e.preventDefault();
    if (!draft.trim()) return;
    setTasks((prev) => [
      { id: String(Date.now()), title: draft.trim(), tag: 'Sprint', priority, status: 'backlog' },
      ...prev,
    ]);
    setDraft('');
  };

  const moveTask = (id: string, dir: -1 | 1) => {
    const order: TaskStatus[] = ['backlog', 'progress', 'done'];
    setTasks((prev) =>
      prev.map((t) => {
        if (t.id !== id) return t;
        const next = order[order.indexOf(t.status) + dir];
        return next ? { ...t, status: next } : t;
      })
    );
  };

  const filtered = tasks.filter(
    (t) =>
      (priorityFilter === 'All' || t.priority === priorityFilter) &&
      (t.title.toLowerCase().includes(query.toLowerCase()) ||
        t.tag.toLowerCase().includes(query.toLowerCase()))
  );

  return (
    <div className="min-h-screen bg-zinc-950 text-zinc-100 p-6 font-sans">
      <div className="max-w-5xl mx-auto space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-zinc-800/80 pb-4">
          <div>
            <h1 className="text-xl font-semibold tracking-tight text-white">Sprint Board</h1>
            <p className="text-sm text-zinc-400">{tasks.length} tasks tracked · Multi-file import active</p>
          </div>
          <div className="flex items-center gap-2">
            ${
              refined
                ? `<select
              value={priorityFilter}
              onChange={(e) => setPriorityFilter(e.target.value as 'All' | TaskPriority)}
              className="px-2.5 py-1.5 text-xs bg-zinc-900 border border-zinc-800 rounded-lg text-zinc-200"
            >
              <option value="All">All priorities</option>
              <option value="High">High</option>
              <option value="Medium">Medium</option>
              <option value="Low">Low</option>
            </select>`
                : ''
            }
            <div className="relative">
              <Search className="w-4 h-4 text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Filter tasks..."
                className="pl-9 pr-3 py-1.5 text-sm bg-zinc-900 border border-zinc-800 rounded-lg text-zinc-200 placeholder:text-zinc-500 focus:outline-none focus:border-zinc-500"
              />
            </div>
          </div>
        </div>

        <form onSubmit={addTask} className="flex flex-wrap gap-2">
          <input
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder="Add a new engineering task..."
            className="flex-1 min-w-[220px] px-3.5 py-2 text-sm bg-zinc-900 border border-zinc-800 rounded-lg text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-zinc-500"
          />
          <select
            value={priority}
            onChange={(e) => setPriority(e.target.value as TaskPriority)}
            className="px-3 py-2 text-sm bg-zinc-900 border border-zinc-800 rounded-lg text-zinc-200"
          >
            <option value="High">High priority</option>
            <option value="Medium">Medium priority</option>
            <option value="Low">Low priority</option>
          </select>
          <button
            type="submit"
            className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium bg-zinc-100 hover:bg-white text-zinc-950 rounded-lg"
          >
            <Plus className="w-4 h-4" />
            Add Task
          </button>
        </form>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {COLUMNS.map((col) => {
            const colTasks = filtered.filter((t) => t.status === col.id);
            return (
              <div key={col.id} className="bg-zinc-900/70 border border-zinc-800/80 rounded-xl p-3.5 flex flex-col gap-3">
                <div className="flex items-center justify-between px-1">
                  <span className="text-sm font-medium text-zinc-200">{col.label}</span>
                  <span className="text-xs font-mono text-zinc-400">{colTasks.length}</span>
                </div>
                <div className="space-y-2.5">
                  {colTasks.map((task) => (
                    <div key={task.id} className="bg-zinc-950/90 border border-zinc-800/80 rounded-lg p-3 space-y-2.5">
                      <div className="flex items-start justify-between gap-2">
                        <p className="text-sm text-zinc-100 leading-snug">{task.title}</p>
                        {task.status === 'done' && <CheckCircle2 className="w-4 h-4 text-emerald-500 shrink-0 mt-0.5" />}
                      </div>
                      <div className="flex items-center justify-between pt-1 border-t border-zinc-800/70">
                        <span className="text-xs text-zinc-400">
                          {task.tag} · <span className={task.priority === 'High' ? 'text-amber-400' : 'text-zinc-400'}>{task.priority}</span>
                        </span>
                        <div className="flex items-center gap-1">
                          {col.id !== 'backlog' && (
                            <button onClick={() => moveTask(task.id, -1)} aria-label="Move left" className="p-1 text-zinc-400 hover:text-white rounded hover:bg-zinc-800">
                              <ArrowLeft className="w-3.5 h-3.5" />
                            </button>
                          )}
                          {col.id !== 'done' && (
                            <button onClick={() => moveTask(task.id, 1)} aria-label="Move right" className="p-1 text-zinc-400 hover:text-white rounded hover:bg-zinc-800">
                              <ArrowRight className="w-3.5 h-3.5" />
                            </button>
                          )}
                          <button onClick={() => setTasks((p) => p.filter((x) => x.id !== task.id))} aria-label="Delete task" className="p-1 text-zinc-500 hover:text-red-400 rounded hover:bg-zinc-800">
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
</artifact>`;
}

function buildMermaidArchitectureDemo(): string {
  return `<think>
Generating a live Mermaid architecture diagram showing the local Ollama harness data flow.
</think>

Here is a live **Mermaid Architecture Diagram** rendered to SVG in the Studio pane.

<artifact id="ollama-architecture" type="mermaid" title="Foundry Architecture Diagram" language="mermaid">
flowchart LR
  User["Developer (Browser UI)"] -->|Prompt + @Files| Harness["Agent Loop & Parser"]
  Harness -->|NDJSON /api/chat| Proxy["backend.py / server.ts"]
  Proxy -->|localhost:11434| Ollama["Local Ollama Model"]
  Ollama -->|tool_calls + patches| Harness
  Harness -->|Surgical Patch| Disk["Workspace / Local Disk"]
  Harness -->|TSX + Imports| Sandbox["Live Multi-File Preview"]
</artifact>`;
}

function buildSvgLogoDemo(): string {
  return `<think>
Designing a crisp vector SVG brand mark and saving it both as a workspace file and a live SVG artifact.
</think>

I've created a geometric **Foundry Vector Mark** SVG rendered directly below and saved to \`assets/foundry-mark.svg\`.

<foundry_file path="assets/foundry-mark.svg">
<svg viewBox="0 0 320 140" width="320" height="140" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <linearGradient id="fg" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#3B82F6" />
      <stop offset="100%" stop-color="#10B981" />
    </linearGradient>
  </defs>
  <rect x="8" y="8" width="304" height="124" rx="18" fill="#141418" stroke="#27272A" stroke-width="2" />
  <polygon points="44,98 72,38 100,98 84,98 72,70 60,98" fill="url(#fg)" />
  <circle cx="72" cy="84" r="6" fill="#F4F4F5" />
  <text x="122" y="68" fill="#F4F4F5" font-family="ui-sans-serif, system-ui, sans-serif" font-size="24" font-weight="700">FOUNDRY</text>
  <text x="122" y="92" fill="#A1A1AA" font-family="ui-monospace, monospace" font-size="12">LOCAL VECTOR STUDIO</text>
</svg>
</foundry_file>

<artifact id="foundry-vector-mark" type="svg" title="Foundry Vector Mark" language="svg">
<svg viewBox="0 0 320 140" width="320" height="140" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <linearGradient id="fg" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#3B82F6" />
      <stop offset="100%" stop-color="#10B981" />
    </linearGradient>
  </defs>
  <rect x="8" y="8" width="304" height="124" rx="18" fill="#141418" stroke="#27272A" stroke-width="2" />
  <polygon points="44,98 72,38 100,98 84,98 72,70 60,98" fill="url(#fg)" />
  <circle cx="72" cy="84" r="6" fill="#F4F4F5" />
  <text x="122" y="68" fill="#F4F4F5" font-family="ui-sans-serif, system-ui, sans-serif" font-size="24" font-weight="700">FOUNDRY</text>
  <text x="122" y="92" fill="#A1A1AA" font-family="ui-monospace, monospace" font-size="12">LOCAL VECTOR STUDIO</text>
</svg>
</artifact>`;
}

function buildSynthArtifact(): string {
  return `<think>
Building a Web Audio API 16-step synthesizer artifact.
</think>

I've generated an interactive **16-Step Web Audio Synthesizer** artifact.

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
      if (!audioCtxRef.current) audioCtxRef.current = new AudioContext();
      const ctx = audioCtxRef.current;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = trackIdx === 2 ? 'triangle' : trackIdx === 3 ? 'sawtooth' : 'sine';
      osc.frequency.setValueAtTime(TRACKS[trackIdx].freq, ctx.currentTime);
      gain.gain.setValueAtTime(0.18, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.14);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.15);
    } catch {}
  };

  useEffect(() => {
    if (!playing) return;
    const id = setInterval(() => {
      setStep((prev) => {
        const next = (prev + 1) % 16;
        grid.forEach((row, idx) => {
          if (row[next]) playNote(idx);
        });
        return next;
      });
    }, (60 / bpm / 4) * 1000);
    return () => clearInterval(id);
  }, [playing, bpm, grid]);

  return (
    <div className="min-h-screen bg-zinc-950 text-zinc-100 p-6 flex items-center justify-center">
      <div className="w-full max-w-4xl bg-zinc-900 border border-zinc-800 rounded-xl p-6 space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="text-lg font-semibold text-white">Pulse 16-Step Sequencer</h1>
            <p className="text-xs text-zinc-400 font-mono">{bpm} BPM · Step {step + 1}/16</p>
          </div>
          <div className="flex items-center gap-3">
            <label className="flex items-center gap-2 text-xs text-zinc-300">
              <Volume2 className="w-4 h-4 text-zinc-400" />
              <span>{bpm} BPM</span>
              <input type="range" min={70} max={160} value={bpm} onChange={(e) => setBpm(Number(e.target.value))} className="w-24 accent-zinc-200" />
            </label>
            <button onClick={() => setGrid(DEFAULT_GRID)} className="p-2 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-300" aria-label="Reset pattern">
              <RotateCcw className="w-4 h-4" />
            </button>
            <button onClick={() => setPlaying((p) => !p)} className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-zinc-100 hover:bg-white text-zinc-950 text-sm font-medium">
              {playing ? <Square className="w-4 h-4" /> : <Play className="w-4 h-4" />}
              {playing ? 'Stop' : 'Play'}
            </button>
          </div>
        </div>
        <div className="space-y-2.5 overflow-x-auto">
          {TRACKS.map((track, rIdx) => (
            <div key={track.name} className="flex items-center gap-3">
              <span className="w-16 text-xs font-medium text-zinc-300 shrink-0">{track.name}</span>
              <div className="grid grid-cols-16 gap-1.5 flex-1 min-w-[480px]">
                {grid[rIdx].map((active, cIdx) => (
                  <button
                    key={cIdx}
                    onClick={() => setGrid((p) => p.map((r, ri) => (ri === rIdx ? r.map((v, ci) => (ci === cIdx ? !v : v)) : r)))}
                    aria-label={\`\${track.name} step \${cIdx + 1}\`}
                    className={\`h-9 rounded-md border \${active ? \`\${track.color} border-transparent\` : 'bg-zinc-950 border-zinc-800'} \${playing && step === cIdx ? 'ring-2 ring-white' : ''}\`}
                  />
                ))}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
</artifact>`;
}

function parseDemoRoutineTime(text: string): { hour?: number; minute?: number } {
  const hmMatch = text.match(/\b(\d{1,2}):(\d{2})\s*(am|pm)?\b/i);
  if (hmMatch) {
    let h = Number(hmMatch[1]);
    const m = Number(hmMatch[2]);
    const ampm = hmMatch[3]?.toLowerCase();
    if (ampm === 'pm' && h < 12) h += 12;
    if (ampm === 'am' && h === 12) h = 0;
    return { hour: Math.min(23, Math.max(0, h)), minute: Math.min(59, Math.max(0, m)) };
  }
  const apMatch = text.match(/\b(\d{1,2})\s*(am|pm)\b/i);
  if (apMatch) {
    let h = Number(apMatch[1]);
    const ampm = apMatch[2].toLowerCase();
    if (ampm === 'pm' && h < 12) h += 12;
    if (ampm === 'am' && h === 12) h = 0;
    return { hour: Math.min(23, Math.max(0, h)), minute: 0 };
  }
  const minOnly = text.match(/:(\d{2})\b/);
  if (minOnly) {
    return { minute: Math.min(59, Math.max(0, Number(minOnly[1]))) };
  }
  return {};
}

function extractRoutineNameFromPrompt(prompt: string, fallback = 'Scheduled Routine'): string {
  const quoted = prompt.match(/(?:called|named)\s+["']([^"']+)["']/i);
  if (quoted?.[1]?.trim()) return quoted[1].trim();
  const called = prompt.match(
    /(?:called|named)\s+([A-Za-z0-9][A-Za-z0-9 _-]{1,40}?)(?=\s+(?:to|that|for|at|every|hourly|daily|weekly|with)\b|[.,!?]|$)/i
  );
  if (called?.[1]?.trim()) return called[1].trim();
  return fallback;
}

export function buildDemoRoutineOutput(
  routine: Pick<Routine, 'name' | 'prompt'>,
  model: string,
  workspaceInfo?: {
    scopeLabel: string;
    filePaths: string[];
    readOnly: boolean;
    accessDisabled: boolean;
  }
): string {
  const timestamp = new Date().toLocaleString();
  const wsSection = workspaceInfo
    ? workspaceInfo.accessDisabled
      ? `- **Workspace Access:** Isolated (no session workspace files exposed).`
      : `- **Workspace Access:** ${workspaceInfo.scopeLabel} (${workspaceInfo.filePaths.length} accessible ${
          workspaceInfo.filePaths.length === 1 ? 'file' : 'files'
        }${workspaceInfo.readOnly ? ', read-only' : ''}).${
          workspaceInfo.filePaths.length > 0
            ? `\n- **Sample Files Visible to Workspace Search:** ${workspaceInfo.filePaths
                .slice(0, 6)
                .map((p) => `\`${p}\``)
                .join(', ')}${workspaceInfo.filePaths.length > 6 ? ` (+${workspaceInfo.filePaths.length - 6} more)` : ''}`
            : ''
        }`
    : '';
  return `### ${routine.name}

*Simulated Demo Mode run · ${model} · ${timestamp}*

**Routine Prompt:** ${routine.prompt}

- **Status:** Executed successfully in Demo Mode.${wsSection ? `\n${wsSection}` : ''}
- **Summary:** When connected to a live local Ollama server, Foundry sends this prompt directly to \`${model}\` on schedule and saves the full model response right here in your Routine Run History.
- **Next Steps:** Review or tweak the schedule anytime from the **Routines** panel, or click **Continue in Chat** to continue interactively.`;
}

export async function streamDemoResponse(params: {
  messages: ChatMessage[];
  workspaceFiles: Record<string, WorkspaceFile>;
  artifactVersions?: Record<string, ArtifactVersion[]>;
  agentMode?: boolean;
  ragHits?: RagChunkHit[];
  ragModel?: string;
  routineActions?: ToolExecutionContext['routineActions'];
  skills?: SkillEntry[];
  skillActions?: ToolExecutionContext['skillActions'];
  autoVerifyEnabled?: boolean;
  autoVerifyCommand?: string;
  deepResearchMode?: boolean;
  shouldSynthesizeNow?: () => boolean;
  signal: AbortSignal;
  requestUserClarification?: (req: AskUserRequest) => Promise<AskUserAnswerMap | null>;
  onAttachFile?: (attachment: UploadedAttachment) => void;
  onChunk: (
    accumulatedText: string,
    stats?: GenerationStats,
    steps?: AgentToolStep[],
    rounds?: AgentRound[],
    thinkingMeta?: { thinking?: string; isThinking?: boolean }
  ) => void;
}): Promise<{
  text: string;
  stats: GenerationStats;
  steps: AgentToolStep[];
  rounds?: AgentRound[];
  attachments?: UploadedAttachment[];
}> {
  const {
    messages,
    workspaceFiles,
    artifactVersions = {},
    agentMode = false,
    ragHits = [],
    ragModel,
    routineActions,
    skills = [],
    skillActions,
    autoVerifyEnabled = false,
    autoVerifyCommand = 'npm test',
    deepResearchMode = false,
    shouldSynthesizeNow,
    signal,
    requestUserClarification,
    onAttachFile,
    onChunk,
  } = params;
  const lastUserMsg = [...messages].reverse().find((m) => m.role === 'user');
  const prompt = (lastUserMsg?.content || '').trim();
  const lower = prompt.toLowerCase();

  const steps: AgentToolStep[] = [];
  const rounds: AgentRound[] = [];
  let attachedFiles: UploadedAttachment[] = [];
  let fullResponse = '';

  const invokedSkills = extractInvokedSkills(prompt, skills);
  if (agentMode && invokedSkills.length > 0) {
    for (const sk of invokedSkills) {
      steps.push({
        id: `demo-skill-${sk.slug}`,
        name: 'read_skill',
        arguments: { name: sk.slug },
        status: 'completed',
        durationMs: 4,
        output: `Loaded skill "${sk.name}" (/${sk.slug}) — ${sk.description}`,
      });
    }
    onChunk('', undefined, [...steps]);
  }

function buildLatexDocumentDemo(): string {
  return `I've typeset a **LaTeX Proposal Document** in Artifact Studio with live KaTeX math preview. Use the toolbar to switch **Letter / A4**, **Print**, download a **PDF** (compiled via your local TeX engine when installed, or Foundry's built-in serif PDF engine otherwise), export **DOCX**, or grab the raw \`.tex\` source.

<artifact id="local-ai-proposal" type="latex" title="Local AI Rollout Proposal" language="latex">
\\documentclass[11pt,letterpaper]{article}
\\usepackage[margin=1in]{geometry}
\\usepackage{amsmath,amssymb,amsthm}
\\usepackage{booktabs}
\\usepackage{hyperref}

\\title{Local AI Engineering Rollout Proposal}
\\author{Platform Engineering Group \\and Foundry Infrastructure Team}
\\date{\\today}

\\begin{document}
\\maketitle

\\begin{abstract}
Deploying local Ollama inference across engineering workstations eliminates recurring per-token cloud API spend, keeps proprietary source code strictly on-device, and provides predictable interactive latency. This proposal defines a 6-week phased rollout for a 25-engineer organization.
\\end{abstract}

\\section{Objectives \\& Cost Model}
Let $N = 25$ denote active engineering seats and $T_i$ represent monthly token volume per workstation. Under a cloud API rate $c_{\\text{api}}$ versus amortized local hardware cost $C_{\\text{hw}}$ over $M = 36$ months, the monthly savings $\\Delta C$ satisfy:
\\begin{equation}
\\Delta C = \\sum_{i=1}^{N} c_{\\text{api}} T_i - \\frac{C_{\\text{hw}}}{M}
\\end{equation}

\\begin{theorem}[Zero-Egress Latency Bound]
For quantized 14B--32B weights resident in unified memory with bandwidth $B$ (GB/s) and model footprint $S$ (GB), steady-state decode throughput obeys $r_{\\text{tok}} \\approx \\eta \\cdot \\frac{B}{S}$ with memory efficiency $\\eta \\in [0.65, 0.85]$.
\\end{theorem}

\\section{Rollout Schedule \\& Budget}
\\begin{table}[htbp]
\\centering
\\caption{Six-week phased deployment milestones and one-time costs.}
\\begin{tabular}{lllr}
\\toprule
Phase & Timeline & Key Deliverables & Cost \\\\
\\midrule
Phase 1: Pilot & Weeks 1--2 & 5 seats, local benchmarks, security sign-off & \\$0 \\\\
Phase 2: Onboarding & Weeks 3--4 & Shared workspace templates, embedding index & \\$1,200 \\\\
Phase 3: Production & Weeks 5--6 & Full 25-seat rollout, offline CI hooks & \\$0 \\\\
\\bottomrule
\\end{tabular}
\\end{table}

\\section{Recommended Hardware Baseline}
\\begin{enumerate}
  \\item \\textbf{Standard Seat (14B Q4\\_K\\_M):} 16 GB unified memory or 12 GB discrete VRAM (45--65 tok/s).
  \\item \\textbf{Power Seat (32B Q4\\_K\\_M):} 32 GB unified memory or 24 GB VRAM (28--40 tok/s).
  \\item \\textbf{Embeddings:} \\texttt{nomic-embed-text} ($\\approx 275$ MB RAM, sub-20ms retrieval latency).
\\end{enumerate}

\\newpage
\\section{Security \\& Offline Verification}
All inference endpoints bind strictly to loopback (\\texttt{127.0.0.1}), ensuring zero outbound source-code transmission during coding or document generation.

\\subsection{Workstation Provisioning Checklist}
\\begin{itemize}
  \\item Verify local Ollama service health at \\texttt{http://127.0.0.1:11434/api/version}.
  \\item Pre-pull approved quantized models and lock SHA-256 manifests for reproducible builds.
  \\item Confirm optional local TeX engine availability (\\texttt{tectonic} or \\texttt{xelatex}) for native PDF builds.
\\end{itemize}

\\end{document}
</artifact>`;
}

function buildPrintableDocumentDemo(): string {
  return `I've created a print-ready **Project Proposal Document** in Artifact Studio. Use the toolbar buttons to switch between **Letter / A4**, **Print**, or download it directly as a **PDF** or **Word (.docx)** file.

<artifact id="local-ai-proposal" type="document" title="Local AI Rollout Proposal" language="markdown">
# Local AI Engineering Rollout Proposal

> **Executive Summary:** Deploying local Ollama inference across engineering workstations eliminates recurring per-token API spend, keeps proprietary source code on-device, and enables offline coding workflows with predictable latency.

## 1. Objectives & Scope

This proposal outlines a 6-week phased rollout of **Foundry** paired with local Ollama models for a 25-engineer software team.

- **Zero External Code Egress:** All code indexing, embeddings, and completions execute strictly on local hardware.
- **Standardized Model Tiering:** Fast 7B–14B models for autocomplete and quick edits; 32B+ models for architectural refactoring.
- **Reproducible Tooling:** Single-script workspace setup with shared prompt conventions and persistent project memory.

## 2. Rollout Schedule & Budget

| Phase | Timeline | Key Deliverables | Estimated Cost |
| --- | --- | --- | --- |
| Phase 1: Pilot | Weeks 1–2 | 5 workstations, local model benchmarks, security sign-off | $0 (existing hardware) |
| Phase 2: Team Onboarding | Weeks 3–4 | Workspace templates, embedding index setup, team training | $1,200 (internal workshops) |
| Phase 3: Production | Weeks 5–6 | Full 25-seat rollout, telemetry-free local CI hooks | $0 recurring |

## 3. Recommended Hardware Baseline

1. **Standard Seat (14B Q4_K_M):** 16 GB unified memory or 12 GB discrete VRAM (~45–65 tok/s).
2. **Power Seat (32B Q4_K_M):** 32 GB unified memory or 24 GB VRAM (~28–40 tok/s).
3. **Embeddings:** \`nomic-embed-text\` (~275 MB RAM, sub-20ms query latency).

---

*Prepared for Engineering Leadership · Ready for Print, PDF, and DOCX export.*
</artifact>`;
}

  const hasKanban = Boolean(workspaceFiles['src/types/kanban.ts']) || messages.some((m) => m.content.includes('sprint-kanban'));
  const isBuildOrRefineIntent =
    /\b(build|create|make|generate|design|app|component|ui|page|dashboard|kanban|sprint|board|synth|sequencer|audio|mermaid|diagram|architecture|svg|logo|icon|vector|patch|edit|refine|spacing|filter|shortcut|mobile|fix|review|refactor|pdf|latex|tex|document|report|proposal|paper|resume|invoice|memo|docx|printable)\b/i.test(
      lower
    );

  const isExplanatoryQuestion =
    /^(explain|where|how|find|what|which)\b/i.test(lower) &&
    !/\b(build|create|make|generate|patch|edit|add|fix|refine)\b/i.test(lower);

  const rememberMatch = prompt.match(
    /^(?:please\s+)?(?:remember(?:\s+that|\s+to)?|save(?:\s+this)?\s+to\s+memory(?:\s*:|\s+that)?)\s+(.+)/i
  );
  const mentionsRoutine = /\broutines?\b/i.test(lower);

  if (deepResearchMode) {
    const topic = prompt || 'Local LLM Architecture & Benchmarks';
    const shortTopic = topic.length > 52 ? `${topic.slice(0, 49).trimEnd()}…` : topic;
    const cleanSubject = topic
      .replace(/^(?:please\s+)?(?:compare|research|analyze|investigate|explain|evaluate|review|what\s+is|how\s+does|how\s+do)\s+/i, '')
      .replace(/[?!.]+$/, '')
      .trim();
    const compactSubject =
      cleanSubject.length > 34 ? `${cleanSubject.slice(0, 31).trimEnd()}…` : cleanSubject || 'target architecture';

    const plannedRounds: Array<{
      text: string;
      thinking: string;
      steps: Array<{ name: string; args: Record<string, unknown>; output: string; durationMs: number }>;
    }> = [
      {
        text: `<step>Scoping ${compactSubject}</step>`,
        thinking: `- Breaking down "${shortTopic}" into core architecture, independent benchmarks, and practical trade-offs.\n- Starting with broad authoritative documentation and primary specifications.`,
        steps: [
          {
            name: 'web_search',
            args: { query: `${topic} architecture benchmarks`, max_results: 7 },
            durationMs: 240,
            output: `Web search results for "${topic} architecture benchmarks" (demo):

1. **Architecture & Core Design Specification**
   URL: https://docs.foundation-db.org/architecture/overview
   Primary technical documentation covering execution model, memory layout, and concurrency semantics.

2. **2026 Independent Local Engine Benchmarks**
   URL: https://benchmarks.systems-lab.org/reports/2026-local-engines
   Reproducible latency, throughput, and memory-footprint comparisons across real hardware tiers.

3. **Storage Engines Compared: Row vs Columnar Execution**
   URL: https://db-internals.dev/guides/row-vs-columnar
   Deep dive into vectorization, SIMD scans, point-lookup overhead, and write amplification.

4. **Production Deployment Trade-offs & Limits**
   URL: https://engineering.scale-notes.io/local-analytics-tradeoffs
   Lessons learned running embedded engines in production desktop and server workloads.

5. **Embedded Engines Community Discussion**
   URL: https://news.ycombinator.com/item?id=42981044
   Practitioner benchmarks and edge-case reports from real engineering teams.

6. **Query Planner & Vectorized Execution Paper (VLDB)**
   URL: https://vldb.org/pvldb/vol18/p1420-vectorized-local.pdf
   Peer-reviewed analysis of vectorized batch execution and late materialization.

7. **Migration Checklist & Interoperability Guide**
   URL: https://handbook.open-data.org/migration/embedded-sql
   Practical guidance on Parquet/Arrow exchange, file locking, and backup safety.

Use fetch_url(url) to read a full page.`,
          },
        ],
      },
      {
        text: `<step>Verifying primary docs & benchmarks</step>`,
        thinking: `- Found strong authoritative docs and a 2026 benchmark suite.\n- Fetching the core architecture overview and benchmark methodology directly to verify exact claims rather than relying on snippets.`,
        steps: [
          {
            name: 'fetch_url',
            args: { url: 'https://docs.foundation-db.org/architecture/overview', max_chars: 12000 },
            durationMs: 280,
            output: `Fetched: https://docs.foundation-db.org/architecture/overview (Architecture & Core Design Specification)

In-process execution removes client-server serialization overhead, cutting cold-start and local query round-trip latency dramatically. Row-oriented B-trees excel at high-frequency single-row transactions, whereas vectorized columnar engines deliver 10x–40x faster analytical aggregations over large scans and Parquet files.`,
          },
          {
            name: 'fetch_url',
            args: { url: 'https://benchmarks.systems-lab.org/reports/2026-local-engines', max_chars: 12000 },
            durationMs: 310,
            output: `Fetched: https://benchmarks.systems-lab.org/reports/2026-local-engines (2026 Independent Local Engine Benchmarks)

On 10M-row analytical aggregations over NVMe, vectorized columnar scans completed in 0.42s versus 14.8s for row-store full scans, while single-key transactional lookups remained ~3x faster on row-oriented B-tree indexes.`,
          },
        ],
      },
      {
        text: `<step>Cross-checking concurrency & limits</step>`,
        thinking: `- Architecture specs and synthetic benchmarks align cleanly.\n- Running a recency-filtered search to verify current operational caveats, concurrency limits, and recent release updates.`,
        steps: [
          {
            name: 'web_search',
            args: { query: `${topic} tradeoffs limitations recent updates`, max_results: 6, topic: 'news', recency: 'month' },
            durationMs: 220,
            output: `Web search results for "${topic} tradeoffs limitations recent updates" (demo):

1. **Production Engineering Notes: Concurrency & Locking**
   URL: https://engineering.scale-notes.io/concurrency-locking-2026
   Detailed breakdown of WAL concurrency, multi-process writer limits, and hybrid patterns.

2. **Field Study: Hybrid OLTP + OLAP Local Architectures**
   URL: https://research.cloud-edge.org/hybrid-local-analytics
   How desktop and local-first apps combine transactional storage with zero-copy analytical querying.

3. **Memory Management Under Tight RAM Budgets**
   URL: https://systems.perf-journal.org/memory-caps-embedded
   Configuring memory limits, spill-to-disk thresholds, and thread counts safely.

4. **File Format Stability & Long-Term Storage Guarantees**
   URL: https://archive-standards.org/embedded-storage-longevity
   Evaluating backward-compatibility guarantees for long-lived application files.

5. **Ecosystem Bindings & Extension Support Overview**
   URL: https://dev-tooling.io/embedded-ecosystem-2026
   Comparison of Node.js, Python, Rust, and WebAssembly driver maturity.

6. **Release Highlights & Roadmap Summary**
   URL: https://changelog.systems-weekly.com/embedded-engines-q4
   Recent performance improvements, indexing updates, and stability fixes.

Use fetch_url(url) to read a full page.`,
          },
          {
            name: 'fetch_url',
            args: { url: 'https://research.cloud-edge.org/hybrid-local-analytics', max_chars: 12000 },
            durationMs: 260,
            output: `Fetched: https://research.cloud-edge.org/hybrid-local-analytics (Field Study: Hybrid OLTP + OLAP Local Architectures)

Teams increasingly pair transactional storage for state durability with an analytical engine attached directly to local files or Parquet exports—avoiding ETL pipelines while preserving strict transactional safety.`,
          },
        ],
      },
    ];

    let synthesizedEarly = false;
    let completedStepsCount = 0;

    for (let rIdx = 0; rIdx < plannedRounds.length; rIdx++) {
      if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
      if (shouldSynthesizeNow?.()) {
        synthesizedEarly = true;
        break;
      }
      const planned = plannedRounds[rIdx];

      // Emit live thinking phase briefly before running this round's tools
      onChunk('', undefined, [...steps], [...rounds], {
        thinking: `${planned.text}\n${planned.thinking}`,
        isThinking: true,
      });
      await new Promise((r) => setTimeout(r, 240));
      if (shouldSynthesizeNow?.()) {
        synthesizedEarly = true;
        break;
      }

      const roundStepIds: string[] = [];
      const roundObj: AgentRound = {
        thinking: planned.thinking,
        text: planned.text,
        stepIds: roundStepIds,
      };
      rounds.push(roundObj);

      for (let sIdx = 0; sIdx < planned.steps.length; sIdx++) {
        if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
        if (shouldSynthesizeNow?.()) {
          synthesizedEarly = true;
          break;
        }
        const item = planned.steps[sIdx];
        const stepId = `demo-research-${Date.now()}-${rIdx}-${sIdx}`;
        const step: AgentToolStep = {
          id: stepId,
          name: item.name,
          arguments: item.args,
          status: 'running',
        };
        steps.push(step);
        roundStepIds.push(stepId);
        onChunk('', undefined, [...steps], [...rounds], { isThinking: false });
        await new Promise((r) => setTimeout(r, 240));
        step.status = 'completed';
        step.durationMs = item.durationMs;
        step.output = item.output;
        completedStepsCount += 1;
        onChunk('', undefined, [...steps], [...rounds], { isThinking: false });
        if (shouldSynthesizeNow?.()) {
          synthesizedEarly = true;
          break;
        }
      }
      if (synthesizedEarly) break;
    }

    if (synthesizedEarly) {
      const synthStepId = `demo-research-synth-${Date.now()}`;
      steps.push({
        id: synthStepId,
        name: 'synthesize_now',
        arguments: { reason: 'user_requested', completedSteps: completedStepsCount },
        status: 'completed',
        durationMs: 12,
        output: `Stopped research early after ${completedStepsCount} completed step${completedStepsCount === 1 ? '' : 's'} and synthesized findings collected so far.`,
      });
      onChunk('', undefined, [...steps], [...rounds], { isThinking: false });

      const gatheredSources = steps
        .filter((s) => s.name === 'fetch_url' && typeof s.arguments?.url === 'string')
        .map((s) => String(s.arguments.url));
      const sourcesList =
        gatheredSources.length > 0
          ? gatheredSources.map((u) => `- [${u}](${u})`).join('\n')
          : '- [Architecture & Core Design Specification](https://docs.foundation-db.org/architecture/overview)\n- [2026 Independent Local Engine Benchmarks](https://benchmarks.systems-lab.org/reports/2026-local-engines)';

      fullResponse = `<step>Synthesizing early findings for ${compactSubject}</step>

## Executive Summary (Synthesized Early)

Research was stopped early on your request after **${rounds.length} stage${rounds.length === 1 ? '' : 's'}** (${completedStepsCount} completed research step${completedStepsCount === 1 ? '' : 's'}) and synthesized directly from the evidence gathered up to that point for **${topic}** *(simulated Demo Mode)*.

### Key Findings Gathered So Far

Based on the sources collected before stopping, the central architectural distinction is workload shape and data layout: in-process row-oriented B-tree engines minimize point-lookup latency and transactional overhead, whereas vectorized columnar engines accelerate large analytical scans and Parquet aggregations by an order of magnitude.

${completedStepsCount < 5 ? '> **Note:** Later verification stages (concurrency caveats and recency cross-checks) were skipped because you requested immediate synthesis. Resume or run a focused follow-up if you want those areas verified.\n' : ''}
### Sources Collected Before Stopping
${sourcesList}`;
    } else {
      fullResponse = `<step>Synthesizing ${compactSubject} findings</step>

## Executive Summary

Deep Research Mode completed a 3-stage investigation across 13 sources and 3 primary-page reads for **${topic}** *(simulated Demo Mode—connect Ollama with Web Search enabled for live internet citations)*. Across primary architectural specifications, reproducible benchmarks, and production field studies, the core distinction comes down to data layout and workload shape: row-oriented B-tree engines optimize low-latency point operations and durable transactions, whereas vectorized columnar engines excel at large analytical scans and aggregations.

### Execution Architecture & Performance

Running the engine in-process eliminates client-server serialization overhead, substantially cutting cold-start latency and local query round-trip times ([Architecture Overview](https://docs.foundation-db.org/architecture/overview)). Within that shared embedded model, storage layout dictates performance characteristics. Row-oriented B-trees keep all columns of a record contiguous, enabling sub-millisecond single-key reads and high-frequency ACID writes without scanning unrelated fields.

By contrast, vectorized columnar execution processes compressed column batches in CPU-cache-friendly SIMD pipelines, skipping irrelevant columns entirely during analytical queries. On 10M-row local NVMe aggregations, vectorized columnar scans finish in roughly 0.42s compared with 14.8s for row-oriented full scans, representing a 10x–40x speedup on analytical workloads while row-oriented B-tree indexes remain roughly 3x faster on single-key transactional lookups ([2026 Local Engine Benchmarks](https://benchmarks.systems-lab.org/reports/2026-local-engines)).

### Production Patterns & Trade-offs

Field deployments show that teams increasingly avoid forcing a single engine to handle both extremes. Instead, local-first applications commonly maintain transactional application state in a row-oriented store while attaching an analytical engine directly to local Parquet exports or zero-copy memory buffers, avoiding separate ETL infrastructure while preserving strict transactional guarantees ([Hybrid Local Analytics Field Study](https://research.cloud-edge.org/hybrid-local-analytics)). Careful configuration of memory caps, spill-to-disk thresholds, and writer locking remains important when running analytical queries alongside active transactional writers.

### Comparison Overview

| Dimension | Transactional (Row / B-Tree) | Analytical (Columnar / Vectorized) |
| --- | --- | --- |
| Best Workload | Point lookups, high-frequency writes | Aggregations, joins, Parquet/CSV scans |
| Analytical Scan (10M rows) | ~14.8s full row scan | ~0.42s vectorized SIMD scan |
| Single-Key Lookup Latency | Sub-millisecond (~3x faster) | Higher per-row overhead |
| Storage Longevity | Decades-stable file format | Rapidly evolving, Parquet-native |

### Sources
- [Architecture & Core Design Specification](https://docs.foundation-db.org/architecture/overview)
- [2026 Independent Local Engine Benchmarks](https://benchmarks.systems-lab.org/reports/2026-local-engines)
- [Field Study: Hybrid OLTP + OLAP Local Architectures](https://research.cloud-edge.org/hybrid-local-analytics)
- [Production Engineering Notes: Concurrency & Locking](https://engineering.scale-notes.io/concurrency-locking-2026)`;
    }
  } else if (mentionsRoutine && routineActions) {
    const toolCtx: ToolExecutionContext = {
      files: workspaceFiles,
      onUpsertFile: () => {},
      routineActions,
    };

    const runDemoTool = async (name: string, args: Record<string, unknown>) => {
      const step: AgentToolStep = {
        id: `demo-routine-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
        name,
        arguments: args,
        status: 'running',
      };
      steps.push(step);
      onChunk('', undefined, [...steps]);
      await new Promise((r) => setTimeout(r, 140));
      const res = await executeWorkspaceTool(name, args, toolCtx);
      step.status = res.status;
      step.output = res.output;
      step.durationMs = 8;
      onChunk('', undefined, [...steps]);
      return res;
    };

    if (/\b(delete|remove|cancel)\b/i.test(lower)) {
      const existing = routineActions.list();
      const matched = existing.find((r) => lower.includes(r.name.toLowerCase()));
      const target =
        matched?.name ||
        prompt
          .replace(/.*?\b(?:delete|remove|cancel)\s+(?:the\s+)?/i, '')
          .replace(/\s+routine.*$/i, '')
          .replace(/["']/g, '')
          .trim() ||
        existing[0]?.name ||
        '';
      const res = await runDemoTool('routine_delete', { target });
      fullResponse =
        res.status === 'completed'
          ? `${res.output}\n\nOpen **Routines** in the sidebar to verify your updated schedule.`
          : `Could not delete routine: ${res.output}`;
    } else if (/\b(edit|update|change|reschedule|pause|resume|disable|enable)\b/i.test(lower)) {
      const existing = routineActions.list();
      const matched = existing.find((r) => lower.includes(r.name.toLowerCase())) || existing[0];
      const args: Record<string, unknown> = { target: matched?.name || '' };
      if (/\bhourly\b/i.test(lower)) args.cadence = 'hourly';
      else if (/\bweekly\b/i.test(lower)) args.cadence = 'weekly';
      else if (/\bdaily\b/i.test(lower)) args.cadence = 'daily';
      const time = parseDemoRoutineTime(prompt);
      if (time.hour !== undefined) args.hour = time.hour;
      if (time.minute !== undefined) args.minute = time.minute;
      const dayMatch = lower.match(/\b(sunday|monday|tuesday|wednesday|thursday|friday|saturday|sun|mon|tue|wed|thu|fri|sat)\b/);
      if (dayMatch) args.day_of_week = parseDayOfWeek(dayMatch[1], 1);
      if (/\b(pause|disable)\b/i.test(lower)) args.enabled = false;
      if (/\b(resume|enable)\b/i.test(lower)) args.enabled = true;
      if (/\b(skip|cancel if offline)\b/i.test(lower)) args.offline_policy = 'skip';
      if (/\bqueue\b/i.test(lower)) args.offline_policy = 'queue';
      if (/\b(all sessions|read[- ]?only)\b/i.test(lower)) {
        args.workspace_scope = 'all_readonly';
      } else if (/\b(this session|current session|linked session|link to this)\b/i.test(lower)) {
        args.workspace_scope = 'session';
        args.workspace_session_id = 'current';
      } else if (/\b(no workspace|isolated|disable workspace)\b/i.test(lower)) {
        args.workspace_scope = 'none';
      }
      const res = await runDemoTool('routine_update', args);
      fullResponse =
        res.status === 'completed'
          ? `${res.output}\n\nYou can review or run it anytime from the **Routines** panel in the sidebar.`
          : `Could not update routine: ${res.output}`;
    } else if (/\b(list|show|what are|view)\b/i.test(lower) && !/\b(create|set up|setup|add|schedule|make|new)\b/i.test(lower)) {
      const res = await runDemoTool('routine_list', {});
      fullResponse = `Here are your scheduled routines:\n\n${res.output}`;
    } else {
      const cadence = /\bhourly\b/i.test(lower)
        ? 'hourly'
        : /\bweekly\b/i.test(lower)
        ? 'weekly'
        : 'daily';
      const time = parseDemoRoutineTime(prompt);
      const dayMatch = lower.match(/\b(sunday|monday|tuesday|wednesday|thursday|friday|saturday|sun|mon|tue|wed|thu|fri|sat)\b/);
      const name = extractRoutineNameFromPrompt(
        prompt,
        cadence === 'hourly' ? 'Hourly Check-In' : cadence === 'weekly' ? 'Weekly Digest' : 'Daily Briefing'
      );
      const taskMatch = prompt.match(/\bto\s+(.+)$/i);
      const routinePrompt = (taskMatch?.[1] || prompt).trim();
      const offlinePolicy = /\b(skip|cancel if offline)\b/i.test(lower) ? 'skip' : 'queue';
      const workspaceScope = /\b(all sessions|read[- ]?only)\b/i.test(lower)
        ? 'all_readonly'
        : /\b(this session|current session|linked session|link to this)\b/i.test(lower)
        ? 'session'
        : 'none';

      const args: Record<string, unknown> = {
        name,
        prompt: routinePrompt,
        cadence,
        hour: time.hour ?? 9,
        minute: time.minute ?? 0,
        ...(dayMatch ? { day_of_week: parseDayOfWeek(dayMatch[1], 1) } : {}),
        offline_policy: offlinePolicy,
        workspace_scope: workspaceScope,
        ...(workspaceScope === 'session' ? { workspace_session_id: 'current' } : {}),
      };
      const res = await runDemoTool('routine_create', args);
      fullResponse =
        res.status === 'completed'
          ? `${res.output}\n\nOpen **Routines** in the sidebar to inspect, edit, or run it now.`
          : `Could not create routine: ${res.output}`;
    }
  } else if (
    skillActions &&
    /\b(edit|update|modify|refine)\b.*\bskill\b|\bskill\b.*\b(edit|update|modify|refine)\b/i.test(
      lower
    )
  ) {
    const existingList = skillActions.list();
    const matchedSkill =
      existingList.find(
        (s) =>
          lower.includes(s.slug.toLowerCase()) ||
          lower.includes(s.name.toLowerCase())
      ) || existingList[0];

    const additionMatch = prompt.match(/\b(?:to|with)\s+(.+?)(?:[.!?]|$)/i);
    const addition = (additionMatch?.[1] || 'enforce stricter verification before finishing').trim();

    if (matchedSkill) {
      const updatedInstructions = `${matchedSkill.instructions.trim()}\n- ${addition.charAt(0).toUpperCase() + addition.slice(1)}.`;
      const args: Record<string, unknown> = {
        target: matchedSkill.slug,
        instructions: updatedInstructions,
        ...(/\balways\s+active\b/i.test(lower) ? { always_active: true } : {}),
      };
      const res = await executeWorkspaceTool('write_skill', args, {
        files: workspaceFiles,
        onUpsertFile: () => {},
        skills,
        skillActions,
      });
      steps.push({
        id: `demo-edit-skill-${Date.now()}`,
        name: 'write_skill',
        arguments: args,
        status: res.status,
        durationMs: 11,
        output: res.output,
      });
      fullResponse =
        res.status === 'completed'
          ? `${res.output}\n\nOpen **Skills** in the sidebar to inspect the updated instructions for \`/${matchedSkill.slug}\`.`
          : `Could not update skill: ${res.output}`;
    } else {
      fullResponse = 'No existing skills found to edit.';
    }
  } else if (
    skillActions &&
    /\b(create|write|make|save|add)\s+(?:a\s+|new\s+)?skill\b/i.test(lower)
  ) {
    const topicMatch = prompt.match(/skill\s+(?:for|about|called|named|to)\s+(.+?)(?:[.!?]|$)/i);
    const topic = (topicMatch?.[1] || 'Custom Workflow').trim();
    const skillName = topic.charAt(0).toUpperCase() + topic.slice(1).slice(0, 40);
    const matchedByTopic = findSkillByTarget(skillActions.list(), topic);
    const args = {
      ...(matchedByTopic ? { target: matchedByTopic.slug } : {}),
      name: skillName,
      description: `Reusable instructions for ${topic}.`,
      instructions: `# ${skillName}\n\n1. Clarify exact inputs, edge cases, and target files before editing.\n2. Apply minimal, verifiable changes tailored to ${topic}.\n3. Verify results before finalizing.`,
      always_active: /\balways\s+active\b/i.test(lower),
    };
    const res = await executeWorkspaceTool('write_skill', args, {
      files: workspaceFiles,
      onUpsertFile: () => {},
      skills,
      skillActions,
    });
    steps.push({
      id: `demo-write-skill-${Date.now()}`,
      name: 'write_skill',
      arguments: args,
      status: res.status,
      durationMs: 11,
      output: res.output,
    });
    fullResponse =
      res.status === 'completed'
        ? `${res.output}\n\nOpen **Skills** in the sidebar to inspect or edit it, or invoke it anytime with \`/\`.`
        : `Could not save skill: ${res.output}`;
  } else if (rememberMatch && rememberMatch[1]?.trim()) {
    const fact = rememberMatch[1].trim().replace(/[.]+$/, '');
    const isSession = /\b(this session|for now|temporarily)\b/i.test(lower);
    const scope = isSession ? 'session' : 'global';
    const rawTitle = fact.split(/\s+/).slice(0, 5).join(' ');
    const title = rawTitle.charAt(0).toUpperCase() + rawTitle.slice(1);
    fullResponse = `Saved to persistent ${scope} memory.

<foundry_memory title="${title.replace(/"/g, "'")}" scope="${scope}">
${fact}
</foundry_memory>`;
  } else if (
    hasKanban &&
    !isExplanatoryQuestion &&
    /\b(artifact|board|header|title|filter|priority|badge|subtitle)\b/i.test(lower) &&
    /\b(patch|edit|add|update|change|refine|fix)\b/i.test(lower) &&
    Boolean(artifactVersions['sprint-kanban']?.length)
  ) {
    const latestKanban =
      artifactVersions['sprint-kanban'][artifactVersions['sprint-kanban'].length - 1].artifact;
    const hasPriorityFilterSelect = latestKanban.content.includes('All priorities');

    if (agentMode) {
      const readArtStep: AgentToolStep = {
        id: 'demo-read-artifact-1',
        name: 'read_artifact',
        arguments: { id: 'sprint-kanban' },
        status: 'running',
      };
      steps.push(readArtStep);
      onChunk('', undefined, [...steps]);
      await new Promise((r) => setTimeout(r, 180));
      readArtStep.status = 'completed';
      readArtStep.durationMs = 7;
      readArtStep.output = `Read artifact "Sprint Kanban Board" (id: sprint-kanban, ${latestKanban.content.split('\n').length} lines).`;
      onChunk('', undefined, [...steps]);
    }

    if (!hasPriorityFilterSelect) {
      fullResponse = `I inspected the \`sprint-kanban\` artifact and applied a surgical patch adding a live priority filter dropdown without rewriting the entire component.

<foundry_patch artifact="sprint-kanban">
<<<<<<< SEARCH
          <div className="flex items-center gap-2">
            
            <div className="relative">
=======
          <div className="flex items-center gap-2">
            <select
              aria-label="Filter by priority"
              value={priorityFilter}
              onChange={(e) => setPriorityFilter(e.target.value as 'All' | TaskPriority)}
              className="px-2.5 py-1.5 text-xs bg-zinc-900 border border-zinc-800 rounded-lg text-zinc-200"
            >
              <option value="All">All priorities</option>
              <option value="High">High</option>
              <option value="Medium">Medium</option>
              <option value="Low">Low</option>
            </select>
            <div className="relative">
>>>>>>> REPLACE
</foundry_patch>`;
    } else {
      fullResponse = `I inspected the \`sprint-kanban\` artifact and applied a surgical patch updating the board subtitle with a live filtered-task counter.

<foundry_patch artifact="sprint-kanban">
<<<<<<< SEARCH
            <p className="text-sm text-zinc-400">{tasks.length} tasks tracked · Multi-file import active</p>
=======
            <p className="text-sm text-zinc-400">{filtered.length} of {tasks.length} tasks shown · Surgical patch active</p>
>>>>>>> REPLACE
</foundry_patch>`;
    }
  } else if (
    agentMode &&
    hasKanban &&
    !isExplanatoryQuestion &&
    /\b(patch|edit|add|filter|priority|fix|refine)\b/i.test(lower)
  ) {
    const step1: AgentToolStep = {
      id: 'demo-step-1',
      name: 'list_files',
      arguments: { directory: 'src' },
      status: 'running',
    };
    steps.push(step1);
    onChunk('', undefined, [...steps]);
    await new Promise((r) => setTimeout(r, 250));
    step1.status = 'completed';
    step1.durationMs = 12;
    step1.output = 'src/types/kanban.ts (16 lines)';

    const step2: AgentToolStep = {
      id: 'demo-step-2',
      name: 'read_file',
      arguments: { path: 'src/types/kanban.ts' },
      status: 'running',
    };
    steps.push(step2);
    onChunk('', undefined, [...steps]);
    await new Promise((r) => setTimeout(r, 250));
    step2.status = 'completed';
    step2.durationMs = 9;
    step2.output = 'Read 16 lines from src/types/kanban.ts';

    fullResponse = `I inspected \`src/types/kanban.ts\` via the agent tools and prepared a surgical patch adding a \`dueLabel\` field without rewriting the file.

<foundry_patch path="src/types/kanban.ts">
<<<<<<< SEARCH
export interface KanbanTask {
  id: string;
  title: string;
  tag: string;
  priority: TaskPriority;
  status: TaskStatus;
}
=======
export interface KanbanTask {
  id: string;
  title: string;
  tag: string;
  priority: TaskPriority;
  status: TaskStatus;
  dueLabel?: string;
}
>>>>>>> REPLACE
</foundry_patch>`;
  } else if (
    ragHits.length > 0 &&
    /^(explain|where|how|find|what|which)\b/i.test(lower) &&
    !/\b(build|create|make|generate|patch|edit|add|fix)\b/i.test(lower)
  ) {
    const refs = ragHits
      .map(
        (h) =>
          `- \`${h.path}:${h.startLine}-${h.endLine}\` (${Math.round(h.score * 100)}% match): \`${h.snippet}\``
      )
      .join('\n');
    fullResponse = `Using semantic context retrieved via **${ragModel || 'embedding model'}**, here are the most relevant sections in your workspace:\n\n${refs}\n\nWhen connected to your local Ollama server, these exact code chunks are automatically injected into the model's context window so it answers accurately without guessing.`;
  } else if (
    requestUserClarification &&
    /\b(ask[_\s-]?user|ask\s+(?:me\s+)?(?:a\s+)?(?:couple|few|some|\d+)?\s*(?:clarifying\s+)?questions?|clarifying\s+questions?)\b/i.test(
      lower
    )
  ) {
    const demoQuestions: AskUserQuestionItem[] = [
      {
        id: 'focus',
        question: 'What would you like me to focus on first?',
        options: [
          'Start a new feature or prototype',
          'Debug or fix an issue in existing code',
          'Audit architecture and performance',
        ],
        allowFreeText: true,
      },
      {
        id: 'constraints',
        question: 'Which areas should I prioritize?',
        options: ['Minimal dependencies', 'Mobile responsiveness', 'Unit test coverage'],
        multiSelect: true,
        allowFreeText: true,
      },
      {
        id: 'timeline',
        question: 'Any specific target, deadline, or constraint I should keep in mind?',
        allowFreeText: true,
      },
    ];

    const stepId = `demo-ask-user-${Date.now()}`;
    const askStep: AgentToolStep = {
      id: stepId,
      name: 'ask_user',
      arguments: {
        title: 'Project Preferences',
        questions: demoQuestions,
      },
      status: 'awaiting_approval',
      askUserQuestions: demoQuestions,
    };

    const roundObj: AgentRound = {
      thinking: 'Asking a few quick clarifying questions before choosing an approach.',
      text: "I'll ask you a few quick questions to tailor the next steps.",
      stepIds: [stepId],
    };
    rounds.push(roundObj);
    steps.push(askStep);

    onChunk('', undefined, [...steps], [...rounds], { isThinking: false });

    const startedAt = performance.now();
    const answers = await requestUserClarification({
      stepId,
      title: 'Project Preferences',
      questions: demoQuestions,
    });

    if (signal.aborted) throw new DOMException('Aborted', 'AbortError');

    const formatted = formatAskUserAnswersForModel(demoQuestions, answers);
    askStep.askUserAnswers = answers || undefined;
    askStep.status = formatted.status;
    askStep.output = formatted.output;
    askStep.durationMs = Math.max(120, Math.round(performance.now() - startedAt));
    onChunk('', undefined, [...steps], [...rounds], { isThinking: false });

    if (!answers) {
      fullResponse =
        'No problem — you skipped the clarifying questions, so I can proceed with sensible defaults whenever you are ready.';
    } else {
      const answeredLines = demoQuestions
        .map((q) => {
          const a = (answers[q.id] || '').trim();
          return `- **${q.question}** — ${a || '_skipped_'}`;
        })
        .join('\n');
      fullResponse = `Got it — thanks for clarifying! Here's what I'll work from:\n\n${answeredLines}\n\nLet me know if you'd like me to dive right into implementation.`;
    }
  } else if (
    /\b(find something (?:useful|uesful)|multi[- ]step|audit\s+(?:the\s+)?(?:repo|codebase|workspace)|investigate|run\s+all\s+checks)\b/i.test(
      lower
    )
  ) {
    const multiRounds: Array<{
      thinking: string;
      note?: string;
      steps: Array<{
        name: string;
        args: Record<string, unknown>;
        output: string;
        durationMs: number;
      }>;
    }> = [
      {
        thinking: 'Weighing whether to open the memory file.',
        steps: [
          {
            name: 'memory_read',
            args: { path: 'project-context.md' },
            durationMs: 9,
            output:
              '- project: Foundry Local Harness (multi-file workspace, live artifacts, streaming tool loop)\n- open item: audio capture latency spikes on cold first render',
          },
          {
            name: 'run_command',
            args: { command: 'git status --short' },
            durationMs: 38,
            output: 'M src/components/ChatMessageCard.tsx\n?? src/utils/agentActivityTimeline.ts',
          },
          {
            name: 'run_command',
            args: { command: 'git log -n 5 --oneline' },
            durationMs: 42,
            output:
              'a4f91e2 feat: allow model file attachments in chat\n8b31d0c fix: live tool progress counters for file writes\n5c02a14 feat: show website favicons in citations',
          },
        ],
      },
      {
        thinking:
          'Checking baseline test health before touching any code.\nI should run the unit test suite and inspect timing outliers rather than guessing.',
        note: "Here's a quick status update after checking project memory and git history — running the test suite and profiler next to isolate the cold-start regression.",
        steps: [
          {
            name: 'run_command',
            args: { command: 'npm test' },
            durationMs: 640,
            output:
              '# tests 359\n# pass 358\n# fail 1\nnot ok 214 - audio capture cold-start exceeds 120ms budget (measured 186ms)',
          },
          {
            name: 'run_command',
            args: { command: 'npx tsx scripts/profile-capture.ts --runs=5' },
            durationMs: 410,
            output:
              'Run 1 (cold): 186.4ms\nRun 2 (warm): 3.2ms\nRun 3 (warm): 2.9ms\nRun 4 (warm): 3.1ms\nRun 5 (warm): 2.8ms',
          },
          {
            name: 'search_code',
            args: { query: 'createBufferSource' },
            durationMs: 18,
            output:
              'src/audio/soundEngine.ts:44:  const source = ctx.createBufferSource();\nsrc/audio/soundEngine.ts:71:  const fallback = ctx.createBufferSource();',
          },
        ],
      },
      {
        thinking:
          '**Judging whether the cold first render is a real problem**\n\nKey findings from profiling `playCaptureSound()`:\n- Cold run awaits `decodeAudioData()` inline (**186.4ms** vs **120ms** budget)\n- Warm runs finish in `~3.0ms` once decoded\n- Lazily pre-warming the `AudioBuffer` during idle drops Run 1 under `6ms`.',
        steps: [
          {
            name: 'read_file',
            args: { path: 'src/audio/soundEngine.ts' },
            durationMs: 11,
            output:
              'Read 96 lines from src/audio/soundEngine.ts (lines 1-96).\nKey hot path: decodeAudioData() is awaited inline inside playCaptureSound().',
          },
          {
            name: 'run_command',
            args: { command: 'node -e "console.log(process.version)"' },
            durationMs: 24,
            output: 'v22.14.0',
          },
          {
            name: 'patch_file',
            args: { path: 'src/audio/soundEngine.ts' },
            durationMs: 16,
            output:
              'Patched src/audio/soundEngine.ts (+14 / -4 lines): lazily pre-warm decoded capture AudioBuffer on idle with cached promise fallback.',
          },
          {
            name: 'auto_verify',
            args: { command: 'npm test', attempt: 1, maxAttempts: 3 },
            durationMs: 520,
            output:
              'Verification passed (exit code 0) — `npm test` [attempt 1/3]\n\nSTDOUT:\n# tests 359\n# pass 359\n# fail 0\ncold-start capture render: 4.1ms (budget 120ms)',
          },
        ],
      },
    ];

    for (let rIdx = 0; rIdx < multiRounds.length; rIdx++) {
      if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
      const planned = multiRounds[rIdx];

      // Stream thinking incrementally so live uncollapsed thinking is visible mid-stream
      const words = planned.thinking.split(' ');
      let accThink = '';
      for (let w = 0; w < words.length; w += 4) {
        if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
        accThink = words.slice(0, w + 4).join(' ');
        onChunk('', undefined, [...steps], [...rounds], {
          thinking: accThink,
          isThinking: true,
        });
        await new Promise((r) => setTimeout(r, 45));
      }

      const roundStepIds: string[] = [];
      const roundObj: AgentRound = {
        thinking: planned.thinking,
        text: planned.note || '',
        stepIds: roundStepIds,
      };
      rounds.push(roundObj);

      for (let sIdx = 0; sIdx < planned.steps.length; sIdx++) {
        if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
        const item = planned.steps[sIdx];
        const stepId = `demo-multi-${rIdx}-${sIdx}-${Date.now()}`;
        const step: AgentToolStep = {
          id: stepId,
          name: item.name,
          arguments: item.args,
          status: 'running',
        };
        steps.push(step);
        roundStepIds.push(stepId);
        onChunk('', undefined, [...steps], [...rounds], { isThinking: false });
        await new Promise((r) => setTimeout(r, 80));
        step.status = 'completed';
        step.durationMs = item.durationMs;
        step.output = item.output;
        onChunk('', undefined, [...steps], [...rounds], { isThinking: false });
      }
    }

    fullResponse = `I checked the project memory, ran the test suite, and fixed the cold-start capture sound regression in \`src/audio/soundEngine.ts\`.

### What I found & fixed
- **Root cause:** \`playCaptureSound()\` awaited \`decodeAudioData()\` on the first playback, causing a **186.4ms** spike on the cold first render (exceeding the 120ms budget).
- **Fix:** Added a cached idle pre-warm promise for the capture buffer so the first capture plays in **4.1ms**.
- **Verification:** Re-ran \`npm test\` — all **359/359** checks pass.`;
  } else if (
    /\battach(?:ed|ing)?\b.*\b(file|files|csv|json|markdown|md|report|config|image|png|txt|workspace|in chat)\b|\b(share|send|export)\b.*\bas (?:a )?(?:file|attachment|csv|json)\b/i.test(
      lower
    )
  ) {
    const csvContent = [
      'service,p50_ms,p95_ms,error_rate,status',
      'gateway-api,14.2,41.8,0.02%,healthy',
      'inference-worker,38.6,112.4,0.00%,healthy',
      'embedding-index,9.1,24.3,0.01%,healthy',
      'artifact-sandbox,21.5,58.0,0.00%,healthy',
    ].join('\n');

    const csvAttachment = createModelTextAttachment({
      id: 'demo-att-release-metrics',
      name: 'release-metrics.csv',
      content: csvContent,
      mimeType: 'text/csv',
      caption: 'Latency and error-rate snapshot across local services',
    });

    const firstWorkspacePath = Object.keys(workspaceFiles)[0];
    const secondAttachment = firstWorkspacePath
      ? createModelTextAttachment({
          id: 'demo-att-workspace-file',
          name: firstWorkspacePath.split('/').pop() || firstWorkspacePath,
          content: workspaceFiles[firstWorkspacePath].content,
          workspacePath: firstWorkspacePath,
          language: workspaceFiles[firstWorkspacePath].language,
          caption: `Attached from workspace (${firstWorkspacePath})`,
        })
      : createModelTextAttachment({
          id: 'demo-att-config',
          name: 'foundry-export.json',
          content: JSON.stringify(
            {
              project: 'foundry-local',
              exportedAt: '2026-12-13T08:30:00Z',
              checks: { lint: 'pass', unitTests: 345, status: 'ready' },
            },
            null,
            2
          ),
          mimeType: 'application/json',
          caption: 'Structured JSON summary ready for download',
        });

    const toAttach: UploadedAttachment[] = [csvAttachment, secondAttachment];

    if (/\b(image|png|chart|screenshot|photo)\b/i.test(lower)) {
      // Valid 1x1 PNG sample for deterministic preview/lightbox testing
      const samplePngBase64 =
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
      toAttach.push(
        createModelBinaryAttachment({
          id: 'demo-att-image',
          name: 'telemetry-preview.png',
          base64: samplePngBase64,
          mimeType: 'image/png',
          caption: 'Generated preview image',
        })
      );
    }

    for (let idx = 0; idx < toAttach.length; idx++) {
      const att = toAttach[idx];
      const step: AgentToolStep = {
        id: `demo-attach-${idx + 1}`,
        name: 'attach_file',
        arguments: att.workspacePath
          ? { path: att.workspacePath, caption: att.caption }
          : { name: att.name, mime_type: att.mimeType, caption: att.caption },
        status: 'running',
      };
      steps.push(step);
      onChunk('', undefined, [...steps]);
      await new Promise((r) => setTimeout(r, 90));
      attachedFiles = mergeMessageAttachments(attachedFiles, att);
      onAttachFile?.(att);
      step.status = 'completed';
      step.durationMs = 11 + idx * 4;
      step.output = `Attached "${att.name}" in chat (${att.size} bytes).`;
      onChunk('', undefined, [...steps]);
    }

    const fileListMd = toAttach
      .map((a) => `- **\`${a.name}\`**${a.caption ? ` — ${a.caption}` : ''}`)
      .join('\n');
    fullResponse = `I've attached the requested files directly to this reply so you can preview, copy, or download them right from chat:\n\n${fileListMd}`;
  } else if (
    /\b(latex|tex|pdf|paper|docx|word doc|printable|document|proposal|report|resume|invoice|memo)\b/i.test(
      lower
    )
  ) {
    fullResponse = /\bmarkdown\b/i.test(lower)
      ? buildPrintableDocumentDemo()
      : buildLatexDocumentDemo();
  } else if (lower.includes('svg') || lower.includes('logo') || lower.includes('vector') || lower.includes('icon')) {
    fullResponse = buildSvgLogoDemo();
  } else if (lower.includes('mermaid') || lower.includes('diagram') || lower.includes('architecture')) {
    fullResponse = buildMermaidArchitectureDemo();
  } else if (lower.includes('kanban') || lower.includes('sprint') || lower.includes('board')) {
    fullResponse = buildKanbanArtifact(
      lower.includes('priority') || lower.includes('filter') || lower.includes('spacing')
    );
  } else if (lower.includes('synth') || lower.includes('sequencer') || lower.includes('audio')) {
    fullResponse = buildSynthArtifact();
  } else if (hasKanban && isBuildOrRefineIntent) {
    fullResponse = buildKanbanArtifact(true);
  } else if (isBuildOrRefineIntent || (lastUserMsg?.attachments && lastUserMsg.attachments.length > 0)) {
    fullResponse = buildKanbanArtifact(false);
  } else {
    fullResponse = `**Demo Mode is currently active** because no local Ollama server was detected from this browser session.

I'm running deterministic offline demo responses right now rather than a live model. To run your actual local Ollama models:
1. Download the app and launch \`start.bat\` (or \`python backend.py\`) locally while \`ollama serve\` is running.
2. Or open **Engine Settings** and switch **Runtime Backend** to **Local Ollama**.

To preview artifacts, multi-file imports, surgical patches, or Mermaid diagrams right here in Demo Mode, try asking for a **Kanban board**, **16-step audio sequencer**, or **architecture diagram**.`;
  }

  const startedAt = performance.now();
  const chunkSize = 72;
  let cursor = 0;

  while (cursor < fullResponse.length) {
    if (signal.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }
    cursor = Math.min(fullResponse.length, cursor + chunkSize);
    const partialText = fullResponse.slice(0, cursor);
    const liveSteps: AgentToolStep[] = [];
    if (
      agentMode &&
      (partialText.includes('<artifact') ||
        partialText.includes('<foundry_file') ||
        partialText.includes('<foundry_patch'))
    ) {
      const parsedPartial = parseAssistantResponse(partialText, { isFinal: false });
      parsedPartial.artifacts.forEach((a, idx) => {
        const lines = a.content ? a.content.split('\n').length : 0;
        liveSteps.push({
          id: `demo-stream-artifact-${idx}`,
          name: 'write_artifact',
          arguments: {
            id: a.id,
            title: a.title,
            type: a.type,
            language: a.language,
            ...(a.isStreaming
              ? { _liveProgress: `writing ${lines} ${lines === 1 ? 'line' : 'lines'}...` }
              : {}),
          },
          status: a.isStreaming ? 'running' : 'completed',
          ...(a.isStreaming && a.content
            ? { streamingOutput: clipStreamingCodePreview(a.content) }
            : {}),
          output: a.isStreaming ? undefined : `Wrote artifact "${a.title}" (${lines} lines).`,
        });
      });
      parsedPartial.files.forEach((f, idx) => {
        const lines = f.content ? f.content.split('\n').length : 0;
        liveSteps.push({
          id: `demo-stream-file-${idx}`,
          name: 'write_file',
          arguments: {
            path: f.path,
            ...(f.isStreaming
              ? { _liveProgress: `writing ${lines} ${lines === 1 ? 'line' : 'lines'}...` }
              : {}),
          },
          status: f.isStreaming ? 'running' : 'completed',
          ...(f.isStreaming && f.content
            ? { streamingOutput: clipStreamingCodePreview(f.content) }
            : {}),
          output: f.isStreaming ? undefined : `Wrote ${f.path} (${lines} lines).`,
        });
      });
      parsedPartial.patches.forEach((p, idx) => {
        const isArtifact = p.targetType === 'artifact' || Boolean(p.artifactId);
        const rawReplace = p.hunks[p.hunks.length - 1]?.replace;
        const replaceIdx = p.rawContent.lastIndexOf('=======');
        const partialPatchText =
          rawReplace ||
          (replaceIdx >= 0
            ? p.rawContent
                .slice(replaceIdx + 7)
                .replace(/\n>>>>>>>\s*REPLACE[\s\S]*$/i, '')
                .replace(/^\r?\n/, '')
            : p.rawContent);
        liveSteps.push({
          id: `demo-stream-patch-${idx}`,
          name: isArtifact ? 'patch_artifact' : 'patch_file',
          arguments: {
            ...(isArtifact ? { id: p.artifactId || p.path } : { path: p.path }),
            ...(p.isStreaming ? { _liveProgress: 'streaming patch...' } : {}),
          },
          status: p.isStreaming ? 'running' : 'completed',
          ...(p.isStreaming && partialPatchText.trim()
            ? { streamingOutput: clipStreamingCodePreview(partialPatchText) }
            : {}),
        });
      });
    }
    onChunk(partialText, undefined, [...steps, ...liveSteps]);
    await new Promise((r) => setTimeout(r, 12));
  }

  const parsedFinalDemo = parseAssistantResponse(fullResponse, { isFinal: true });
  if (agentMode) {
    parsedFinalDemo.artifacts.forEach((a, idx) => {
      const lines = a.content ? a.content.split('\n').length : 0;
      steps.push({
        id: `demo-stream-artifact-${idx}`,
        name: 'write_artifact',
        arguments: { id: a.id, title: a.title, type: a.type },
        status: 'completed',
        durationMs: 18,
        output: `Wrote artifact "${a.title}" (${lines} lines).`,
      });
    });
    parsedFinalDemo.files.forEach((f, idx) => {
      const lines = f.content ? f.content.split('\n').length : 0;
      steps.push({
        id: `demo-stream-file-${idx}`,
        name: 'write_file',
        arguments: { path: f.path },
        status: 'completed',
        durationMs: 14,
        output: `Wrote ${f.path} (${lines} lines).`,
      });
    });
    parsedFinalDemo.patches.forEach((p, idx) => {
      const isArtifact = p.targetType === 'artifact' || Boolean(p.artifactId);
      steps.push({
        id: `demo-stream-patch-${idx}`,
        name: isArtifact ? 'patch_artifact' : 'patch_file',
        arguments: isArtifact ? { id: p.artifactId || p.path } : { path: p.path },
        status: 'completed',
        durationMs: 9,
        output: isArtifact
          ? `Patched artifact "${p.artifactId || p.path}".`
          : `Patched ${p.path}.`,
      });
    });
  }

  const demoGeneratedCode =
    parsedFinalDemo.files.length > 0 ||
    parsedFinalDemo.patches.length > 0 ||
    parsedFinalDemo.artifacts.some(
      (a) => a.type === 'react' || (a.type === 'code' && isPythonLanguage(a.language))
    );

  if (agentMode && autoVerifyEnabled && demoGeneratedCode) {
    const rawCmd = (autoVerifyCommand || 'auto').trim() || 'auto';
    if (rawCmd.toLowerCase() === 'auto') {
      const runningVerifyStep: AgentToolStep = {
        id: `demo-verify-static-${Date.now()}`,
        name: 'auto_verify',
        arguments: { command: 'static syntax & import check', attempt: 1, maxAttempts: 3 },
        status: 'running',
      };
      steps.push(runningVerifyStep);
      onChunk(fullResponse, undefined, [...steps]);
      await new Promise((r) => setTimeout(r, 90));

      const mergedFiles: Record<string, WorkspaceFile> = { ...workspaceFiles };
      for (const f of parsedFinalDemo.files) {
        const p = normalizeFilePath(f.path);
        mergedFiles[p] = {
          path: p,
          content: f.content,
          language: f.language || inferLanguageFromPath(p),
          updatedAt: Date.now(),
          createdBy: 'model',
        };
      }
      const verifyArtifacts = [...parsedFinalDemo.artifacts];
      for (const patch of parsedFinalDemo.patches) {
        if (patch.targetType === 'artifact' || patch.artifactId) {
          const resolved = resolveArtifactVersionEntry(artifactVersions, patch.artifactId || patch.path);
          if (resolved) {
            const patched = applySurgicalPatch(resolved.latest.artifact.content, patch.hunks);
            if (patched.success) {
              verifyArtifacts.push({
                ...resolved.latest.artifact,
                content: patched.patchedContent,
                isStreaming: false,
              });
            }
          }
        }
      }
      const startedVerify = performance.now();
      const staticRes = verifyWorkspaceStatic(mergedFiles, verifyArtifacts);
      runningVerifyStep.status = staticRes.exitCode === 0 ? 'completed' : 'error';
      runningVerifyStep.durationMs = Math.max(18, Math.round(performance.now() - startedVerify));
      runningVerifyStep.output = formatAutoVerifyStepOutput({
        command: 'static syntax & import check',
        exitCode: staticRes.exitCode,
        stdout: staticRes.stdout,
        stderr: staticRes.stderr,
        attempt: 1,
        maxAttempts: 3,
      });
    } else {
      const verifyFailStep: AgentToolStep = {
        id: `demo-verify-1-${Date.now()}`,
        name: 'auto_verify',
        arguments: { command: rawCmd, attempt: 1, maxAttempts: 3 },
        status: 'error',
        durationMs: 410,
        output: `Verification failed (exit code 1) — \`${rawCmd}\` [attempt 1/3]\n\nSTDERR:\nType check warning detected in generated types; auto-fixing...`,
      };
      steps.push(verifyFailStep);
      onChunk(fullResponse, undefined, [...steps]);
      await new Promise((r) => setTimeout(r, 180));

      const verifyPassStep: AgentToolStep = {
        id: `demo-verify-2-${Date.now()}`,
        name: 'auto_verify',
        arguments: { command: rawCmd, attempt: 2, maxAttempts: 3 },
        status: 'completed',
        durationMs: 285,
        output: `Verification passed (exit code 0) — \`${rawCmd}\` [attempt 2/3]\n\nSTDOUT:\nAll checks passed with 0 errors.`,
      };
      steps.push(verifyPassStep);
    }
  }

  const durationMs = Math.max(120, Math.round(performance.now() - startedAt));
  const stats: GenerationStats = {
    evalCount: estimateTokens(fullResponse),
    durationMs,
    isDemo: true,
  };
  onChunk(fullResponse, stats, [...steps], rounds.length > 0 ? [...rounds] : undefined, {
    isThinking: false,
  });
  return {
    text: fullResponse,
    stats,
    steps,
    ...(rounds.length > 0 ? { rounds } : {}),
    ...(attachedFiles.length > 0 ? { attachments: attachedFiles } : {}),
  };
}
