export type ArtifactType =
  | 'react'
  | 'html'
  | 'svg'
  | 'markdown'
  | 'document'
  | 'latex'
  | 'code'
  | 'mermaid';

export interface ParsedArtifact {
  id: string;
  title: string;
  type: ArtifactType;
  language: string;
  content: string;
  isStreaming: boolean;
}

export interface ParsedFileOp {
  path: string;
  language: string;
  content: string;
  isStreaming: boolean;
}

export interface PatchHunk {
  search: string;
  replace: string;
}

export interface ParsedPatchOp {
  path: string;
  targetType?: 'file' | 'artifact';
  artifactId?: string;
  hunks: PatchHunk[];
  rawContent: string;
  isStreaming: boolean;
}

export interface ParsedMemoryOp {
  title: string;
  content: string;
  scope: 'global' | 'session';
  isStreaming: boolean;
}

export interface ParsedPlan {
  id: string;
  title: string;
  content: string;
  isStreaming: boolean;
}

export type MessageSegment =
  | { kind: 'text'; text: string }
  | { kind: 'artifact'; artifact: ParsedArtifact }
  | { kind: 'file'; file: ParsedFileOp }
  | { kind: 'patch'; patch: ParsedPatchOp }
  | { kind: 'memory'; memory: ParsedMemoryOp }
  | { kind: 'plan'; plan: ParsedPlan };

export interface ParsedAssistantPayload {
  thinking: string | null;
  isThinking: boolean;
  segments: MessageSegment[];
  artifacts: ParsedArtifact[];
  files: ParsedFileOp[];
  patches: ParsedPatchOp[];
  memories: ParsedMemoryOp[];
  plans: ParsedPlan[];
}

export interface WorkspaceFile {
  path: string;
  content: string;
  language: string;
  updatedAt: number;
  createdBy: 'user' | 'model' | 'upload' | 'disk';
  previousContent?: string;
}

export interface UploadedAttachment {
  id: string;
  name: string;
  size: number;
  mimeType: string;
  kind: 'text' | 'image' | 'file';
  documentType?: 'pdf' | 'docx';
  pageCount?: number;
  wordCount?: number;
  textContent?: string;
  dataUrl?: string;
  base64?: string;
  lineCount?: number;
  workspacePath?: string;
  caption?: string;
  source?: 'user' | 'model';
  language?: string;
}

export interface GenerationStats {
  evalCount?: number;
  promptEvalCount?: number;
  cachedPromptTokens?: number;
  cacheWriteTokens?: number;
  estimatedCostUsd?: number;
  tokPerSec?: number;
  ttftMs?: number;
  durationMs?: number;
  isDemo?: boolean;
}

export interface SubAgentStepTrace {
  id: string;
  name: string;
  target?: string;
  status: 'pending' | 'awaiting_approval' | 'running' | 'completed' | 'rejected' | 'error';
  durationMs?: number;
  parallelBatchId?: string;
  parallelBatchDurationMs?: number;
}

export interface SubAgentRunSummary {
  id: string;
  role: string;
  task: string;
  mode: 'readonly' | 'edit';
  model: string;
  status: 'running' | 'completed' | 'error';
  toolCount: number;
  durationMs?: number;
  startedAt?: number;
  activeTool?: string;
  steps?: SubAgentStepTrace[];
  toolSteps?: AgentToolStep[];
  thinking?: string;
  isThinking?: boolean;
  fullText?: string;
  modifiedFiles?: string[];
  conflictWarning?: string;
  summary?: string;
}

export interface AskUserQuestionItem {
  id: string;
  question: string;
  options?: string[];
  multiSelect?: boolean;
  allowFreeText?: boolean;
}

export interface AskUserRequest {
  stepId: string;
  title?: string;
  questions: AskUserQuestionItem[];
}

export interface AskUserAnswerMap {
  [questionId: string]: string;
}

export type ChessboardOrientation = 'white' | 'black';
export type ChessboardTheme = 'classic' | 'walnut' | 'slate' | 'emerald';
export type ChessAnnotationColor = 'amber' | 'green' | 'red' | 'blue';

