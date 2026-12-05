export type ArtifactType = 'react' | 'html' | 'svg' | 'markdown' | 'code' | 'mermaid';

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

export type MessageSegment =
  | { kind: 'text'; text: string }
  | { kind: 'artifact'; artifact: ParsedArtifact }
  | { kind: 'file'; file: ParsedFileOp };

export interface ParsedAssistantPayload {
  thinking: string | null;
  isThinking: boolean;
  segments: MessageSegment[];
  artifacts: ParsedArtifact[];
  files: ParsedFileOp[];
}

export interface WorkspaceFile {
  path: string;
  content: string;
  language: string;
  updatedAt: number;
  createdBy: 'user' | 'model' | 'upload';
  previousContent?: string;
}

export interface UploadedAttachment {
  id: string;
  name: string;
  size: number;
  mimeType: string;
  kind: 'text' | 'image';
  textContent?: string;
  dataUrl?: string;
  base64?: string;
  lineCount?: number;
}

export interface GenerationStats {
  evalCount?: number;
  promptEvalCount?: number;
  tokPerSec?: number;
  ttftMs?: number;
  durationMs?: number;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  attachments?: UploadedAttachment[];
  createdAt: number;
  model?: string;
  stats?: GenerationStats;
  error?: string;
}

export interface ArtifactVersion {
  version: number;
  timestamp: number;
  messageId: string;
  artifact: ParsedArtifact;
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
  contextLength?: number;
}

export type SystemPreset =
  | 'vibe_coder'
  | 'architect'
  | 'ui_designer'
  | 'reviewer'
  | 'custom';

export interface InferenceSettings {
  endpoint: string;
  transport: 'proxy' | 'direct';
  demoMode: boolean;
  temperature: number;
  topP: number;
  topK: number;
  numCtx: number;
  maxTokens: number;
  systemPreset: SystemPreset;
  customSystemPrompt: string;
  autoApplyFiles: boolean;
  autoOpenArtifact: boolean;
}

export interface StudioSession {
  id: string;
  title: string;
  updatedAt: number;
  model: string;
  messages: ChatMessage[];
  files: Record<string, WorkspaceFile>;
  artifactVersions: Record<string, ArtifactVersion[]>;
}