export interface ChessboardArrow {
  from: string;
  to: string;
  color?: ChessAnnotationColor;
}

export interface ChessboardHighlight {
  square: string;
  color?: ChessAnnotationColor;
}

export interface ChessboardPlySnapshot {
  ply: number;
  fen: string;
  san?: string;
  uci?: string;
  from?: string;
  to?: string;
  inCheckSquare?: string;
}

export interface ChessboardRenderData {
  fen: string;
  initialFen: string;
  orientation: ChessboardOrientation;
  title?: string;
  caption?: string;
  theme?: ChessboardTheme;
  lastMove?: { from: string; to: string };
  arrows?: ChessboardArrow[];
  highlights?: ChessboardHighlight[];
  history?: ChessboardPlySnapshot[];
  pgn?: string;
  statusLabel?: string;
  inCheckSquare?: string;
  materialBalance?: number;
}

export interface AgentToolStep {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
  status: 'pending' | 'awaiting_approval' | 'running' | 'completed' | 'rejected' | 'error';
  output?: string;
  streamingOutput?: string;
  durationMs?: number;
  parallelBatchId?: string;
  parallelBatchDurationMs?: number;
  subAgents?: SubAgentRunSummary[];
  askUserQuestions?: AskUserQuestionItem[];
  askUserAnswers?: AskUserAnswerMap;
  chessboard?: ChessboardRenderData;
}

/** One finished agent round that ended in tool calls. Rounds are chronological; the latest round lives on the message itself. */
export interface AgentRound {
  thinking?: string;
  text: string;
  stepIds: string[];
}

export interface RagChunkHit {
  path: string;
  startLine: number;
  endLine: number;
  score: number;
  snippet: string;
}

export type StreamInterruptionKind =
  | 'stopped'
  | 'length'
  | 'unloaded'
  | 'connection_closed'
  | 'max_steps'
  | 'network_error'
  | 'server_error';

export interface StreamInterruption {
  kind: StreamInterruptionKind;
  title: string;
  reason: string;
  detail?: string;
}

export interface QuotedExcerpt {
  id: string;
  messageId: string;
  text: string;
  model?: string;
}

export interface MessageSource {
  url: string;
  title: string;
  domain: string;
  snippet?: string;
  kind: 'web' | 'image' | 'link';
}

export interface MessageVersionGroup {
  id: string;
  activeIndex: number;
  branches: ChatMessage[][];
}

export interface StudioProject {
  id: string;
  name: string;
  description: string;
  instructions: string;
  color: 'blue' | 'emerald' | 'violet' | 'amber' | 'rose' | 'cyan';
  files: Record<string, WorkspaceFile>;
  createdAt: number;
  updatedAt: number;
}

export interface MessageArtifactRef {
  id: string;
  title: string;
  type: ArtifactType;
  language?: string;
  version?: number;
  action?: 'created' | 'updated' | 'patched';
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  attachments?: UploadedAttachment[];
  /** Artifacts created, updated, or patched during this assistant turn (clickable cards beneath the reply). */
  artifactRefs?: MessageArtifactRef[];
  quotes?: QuotedExcerpt[];
  createdAt: number;
  model?: string;
  stats?: GenerationStats;
  thinking?: string;
  isThinking?: boolean;
  error?: string;
  interruption?: StreamInterruption;
  agentSteps?: AgentToolStep[];
  /** Present only for agent-loop messages. Earlier rounds that ended in tool calls, oldest first. */
  agentRounds?: AgentRound[];
  ragHits?: RagChunkHit[];
  ragModel?: string;
  /** Files this assistant turn changed, as they were before it. Files it created are absent. */
  workspaceBefore?: Record<string, WorkspaceFile>;
  /** Files this assistant turn changed, as it left them. Files it deleted are absent. */
  workspaceAfter?: Record<string, WorkspaceFile>;
  /** Folder linked during this turn, or null for none. Absent on turns saved by older versions. */
  workspaceDiskRoot?: string | null;
  /** Persisted apply/fail outcomes for <foundry_patch> blocks in this message. */
  appliedPatches?: Record<string, { status: 'applied' | 'failed'; detail?: string }>;
  /** Links this message to an inline sibling version group (< 1 / N >). */
  versionGroupId?: string;
  /** Model- or fallback-generated clickable follow-up prompts for this reply. */
  followUps?: string[];
  /** Aggregated web/link sources referenced during this assistant turn. */
  sources?: MessageSource[];
  /** True when this assistant turn was produced in read-only Plan Mode. */
  planMode?: boolean;
  /** True when this assistant turn was produced in Deep Research Mode. */
  deepResearchMode?: boolean;
  /** User-edited plan content and approval state keyed by plan id. */
  planStates?: Record<string, { content: string; status: 'draft' | 'approved' | 'executed' }>;
  /** Metadata describing how local model routing selected or disambiguated the model for this turn. */
  routingMeta?: MessageRoutingMeta;
  /** Resolved Auto Think decision for this assistant turn (when Auto Think evaluated the prompt). */
  thinkingDecision?: MessageThinkingDecision;
}

export interface ArtifactVersion {
  version: number;
  timestamp: number;
  messageId: string;
  artifact: ParsedArtifact;
  label?: string;
  source?: 'model' | 'edit' | 'restore';
}

export type ThinkingEffort = 'off' | 'minimal' | 'low' | 'medium' | 'high';

export type ThinkingCapabilityMode = 'none' | 'toggle' | 'levels';

export interface ModelThinkingCapability {
  mode: ThinkingCapabilityMode;
  /** Exact ordered effort levels accepted by this model (empty when mode !== 'levels'). */
  levels: ThinkingEffort[];
  /** Sensible default effort level for this model. */
  defaultLevel: ThinkingEffort;
  /** Whether thinking can be turned completely off on this model. */
  canDisable: boolean;
}

export type AutoThinkClassifierMode = 'auto' | 'active_model' | 'decision_model' | 'heuristic';
export type AutoThinkSensitivity = 'conservative' | 'balanced' | 'thorough';

export interface MessageThinkingDecision {
  mode: 'auto' | 'manual';
  capabilityMode: ModelThinkingCapability['mode'];
  thinkEnabled: boolean;
  level: ThinkingEffort;
  score?: number;
  reason?: string;
  source?:
    | 'active_model'
    | 'decision_model'
    | 'heuristic'
    | 'explicit_override'
    | 'mode_floor'
    | 'voice_cap'
    | 'modifier'
    | 'fast_path';
  latencyMs?: number;
}

export interface OllamaModelInfo {
  name: string;
  sizeBytes: number;
  parameterSize: string;
  quantization: string;
  family: string;
  modifiedAt?: string;
  isVision?: boolean;
  isReasoning?: boolean;
  supportsThinking?: boolean;
  thinkingCapability?: ModelThinkingCapability;
  isEmbedding?: boolean;
  contextLength?: number;
  provider?: LlmProviderKind;
}

export interface RunningOllamaModel {
  name: string;
  sizeBytes: number;
  sizeVramBytes: number;
  expiresAt?: string;
  digest?: string;
}

export type SystemPreset = 'standard' | 'custom' | 'vibe_coder' | 'architect' | 'ui_designer' | 'reviewer';

export type LlmProviderKind = 'ollama' | 'cloud' | 'openai';

export type CloudProviderId =
  | 'gemini'
  | 'openai'
  | 'anthropic'
  | 'openrouter'
  | 'groq'
  | 'deepseek'
  | 'mistral'
  | 'xai'
  | 'together'
  | 'custom_cloud';

export interface CloudProviderStatus {
  id: CloudProviderId;
  label: string;
  shortLabel: string;
  protocol: 'gemini' | 'anthropic' | 'openai';
  envVar: string;
  configured: boolean;
  defaultBaseUrl: string;
  description: string;
  supportsEmbeddings: boolean;
  curatedModels: Array<{
    id: string;
    parameterSize: string;
    family: string;
    isVision?: boolean;
    isReasoning?: boolean;
    isEmbedding?: boolean;
    contextLength?: number;
  }>;
}

export type OpenAiProviderPreset =
  | 'lmstudio'
  | 'llamacpp'
  | 'vllm'
  | 'mlx'
  | 'openrouter'
  | 'custom';

export type DecisionModelId =
  | ''
  | 'gemini-decision-2'
  | 'gemini-decision-1'
  | `ollama:${string}`;

export type RoutingAmbiguityPolicy = 'ask_user' | 'fallback_active' | 'prefer_stronger';

export interface MessageRoutingMeta {
  task: 'chat' | 'coding' | 'reasoning' | 'fast' | 'vision';
  targetModel: string;
  activeModel: string;
  decisionModel?: DecisionModelId | 'heuristic';
  confidence?: number;
  margin?: number;
  wasAmbiguous?: boolean;
  resolution?: 'confident' | 'user_selected' | 'fallback_active' | 'prefer_stronger' | 'default';
  reason?: string;
}

export interface ModelRoutingConfig {
  /** Whether local model routing is active. */
  enabled?: boolean;
  /** Specified decision model (`ollama:<local-model>`, `gemini-decision-2`, `gemini-decision-1`, or `''` for local heuristics). */
  decisionModel?: DecisionModelId;
  /** Faster/smaller local model for quick lookups, titles, follow-ups, and compaction. */
  fastModel?: string;
  /** Specialized coding local model for file edits, debugging, and coding sub-agents. */
  codingModel?: string;
  /** Deep reasoning/analysis local model for math, architecture, and complex analysis. */
  reasoningModel?: string;
  /** Vision-capable local model for `read_image` and image-attached turns. */
  visionModel?: string;
  /** Minimum top probability (0.35-0.90, default 0.55) required to auto-route without ambiguity. */
  confidenceThreshold?: number;
  /** Minimum probability gap `p1 - p2` (0.02-0.30, default 0.12) before two options count as tied/ambiguous. */
  tieMargin?: number;
  /** How to resolve ties or low-confidence ambiguities cleanly. */
  ambiguityPolicy?: RoutingAmbiguityPolicy;
}

export interface ModelProfile {
  id: string;
  name: string;
  description: string;
  instructions: string;
  defaultModel?: string;
  temperature: number;
  agentMode: boolean;
  thinkEnabled: boolean;
  autoThink?: boolean;
  builtIn?: boolean;
}

export interface MemoryEntry {
  id: string;
  scope: 'global' | 'session';
  sessionId?: string;
  title: string;
  content: string;
  createdAt: number;
  updatedAt: number;
  source: 'user' | 'model';
}

export interface SkillEntry {
  id: string;
  /** Kebab-case identifier used for /slug invocation and read_skill(name). */
  slug: string;
  name: string;
  description: string;
  instructions: string;
  enabled: boolean;
  /** When true, full instructions are injected directly into every prompt; otherwise loaded on demand via read_skill or /slug. */
  alwaysActive?: boolean;
  builtIn?: boolean;
  source: 'builtin' | 'user' | 'imported' | 'model';
  createdAt: number;
  updatedAt: number;
}

export interface McpServerConfig {
  id: string;
  name: string;
  transport: 'stdio' | 'http';
  enabled: boolean;
  /** For stdio servers: executable command (e.g. "npx", "python3", "node"). */
  command?: string;
  /** For stdio servers: argument list (never passed through a shell). */
  args?: string[];
  /** Optional environment variables for stdio servers. */
  env?: Record<string, string>;
  /** For HTTP/SSE MCP servers: endpoint URL (e.g. "http://127.0.0.1:8081/mcp"). */
  url?: string;
  /** Optional custom HTTP headers (e.g. Authorization). */
  headers?: Record<string, string>;
  /** When true, tools from this MCP server run without prompting for per-call approval. */
  autoApprove?: boolean;
}

export interface McpToolDescriptor {
  serverId: string;
  serverName: string;
  /** Original tool name on the MCP server. */
  originalName: string;
  /** Namespaced tool name exposed to the LLM (`mcp__<server>__<tool>`). */
  namespacedName: string;
  description: string;
  inputSchema: {
    type?: string;
    properties?: Record<string, Record<string, unknown>>;
    required?: string[];
  };
  autoApprove?: boolean;
}

export type SandboxMode = 'off' | 'workspace-write' | 'read-only';

export type VoiceTtsProvider = 'browser' | 'local';
export type VoiceSttProvider = 'browser' | 'local';
export type LocalTtsPreset =
  | 'ollama'
  | 'kokoro'
  | 'speaches'
  | 'orpheus'
  | 'piper'
  | 'mlx_audio'
  | 'custom';
export type LocalSttPreset = 'ollama' | 'speaches' | 'whispercpp' | 'mlx_audio' | 'custom';

export interface VoiceSettings {
  /** Which TTS engine reads replies aloud ('local' OpenAI-compatible audio server or 'browser' Web Speech). */
  ttsProvider: VoiceTtsProvider;
  /** Local TTS server preset for quick endpoint/model/voice defaults. */
  ttsPreset: LocalTtsPreset;
  /** Local OpenAI-compatible TTS base URL (e.g. http://127.0.0.1:8880/v1). */
  ttsEndpoint: string;
  /** Local TTS model name (e.g. kokoro, tts-1, orpheus). */
  ttsModel: string;
  /** Voice ID for the local TTS model (e.g. af_heart, af_bella, tara, alloy). */
  ttsVoice: string;
  /** Speech playback speed multiplier (0.75 - 1.5). */
  ttsSpeed: number;
  /** Optional browser SpeechSynthesis voice URI/name when using browser speech. */
  browserVoiceName?: string;
  /** Automatically fall back to browser speech if the local TTS server is offline. */
  fallbackToBrowserTts: boolean;
  /** Which STT engine captures speech in Voice Chat ('browser' Web Speech or 'local' Whisper API). */
  sttProvider: VoiceSttProvider;
  /** Local STT server preset. */
  sttPreset: LocalSttPreset;
  /** Local OpenAI-compatible STT base URL (e.g. http://127.0.0.1:8000/v1). */
  sttEndpoint: string;
  /** Local STT model name (e.g. whisper-1, Systran/faster-whisper-small). */
  sttModel: string;
  /** Hands-free auto-listen after assistant finishes speaking in Voice Chat. */
  voiceChatAutoListen: boolean;
  /** Automatically keep replies concise and conversational during Voice Chat. */
  voiceChatConciseReplies: boolean;
  /** Interrupt assistant TTS automatically when you start speaking (barge-in). */
  voiceChatBargeIn: boolean;
  /** Automatically submit utterance after detecting a natural pause (VAD auto-send). */
  voiceChatVadAutoSend: boolean;
  /** Pause duration in milliseconds before VAD auto-sends (600 - 3000ms). */
  voiceChatVadSilenceMs: number;
  /** Mic VAD sensitivity (0.1 = strict / noisy room, 1.0 = very sensitive). */
  voiceChatVadSensitivity: number;
  /** Voice Chat input capture mode ('vad' hands-free auto-send or 'ptt' hold-to-speak push-to-talk). */
  voiceChatInputMode: 'vad' | 'ptt';
  /** Speech-to-text language hint ('auto' or BCP-47 / ISO-639-1 tag such as 'en', 'es', 'ja'). */
  sttLanguage: string;
  /** Preferred audio input (microphone) MediaDeviceInfo.deviceId (empty = system default). */
  inputDeviceId?: string;
  /** Preferred audio output (speaker) MediaDeviceInfo.deviceId (empty = system default, applied via setSinkId when supported). */
  outputDeviceId?: string;
  /** Automatically persist Voice Chat turns directly into Foundry's chat history. */
  voiceChatSaveToHistory: boolean;
}

export interface InferenceSettings {
  endpoint: string;
  transport: 'proxy' | 'direct';
  /** Active LLM backend provider ('ollama' default, 'cloud' for server-configured cloud APIs, or 'openai' for local OpenAI-compatible servers). */
  provider?: LlmProviderKind;
  /** Opt-in toggle for cloud providers (off by default so Foundry stays strictly local-first). */
  cloudProvidersEnabled?: boolean;
  /** Selected cloud provider when provider === 'cloud'. */
  cloudProvider?: CloudProviderId;
  /** Optional HTTPS base URL when cloudProvider === 'custom_cloud'. */
  cloudCustomEndpoint?: string;
  /** Optional custom model ID override appended to the active cloud provider's model list. */
  cloudCustomModel?: string;
  /** Enables provider prompt caching breakpoints (e.g. Anthropic cache_control) when using cloud models. */
  promptCachingEnabled?: boolean;
  /** Optional per-session cloud spend cap in USD (0 or undefined = unlimited). */
  cloudSpendLimitUsd?: number;
  /** OS-level command sandbox mode for shell commands and persistent terminals. */
  sandboxMode?: SandboxMode;
  /** Allow outbound network access inside sandboxed commands (default false when sandbox is active). */
  sandboxAllowNetwork?: boolean;
  /** Local OpenAI-compatible base URL (e.g. http://127.0.0.1:1234/v1). */
  openaiEndpoint?: string;
  /** Quick preset label for local OpenAI-compatible server defaults. */
  openaiPreset?: OpenAiProviderPreset;
  /** Managed llama.cpp router mode & models.ini preset settings. */
  llamaCpp?: import('../utils/llamaCppManager').LlamaCppServerConfig;
  /** Optional task-based model overrides (fast, coding, vision). */
  modelRouting?: ModelRoutingConfig;
  /** Local voice model (TTS / STT) & live voice chat configuration. */
  voice?: VoiceSettings;
  /** Optional local & cloud image generation backend settings. */
  imageGen?: import('../utils/imageGen').ImageGenSettings;
  /** Configured Model Context Protocol (MCP) servers (stdio or HTTP). */
  mcpServers?: McpServerConfig[];
  demoMode: boolean;
  agentMode: boolean;
  /** Max tool-calling rounds per turn (`0` = endless / unlimited until task finishes or stopped). */
  maxAgentSteps: number;
  requirePatchApproval: boolean;
  /** Explicit user preference for auto-approving surgical patches (defaults to true). */
  autoApprovePatches?: boolean;
  requireCommandApproval: boolean;
  requireDeleteApproval: boolean;
  /** Persistent allow/deny pattern rules evaluated before prompting for tool approval. */
  approvalRules?: ToolApprovalRule[];
  autoVerifyEnabled: boolean;
  autoVerifyCommand: string;
  autoVerifyMaxRetries: number;
  temperature: number;
  topP: number;
  topK: number;
  numCtx: number;
  maxTokens: number;
  systemPreset: SystemPreset;
  activeProfileId?: string;
  customSystemPrompt: string;
  autoApplyFiles: boolean;
  autoOpenArtifact: boolean;
  embeddingModel: string;
  ragEnabled: boolean;
  ragTopK: number;
  autoCompact: boolean;
  compactThresholdRatio: number;
  memoryEnabled: boolean;
  webToolsEnabled: boolean;
  /** Allow automatic isolated Python 3 execution for quick computations and charts (defaults to true). */
  pythonToolEnabled?: boolean;
  /** Keep startup prompts and tools lean in general chats with no bound folder or workspace files (defaults to true). */
  autoLeanEverydayMode?: boolean;
  thinkEnabled: boolean;
  /** Selected thinking effort level for models that support multiple thinking levels. */
  thinkingLevel?: ThinkingEffort;
  /** Automatically decide whether to think and what thinking depth to use per query (defaults to true). */
  autoThink?: boolean;
  /** Classifier backend used when Auto Think is enabled. */
  autoThinkClassifier?: AutoThinkClassifierMode;
  /** Sensitivity bias for Auto Think complexity thresholds. */
  autoThinkSensitivity?: AutoThinkSensitivity;
  maxThinkingTokens: number;
  /** Show a browser tab ready badge when an agent turn completes while the tab is hidden. */
  notifyOnComplete?: boolean;
  /** Play a gentle chime when a long turn completes while the tab is hidden. */
  notifySoundEnabled?: boolean;
}

export interface StudioSession {
  id: string;
  title: string;
  updatedAt: number;
  pinned?: boolean;
  autoTitled?: boolean;
  manuallyRenamed?: boolean;
  /** Ephemeral temporary chat excluded from localStorage persistence, backups, and Memory. */
  incognito?: boolean;
  /** Origin channel for this session (shows subtle voice badge in sidebar when created from Voice Chat). */
  origin?: 'chat' | 'voice';
  /** Optional parent Project ID for shared instructions & reference files. */
  projectId?: string;
  model: string;
  diskRoot?: string;
  /** Explicitly opt this session into full workspace/coding tools even before files or a folder are added. */
  workspaceToolsForced?: boolean;
  /** Explicit per-session tool-tier override set via /everyday or /developer slash commands. */
  workspaceToolsOverride?: 'everyday' | 'developer';
  /** Files in the linked folder that were left out because of a size or count limit. */
  diskOmittedCount?: number;
  parentSessionId?: string;
  compactedSummary?: string;
  compactedMessageCount?: number;
  compactedAt?: number;
  messages: ChatMessage[];
  /** Inline version branches keyed by versionGroupId for edit/regenerate switching (< 1 / N >). */
  versionGroups?: Record<string, MessageVersionGroup>;
  files: Record<string, WorkspaceFile>;
  artifactVersions: Record<string, ArtifactVersion[]>;
  /** Artifact IDs pinned by the user in the unified Library view. */
  pinnedArtifactIds?: string[];
}

export type RoutineCadence = 'hourly' | 'daily' | 'weekly';

export type RoutineOfflinePolicy = 'queue' | 'skip';

export type RoutineWorkspaceScope = 'none' | 'session' | 'all_readonly';

export type ApprovalRuleTool = 'command' | 'patch' | 'delete' | 'mcp' | 'browser';
export type ApprovalRuleAction = 'allow' | 'deny';
export type ApprovalRuleScope = 'session' | 'persistent';

export interface ToolApprovalRule {
  id: string;
  tool: ApprovalRuleTool;
  pattern: string;
  action: ApprovalRuleAction;
  scope: ApprovalRuleScope;
  createdAt: number;
}

export interface Routine {
  id: string;
  name: string;
  prompt: string;
  cadence: RoutineCadence;
  /** 0-23 (used for daily and weekly schedules). */
  hour: number;
  /** 0-59 (used for hourly, daily, and weekly schedules). */
  minute: number;
  /** 0 (Sun) - 6 (Sat), used when cadence === 'weekly'. */
  dayOfWeek: number;
  /** Optional explicit model name; uses active model when omitted. */
  model?: string;
  enabled: boolean;
  offlinePolicy: RoutineOfflinePolicy;
  /** Controls whether the routine can inspect session workspace files. */
  workspaceScope: RoutineWorkspaceScope;
  /** Target session ID when workspaceScope === 'session'. */
  workspaceSessionId?: string;
  createdAt: number;
  updatedAt: number;
  lastRunAt?: number;
  nextRunAt: number;
  /** Timestamp when a missed/due run was queued while Ollama was offline. */
  queuedAt?: number;
  source: 'user' | 'model';
}

export type RoutineRunStatus = 'running' | 'completed' | 'queued' | 'skipped' | 'error';

export interface RoutineRun {
  id: string;
  routineId: string;
  routineName: string;
  model: string;
  prompt: string;
  trigger: 'scheduled' | 'manual' | 'queued_retry';
  status: RoutineRunStatus;
  startedAt: number;
  completedAt?: number;
  output?: string;
  reason?: string;
}

