import type {
  AgentRound,
  AgentToolStep,
  ArtifactType,
  ArtifactVersion,
  AskUserAnswerMap,
  AskUserQuestionItem,
  AskUserRequest,
  ChatMessage,
  ChessboardRenderData,
  GenerationStats,
  InferenceSettings,
  McpServerConfig,
  McpToolDescriptor,
  MemoryEntry,
  ParsedArtifact,
  Routine,
  SandboxMode,
  SkillEntry,
  StreamInterruption,
  SubAgentRunSummary,
  ToolApprovalRule,
  UploadedAttachment,
  WorkspaceFile,
} from '../types/harness';
import { buildChessboardFromToolArgs } from './chessboard';
import {
  createModelBinaryAttachment,
  createModelTextAttachment,
  formatAttachmentSize,
  mergeMessageAttachments,
  sanitizeAttachmentFilename,
} from './chatAttachments';
import {
  readWorkspaceDiskFile,
  runPythonCode,
  type PythonRunResponse,
  type ReadDiskFileResult,
} from './workspaceApi';
import {
  applyDiskChanges,
  describeDiskChanges,
  refreshFromDisk,
  type DiskOpResult,
  type DiskRefresh,
  type WorkspaceDiskAccess,
} from './workspaceDisk';
import { evaluateApprovalRules, extractApprovalTarget } from './approvalRules';
import { coerceToolArguments, parseToolJsonTolerantly } from './toolJsonRepair';
import { collectPythonStagedFiles } from './pythonDataHelpers';
import { resolveEffectiveAgentMaxSteps } from './deepResearch';
import {
  closeTerminalApi,
  fetchRepoMapApi,
  findDefinitionApi,
  findReferencesApi,
  inspectBrowserApi,
  listTerminalsApi,
  readTerminalApi,
  runDiagnosticsApi,
  signalTerminalApi,
  startTerminalApi,
  writeTerminalApi,
} from './harnessAdvancedApi';
import {
  DEFERRED_TOOL_CATALOG,
  DEFERRED_TOOL_NAMES,
  formatSystemPromptDateTime,
  inferArtifactTypeFromContent,
  inferLanguageFromPath,
  isPythonLanguage,
  looksLikePythonCode,
  normalizeArtifactType,
  normalizeLanguage,
  parseAssistantResponse,
  type DeferredToolCatalogEntry,
  type HarnessPromptOptions,
} from './harnessParser';
import {
  buildPatchMismatchExcerpt,
  createPatchedVersion,
  extractArtifactDescription,
} from './artifactVersions';
import { applySurgicalPatch, parseSearchReplaceHunks } from './surgicalPatch';
import { normalizeFilePath } from './workspaceTree';
import type { SemanticSearchHit } from './embeddings';
import type {
  ProxiedWebImageModelResult,
  WebFetchApiResponse,
  WebImageSearchApiResponse,
  WebSearchApiResponse,
  WebSearchRequestOptions,
} from './webApi';
import {
  buildVisualObservationMessage,
  collectSessionImageAttachments,
  findSessionImageAttachment,
  formatSessionAttachmentsManifest,
  MAX_READ_IMAGES_PER_TURN,
  type InspectedImagePayload,
  type SessionImageAttachmentRef,
} from './visionImageTool';
import { createMaxAgentStepsInterruption } from './streamInterruption';
import { findSkillByTarget, type UpsertSkillInput } from './skillStore';
import {
  alreadyRanSameVerifyAfterLastEdit,
  buildAutoVerifyFeedbackMessage,
  formatAutoVerifyStepOutput,
  getAutoVerifyFallbackCommands,
  hasWorkspaceMutationSince,
  isMissingCommandError,
  resolveAutoVerifyPlan,
  verifyWorkspaceStatic,
} from './autoVerify';
import {
  formatRoutineSchedule,
  formatRoutineWorkspaceScope,
  normalizeCadence,
  normalizeOfflinePolicy,
  normalizeWorkspaceScope,
  parseDayOfWeek,
  type RoutineInput,
} from './routineStore';
import {
  buildOllamaMessagesPayload,
  buildPostTurnCachePrefix,
  streamOllamaWireTurn,
  type NativeToolCall,
  type OllamaCachePrefix,
  type OllamaWireMessage,
  type StreamThinkingMeta,
} from './ollamaClient';
import {
  paginateNumberedLines,
  pruneHistoricalToolMessages,
  truncateToolOutputSmart,
  validateToolCallArguments,
  type ToolSchemaDefinition,
} from './contextBudget';
import {
  buildSubAgentDirective,
  detectSubAgentFileConflicts,
  extractSubAgentTrace,
  formatSubAgentBatchReport,
  normalizeSubAgentTasks,
  SUBAGENT_DEFAULT_MAX_STEPS,
  summarizeSubAgentOutput,
} from './subAgents';
import { resolveRoutedModel } from './modelRouting';
import { invokeMcpTool, mcpToolToSchemaDefinition } from './mcpClient';
import { sanitizeShellOutputForModel } from './ansiFormat';
import {
  partitionToolCallBatches,
  runWithConcurrencyLimit,
  ToolLoopGuard,
} from './toolExecutionPlanner';

export const AGENT_TOOL_DEFINITIONS = [
  {
    type: 'function',
    function: {
      name: 'get_current_time',
      description: 'Get current local date, time, weekday, timezone, and ISO timestamp.',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_files',
      description: 'List workspace files with line counts.',
      parameters: {
        type: 'object',
        properties: {
          directory: { type: 'string', description: 'Optional folder prefix' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'find_files',
      description: 'Find workspace files by glob or path substring.',
      parameters: {
        type: 'object',
        properties: {
          pattern: { type: 'string', description: 'Glob (e.g. "*.ts") or path substring' },
          directory: { type: 'string', description: 'Optional folder prefix' },
          max_results: { type: 'number', description: 'Max paths (default 50, max 200)' },
        },
        required: ['pattern'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'read_file',
      description: 'Read a workspace file with line numbers.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Workspace-relative path' },
          start_line: { type: 'number', description: '1-indexed start line' },
          end_line: { type: 'number', description: '1-indexed end line' },
        },
        required: ['path'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'read_artifact',
      description: 'List or read session artifacts.',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Id or "*"' },
          start_line: { type: 'number', description: 'Start line' },
          end_line: { type: 'number', description: 'End line' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'search_code',
      description: 'Search workspace files by text or regex.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Substring or regex' },
          path_filter: { type: 'string', description: 'Path substring or glob filter' },
          case_sensitive: { type: 'boolean', description: 'Default false' },
          max_results: { type: 'number', description: 'Max matches (default 40, max 100)' },
        },
        required: ['query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'semantic_search',
      description: 'Vector semantic search across indexed workspace files.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Natural language query' },
          top_k: { type: 'number', description: 'Top chunks 1-10 (default 5)' },
        },
        required: ['query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'write_file',
      description: 'Create or overwrite a workspace file (not Studio artifacts).',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Workspace path' },
          content: { type: 'string', description: 'Full content' },
        },
        required: ['path', 'content'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'write_artifact',
      description: 'Create/update a Studio artifact.',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'Title' },
          type: {
            type: 'string',
            enum: ['react', 'html', 'svg', 'mermaid', 'latex', 'document', 'markdown', 'code'],
            description: 'Format',
          },
          content: { type: 'string', description: 'Content' },
          id: { type: 'string', description: 'Id' },
          language: { type: 'string', description: 'Lang' },
        },
        required: ['title', 'content'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'patch_file',
      description: 'Replace exact snippet in workspace file.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Path' },
          search: { type: 'string', description: 'Exact lines' },
          replace: { type: 'string', description: 'Replacement' },
        },
        required: ['path', 'search', 'replace'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'patch_artifact',
      description: 'Patch or change artifact format/title.',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Id' },
          search: { type: 'string', description: 'Search' },
          replace: { type: 'string', description: 'Replace' },
          title: { type: 'string', description: 'Title' },
          type: { type: 'string', description: 'Format' },
          language: { type: 'string', description: 'Lang' },
        },
        required: ['id'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'delete_file',
      description: 'Delete a workspace file.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Path' },
        },
        required: ['path'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'attach_file',
      description: 'Attach file in chat (path, artifact_id, or name+content).',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Path' },
          name: { type: 'string', description: 'Name' },
          content: { type: 'string', description: 'Text' },
          artifact_id: { type: 'string', description: 'Artifact ID' },
          mime_type: { type: 'string', description: 'MIME' },
          caption: { type: 'string', description: 'Caption' },
        },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'run_command',
      description: 'Run a shell command in workspace.',
      parameters: {
        type: 'object',
        properties: {
          command: { type: 'string', description: 'Command' },
          timeout_sec: { type: 'number', description: 'Timeout 1-120s' },
        },
        required: ['command'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'run_python',
      description: 'Run Python for math, data, or charts (.png/.svg); chat files auto-stage.',
      parameters: {
        type: 'object',
        properties: {
          code: { type: 'string', description: 'Code' },
          title: { type: 'string', description: 'Label' },
          timeout_sec: { type: 'number', description: '1-30s' },
          input_files: {
            type: 'array',
            items: { type: 'string' },
            description: 'Extra paths',
          },
        },
        required: ['code'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'code_intel',
      description: 'Repo map, diagnostics, definition, or references.',
      parameters: {
        type: 'object',
        properties: {
          action: {
            type: 'string',
            enum: ['repo_map', 'diagnostics', 'definition', 'references'],
            description: 'Op',
          },
          symbol: { type: 'string', description: 'Symbol' },
          path_filter: { type: 'string', description: 'Path filter' },
          max_files: { type: 'number', description: 'repo_map limit (1-200)' },
          run_tsc: { type: 'boolean', description: 'diagnostics tsc (default true)' },
          max_results: { type: 'number', description: 'references limit (1-120)' },
        },
        required: ['action'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'terminal',
      description: 'Persistent PTY terminal.',
      parameters: {
        type: 'object',
        properties: {
          action: {
            type: 'string',
            enum: ['start', 'list', 'read', 'write', 'signal', 'close'],
            description: 'Op',
          },
          id: { type: 'string', description: 'ID' },
          command: { type: 'string', description: 'Start cmd' },
          name: { type: 'string', description: 'Label' },
          input: { type: 'string', description: 'Stdin' },
          since_offset: { type: 'number', description: 'Read offset' },
          tail_lines: { type: 'number', description: 'Tail lines (1-400)' },
          signal: { type: 'string', enum: ['SIGINT', 'SIGTERM', 'SIGKILL'], description: 'Sig' },
        },
        required: ['action'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'inspect_browser',
      description: 'Inspect URL in Chromium (DOM, errors, screenshot).',
      parameters: {
        type: 'object',
        properties: {
          url: { type: 'string', description: 'URL' },
          width: { type: 'number', description: 'W (320-2560)' },
          height: { type: 'number', description: 'H (480-1800)' },
          wait_ms: { type: 'number', description: 'Wait ms (0-8000)' },
          actions: {
            type: 'array',
            description: 'UI steps',
            items: {
              type: 'object',
              properties: {
                type: { type: 'string', enum: ['click', 'fill', 'press', 'wait'] },
                selector: { type: 'string' },
                value: { type: 'string' },
                key: { type: 'string' },
                ms: { type: 'number' },
              },
              required: ['type'],
            },
          },
        },
        required: ['url'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'memory_read',
      description: 'Read memories.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Filter' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'memory_write',
      description: 'Save durable preference or fact.',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'Title' },
          content: { type: 'string', description: 'Fact' },
          scope: {
            type: 'string',
            enum: ['global', 'session'],
            description: 'Scope',
          },
        },
        required: ['title', 'content'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'memory_delete',
      description: 'Delete memory by id/title.',
      parameters: {
        type: 'object',
        properties: {
          target: { type: 'string', description: 'ID/title' },
        },
        required: ['target'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'web_search',
      description: 'Search web or news.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Query' },
          max_results: { type: 'number', description: '1-10 (def 6)' },
          topic: {
            type: 'string',
            enum: ['general', 'news'],
            description: 'Topic',
          },
          recency: {
            type: 'string',
            enum: ['day', 'week', 'month', 'year'],
            description: 'Recency',
          },
        },
        required: ['query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'fetch_url',
      description: 'Fetch public URL as Markdown + images.',
      parameters: {
        type: 'object',
        properties: {
          url: { type: 'string', description: 'URL' },
          max_chars: { type: 'number', description: 'Max chars (def 12000)' },
        },
        required: ['url'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'search_images',
      description: 'Search public web images.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Query' },
          max_results: { type: 'number', description: '1-10 (def 6)' },
        },
        required: ['query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'read_image',
      description: 'Inspect image URL or upload.',
      parameters: {
        type: 'object',
        properties: {
          source: { type: 'string', description: 'URL, name, "attachment:N", "*"' },
        },
        required: ['source'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'compact_context',
      description: 'Summarize older turns.',
      parameters: {
        type: 'object',
        properties: {
          keep_recent: { type: 'number', description: 'Keep 2-12 (def 4)' },
          focus: { type: 'string', description: 'Focus' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'routine_list',
      description: 'List all scheduled Routines.',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'routine_create',
      description: 'Create Routine.',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Name' },
          prompt: { type: 'string', description: 'Prompt' },
          cadence: { type: 'string', enum: ['hourly', 'daily', 'weekly'], description: 'Cadence' },
          hour: { type: 'number', description: '0-23' },
          minute: { type: 'number', description: '0-59' },
          day_of_week: { type: 'string', description: '0-6/day' },
          model: { type: 'string', description: 'Model' },
          offline_policy: { type: 'string', enum: ['queue', 'skip'], description: 'Policy' },
          workspace_scope: {
            type: 'string',
            enum: ['none', 'session', 'all_readonly'],
            description: 'Scope',
          },
          workspace_session_id: { type: 'string', description: 'Session' },
          enabled: { type: 'boolean', description: 'Active' },
        },
        required: ['name', 'prompt', 'cadence'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'routine_update',
      description: 'Edit/toggle Routine.',
      parameters: {
        type: 'object',
        properties: {
          target: { type: 'string', description: 'ID/name' },
          name: { type: 'string', description: 'Name' },
          prompt: { type: 'string', description: 'Prompt' },
          cadence: { type: 'string', enum: ['hourly', 'daily', 'weekly'], description: 'Cadence' },
          hour: { type: 'number', description: '0-23' },
          minute: { type: 'number', description: '0-59' },
          day_of_week: { type: 'string', description: '0-6/day' },
          model: { type: 'string', description: 'Model' },
          offline_policy: { type: 'string', enum: ['queue', 'skip'], description: 'Policy' },
          workspace_scope: {
            type: 'string',
            enum: ['none', 'session', 'all_readonly'],
            description: 'Scope',
          },
          workspace_session_id: { type: 'string', description: 'Session' },
          enabled: { type: 'boolean', description: 'Active' },
        },
        required: ['target'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'routine_delete',
      description: 'Delete Routine.',
      parameters: {
        type: 'object',
        properties: {
          target: { type: 'string', description: 'ID/name' },
        },
        required: ['target'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'read_skill',
      description: 'Load skill ("*" lists).',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Slug/name or "*"' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'write_skill',
      description: 'Create/edit skill.',
      parameters: {
        type: 'object',
        properties: {
          target: { type: 'string', description: 'Slug/name/ID' },
          name: { type: 'string', description: 'Name' },
          slug: { type: 'string', description: 'Slug' },
          description: { type: 'string', description: 'When to apply' },
          instructions: { type: 'string', description: 'Instructions' },
          always_active: { type: 'boolean', description: 'Always on' },
          enabled: { type: 'boolean', description: 'Enabled' },
        },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'delete_skill',
      description: 'Delete skill.',
      parameters: {
        type: 'object',
        properties: {
          target: { type: 'string', description: 'Slug/name/ID' },
        },
        required: ['target'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'spawn_subagents',
      description: 'Run 1-3 parallel isolated sub-agents and return concise reports.',
      parameters: {
        type: 'object',
        properties: {
          tasks: {
            type: 'array',
            description: '1-3 parallel subtasks',
            items: {
              type: 'object',
              properties: {
                role: { type: 'string', description: 'Short label' },
                task: { type: 'string', description: 'Subtask instructions' },
                mode: {
                  type: 'string',
                  enum: ['readonly', 'edit'],
                  description: '"readonly" (default) or "edit"',
                },
                model: { type: 'string', description: 'Model override' },
              },
              required: ['task'],
            },
          },
          role: { type: 'string', description: 'Single-task role' },
          task: { type: 'string', description: 'Single-task prompt' },
          mode: { type: 'string', enum: ['readonly', 'edit'], description: 'Default "readonly"' },
          model: { type: 'string', description: 'Model override' },
        },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'ask_user',
      description: 'Ask the user 1-3 brief clarifying questions when requirements are ambiguous.',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'Optional heading' },
          questions: {
            type: 'array',
            description: '1-3 clarifying questions',
            items: {
              type: 'object',
              properties: {
                question: { type: 'string', description: 'Question text' },
                options: {
                  type: 'array',
                  description: '2-5 choice labels',
                  items: { type: 'string' },
                },
                multi_select: {
                  type: 'boolean',
                  description: 'Multi-select (default false)',
                },
              },
              required: ['question'],
            },
          },
        },
        required: ['questions'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'generate_image',
      description:
        'Generate a new image or edit an existing attached/generated image using the configured local or cloud image backend.',
      parameters: {
        type: 'object',
        properties: {
          prompt: { type: 'string', description: 'Detailed visual prompt describing the image to generate or edit' },
          negative_prompt: { type: 'string', description: 'Optional elements to avoid' },
          source_image: {
            type: 'string',
            description:
              'Optional reference image to edit ("last", an attached/generated filename, or "attachment:N")',
          },
          strength: {
            type: 'number',
            description: 'Optional edit strength (0.1 to 1.0) for local img2img backends',
          },
          aspect_ratio: {
            type: 'string',
            enum: ['1:1', '16:9', '9:16', '4:3', '3:4', '3:2', '2:3'],
            description: 'Optional aspect ratio (default from settings)',
          },
          steps: { type: 'number', description: 'Optional sampling steps for local diffusion backends' },
          seed: { type: 'number', description: 'Optional deterministic seed' },
        },
        required: ['prompt'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'load_tool',
      description: 'Unlock optional tool ("*" lists).',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Tool name or "*"' },
        },
        required: ['name'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'render_chessboard',
      description: 'Render interactive chessboard in chat from FEN, SAN/UCI moves, or PGN.',
      parameters: {
        type: 'object',
        properties: {
          fen: { type: 'string', description: 'Starting or static FEN (default: start).' },
          moves: { type: 'string', description: 'SAN/UCI moves or PGN to replay.' },
          orientation: {
            type: 'string',
            enum: ['white', 'black'],
            description: 'Perspective (default: white).',
          },
          title: { type: 'string', description: 'Board title.' },
          caption: { type: 'string', description: 'Caption below board.' },
          theme: {
            type: 'string',
            enum: ['classic', 'walnut', 'slate', 'emerald'],
            description: 'Color theme.',
          },
          last_move: { type: 'string', description: 'Last move (e.g. "e2e4").' },
          arrows: {
            type: 'array',
            items: { type: 'string' },
            description: 'Arrows (e.g. ["e2e4","g1f3:green"]).',
          },
          highlights: {
            type: 'array',
            items: { type: 'string' },
            description: 'Squares (e.g. ["e4","f7:red"]).',
          },
        },
      },
    },
  },
];

export function normalizeAskUserQuestions(
  rawArgs: Record<string, unknown>
): { title?: string; questions: AskUserQuestionItem[]; error?: string } {
  const title = typeof rawArgs.title === 'string' && rawArgs.title.trim() ? rawArgs.title.trim().slice(0, 80) : undefined;
  const rawList = Array.isArray(rawArgs.questions)
    ? rawArgs.questions
    : typeof rawArgs.question === 'string' && rawArgs.question.trim()
    ? [{ question: rawArgs.question, options: rawArgs.options, multi_select: rawArgs.multi_select }]
    : [];

  if (rawList.length === 0) {
    return {
      title,
      questions: [],
      error: 'ask_user requires a non-empty "questions" array with 1-3 question objects.',
    };
  }

  const questions: AskUserQuestionItem[] = [];
  for (let i = 0; i < Math.min(3, rawList.length); i++) {
    const item = rawList[i];
    if (typeof item === 'string' && item.trim()) {
      questions.push({
        id: `q${i + 1}`,
        question: item.trim().slice(0, 260),
        allowFreeText: true,
      });
      continue;
    }
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const text = String(rec.question || '').trim();
    if (!text) continue;
    const options = Array.isArray(rec.options)
      ? rec.options
          .map((o) => String(o ?? '').trim())
          .filter(Boolean)
          .slice(0, 6)
      : undefined;
    const rawId = typeof rec.id === 'string' ? rec.id.trim().replace(/[^a-zA-Z0-9_-]/g, '_') : '';
    const id =
      rawId && !questions.some((q) => q.id === rawId) ? rawId.slice(0, 40) : `q${i + 1}`;
    questions.push({
      id,
      question: text.slice(0, 260),
      options: options && options.length > 0 ? options : undefined,
      multiSelect: Boolean(rec.multi_select ?? rec.multiSelect),
      allowFreeText: true,
    });
  }

  if (questions.length === 0) {
    return {
      title,
      questions: [],
      error: 'ask_user received no valid question strings.',
    };
  }

  return { title, questions };
}

export function formatAskUserAnswersForModel(
  questions: AskUserQuestionItem[],
  answers: AskUserAnswerMap | null
): { status: 'completed' | 'rejected'; output: string } {
  if (!answers) {
    return {
      status: 'rejected',
      output: 'User skipped the clarifying questions. Proceed with reasonable defaults and clearly state your assumptions.',
    };
  }
  const lines: string[] = ['User responses to clarifying questions:'];
  let answeredCount = 0;
  for (const q of questions) {
    const ans = (answers[q.id] || '').trim();
    if (ans) answeredCount += 1;
    lines.push(`- ${q.question}\n  Answer: ${ans || '(skipped — use reasonable default)'}`);
  }
  if (answeredCount === 0) {
    return {
      status: 'completed',
      output: 'User skipped answering the questions. Proceed using sensible defaults and note your assumptions.',
    };
  }
  return {
    status: 'completed',
    output: lines.join('\n'),
  };
}

export interface ActiveAgentToolsFilterOptions {
  allowSubAgents?: boolean;
  allowAskUser?: boolean;
  workspaceAccessDisabled?: boolean;
  /** When false (Lean Everyday Mode), hides workspace file & shell tools while keeping artifacts and everyday tools. Defaults to true. */
  workspaceToolsEnabled?: boolean;
  workspaceReadOnly?: boolean;
  disableRunCommand?: boolean;
  pythonToolEnabled?: boolean;
  enableFindFiles?: boolean;
  semanticSearchEnabled?: boolean;
  webToolsEnabled?: boolean;
  searchImagesEnabled?: boolean;
  readImageEnabled?: boolean;
  compactContextEnabled?: boolean;
  memoryEnabled?: boolean;
  routinesEnabled?: boolean;
  hasEnabledSkills?: boolean;
  skillsWriteEnabled?: boolean;
  /** Opt-in image generation tool; strictly omitted (0 tokens) when false. */
  imageGenEnabled?: boolean;
  /** Deferred specialty tools unlocked during this session or turn (e.g. via `load_tool`). */
  unlockedDeferredTools?: Iterable<string>;
  mcpTools?: readonly McpToolDescriptor[];
}

/**
 * Shared filter returning the exact tool definitions sent to the model for a given
 * configuration so both `runLiveOllamaAgentLoop` and the UI context budget meter agree.
 */
export function filterActiveAgentTools(
  options: ActiveAgentToolsFilterOptions
): ToolSchemaDefinition[] {
  const {
    allowSubAgents = false,
    allowAskUser = false,
    workspaceAccessDisabled = false,
    workspaceToolsEnabled = true,
    workspaceReadOnly = false,
    disableRunCommand = false,
    pythonToolEnabled = true,
    enableFindFiles = false,
    semanticSearchEnabled = false,
    webToolsEnabled = false,
    searchImagesEnabled = webToolsEnabled,
    readImageEnabled = false,
    compactContextEnabled = false,
    memoryEnabled = false,
    routinesEnabled = false,
    hasEnabledSkills = false,
    skillsWriteEnabled = false,
    imageGenEnabled = false,
    unlockedDeferredTools,
    mcpTools = [],
  } = options;

  const unlockedDeferredSet = new Set<string>(unlockedDeferredTools || []);

  const builtIns: ToolSchemaDefinition[] = AGENT_TOOL_DEFINITIONS.filter((tool) => {
    const fnName = tool.function.name;
    if (fnName === 'load_tool' && DEFERRED_TOOL_CATALOG.length === 0) return false;
    if (DEFERRED_TOOL_NAMES.has(fnName) && !unlockedDeferredSet.has(fnName)) return false;
    if (fnName === 'spawn_subagents' && !allowSubAgents) return false;
    if (fnName === 'ask_user' && !allowAskUser) return false;
    if (fnName === 'generate_image' && !imageGenEnabled) return false;
    if (fnName === 'run_python' && !pythonToolEnabled) return false;
    if (
      workspaceAccessDisabled &&
      (fnName === 'list_files' ||
        fnName === 'find_files' ||
        fnName === 'read_file' ||
        fnName === 'read_artifact' ||
        fnName === 'search_code' ||
        fnName === 'semantic_search' ||
        fnName === 'code_intel' ||
        fnName === 'repo_map' ||
        fnName === 'get_diagnostics' ||
        fnName === 'find_definition' ||
        fnName === 'find_references' ||
        fnName === 'write_file' ||
        fnName === 'write_artifact' ||
        fnName === 'patch_file' ||
        fnName === 'patch_artifact' ||
        fnName === 'delete_file' ||
        fnName === 'run_command' ||
        fnName === 'terminal' ||
        fnName === 'start_terminal' ||
        fnName === 'list_terminals' ||
        fnName === 'read_terminal' ||
        fnName === 'write_terminal' ||
        fnName === 'stop_terminal' ||
        fnName === 'inspect_browser')
    ) {
      return false;
    }
    if (
      !workspaceToolsEnabled &&
      (fnName === 'list_files' ||
        fnName === 'find_files' ||
        fnName === 'read_file' ||
        fnName === 'search_code' ||
        fnName === 'semantic_search' ||
        fnName === 'code_intel' ||
        fnName === 'repo_map' ||
        fnName === 'get_diagnostics' ||
        fnName === 'find_definition' ||
        fnName === 'find_references' ||
        fnName === 'write_file' ||
        fnName === 'patch_file' ||
        fnName === 'delete_file' ||
        fnName === 'run_command' ||
        fnName === 'terminal' ||
        fnName === 'start_terminal' ||
        fnName === 'list_terminals' ||
        fnName === 'read_terminal' ||
        fnName === 'write_terminal' ||
        fnName === 'stop_terminal' ||
        fnName === 'inspect_browser')
    ) {
      return false;
    }
    if (
      workspaceReadOnly &&
      (fnName === 'write_file' ||
        fnName === 'write_artifact' ||
        fnName === 'patch_file' ||
        fnName === 'patch_artifact' ||
        fnName === 'delete_file' ||
        fnName === 'run_command' ||
        fnName === 'terminal' ||
        fnName === 'start_terminal' ||
        fnName === 'write_terminal' ||
        fnName === 'stop_terminal' ||
        fnName === 'inspect_browser')
    ) {
      return false;
    }
    if (
      disableRunCommand &&
      (fnName === 'run_command' ||
        fnName === 'terminal' ||
        fnName === 'start_terminal' ||
        fnName === 'list_terminals' ||
        fnName === 'read_terminal' ||
        fnName === 'write_terminal' ||
        fnName === 'stop_terminal' ||
        fnName === 'inspect_browser')
    ) {
      return false;
    }
    if (!enableFindFiles && fnName === 'find_files') return false;
    if (!semanticSearchEnabled && fnName === 'semantic_search') return false;
    if (!webToolsEnabled && (fnName === 'web_search' || fnName === 'fetch_url' || fnName === 'search_images')) {
      return false;
    }
    if (fnName === 'search_images' && !searchImagesEnabled) return false;
    if (fnName === 'read_image' && !readImageEnabled) return false;
    if (!compactContextEnabled && fnName === 'compact_context') return false;
    if (
      !memoryEnabled &&
      (fnName === 'memory_read' || fnName === 'memory_write' || fnName === 'memory_delete')
    ) {
      return false;
    }
    if (
      !routinesEnabled &&
      (fnName === 'routine_list' ||
        fnName === 'routine_create' ||
        fnName === 'routine_update' ||
        fnName === 'routine_delete')
    ) {
      return false;
    }
    if (fnName === 'read_skill' && !hasEnabledSkills) return false;
    if ((fnName === 'write_skill' || fnName === 'delete_skill') && !skillsWriteEnabled) {
      return false;
    }
    return true;
  });

  if (mcpTools.length === 0) return builtIns;
  return [...builtIns, ...mcpTools.map(mcpToolToSchemaDefinition)];
}

/**
 * Resolves a requested tool name or short description fragment to a cataloged
 * deferred tool entry. Exact matches win; otherwise returns the unique substring match.
 */
export function resolveDeferredToolEntry(rawName: string): DeferredToolCatalogEntry | undefined {
  const clean = rawName.trim().toLowerCase();
  if (!clean || clean === '*' || clean === 'all') return undefined;
  const exact = DEFERRED_TOOL_CATALOG.find((entry) => entry.name.toLowerCase() === clean);
  if (exact) return exact;
  const matches = DEFERRED_TOOL_CATALOG.filter(
    (entry) =>
      entry.name.toLowerCase().includes(clean) || entry.summary.toLowerCase().includes(clean)
  );
  return matches.length === 1 ? matches[0] : undefined;
}

function extractRequestedDeferredToolTokens(args: Record<string, unknown> | undefined): string[] {
  if (!args) return [];
  const rawNames = args.names;
  if (Array.isArray(rawNames)) {
    return rawNames.map((item) => String(item ?? '').trim()).filter(Boolean);
  }
  const single = args.name ?? args.tool ?? args.tool_name;
  if (Array.isArray(single)) {
    return single.map((item) => String(item ?? '').trim()).filter(Boolean);
  }
  if (typeof single === 'string' && single.trim()) {
    return single
      .split(',')
      .map((part) => part.trim())
      .filter(Boolean);
  }
  return [];
}

/**
 * Scans prior conversation messages so any deferred tool unlocked (or invoked directly)
 * earlier in the session remains unlocked on follow-up turns without another `load_tool` call.
 */
export function collectUnlockedDeferredToolsFromMessages(
  messages: readonly ChatMessage[]
): string[] {
  const unlocked = new Set<string>();
  for (const msg of messages) {
    const steps = msg.agentSteps;
    if (!steps || steps.length === 0) continue;
    for (const step of steps) {
      if (DEFERRED_TOOL_NAMES.has(step.name)) {
        unlocked.add(step.name);
        continue;
      }
      if (step.name === 'load_tool' && step.status === 'completed') {
        const tokens = extractRequestedDeferredToolTokens(step.arguments);
        for (const token of tokens) {
          const entry = resolveDeferredToolEntry(token);
          if (entry) {
            unlocked.add(entry.name);
          }
        }
      }
    }
  }
  return Array.from(unlocked);
}

/**
 * Formats a concise human-readable usage summary for a newly unlocked deferred tool
 * so the model can invoke it accurately right after calling `load_tool`.
 */
export function formatDeferredToolUsageSummary(toolName: string): string {
  const def = AGENT_TOOL_DEFINITIONS.find((t) => t.function.name === toolName);
  if (!def) return `${toolName}`;
  const props = (def.function.parameters?.properties || {}) as Record<
    string,
    { type?: string; enum?: string[]; description?: string } | undefined
  >;
  const required = new Set(def.function.parameters?.required || []);
  const lines = [`${def.function.name}: ${def.function.description}`];
  const paramEntries = Object.entries(props).filter(([, spec]) => Boolean(spec));
  if (paramEntries.length > 0) {
    lines.push('Parameters:');
    for (const [paramName, spec] of paramEntries) {
      if (!spec) continue;
      const typeLabel =
        spec.enum && spec.enum.length > 0
          ? spec.enum.join(' | ')
          : spec.type || 'any';
      const reqLabel = required.has(paramName) ? ', required' : '';
      const desc = spec.description ? ` — ${spec.description}` : '';
      lines.push(`- ${paramName} (${typeLabel}${reqLabel})${desc}`);
    }
  }
  return lines.join('\n');
}

export interface ParsedToolCall {
  id?: string;
  name: string;
  arguments: Record<string, unknown>;
  parseError?: string;
}

function parseXmlFunctionParameters(body: string): ParsedToolCall | null {
  const fnMatch = body.match(/<function\s*=\s*([a-zA-Z0-9_.-]+)\s*>/i);
  if (!fnMatch) return null;
  const name = fnMatch[1].trim();
  const args: Record<string, unknown> = {};
  const paramRegex = /<parameter\s*=\s*([a-zA-Z0-9_.-]+)\s*>([\s\S]*?)<\/parameter>/gi;
  let pm: RegExpExecArray | null;
  while ((pm = paramRegex.exec(body)) !== null) {
    const key = pm[1].trim();
    const rawVal = pm[2].replace(/^\n/, '').replace(/\n$/, '');
    args[key] = rawVal;
  }
  return { name, arguments: args };
}

export function parseXmlToolCalls(text: string): ParsedToolCall[] {
  const calls: ParsedToolCall[] = [];
  const regex = /<tool_call>\s*([\s\S]*?)\s*<\/tool_call>/g;
  let m: RegExpExecArray | null;
  while ((m = regex.exec(text)) !== null) {
    const body = m[1];
    const parsedJson = parseToolJsonTolerantly(body);
    if (
      parsedJson.ok &&
      parsedJson.value &&
      typeof parsedJson.value === 'object' &&
      !Array.isArray(parsedJson.value) &&
      typeof (parsedJson.value as { name?: unknown }).name === 'string'
    ) {
      const record = parsedJson.value as { name: string; arguments?: unknown };
      const coerced = coerceToolArguments(record.arguments);
      if (coerced.ok) {
        calls.push({
          name: record.name,
          arguments: coerced.arguments,
        });
      } else {
        calls.push({
          name: record.name,
          arguments: {},
          parseError: coerced.error,
        });
      }
      continue;
    }

    // Fall through to XML <function=...> / <parameter=...> format (Qwen3.5 / Qwen3-Coder)
    const xmlFn = parseXmlFunctionParameters(body);
    if (xmlFn) {
      calls.push(xmlFn);
      continue;
    }
    if (!parsedJson.ok && body.trim()) {
      const hintedName = body.match(/["']name["']\s*:\s*["']([^"']+)["']/)?.[1]?.trim() || 'tool_call';
      calls.push({
        name: hintedName,
        arguments: {},
        parseError: parsedJson.error,
      });
    }
  }
  return calls;
}

export function normalizeNativeToolCall(raw: NativeToolCall): ParsedToolCall {
  const coerced = coerceToolArguments(raw.function.arguments);
  return {
    ...(raw.id ? { id: raw.id } : {}),
    name: raw.function.name,
    arguments: coerced.ok ? coerced.arguments : {},
    ...(!coerced.ok ? { parseError: coerced.error } : {}),
  };
}

/**
 * Strips completed or in-progress <tool_call> blocks from assistant prose so raw JSON
 * tool-call payloads do not clutter the chat message while streaming.
 */
export function stripStreamingToolCallMarkup(text: string): string {
  if (!text.includes('<tool_call>')) return text;
  return text
    .replace(/<tool_call>[\s\S]*?(?:<\/tool_call>|$)/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trimEnd();
}

const STREAMING_CODE_PREVIEW_MAX_CHARS = 12_000;

export function clipStreamingCodePreview(
  raw: string,
  maxChars = STREAMING_CODE_PREVIEW_MAX_CHARS
): string {
  const normalized = raw.replace(/^\n/, '');
  if (normalized.length <= maxChars) return normalized;
  return `... [earlier lines] ...\n${normalized.slice(-maxChars)}`;
}

function readPartialJsonString(
  raw: string,
  quoteIdx: number
): { value: string; nextIdx: number; closed: boolean } {
  let out = '';
  let i = quoteIdx + 1;
  while (i < raw.length) {
    const ch = raw[i];
    if (ch === '"') {
      return { value: out, nextIdx: i + 1, closed: true };
    }
    if (ch === '\\') {
      if (i + 1 >= raw.length) {
        return { value: out, nextIdx: raw.length, closed: false };
      }
      const esc = raw[i + 1];
      if (esc === 'n') {
        out += '\n';
        i += 2;
      } else if (esc === 'r') {
        out += '\r';
        i += 2;
      } else if (esc === 't') {
        out += '\t';
        i += 2;
      } else if (esc === 'b') {
        out += '\b';
        i += 2;
      } else if (esc === 'f') {
        out += '\f';
        i += 2;
      } else if (esc === '"' || esc === '\\' || esc === '/') {
        out += esc;
        i += 2;
      } else if (esc === 'u') {
        const hex = raw.slice(i + 2, i + 6);
        if (hex.length < 4) {
          return { value: out, nextIdx: raw.length, closed: false };
        }
        const code = Number.parseInt(hex, 16);
        if (Number.isFinite(code)) {
          out += String.fromCharCode(code);
        } else {
          out += `\\u${hex}`;
        }
        i += 6;
      } else {
        out += esc;
        i += 2;
      }
      continue;
    }
    out += ch;
    i += 1;
  }
  return { value: out, nextIdx: raw.length, closed: false };
}

function extractPartialJsonFields(
  rawBody: string,
  hasExplicitFallbackName: boolean
): {
  topLevelName?: string;
  fields: Record<string, unknown>;
} {
  const fields: Record<string, unknown> = {};
  let topLevelName: string | undefined;
  let argumentsDepth: number | null = null;
  const stack: Array<{
    type: 'object' | 'array';
    expectKey: boolean;
    expectColon: boolean;
    pendingKey?: string;
  }> = [];

  let i = 0;
  while (i < rawBody.length) {
    const ch = rawBody[i];
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
      i += 1;
      continue;
    }

    const cur = stack[stack.length - 1];
    if (ch === '"') {
      const str = readPartialJsonString(rawBody, i);
      i = str.nextIdx;
      if (cur && cur.type === 'object') {
        if (cur.expectKey) {
          if (!str.closed) break;
          cur.pendingKey = str.value;
          cur.expectKey = false;
          cur.expectColon = true;
        } else if (cur.pendingKey && !cur.expectColon) {
          const depth = stack.length;
          if (depth === 1 && !hasExplicitFallbackName && cur.pendingKey === 'name') {
            topLevelName = str.value;
          } else if (
            (argumentsDepth !== null && depth === argumentsDepth) ||
            (argumentsDepth === null && depth === 1)
          ) {
            fields[cur.pendingKey] = str.value;
          }
          cur.pendingKey = undefined;
          if (!str.closed) break;
        }
      }
      if (!str.closed) break;
      continue;
    }

    if (ch === ':') {
      if (cur && cur.type === 'object') {
        cur.expectColon = false;
      }
      i += 1;
      continue;
    }

    if (ch === '{') {
      if (
        cur &&
        cur.type === 'object' &&
        !cur.expectColon &&
        cur.pendingKey === 'arguments' &&
        stack.length === 1 &&
        !hasExplicitFallbackName
      ) {
        argumentsDepth = 2;
      }
      stack.push({ type: 'object', expectKey: true, expectColon: false });
      i += 1;
      continue;
    }

    if (ch === '}') {
      stack.pop();
      const parent = stack[stack.length - 1];
      if (parent && parent.type === 'object') {
        parent.pendingKey = undefined;
      }
      i += 1;
      continue;
    }

    if (ch === '[') {
      stack.push({ type: 'array', expectKey: false, expectColon: false });
      i += 1;
      continue;
    }

    if (ch === ']') {
      stack.pop();
      const parent = stack[stack.length - 1];
      if (parent && parent.type === 'object') {
        parent.pendingKey = undefined;
      }
      i += 1;
      continue;
    }

    if (ch === ',') {
      if (cur && cur.type === 'object') {
        cur.expectKey = true;
        cur.expectColon = false;
        cur.pendingKey = undefined;
      }
      i += 1;
      continue;
    }

    if (cur && cur.type === 'object' && cur.pendingKey && !cur.expectColon) {
      let end = i;
      while (
        end < rawBody.length &&
        rawBody[end] !== ',' &&
        rawBody[end] !== '}' &&
        rawBody[end] !== ']' &&
        rawBody[end] !== ' ' &&
        rawBody[end] !== '\n' &&
        rawBody[end] !== '\r' &&
        rawBody[end] !== '\t'
      ) {
        end += 1;
      }
      const token = rawBody.slice(i, end);
      const depth = stack.length;
      const inTargetDepth =
        (argumentsDepth !== null && depth === argumentsDepth) ||
        (argumentsDepth === null && depth === 1);
      if (inTargetDepth) {
        if (token === 'true') fields[cur.pendingKey] = true;
        else if (token === 'false') fields[cur.pendingKey] = false;
        else if (/^-?\d+(?:\.\d+)?$/.test(token)) fields[cur.pendingKey] = Number(token);
      }
      cur.pendingKey = undefined;
      i = Math.max(end, i + 1);
      continue;
    }

    i += 1;
  }

  return { topLevelName, fields };
}

function buildWriteStreamingPreview(
  name: string,
  args: Record<string, unknown>
): { streamingOutput?: string; liveProgress?: string } {
  if (name === 'write_file' || name === 'write_artifact') {
    const content = typeof args.content === 'string' ? args.content : '';
    if (content.length > 0) {
      const normalized = content.replace(/^\n/, '');
      const lineCount = Math.max(1, normalized.split('\n').length);
      return {
        streamingOutput: clipStreamingCodePreview(normalized),
        liveProgress: `writing ~${lineCount} ${lineCount === 1 ? 'line' : 'lines'}...`,
      };
    }
    return {};
  }

  if (name === 'patch_file' || name === 'patch_artifact') {
    const raw =
      typeof args.replace === 'string' && args.replace.length > 0
        ? args.replace
        : typeof args.patch === 'string' && args.patch.length > 0
        ? args.patch
        : typeof args.search === 'string' && args.search.length > 0
        ? args.search
        : '';
    if (raw.length > 0) {
      const normalized = raw.replace(/^\n/, '');
      const lineCount = Math.max(1, normalized.split('\n').length);
      return {
        streamingOutput: clipStreamingCodePreview(normalized),
        liveProgress: `patching (~${lineCount} ${lineCount === 1 ? 'line' : 'lines'})...`,
      };
    }
    return {};
  }

  return {};
}

function extractStreamingPatchPreview(rawContent: string, fallbackReplace?: string): string {
  if (fallbackReplace && fallbackReplace.trim()) {
    return clipStreamingCodePreview(fallbackReplace);
  }
  const replaceIdx = rawContent.lastIndexOf('=======');
  if (replaceIdx >= 0) {
    const tail = rawContent
      .slice(replaceIdx + 7)
      .replace(/\n>>>>>>>\s*REPLACE[\s\S]*$/i, '')
      .replace(/^\r?\n/, '');
    if (tail.length > 0) return clipStreamingCodePreview(tail);
  }
  if (rawContent.trim().length > 0) {
    return clipStreamingCodePreview(rawContent);
  }
  return '';
}

function extractPartialXmlToolCallArgs(
  rawBody: string,
  fallbackName?: string
): {
  name: string;
  arguments: Record<string, unknown>;
  streamingOutput?: string;
} {
  const xmlFnMatch = rawBody.match(/<function\s*=\s*([a-zA-Z0-9_.-]+)\s*>/i);
  if (xmlFnMatch) {
    const name = xmlFnMatch[1].trim() || fallbackName || 'tool_call';
    const args: Record<string, unknown> = {};
    const paramRegex = /<parameter\s*=\s*([a-zA-Z0-9_.-]+)\s*>([\s\S]*?)(?:<\/parameter>|$)/gi;
    let pm: RegExpExecArray | null;
    while ((pm = paramRegex.exec(rawBody)) !== null) {
      const key = pm[1].trim();
      const rawParamBody = pm[2];
      const val = rawParamBody.replace(/^\n/, '').replace(/\n$/, '');
      if (
        key === 'content' ||
        key === 'replace' ||
        key === 'patch' ||
        key === 'instructions' ||
        key === 'search'
      ) {
        args[key] = rawParamBody.replace(/^\n/, '');
      } else if (val.trim()) {
        args[key] = val.trim();
      }
    }
    const preview = buildWriteStreamingPreview(name, args);
    if (preview.liveProgress) {
      args._liveProgress = preview.liveProgress;
    } else if (typeof args.instructions === 'string' && args.instructions.length > 0) {
      const lineCount = Math.max(1, args.instructions.split('\n').length);
      args._liveProgress = `writing ~${lineCount} ${lineCount === 1 ? 'line' : 'lines'}...`;
    } else {
      args._liveProgress = 'streaming arguments...';
    }
    return {
      name,
      arguments: args,
      ...(preview.streamingOutput ? { streamingOutput: preview.streamingOutput } : {}),
    };
  }

  const parsedJson = extractPartialJsonFields(rawBody, Boolean(fallbackName));
  const name = parsedJson.topLevelName?.trim() || fallbackName || 'tool_call';
  const args: Record<string, unknown> = { ...parsedJson.fields };

  const preview = buildWriteStreamingPreview(name, args);
  if (preview.liveProgress) {
    args._liveProgress = preview.liveProgress;
  } else if (typeof args.instructions === 'string' && args.instructions.length > 0) {
    const lineCount = Math.max(1, args.instructions.split('\n').length);
    args._liveProgress = `writing ~${lineCount} ${lineCount === 1 ? 'line' : 'lines'}...`;
  } else {
    args._liveProgress = 'streaming arguments...';
  }

  return {
    name,
    arguments: args,
    ...(preview.streamingOutput ? { streamingOutput: preview.streamingOutput } : {}),
  };
}

/**
 * Extracts live in-progress AgentToolSteps while a model turn is still streaming:
 * - Native Ollama / OpenAI / Cloud tool_calls emitted mid-stream
 * - Closed or partially streamed <tool_call>{...} or <tool_call><function=...> payloads
 * - In-progress <foundry_file> / <foundry_patch> / <artifact> tags written directly in text
 * - Silent native tool-call buffering by Ollama after thinking/prose (`bufferingToolCall`)
 */
export function extractStreamingToolSteps(
  accumulatedText: string,
  nativeToolCalls: NativeToolCall[] | undefined,
  turnIndex: number,
  bufferingToolCall = false
): AgentToolStep[] {
  const live: AgentToolStep[] = [];

  if (nativeToolCalls && nativeToolCalls.length > 0) {
    nativeToolCalls.forEach((raw, idx) => {
      const normalized = normalizeNativeToolCall(raw);
      let args: Record<string, unknown> = { ...normalized.arguments };
      let streamingOutput: string | undefined;
      if (
        (Object.keys(args).length === 0 || normalized.parseError) &&
        typeof raw.function.arguments === 'string' &&
        raw.function.arguments.trim().length > 0
      ) {
        const partial = extractPartialXmlToolCallArgs(raw.function.arguments, normalized.name);
        args = { ...partial.arguments, ...args };
        streamingOutput = partial.streamingOutput;
      }
      const preview = buildWriteStreamingPreview(normalized.name, args);
      if (preview.streamingOutput) {
        streamingOutput = preview.streamingOutput;
      }
      if (
        (normalized.name === 'write_file' || normalized.name === 'write_artifact') &&
        typeof args.content === 'string' &&
        args.content.length > 0
      ) {
        const isPartial =
          Boolean(normalized.parseError) || Object.keys(normalized.arguments).length === 0;
        const lines = Math.max(1, args.content.replace(/^\n/, '').split('\n').length);
        args._liveProgress = isPartial
          ? preview.liveProgress || `writing ~${lines} ${lines === 1 ? 'line' : 'lines'}...`
          : `writing ${lines} ${lines === 1 ? 'line' : 'lines'}...`;
      } else if (normalized.name === 'patch_file' || normalized.name === 'patch_artifact') {
        args._liveProgress = preview.liveProgress || args._liveProgress || 'preparing patch...';
      }
      live.push({
        id: `stream-native-${turnIndex}-${idx}`,
        name: normalized.name,
        arguments: args,
        status: 'running',
        ...(streamingOutput ? { streamingOutput } : {}),
      });
    });
    return live;
  }

  if (accumulatedText.includes('<tool_call>')) {
    const regex = /<tool_call>\s*([\s\S]*?)(<\/tool_call>|$)/g;
    let m: RegExpExecArray | null;
    let idx = 0;
    while ((m = regex.exec(accumulatedText)) !== null) {
      const body = m[1] || '';
      const isClosed = m[2] === '</tool_call>';
      let parsedCall: {
        name: string;
        arguments: Record<string, unknown>;
        streamingOutput?: string;
      } | null = null;
      if (isClosed) {
        const parsedJson = parseToolJsonTolerantly(body);
        if (
          parsedJson.ok &&
          parsedJson.value &&
          typeof parsedJson.value === 'object' &&
          !Array.isArray(parsedJson.value) &&
          typeof (parsedJson.value as { name?: unknown }).name === 'string'
        ) {
          const record = parsedJson.value as { name: string; arguments?: unknown };
          const coerced = coerceToolArguments(record.arguments);
          parsedCall = {
            name: record.name,
            arguments: coerced.ok ? { ...coerced.arguments } : {},
          };
        } else {
          parsedCall = parseXmlFunctionParameters(body);
        }
      }
      if (!parsedCall) {
        parsedCall = extractPartialXmlToolCallArgs(body);
      } else {
        const preview = buildWriteStreamingPreview(parsedCall.name, parsedCall.arguments);
        if (preview.streamingOutput) {
          parsedCall.streamingOutput = preview.streamingOutput;
        }
        if (
          (parsedCall.name === 'write_file' || parsedCall.name === 'write_artifact') &&
          typeof parsedCall.arguments.content === 'string'
        ) {
          const lines = Math.max(1, parsedCall.arguments.content.split('\n').length);
          parsedCall.arguments._liveProgress = `queued (${lines} ${lines === 1 ? 'line' : 'lines'})`;
        } else if (
          (parsedCall.name === 'patch_file' || parsedCall.name === 'patch_artifact') &&
          preview.liveProgress
        ) {
          parsedCall.arguments._liveProgress = preview.liveProgress;
        }
      }
      live.push({
        id: `stream-xml-${turnIndex}-${idx++}`,
        name: parsedCall.name,
        arguments: parsedCall.arguments,
        status: 'running',
        ...(parsedCall.streamingOutput ? { streamingOutput: parsedCall.streamingOutput } : {}),
      });
    }
    if (live.length > 0) return live;
  }

  if (
    accumulatedText.includes('<artifact') ||
    accumulatedText.includes('<antArtifact') ||
    accumulatedText.includes('<foundry_file') ||
    accumulatedText.includes('<file ') ||
    accumulatedText.includes('<foundry_patch') ||
    accumulatedText.includes('<foundry_artifact_patch') ||
    accumulatedText.includes('<artifact_patch') ||
    accumulatedText.includes('<patch ') ||
    accumulatedText.includes('```')
  ) {
    const parsed = parseAssistantResponse(accumulatedText, { isFinal: false });
    parsed.artifacts.forEach((a, idx) => {
      const lines = a.content ? a.content.split('\n').length : 0;
      live.push({
        id: `stream-artifact-${turnIndex}-${idx}`,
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
    parsed.files.forEach((f, idx) => {
      const lines = f.content ? f.content.split('\n').length : 0;
      live.push({
        id: `stream-file-${turnIndex}-${idx}`,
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
    parsed.patches.forEach((p, idx) => {
      const isArtifact = p.targetType === 'artifact' || Boolean(p.artifactId);
      const patchPreview = p.isStreaming
        ? extractStreamingPatchPreview(
            p.rawContent,
            p.hunks[p.hunks.length - 1]?.replace
          )
        : '';
      live.push({
        id: `stream-patch-${turnIndex}-${idx}`,
        name: isArtifact ? 'patch_artifact' : 'patch_file',
        arguments: {
          ...(isArtifact ? { id: p.artifactId || p.path } : { path: p.path }),
          ...(p.isStreaming ? { _liveProgress: 'streaming patch...' } : {}),
        },
        status: p.isStreaming ? 'running' : 'completed',
        ...(patchPreview ? { streamingOutput: patchPreview } : {}),
      });
    });
  }

  if (live.length === 0 && bufferingToolCall) {
    live.push({
      id: `stream-buffering-${turnIndex}`,
      name: 'preparing_tool_call',
      arguments: {
        _liveProgress: 'streaming tool call arguments...',
      },
      status: 'running',
    });
  }

  return live;
}

export function resolveWriteArtifactSpec(
  args: Record<string, unknown>,
  artifactVersions?: Record<string, ArtifactVersion[]>,
  isStreaming = false
): {
  artifact: ParsedArtifact;
  existing: ReturnType<typeof resolveArtifactVersionEntry>;
} | null {
  const rawId = typeof args.id === 'string' ? args.id.trim() : '';
  const rawTitle = typeof args.title === 'string' ? args.title.trim() : '';
  const rawType = typeof args.type === 'string' ? args.type.trim() : '';
  const rawLang = typeof args.language === 'string' ? args.language.trim() : '';
  const content = String(args.content ?? '').replace(/^\n/, '').replace(/\n$/, '');

  if (!content.trim()) {
    return null;
  }

  const rawExisting = rawId ? resolveArtifactVersionEntry(artifactVersions, rawId) : null;
  const GENERIC_ARTIFACT_ID_RE =
    /^(?:artifact|untitled-artifact|main|app|default|output|document|page|chart|diagram|component|demo)$/i;
  const existing =
    rawExisting &&
    rawTitle &&
    GENERIC_ARTIFACT_ID_RE.test(rawId) &&
    rawExisting.latest.artifact.title.trim().toLowerCase() !== rawTitle.toLowerCase()
      ? null
      : rawExisting;
  const title = rawTitle || existing?.latest.artifact.title || rawId || 'Untitled Artifact';

  let artifactId = existing?.id || '';
  if (!artifactId && rawId && !(rawExisting && GENERIC_ARTIFACT_ID_RE.test(rawId) && rawTitle)) {
    artifactId =
      rawId
        .toLowerCase()
        .replace(/[^a-z0-9_-]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 64) || 'artifact';
  }
  if (!artifactId) {
    const baseSlug =
      title
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 48) || 'artifact';
    const existingVersions = artifactVersions || {};
    const atBase = existingVersions[baseSlug];
    if (
      !atBase ||
      atBase.length === 0 ||
      atBase[atBase.length - 1].artifact.title.trim().toLowerCase() === title.toLowerCase()
    ) {
      artifactId = baseSlug;
    } else {
      let suffix = 2;
      while (existingVersions[`${baseSlug}-${suffix}`]?.length) {
        suffix += 1;
      }
      artifactId = `${baseSlug}-${suffix}`;
    }
  }

  const inferredPython =
    !rawLang && (!rawType || rawType.toLowerCase() === 'code') && looksLikePythonCode(content);
  const inferred =
    !rawType && !rawLang && !inferredPython
      ? inferArtifactTypeFromContent(content, {
          id: rawId,
          title: rawTitle,
          isStreaming,
        })
      : null;
  const effectiveRawType =
    rawType ||
    (inferredPython
      ? 'code'
      : inferred?.type || (!rawLang ? existing?.latest.artifact.type || '' : ''));
  const effectiveRawLang =
    rawLang ||
    (inferredPython
      ? 'python'
      : inferred?.language || (!rawType && existing ? existing.latest.artifact.language : ''));
  const type = normalizeArtifactType(effectiveRawType, effectiveRawLang);
  const language =
    type === 'react' && !effectiveRawLang
      ? 'tsx'
      : type === 'latex' && !effectiveRawLang
      ? 'latex'
      : type === 'html' && !effectiveRawLang
      ? 'html'
      : type === 'svg' && !effectiveRawLang
      ? 'svg'
      : type === 'mermaid' && !effectiveRawLang
      ? 'mermaid'
      : (type === 'markdown' || type === 'document') && !effectiveRawLang
      ? 'markdown'
      : normalizeLanguage(effectiveRawLang || (type === 'code' ? 'tsx' : type)) || 'tsx';

  return {
    artifact: {
      id: artifactId,
      title,
      type,
      language,
      content,
      isStreaming,
    },
    existing,
  };
}

/**
 * Extracts live streaming ParsedArtifact payloads from active `write_artifact` tool steps
 * (native tool calls or `<tool_call>` payloads) so Studio can render artifacts token-by-token
 * while generation is still in flight. Inline `<artifact>` tags are skipped here because
 * `parseAssistantResponse` already handles them directly.
 */
export function extractStreamingArtifactsFromSteps(
  steps: AgentToolStep[],
  existingArtifactVersions?: Record<string, ArtifactVersion[]>
): ParsedArtifact[] {
  const out: ParsedArtifact[] = [];
  for (const step of steps) {
    if (
      step.name !== 'write_artifact' ||
      step.status !== 'running' ||
      step.id.startsWith('stream-artifact-') ||
      step.id.startsWith('demo-stream-artifact-')
    ) {
      continue;
    }
    const args = step.arguments || {};
    const content =
      typeof args.content === 'string' && args.content.length > 0
        ? args.content
        : typeof step.streamingOutput === 'string'
        ? step.streamingOutput
        : '';
    if (!content.trim()) continue;
    const hasIdentity =
      (typeof args.id === 'string' && args.id.trim().length > 0) ||
      (typeof args.title === 'string' && args.title.trim().length > 0);
    if (!hasIdentity && content.trim().length < 24) continue;

    const spec = resolveWriteArtifactSpec(
      { ...args, content },
      existingArtifactVersions,
      true
    );
    if (spec) {
      out.push(spec.artifact);
    }
  }
  return out;
}

export interface CompactContextToolResult {
  compacted: boolean;
  compactedMessageCount: number;
  compactedSummary: string;
  messagesCompacted: number;
  estimatedTokensAfter?: number;
  message: string;
}

/**
 * Matches a workspace path against either a glob pattern (*, **, ?) or a plain case-insensitive substring.
 */
export function matchFilePattern(filePath: string, rawPattern: string): boolean {
  const pattern = rawPattern.trim().replace(/^\/+/, '');
  if (!pattern) return true;
  const cleanPath = normalizeFilePath(filePath);
  const pathLower = cleanPath.toLowerCase();
  const patLower = pattern.toLowerCase();

  if (!/[*?]/.test(patLower)) {
    return pathLower.includes(patLower);
  }

  // Convert glob pattern (*, **, ?) into a regex
  let reStr = '';
  for (let i = 0; i < patLower.length; i++) {
    const ch = patLower[i];
    if (ch === '*') {
      if (patLower[i + 1] === '*') {
        if (patLower[i + 2] === '/') {
          reStr += '(?:.*/)?';
          i += 2;
        } else {
          reStr += '.*';
          i += 1;
        }
      } else {
        reStr += '[^/]*';
      }
    } else if (ch === '?') {
      reStr += '[^/]';
    } else if (/[.+^${}()|[\]\\]/.test(ch)) {
      reStr += `\\${ch}`;
    } else {
      reStr += ch;
    }
  }

  try {
    const fullRegex = new RegExp(`^${reStr}$`, 'i');
    if (fullRegex.test(cleanPath)) return true;
    // Also allow basename-only globs like "*.tsx" to match nested paths
    if (!patLower.includes('/')) {
      const base = cleanPath.split('/').pop() || cleanPath;
      if (fullRegex.test(base)) return true;
    }
    return false;
  } catch {
    return pathLower.includes(patLower);
  }
}

export function resolveArtifactVersionEntry(
  artifactVersions: Record<string, ArtifactVersion[]> | undefined,
  rawTarget: string
): { id: string; versions: ArtifactVersion[]; latest: ArtifactVersion } | null {
  if (!artifactVersions) return null;
  const entries = Object.entries(artifactVersions).filter(([, list]) => list && list.length > 0);
  if (entries.length === 0) return null;

  const target = rawTarget.trim();
  if (!target) {
    if (entries.length === 1) {
      const [id, versions] = entries[0];
      return { id, versions, latest: versions[versions.length - 1] };
    }
    return null;
  }

  if (artifactVersions[target] && artifactVersions[target].length > 0) {
    const versions = artifactVersions[target];
    return { id: target, versions, latest: versions[versions.length - 1] };
  }

  const lower = target.toLowerCase();
  for (const [id, versions] of entries) {
    const latest = versions[versions.length - 1];
    if (
      id.toLowerCase() === lower ||
      (latest.artifact.id || '').toLowerCase() === lower ||
      (latest.artifact.title || '').toLowerCase() === lower
    ) {
      return { id, versions, latest };
    }
  }
  return null;
}

/** May resolve with the outcome of saving to the linked folder. */
export type UpsertFileHandler = (
  path: string,
  content: string,
  previousContent?: string
) => void | Promise<DiskOpResult | void>;
export type DeleteFileHandler = (path: string) => void | Promise<DiskOpResult | void>;

export interface ToolExecutionContext {
  files: Record<string, WorkspaceFile>;
  artifactVersions?: Record<string, ArtifactVersion[]>;
  diskRoot?: string;
  /** Present when a folder is linked, so tools see edits made outside Foundry. */
  disk?: WorkspaceDiskAccess;
  /** When true, file write/patch/delete/command tools are blocked. */
  workspaceReadOnly?: boolean;
  /** When true, all workspace inspection and edit tools are blocked. */
  workspaceAccessDisabled?: boolean;
  /** When true, shell commands are disabled (e.g. during background routines). */
  disableRunCommand?: boolean;
  onUpsertFile: UpsertFileHandler;
  onWriteArtifact?: (artifact: ParsedArtifact) => void;
  onPatchArtifact?: (
    artifactId: string,
    patchedContent: string,
    meta?: { title?: string; type?: ArtifactType; language?: string; lineStart?: number; matchType?: string }
  ) => void;
  execCommand?: (
    command: string,
    files: Record<string, WorkspaceFile>,
    diskRoot?: string,
    options?: {
      timeoutSec?: number;
      onChunk?: (stream: 'stdout' | 'stderr', chunk: string) => void;
      signal?: AbortSignal;
    }
  ) => Promise<{
    exitCode: number;
    stdout: string;
    stderr: string;
  }>;
  execPython?: (
    code: string,
    options?: {
      timeoutSec?: number;
      files?: Record<string, string>;
      signal?: AbortSignal;
    }
  ) => Promise<PythonRunResponse>;
  /** Conversation messages whose uploaded data/text attachments can be auto-staged into run_python. */
  conversationMessages?: readonly ChatMessage[];
  /** Additional attachments produced earlier in the current turn for multi-step run_python reuse. */
  conversationAttachments?: readonly UploadedAttachment[];
  onCommandChunk?: (stream: 'stdout' | 'stderr', chunk: string) => void;
  signal?: AbortSignal;
  requestPatchApproval?: (targetLabel: string, kind: 'file' | 'artifact') => Promise<boolean>;
  requestCommandApproval?: (command: string) => Promise<boolean>;
  requestDeleteApproval?: (path: string) => Promise<boolean>;
  onDeleteFile?: DeleteFileHandler;
  onAttachFile?: (attachment: UploadedAttachment) => void;
  readDiskFile?: (directory: string, path: string) => Promise<ReadDiskFileResult>;
  semanticSearch?: (query: string, topK?: number) => Promise<SemanticSearchHit[]>;
  memoryActions?: {
    read: (query?: string) => MemoryEntry[] | Promise<MemoryEntry[]>;
    write: (title: string, content: string, scope: 'global' | 'session') => MemoryEntry;
    remove: (target: string) => boolean;
  };
  webActions?: {
    search: (
      query: string,
      maxResults?: number,
      options?: WebSearchRequestOptions
    ) => Promise<WebSearchApiResponse>;
    fetchUrl: (url: string, maxChars?: number) => Promise<WebFetchApiResponse>;
    searchImages?: (query: string, maxResults?: number) => Promise<WebImageSearchApiResponse>;
    readImage?: (url: string) => Promise<ProxiedWebImageModelResult>;
  };
  generateImage?: (params: {
    prompt: string;
    negativePrompt?: string;
    aspectRatio?: string;
    steps?: number;
    seed?: number;
    referenceImage?: import('./imageGen').ImageReferenceInput;
    strength?: number;
    signal?: AbortSignal;
  }) => Promise<import('./imageGen').ImageGenResult>;
  visionSupported?: boolean;
  sessionImages?: SessionImageAttachmentRef[];
  readImageBudget?: { used: number; max: number };
  compactContext?: (opts?: {
    keepRecent?: number;
    focus?: string;
  }) => Promise<CompactContextToolResult>;
  routineActions?: {
    list: () => Routine[];
    create: (input: RoutineInput) => { saved: Routine | null; error?: string };
    update: (
      target: string,
      patch: Partial<Omit<RoutineInput, 'id'>>
    ) => { updated: Routine | null; error?: string };
    remove: (target: string) => { deleted: Routine | null };
  };
  skills?: SkillEntry[];
  skillActions?: {
    list: () => SkillEntry[];
    write: (input: UpsertSkillInput) => { saved: SkillEntry; updatedExisting?: boolean };
    remove: (target: string) => { deleted: SkillEntry | null };
  };
  onUnlockDeferredTool?: (toolName: string) => void;
  sandboxMode?: SandboxMode;
  sandboxAllowNetwork?: boolean;
  /** Optional clock provider for deterministic testing of `get_current_time`. */
  now?: () => Date;
}

function getImmediateFileDiagnostics(
  path: string,
  files: Record<string, WorkspaceFile>
): string {
  const file = files[path];
  if (!file) return '';
  if (!/\.(?:tsx?|jsx?|mjs|cjs|py|json)$/i.test(path)) return '';
  try {
    const res = verifyWorkspaceStatic({ [path]: file });
    if (res.exitCode !== 0) {
      const detail = (res.stderr || res.stdout || '').trim();
      if (detail) {
        return `\n\n[Immediate Diagnostics for ${path}]\n${truncateToolOutputSmart(detail, { maxChars: 2400 })}`;
      }
    }
  } catch {
    // Ignore unexpected static verifier failures so tool edits still succeed.
  }
  return '';
}

function getImmediateArtifactDiagnostics(artifact: ParsedArtifact): string {
  if (artifact.type !== 'react' && !(artifact.type === 'code' && isPythonLanguage(artifact.language))) {
    return '';
  }
  try {
    const res = verifyWorkspaceStatic({}, [artifact]);
    if (res.exitCode !== 0) {
      const detail = (res.stderr || res.stdout || '').trim();
      if (detail) {
        return `\n\n[Immediate Diagnostics for artifact "${artifact.title}"]\n${truncateToolOutputSmart(detail, { maxChars: 2400 })}`;
      }
    }
  } catch {
    // Ignore unexpected static verifier failures.
  }
  return '';
}

function refreshToolFile(path: string, ctx: ToolExecutionContext): Promise<DiskRefresh> {
  return ctx.disk
    ? refreshFromDisk(path, ctx.files, ctx.disk)
    : Promise.resolve({ state: 'same' as const });
}

/** Explains why a tool must not replace a file whose current content the model hasn't seen. */
function describeBlockedOverwrite(
  path: string,
  refresh: DiskRefresh,
  ctx: ToolExecutionContext,
  verb: 'written' | 'deleted'
): string | null {
  if (refresh.state === 'changed') {
    return `${path} changed on disk since you last saw it, so nothing was ${verb}. The current version is loaded now. Read it, then try again.`;
  }
  if (refresh.state === 'loaded') {
    return `${path} already exists on disk (${ctx.files[path].content.split('\n').length} lines) but wasn't loaded, so nothing was ${verb}. Read it, then try again.`;
  }
  if (refresh.state === 'unreadable' || (refresh.state === 'protected' && !ctx.files[path])) {
    return `Nothing was ${verb}, because ${path} can't be checked on disk. ${refresh.error}`;
  }
  return null;
}

function describeFailedSave(path: string, result: DiskOpResult): string {
  return `Could not save ${path} to the linked folder: ${result.error || 'unknown error'}. The change exists only in Foundry.`;
}

function omittedFilesNote(ctx: ToolExecutionContext): string {
  const count = ctx.disk?.omittedCount() ?? 0;
  if (count === 0) return '';
  return `\n\nNote: ${count} more file${count === 1 ? '' : 's'} in the linked folder ${count === 1 ? 'is' : 'are'} not loaded and not listed or searched here. read_file still opens ${count === 1 ? 'it' : 'them'} by exact path, and run_command can list or search the whole folder.`;
}

export async function executeWorkspaceTool(
  name: string,
  args: Record<string, unknown>,
  ctx: ToolExecutionContext
): Promise<{
  status: AgentToolStep['status'];
  output: string;
  images?: InspectedImagePayload[];
  attachment?: UploadedAttachment;
  chessboard?: ChessboardRenderData;
}> {
  try {
    if (name === 'get_current_time') {
      const current = ctx.now ? ctx.now() : new Date();
      return {
        status: 'completed',
        output: `Local date and time: ${formatSystemPromptDateTime(current)}\nISO 8601 (UTC): ${current.toISOString()}`,
      };
    }

    if (name === 'load_tool') {
      const tokens = extractRequestedDeferredToolTokens(args);
      const isWildcard =
        tokens.length === 0 ||
        tokens.some((t) => t === '*' || t.toLowerCase() === 'all') ||
        (tokens.length === 1 && tokens[0].toLowerCase() === 'list');
      if (isWildcard) {
        const listText = DEFERRED_TOOL_CATALOG.map(
          (entry) => `- ${entry.name}: ${entry.summary}`
        ).join('\n');
        return {
          status: 'completed',
          output: `Available optional tools:\n${listText}\n\nCall load_tool(name) to unlock one.`,
        };
      }

      const unlocked: string[] = [];
      const unlockedSet = new Set<string>();
      const summaries: string[] = [];
      const missing: string[] = [];
      for (const token of tokens) {
        const entry = resolveDeferredToolEntry(token);
        if (!entry) {
          missing.push(token);
          continue;
        }
        if (unlockedSet.has(entry.name)) continue;
        unlockedSet.add(entry.name);
        unlocked.push(entry.name);
        ctx.onUnlockDeferredTool?.(entry.name);
        summaries.push(formatDeferredToolUsageSummary(entry.name));
      }

      if (unlocked.length === 0) {
        if (tokens.length === 1) {
          const requestedLower = tokens[0].toLowerCase();
          const builtIn = AGENT_TOOL_DEFINITIONS.find(
            (t) =>
              t.function.name.toLowerCase() === requestedLower &&
              !DEFERRED_TOOL_NAMES.has(t.function.name)
          );
          if (builtIn) {
            return {
              status: 'completed',
              output: `Tool "${builtIn.function.name}" is already a standard tool and does not need load_tool.`,
            };
          }
        }
        const availableText = DEFERRED_TOOL_CATALOG.map(
          (entry) => `${entry.name} (${entry.summary})`
        ).join(', ');
        return {
          status: 'error',
          output: `Optional tool not found: "${missing.join(', ')}". Available optional tools: ${availableText}.`,
        };
      }

      const missingNote =
        missing.length > 0 ? `\n\nNot found: ${missing.join(', ')}.` : '';
      return {
        status: 'completed',
        output: `Unlocked optional tool${unlocked.length === 1 ? '' : 's'}: ${unlocked.join(', ')}. You can call ${unlocked.length === 1 ? 'it' : 'them'} directly now.\n\n${summaries.join('\n\n')}${missingNote}`,
      };
    }

    if (name === 'render_chessboard') {
      const built = buildChessboardFromToolArgs(args);
      if (!built.ok) {
        return {
          status: 'error',
          output: `Could not render chessboard: ${built.error}`,
        };
      }
      return {
        status: 'completed',
        output: built.toolSummary,
        chessboard: built.data,
      };
    }

    if (name === 'attach_file') {
      const rawPath = String(args.path || '').trim();
      const explicitName = String(args.name || args.filename || '').trim();
      const rawArtifactId = String(args.artifact_id || args.artifact || '').trim();
      const explicitMime = typeof args.mime_type === 'string' && args.mime_type.trim()
        ? args.mime_type.trim()
        : typeof args.mimeType === 'string' && args.mimeType.trim()
        ? args.mimeType.trim()
        : undefined;
      const caption = typeof args.caption === 'string' && args.caption.trim()
        ? args.caption.trim()
        : typeof args.description === 'string' && args.description.trim()
        ? args.description.trim()
        : undefined;
      const hasInlineContent = typeof args.content === 'string';

      if (hasInlineContent) {
        const inlineContent = String(args.content ?? '');
        const derivedName = explicitName || (rawPath ? rawPath.split('/').pop() || '' : '');
        if (!derivedName) {
          return {
            status: 'error',
            output: 'attach_file with inline content requires a "name" (e.g. "report.csv") or "path".',
          };
        }
        const normalizedPath = rawPath ? normalizeFilePath(rawPath) : undefined;
        const attachment = createModelTextAttachment({
          name: sanitizeAttachmentFilename(derivedName),
          content: inlineContent,
          mimeType: explicitMime,
          workspacePath:
            normalizedPath && ctx.files[normalizedPath] ? normalizedPath : undefined,
          caption,
        });
        ctx.onAttachFile?.(attachment);
        return {
          status: 'completed',
          output: `Attached "${attachment.name}" in chat (${attachment.lineCount || 0} lines, ${formatAttachmentSize(attachment.size)}).`,
          attachment,
        };
      }

      if (rawArtifactId) {
        if (ctx.workspaceAccessDisabled) {
          return {
            status: 'error',
            output: 'Workspace/artifact access is disabled. Provide inline "content" and "name" to attach a file.',
          };
        }
        const resolved = resolveArtifactVersionEntry(ctx.artifactVersions, rawArtifactId);
        if (!resolved) {
          return {
            status: 'error',
            output: `Artifact not found: "${rawArtifactId}".`,
          };
        }
        const art = resolved.latest.artifact;
        const extMap: Record<string, string> = {
          react: 'tsx',
          html: 'html',
          svg: 'svg',
          mermaid: 'mmd',
          markdown: 'md',
          document: art.language === 'latex' ? 'tex' : 'md',
          code: art.language || 'txt',
        };
        const ext = extMap[art.type] || 'txt';
        const fallbackName = `${resolved.id || 'artifact'}.${ext}`;
        const attachment = createModelTextAttachment({
          name: sanitizeAttachmentFilename(explicitName || fallbackName),
          content: art.content,
          mimeType: explicitMime,
          caption: caption || art.title,
          language: art.language,
        });
        ctx.onAttachFile?.(attachment);
        return {
          status: 'completed',
          output: `Attached artifact "${art.title}" as "${attachment.name}" in chat (${attachment.lineCount || 0} lines, ${formatAttachmentSize(attachment.size)}).`,
          attachment,
        };
      }

      if (!rawPath) {
        return {
          status: 'error',
          output: 'attach_file requires either "path" (existing file), "artifact_id", or inline "content" + "name".',
        };
      }

      if (ctx.workspaceAccessDisabled) {
        return {
          status: 'error',
          output: 'Workspace access is disabled. Provide inline "content" and "name" to attach a file directly.',
        };
      }

      const normalizedPath = normalizeFilePath(rawPath);
      await refreshToolFile(normalizedPath, ctx);
      const workspaceFile = ctx.files[normalizedPath];
      if (workspaceFile) {
        const attachment = createModelTextAttachment({
          name: sanitizeAttachmentFilename(explicitName || normalizedPath.split('/').pop() || normalizedPath),
          content: workspaceFile.content,
          mimeType: explicitMime,
          workspacePath: normalizedPath,
          caption,
          language: workspaceFile.language,
        });
        ctx.onAttachFile?.(attachment);
        return {
          status: 'completed',
          output: `Attached workspace file "${normalizedPath}" as "${attachment.name}" in chat (${attachment.lineCount || 0} lines, ${formatAttachmentSize(attachment.size)}).`,
          attachment,
        };
      }

      if (ctx.diskRoot) {
        const reader = ctx.readDiskFile || readWorkspaceDiskFile;
        const diskRes = await reader(ctx.diskRoot, normalizedPath);
        if (!diskRes.ok) {
          return {
            status: 'error',
            output: `Could not attach "${normalizedPath}": ${diskRes.error || 'file not found on disk.'}`,
          };
        }
        const finalName = sanitizeAttachmentFilename(
          explicitName || diskRes.name || normalizedPath.split('/').pop() || 'attachment'
        );
        const attachment =
          diskRes.kind === 'text' && diskRes.textContent !== undefined
            ? createModelTextAttachment({
                name: finalName,
                content: diskRes.textContent,
                mimeType: explicitMime || diskRes.mimeType,
                workspacePath: normalizedPath,
                caption,
              })
            : createModelBinaryAttachment({
                name: finalName,
                base64: diskRes.base64 || '',
                mimeType: explicitMime || diskRes.mimeType,
                size: diskRes.size,
                workspacePath: normalizedPath,
                caption,
              });
        ctx.onAttachFile?.(attachment);
        return {
          status: 'completed',
          output: `Attached "${normalizedPath}" as "${attachment.name}" in chat (${formatAttachmentSize(attachment.size)}, ${attachment.mimeType}).`,
          attachment,
        };
      }

      return {
        status: 'error',
        output: `File not found in workspace: "${normalizedPath}". Create it first, or pass inline "content" and "name" to attach a file directly.`,
      };
    }

    const workspaceReadTools = new Set([
      'list_files',
      'find_files',
      'read_file',
      'read_artifact',
      'search_code',
      'semantic_search',
      'code_intel',
      'repo_map',
      'get_diagnostics',
      'find_definition',
      'find_references',
      'list_terminals',
      'read_terminal',
    ]);
    const workspaceWriteTools = new Set([
      'write_file',
      'write_artifact',
      'patch_file',
      'patch_artifact',
      'delete_file',
      'terminal',
      'start_terminal',
      'write_terminal',
      'stop_terminal',
      'inspect_browser',
    ]);
    const commandLikeTools = new Set([
      'run_command',
      'terminal',
      'start_terminal',
      'list_terminals',
      'read_terminal',
      'write_terminal',
      'stop_terminal',
      'inspect_browser',
    ]);

    if (
      ctx.workspaceAccessDisabled &&
      (workspaceReadTools.has(name) || workspaceWriteTools.has(name) || name === 'run_command')
    ) {
      return {
        status: 'error',
        output: 'Workspace access is disabled for this routine.',
      };
    }

    if (ctx.workspaceReadOnly && (workspaceWriteTools.has(name) || name === 'run_command')) {
      return {
        status: 'error',
        output: 'Workspace is read-only in this context (writes, edits, deletions, and commands are disabled).',
      };
    }

    if (ctx.disableRunCommand && commandLikeTools.has(name)) {
      return {
        status: 'error',
        output: 'Shell commands, terminals, and browser inspection are disabled in this context.',
      };
    }

    if (name === 'list_files') {
      const allKeys = Object.keys(ctx.files);
      const dir =
        typeof args.directory === 'string'
          ? normalizeFilePath(args.directory).replace(/\/+$/, '')
          : '';
      const keys = allKeys
        .filter((p) => !dir || p === dir || p.startsWith(`${dir}/`))
        .sort();
      if (keys.length === 0) {
        if (dir && allKeys.length > 0) {
          return {
            status: 'completed',
            output: `No files found under "${dir}" (workspace has ${allKeys.length} file${allKeys.length === 1 ? '' : 's'}).`,
          };
        }
        return { status: 'completed', output: 'Workspace is empty (0 files).' };
      }
      const lines = keys.map((k) => `${k} (${ctx.files[k].content.split('\n').length} lines)`);
      return {
        status: 'completed',
        output:
          truncateToolOutputSmart(lines.join('\n'), {
            maxChars: 10_000,
            hint: 'Pass directory="..." or use find_files to narrow results.',
          }) + omittedFilesNote(ctx),
      };
    }

    if (name === 'find_files') {
      const pattern = String(args.pattern || '').trim();
      if (!pattern) return { status: 'error', output: 'Missing search pattern.' };
      const dir =
        typeof args.directory === 'string'
          ? normalizeFilePath(args.directory).replace(/\/+$/, '')
          : '';
      const maxResults = Math.max(1, Math.min(200, Number(args.max_results || 50)));
      const matches = Object.keys(ctx.files)
        .filter(
          (p) => (!dir || p === dir || p.startsWith(`${dir}/`)) && matchFilePattern(p, pattern)
        )
        .sort()
        .slice(0, maxResults);
      if (matches.length === 0) {
        return {
          status: 'completed',
          output: `No files matched pattern "${pattern}"${dir ? ` in "${dir}"` : ''}.${omittedFilesNote(ctx)}`,
        };
      }
      const lines = matches.map((k) => `${k} (${ctx.files[k].content.split('\n').length} lines)`);
      return {
        status: 'completed',
        output:
          truncateToolOutputSmart(lines.join('\n'), { maxChars: 10_000 }) + omittedFilesNote(ctx),
      };
    }

    if (name === 'read_file') {
      const target = normalizeFilePath(String(args.path || ''));
      const refresh = await refreshToolFile(target, ctx);
      const file = ctx.files[target];
      if (!file) {
        return {
          status: 'error',
          output:
            'error' in refresh
              ? `Cannot read ${target}: ${refresh.error}`
              : refresh.state === 'removed'
              ? `File not found: ${target} (it was deleted outside Foundry)`
              : `File not found: ${target}`,
        };
      }
      const paged = paginateNumberedLines(file.content, {
        startLine: args.start_line !== undefined ? Number(args.start_line) : undefined,
        endLine: args.end_line !== undefined ? Number(args.end_line) : undefined,
        toolCallHintPrefix: `read_file(path="${target}"`,
      });
      return { status: 'completed', output: paged.output };
    }

    if (name === 'read_artifact') {
      const versionsMap = ctx.artifactVersions || {};
      const entries = Object.entries(versionsMap).filter(([, list]) => list && list.length > 0);
      const requested = String(args.id || args.artifact || args.artifact_id || args.target || '').trim();
      if (!requested || requested === '*') {
        if (entries.length === 0) {
          return { status: 'completed', output: 'No artifacts exist in this session yet.' };
        }
        const list = entries
          .map(([id, listArr]) => {
            const latest = listArr[listArr.length - 1];
            const lines = latest.artifact.content ? latest.artifact.content.split('\n').length : 0;
            const desc = extractArtifactDescription(latest.artifact);
            return `- ${id} ("${latest.artifact.title}", type: ${latest.artifact.type}, v${latest.version}, ${lines} lines)${desc ? `: ${desc}` : ''}`;
          })
          .join('\n');
        return { status: 'completed', output: `Session artifacts:\n${list}` };
      }

      const resolved = resolveArtifactVersionEntry(versionsMap, requested);
      if (!resolved) {
        const available = entries.map(([id]) => id).join(', ');
        return {
          status: 'error',
          output: available
            ? `Artifact not found: "${requested}". Available artifacts: ${available}`
            : `Artifact not found: "${requested}" (no artifacts exist in this session yet).`,
        };
      }
      const paged = paginateNumberedLines(resolved.latest.artifact.content, {
        startLine: args.start_line !== undefined ? Number(args.start_line) : undefined,
        endLine: args.end_line !== undefined ? Number(args.end_line) : undefined,
        toolCallHintPrefix: `read_artifact(id="${resolved.id}"`,
      });
      return {
        status: 'completed',
        output: `Artifact "${resolved.latest.artifact.title}" (id: ${resolved.id}, type: ${resolved.latest.artifact.type}, v${resolved.latest.version}, lines ${paged.start}-${paged.end} of ${paged.totalLines}):\n${paged.output}`,
      };
    }

    if (name === 'search_code') {
      const query = String(args.query || '').trim();
      if (!query) return { status: 'error', output: 'Empty search query.' };
      const pathFilter = typeof args.path_filter === 'string' ? args.path_filter.trim() : '';
      const caseSensitive = Boolean(args.case_sensitive);
      const maxResults = Math.max(1, Math.min(100, Number(args.max_results || 40)));
      const matches: string[] = [];
      const queryComp = caseSensitive ? query : query.toLowerCase();
      let regex: RegExp | null = null;
      const hasNestedQuantifier = /\([^)]*[+*?][^)]*\)[+*{]|\([^)]*\|[^)]*\)[+*{]/.test(query);
      if (query.length <= 256 && !hasNestedQuantifier) {
        try {
          regex = new RegExp(query, caseSensitive ? '' : 'i');
        } catch {
          regex = null;
        }
      }

      for (const path of Object.keys(ctx.files).sort()) {
        if (pathFilter && !matchFilePattern(path, pathFilter)) continue;
        const lines = ctx.files[path].content.split('\n');
        for (let idx = 0; idx < lines.length; idx++) {
          const line = lines[idx];
          const haystack = caseSensitive ? line : line.toLowerCase();
          const hit = haystack.includes(queryComp) || (regex ? regex.test(line) : false);
          if (hit) {
            matches.push(`${path}:${idx + 1}: ${line.trim()}`);
            if (matches.length >= maxResults) break;
          }
        }
        if (matches.length >= maxResults) break;
      }
      return {
        status: 'completed',
        output:
          matches.length > 0
            ? truncateToolOutputSmart(matches.join('\n'), {
                maxChars: 12_000,
                hint: 'Narrow with path_filter or lower max_results.',
              })
            : `No matches found for "${query}"${pathFilter ? ` in files matching "${pathFilter}"` : ''}.${omittedFilesNote(ctx)}`,
      };
    }

    if (name === 'semantic_search') {
      const query = String(args.query || '').trim();
      if (!query) return { status: 'error', output: 'Empty semantic search query.' };
      if (!ctx.semanticSearch) {
        return {
          status: 'error',
          output: 'Semantic embeddings are not enabled or no embedding model is selected.',
        };
      }
      const topK = Math.max(1, Math.min(10, Number(args.top_k || 5)));
      const hits = await ctx.semanticSearch(query, topK);
      if (hits.length === 0) {
        return { status: 'completed', output: `No semantic matches found for "${query}".` };
      }
      const out = hits
        .map(
          (h) =>
            `${h.path}:${h.startLine}-${h.endLine} (${Math.round(h.score * 100)}%)\n${h.text}`
        )
        .join('\n\n---\n\n');
      return {
        status: 'completed',
        output: truncateToolOutputSmart(out, { maxChars: 12_000 }),
      };
    }

    if (name === 'write_file') {
      const path = normalizeFilePath(String(args.path || ''));
      const content = String(args.content ?? '');
      if (!path || path.split('/').includes('..')) {
        return { status: 'error', output: 'Invalid or missing file path.' };
      }
      const refresh = await refreshToolFile(path, ctx);
      if (ctx.files[path]?.content !== content) {
        const blocked = describeBlockedOverwrite(path, refresh, ctx, 'written');
        if (blocked) return { status: 'error', output: blocked };
      }
      const prev = ctx.files[path]?.content;
      ctx.files[path] = {
        path,
        content,
        language: inferLanguageFromPath(path),
        updatedAt: Date.now(),
        createdBy: 'model',
        previousContent: prev !== content ? prev : undefined,
      };
      const saved = await ctx.onUpsertFile(path, content, prev);
      if (saved && !saved.ok) return { status: 'error', output: describeFailedSave(path, saved) };
      const diagnostics = getImmediateFileDiagnostics(path, ctx.files);
      return {
        status: 'completed',
        output: `Wrote ${path} (${content.split('\n').length} lines).${diagnostics}`,
      };
    }

    if (name === 'write_artifact') {
      const resolvedSpec = resolveWriteArtifactSpec(args, ctx.artifactVersions, false);
      if (!resolvedSpec) {
        return { status: 'error', output: 'Artifact content cannot be empty.' };
      }
      const { artifact, existing } = resolvedSpec;
      const { id: artifactId, title, type, language, content } = artifact;
      void existing;

      const now = ctx.now ? ctx.now().getTime() : Date.now();
      const prevList = ctx.artifactVersions?.[artifactId] || [];
      const nextVersionNumber = (prevList[prevList.length - 1]?.version ?? prevList.length) + 1;
      const nextEntry: ArtifactVersion = {
        version: nextVersionNumber,
        timestamp: now,
        messageId: `tool-artifact-${artifactId}-v${nextVersionNumber}-${now}`,
        label: prevList.length > 0 ? 'Updated via write_artifact' : 'Created via write_artifact',
        source: 'model',
        artifact,
      };
      if (ctx.artifactVersions) {
        ctx.artifactVersions[artifactId] = [...prevList, nextEntry];
      }
      ctx.onWriteArtifact?.(artifact);

      const diagnostics = getImmediateArtifactDiagnostics(artifact);
      const lineCount = content.split('\n').length;
      const verb = prevList.length > 0 ? 'Updated' : 'Created';
      return {
        status: 'completed',
        output: `${verb} artifact "${title}" (id: ${artifactId}, type: ${type}, language: ${language}, v${nextVersionNumber}, ${lineCount} lines) in live Studio.${diagnostics}`,
      };
    }

    if (name === 'patch_artifact') {
      const target = String(args.id || args.artifact || args.artifact_id || args.target || '').trim();
      const resolved = resolveArtifactVersionEntry(ctx.artifactVersions, target);
      if (!resolved) {
        const available = Object.keys(ctx.artifactVersions || {}).join(', ');
        return {
          status: 'error',
          output: available
            ? `Cannot patch missing artifact: "${target || '(empty)'}". Available artifacts: ${available}`
            : `Cannot patch missing artifact: "${target || '(empty)'}" (no artifacts exist in this session yet).`,
        };
      }
      const nextTitle = typeof args.title === 'string' && args.title.trim() ? args.title.trim() : undefined;
      const rawNextType = typeof args.type === 'string' ? args.type.trim().toLowerCase() : '';
      const validTypes: ArtifactType[] = [
        'react',
        'html',
        'svg',
        'mermaid',
        'latex',
        'document',
        'markdown',
        'code',
      ];
      const nextType = validTypes.includes(rawNextType as ArtifactType)
        ? (rawNextType as ArtifactType)
        : undefined;
      const nextLanguage =
        typeof args.language === 'string' && args.language.trim() ? args.language.trim() : undefined;

      const rawPatchBlock = typeof args.patch === 'string' ? args.patch : '';
      const hasSearchText = typeof args.search === 'string' && args.search.length > 0;
      const hunks =
        rawPatchBlock && !hasSearchText
          ? parseSearchReplaceHunks(rawPatchBlock)
          : hasSearchText
          ? [{ search: String(args.search), replace: String(args.replace ?? '') }]
          : [];

      const hasMetadataChange = Boolean(
        nextTitle ||
          (nextType && nextType !== resolved.latest.artifact.type) ||
          (nextLanguage && nextLanguage !== resolved.latest.artifact.language)
      );

      if (hunks.length === 0 && !hasMetadataChange) {
        return {
          status: 'error',
          output: 'Provide a search/replace hunk or a type/language/title update for patch_artifact.',
        };
      }

      if (ctx.requestPatchApproval) {
        const approved = await ctx.requestPatchApproval(
          `artifact "${resolved.latest.artifact.title}" (${resolved.id})`,
          'artifact'
        );
        if (!approved) {
          return { status: 'rejected', output: 'Artifact patch rejected by user.' };
        }
      }

      let patchedContent = resolved.latest.artifact.content;
      let lineStart = 1;
      let matchType = 'metadata';

      if (hunks.length > 0) {
        const res = applySurgicalPatch(resolved.latest.artifact.content, hunks);
        if (!res.success) {
          const failedHunk = res.hunkResults.find((h) => !h.applied);
          const excerpt = buildPatchMismatchExcerpt(
            resolved.latest.artifact.content,
            hunks[0]?.search || '',
            12
          );
          return {
            status: 'error',
            output: `Patch failed on artifact "${resolved.latest.artifact.title}" (${resolved.id}): ${
              failedHunk?.error || 'No match found.'
            }\n${excerpt}\nUse read_artifact(id="${resolved.id}") if you need more context.`,
          };
        }
        patchedContent = res.patchedContent;
        lineStart = res.hunkResults[0]?.lineStart || 1;
        matchType = res.hunkResults[0]?.matchType || 'exact';
      }

      const label =
        hunks.length > 0
          ? nextType
            ? `Surgical patch · line ${lineStart} (${nextType})`
            : `Surgical patch · line ${lineStart}`
          : nextType
          ? `Changed format to ${nextType}`
          : 'Updated artifact metadata';

      const updatedVersions = createPatchedVersion(resolved.versions, patchedContent, {
        title: nextTitle,
        type: nextType,
        language: nextLanguage,
        label,
      });
      if (ctx.artifactVersions) {
        ctx.artifactVersions[resolved.id] = updatedVersions;
      }
      ctx.onPatchArtifact?.(resolved.id, patchedContent, {
        title: nextTitle,
        type: nextType,
        language: nextLanguage,
        lineStart,
        matchType,
      });
      const latestVersion = updatedVersions[updatedVersions.length - 1];
      const diagnostics = getImmediateArtifactDiagnostics(latestVersion.artifact);
      return {
        status: 'completed',
        output: `Patched artifact "${latestVersion.artifact.title}" (id: ${resolved.id}, type: ${latestVersion.artifact.type}, v${latestVersion.version})${
          hunks.length > 0 ? ` at line ${lineStart} (${matchType})` : ''
        }.${diagnostics}`,
      };
    }

    if (name === 'patch_file') {
      const rawPath = String(args.path || args.artifact || '').trim();
      const path = normalizeFilePath(rawPath);
      const search = String(args.search ?? '');
      const replace = String(args.replace ?? '');
      const refresh = await refreshToolFile(path, ctx);
      let existing = ctx.files[path];
      if (!existing) {
        const artifactFallback = resolveArtifactVersionEntry(ctx.artifactVersions, rawPath);
        if (artifactFallback) {
          return executeWorkspaceTool(
            'patch_artifact',
            { id: artifactFallback.id, search, replace },
            ctx
          );
        }
        return {
          status: 'error',
          output:
            'error' in refresh
              ? `Cannot patch ${path}: ${refresh.error}`
              : `Cannot patch missing file: ${path}`,
        };
      }
      if (ctx.requestPatchApproval) {
        const approved = await ctx.requestPatchApproval(path, 'file');
        if (!approved) {
          return { status: 'rejected', output: 'Patch rejected by user.' };
        }
        // The file can change while the request waits for an answer.
        await refreshToolFile(path, ctx);
        existing = ctx.files[path];
        if (!existing) {
          return { status: 'error', output: `Cannot patch missing file: ${path}` };
        }
      }
      const res = applySurgicalPatch(existing.content, [{ search, replace }]);
      if (!res.success) {
        return {
          status: 'error',
          output: `Patch failed on ${path}: ${res.hunkResults[0]?.error || 'No match found.'}`,
        };
      }
      ctx.files[path] = {
        ...existing,
        content: res.patchedContent,
        updatedAt: Date.now(),
        createdBy: 'model',
        previousContent: existing.content,
      };
      const saved = await ctx.onUpsertFile(path, res.patchedContent, existing.content);
      if (saved && !saved.ok) return { status: 'error', output: describeFailedSave(path, saved) };
      const diagnostics = getImmediateFileDiagnostics(path, ctx.files);
      return {
        status: 'completed',
        output: `Patched ${path} at line ${res.hunkResults[0]?.lineStart || 1} (${res.hunkResults[0]?.matchType}).${diagnostics}`,
      };
    }

    if (name === 'delete_file') {
      const path = normalizeFilePath(String(args.path || ''));
      if (!path || path.split('/').includes('..')) {
        return { status: 'error', output: 'Invalid file path.' };
      }
      const blocked = describeBlockedOverwrite(path, await refreshToolFile(path, ctx), ctx, 'deleted');
      if (blocked) return { status: 'error', output: blocked };
      if (!ctx.files[path]) {
        return { status: 'error', output: `File not found: ${path}` };
      }
      if (ctx.requestDeleteApproval) {
        const approved = await ctx.requestDeleteApproval(path);
        if (!approved) {
          return { status: 'rejected', output: 'Delete rejected by user.' };
        }
        const changed = describeBlockedOverwrite(path, await refreshToolFile(path, ctx), ctx, 'deleted');
        if (changed) return { status: 'error', output: changed };
      }
      delete ctx.files[path];
      const removed = await ctx.onDeleteFile?.(path);
      if (removed && !removed.ok) {
        return {
          status: 'error',
          output: `Could not delete ${path} from the linked folder: ${removed.error || 'unknown error'}.`,
        };
      }
      return { status: 'completed', output: `Deleted ${path}.` };
    }

    if (name === 'run_command') {
      const command = String(args.command || '').trim();
      if (!command) return { status: 'error', output: 'Empty command.' };
      const rawTimeout = args.timeout_sec !== undefined ? Number(args.timeout_sec) : undefined;
      const timeoutSec =
        rawTimeout !== undefined && Number.isFinite(rawTimeout)
          ? Math.max(1, Math.min(120, Math.round(rawTimeout)))
          : undefined;
      if (ctx.requestCommandApproval) {
        const approved = await ctx.requestCommandApproval(command);
        if (!approved) {
          return { status: 'rejected', output: 'Command rejected by user.' };
        }
      }
      if (!ctx.execCommand) {
        return { status: 'error', output: 'No backend command runner available.' };
      }
      const res = await ctx.execCommand(command, ctx.files, ctx.diskRoot, {
        timeoutSec,
        onChunk: ctx.onCommandChunk,
        signal: ctx.signal,
      });
      const cleanStdout = res.stdout ? sanitizeShellOutputForModel(res.stdout) : '';
      const cleanStderr = res.stderr ? sanitizeShellOutputForModel(res.stderr) : '';
      const combined = [
        `Exit code: ${res.exitCode}`,
        cleanStdout ? `STDOUT:\n${cleanStdout}` : '',
        cleanStderr ? `STDERR:\n${cleanStderr}` : '',
      ]
        .filter(Boolean)
        .join('\n\n');
      const diskNote = ctx.disk
        ? describeDiskChanges(applyDiskChanges(ctx.files, await ctx.disk.sync()))
        : '';
      return {
        status: res.exitCode === 0 ? 'completed' : 'error',
        output: [
          truncateToolOutputSmart(combined, {
            maxChars: 12_000,
            headRatio: 0.45,
            hint: 'Filter command output (e.g. head/tail/grep) if you need specific lines.',
          }),
          diskNote,
        ]
          .filter(Boolean)
          .join('\n\n'),
      };
    }

    if (name === 'run_python') {
      const code = typeof args.code === 'string' ? args.code : '';
      if (!code.trim()) return { status: 'error', output: 'Empty Python script.' };
      const title = typeof args.title === 'string' ? args.title.trim() : '';
      const rawTimeout = args.timeout_sec !== undefined ? Number(args.timeout_sec) : undefined;
      const timeoutSec =
        rawTimeout !== undefined && Number.isFinite(rawTimeout)
          ? Math.max(1, Math.min(30, Math.round(rawTimeout)))
          : 15;
      const requestedInputFiles = Array.isArray(args.input_files)
        ? args.input_files.filter((p): p is string => typeof p === 'string' && p.trim().length > 0)
        : [];
      const staged = collectPythonStagedFiles({
        messages: ctx.conversationMessages,
        attachments: ctx.conversationAttachments,
        workspaceFiles: ctx.workspaceAccessDisabled ? undefined : ctx.files,
        requestedWorkspacePaths: requestedInputFiles,
      });
      const runner = ctx.execPython || runPythonCode;
      const res = await runner(code, {
        timeoutSec,
        ...(staged.stagedNames.length > 0 ? { files: staged.files } : {}),
        signal: ctx.signal,
      });

      const attachedNames: string[] = [];
      let primaryAttachment: UploadedAttachment | undefined;
      if (Array.isArray(res.files) && res.files.length > 0) {
        for (const outFile of res.files) {
          const safeName = sanitizeAttachmentFilename(outFile.name);
          const attachment =
            outFile.kind === 'image' && outFile.base64
              ? createModelBinaryAttachment({
                  name: safeName,
                  base64: outFile.base64,
                  mimeType: outFile.mimeType,
                  size: outFile.size,
                  caption: title || undefined,
                })
              : createModelTextAttachment({
                  name: safeName,
                  content: outFile.textContent || '',
                  mimeType: outFile.mimeType,
                  caption: title || undefined,
                });
          if (!primaryAttachment) primaryAttachment = attachment;
          attachedNames.push(`${attachment.name} (${formatAttachmentSize(attachment.size)})`);
          ctx.onAttachFile?.(attachment);
        }
      }

      const cleanStdout = res.stdout ? sanitizeShellOutputForModel(res.stdout) : '';
      const cleanStderr = res.stderr ? sanitizeShellOutputForModel(res.stderr) : '';
      const missingMplHint =
        !res.ok && /No module named ['"](?:matplotlib|seaborn|plotly)['"]/i.test(cleanStderr)
          ? 'Hint: matplotlib is not installed in this Python environment. You can generate a clean chart with Python standard library only by writing an SVG file (e.g. open("chart.svg", "w").write(svg_markup)), which renders inline in chat automatically.'
          : '';
      const stagedNamesForDisplay =
        Array.isArray(res.stagedFiles) && res.stagedFiles.length > 0
          ? res.stagedFiles
          : staged.stagedNames;

      const combined = [
        `Exit code: ${res.exitCode}${typeof res.durationMs === 'number' ? ` (${res.durationMs}ms)` : ''}${res.pythonVersion ? ` · Python ${res.pythonVersion}` : ''}`,
        stagedNamesForDisplay.length > 0
          ? `Staged input files: ${stagedNamesForDisplay.join(', ')}`
          : '',
        cleanStdout ? `STDOUT:\n${cleanStdout}` : '',
        cleanStderr ? `STDERR:\n${cleanStderr}` : '',
        attachedNames.length > 0
          ? `Attached inline in chat: ${attachedNames.join(', ')}`
          : '',
        missingMplHint,
      ]
        .filter(Boolean)
        .join('\n\n');

      return {
        status: res.ok && res.exitCode === 0 ? 'completed' : 'error',
        output: truncateToolOutputSmart(combined, {
          maxChars: 12_000,
          headRatio: 0.5,
          hint: 'Print concise summary statistics or tables rather than huge raw dumps.',
        }),
        ...(primaryAttachment ? { attachment: primaryAttachment } : {}),
      };
    }

    if (name === 'code_intel') {
      const action = String(args.action || '').trim();
      if (action === 'repo_map') {
        return executeWorkspaceTool('repo_map', args, ctx);
      }
      if (action === 'diagnostics') {
        return executeWorkspaceTool('get_diagnostics', args, ctx);
      }
      if (action === 'definition') {
        return executeWorkspaceTool(
          'find_definition',
          { symbol: args.symbol, path_hint: args.path_filter ?? args.path_hint },
          ctx
        );
      }
      if (action === 'references') {
        return executeWorkspaceTool('find_references', args, ctx);
      }
      return {
        status: 'error',
        output: `Unknown code_intel action "${action}". Expected repo_map, diagnostics, definition, or references.`,
      };
    }

    if (name === 'terminal') {
      const action = String(args.action || '').trim();
      if (action === 'start') return executeWorkspaceTool('start_terminal', args, ctx);
      if (action === 'list') return executeWorkspaceTool('list_terminals', args, ctx);
      if (action === 'read') return executeWorkspaceTool('read_terminal', args, ctx);
      if (action === 'write') return executeWorkspaceTool('write_terminal', args, ctx);
      if (action === 'signal') return executeWorkspaceTool('stop_terminal', args, ctx);
      if (action === 'close') {
        return executeWorkspaceTool('stop_terminal', { ...args, signal: 'close' }, ctx);
      }
      return {
        status: 'error',
        output: `Unknown terminal action "${action}". Expected start, list, read, write, signal, or close.`,
      };
    }

    if (name === 'repo_map') {
      const pathFilter = typeof args.path_filter === 'string' ? args.path_filter.trim() : undefined;
      const maxFiles =
        args.max_files !== undefined && Number.isFinite(Number(args.max_files))
          ? Math.max(1, Math.min(200, Math.round(Number(args.max_files))))
          : 80;
      const res = await fetchRepoMapApi({
        workspaceFiles: ctx.files,
        pathFilter,
        maxFiles,
      });
      if (!res.ok) {
        return { status: 'error', output: res.error || 'Failed to generate repository symbol map.' };
      }
      return {
        status: 'completed',
        output: truncateToolOutputSmart(
          res.text || `Indexed ${res.fileCount} files (${res.symbolCount} symbols).`,
          { maxChars: 12_000, hint: 'Pass path_filter to narrow the repository symbol map.' }
        ),
      };
    }

    if (name === 'get_diagnostics') {
      const runTsc = args.run_tsc !== false;
      const res = await runDiagnosticsApi({
        workspaceFiles: ctx.files,
        diskRoot: ctx.diskRoot,
        runTsc,
      });
      // `ok` is also false when the check worked and found errors.
      if (res.error) {
        return { status: 'error', output: `Diagnostics check failed: ${res.error}` };
      }
      if (res.diagnostics.length === 0) {
        return {
          status: 'completed',
          output: `No diagnostics errors or warnings (${res.engines.join(' + ')}, ${res.durationMs}ms).`,
        };
      }
      const formatted = res.diagnostics
        .map(
          (d) =>
            `[${d.severity.toUpperCase()}] ${d.path}:${d.line}:${d.column} (${d.source}${
              d.code ? ` ${d.code}` : ''
            }): ${d.message}`
        )
        .join('\n');
      return {
        status: res.errorCount > 0 ? 'error' : 'completed',
        output: truncateToolOutputSmart(
          `Found ${res.errorCount} error(s) and ${res.warningCount} warning(s) via ${res.engines.join(' + ')} (${res.durationMs}ms):\n${formatted}`,
          { maxChars: 12_000 }
        ),
      };
    }

    if (name === 'find_definition') {
      const symbol = String(args.symbol || '').trim();
      if (!symbol) return { status: 'error', output: 'Missing symbol name.' };
      const pathHint = typeof args.path_hint === 'string' ? args.path_hint.trim() : undefined;
      const res = await findDefinitionApi({
        workspaceFiles: ctx.files,
        symbol,
        pathHint,
      });
      if (!res.ok) {
        return { status: 'error', output: res.error || 'Definition lookup failed.' };
      }
      if (res.matches.length === 0) {
        return { status: 'completed', output: `No definition found for symbol "${symbol}".` };
      }
      const out = res.matches
        .map(
          (m) =>
            `${m.path}:${m.line} [${m.kind}${m.exported ? ' exported' : ''}] ${m.signature}\n${m.preview}`
        )
        .join('\n\n---\n\n');
      return {
        status: 'completed',
        output: truncateToolOutputSmart(out, { maxChars: 10_000 }),
      };
    }

    if (name === 'find_references') {
      const symbol = String(args.symbol || '').trim();
      if (!symbol) return { status: 'error', output: 'Missing symbol name.' };
      const maxResults =
        args.max_results !== undefined && Number.isFinite(Number(args.max_results))
          ? Math.max(1, Math.min(120, Math.round(Number(args.max_results))))
          : 40;
      const res = await findReferencesApi({
        workspaceFiles: ctx.files,
        symbol,
        maxResults,
      });
      if (!res.ok) {
        return { status: 'error', output: res.error || 'Reference lookup failed.' };
      }
      if (res.matches.length === 0) {
        return { status: 'completed', output: `No references found for "${symbol}".` };
      }
      const out = res.matches
        .map(
          (m) =>
            `${m.path}:${m.line}:${m.column}${m.isDefinition ? ' [def]' : ''}: ${m.snippet}`
        )
        .join('\n');
      return {
        status: 'completed',
        output: truncateToolOutputSmart(out, { maxChars: 10_000 }),
      };
    }

    if (name === 'list_terminals') {
      const sessions = await listTerminalsApi();
      if (sessions.length === 0) {
        return { status: 'completed', output: 'No active or exited persistent terminal sessions.' };
      }
      const lines = sessions.map(
        (s) =>
          `${s.id} | ${s.status}${s.exitCode !== null ? ` (exit ${s.exitCode})` : ''} | ${s.pty ? 'PTY' : 'pipe'} | sandbox=${s.sandboxMode} | ${s.command}`
      );
      return { status: 'completed', output: lines.join('\n') };
    }

    if (name === 'start_terminal') {
      const command = typeof args.command === 'string' ? args.command.trim() : '';
      const label = typeof args.name === 'string' ? args.name.trim() : '';
      if (ctx.requestCommandApproval) {
        const approved = await ctx.requestCommandApproval(
          command ? `[terminal] ${command}` : '[terminal] interactive shell'
        );
        if (!approved) {
          return { status: 'rejected', output: 'Terminal launch rejected by user.' };
        }
      }
      const res = await startTerminalApi({
        command: command || undefined,
        name: label || undefined,
        workspaceFiles: ctx.files,
        diskRoot: ctx.diskRoot,
        sandboxMode: ctx.sandboxMode || 'off',
        sandboxAllowNetwork: Boolean(ctx.sandboxAllowNetwork),
        usePty: true,
      });
      if (!res.ok || !res.session) {
        return { status: 'error', output: res.error || 'Failed to start terminal session.' };
      }
      const s = res.session;
      return {
        status: 'completed',
        output: `Started terminal ${s.id} (${s.pty ? 'PTY' : 'pipe'}, sandbox=${s.sandboxMode}, backend=${s.sandboxBackend}, command="${s.command}"). Use terminal(action="read", id="${s.id}") to inspect output or terminal(action="write", id="${s.id}", input="...\\n") to interact.`,
      };
    }

    if (name === 'read_terminal') {
      const id = String(args.id || '').trim();
      if (!id) return { status: 'error', output: 'Missing terminal session id.' };
      const sinceOffset =
        args.since_offset !== undefined && Number.isFinite(Number(args.since_offset))
          ? Math.max(0, Math.round(Number(args.since_offset)))
          : undefined;
      const tailLines =
        args.tail_lines !== undefined && Number.isFinite(Number(args.tail_lines))
          ? Math.max(1, Math.min(400, Math.round(Number(args.tail_lines))))
          : sinceOffset === undefined
          ? 120
          : undefined;
      const res = await readTerminalApi(id, { sinceOffset, tailLines });
      if (!res.ok) {
        return { status: 'error', output: res.error || `Failed to read terminal "${id}".` };
      }
      const header = res.session
        ? `Terminal ${res.session.id} (${res.session.status}${
            res.session.exitCode !== null ? `, exit=${res.session.exitCode}` : ''
          }, nextOffset=${res.nextOffset ?? 0}):`
        : `Terminal ${id} (nextOffset=${res.nextOffset ?? 0}):`;
      const cleanTermOutput = res.output ? sanitizeShellOutputForModel(res.output) : '';
      return {
        status: 'completed',
        output: truncateToolOutputSmart(`${header}\n${cleanTermOutput || '(no new output)'}`, {
          maxChars: 12_000,
        }),
      };
    }

    if (name === 'write_terminal') {
      const id = String(args.id || '').trim();
      const input = String(args.input ?? '');
      if (!id) return { status: 'error', output: 'Missing terminal session id.' };
      const res = await writeTerminalApi(id, input);
      if (!res.ok) {
        return { status: 'error', output: res.error || `Failed to write to terminal "${id}".` };
      }
      return {
        status: 'completed',
        output: `Sent ${input.length} byte(s) to terminal ${id}.`,
      };
    }

    if (name === 'stop_terminal') {
      const id = String(args.id || '').trim();
      if (!id) return { status: 'error', output: 'Missing terminal session id.' };
      const sig = String(args.signal || 'SIGTERM').trim();
      if (sig === 'close') {
        const res = await closeTerminalApi(id);
        if (!res.ok) {
          return { status: 'error', output: res.error || `Failed to close terminal "${id}".` };
        }
        return { status: 'completed', output: `Closed and removed terminal ${id}.` };
      }
      const safeSig: 'SIGINT' | 'SIGTERM' | 'SIGKILL' =
        sig === 'SIGINT' || sig === 'SIGKILL' ? sig : 'SIGTERM';
      const res = await signalTerminalApi(id, safeSig);
      if (!res.ok) {
        return { status: 'error', output: res.error || `Failed to signal terminal "${id}".` };
      }
      return { status: 'completed', output: `Sent ${safeSig} to terminal ${id}.` };
    }

    if (name === 'inspect_browser') {
      const url = String(args.url || '').trim();
      if (!url) return { status: 'error', output: 'Missing url for inspect_browser.' };
      if (ctx.requestCommandApproval) {
        const approved = await ctx.requestCommandApproval(`[browser] inspect ${url}`);
        if (!approved) {
          return { status: 'rejected', output: 'Browser inspection rejected by user.' };
        }
      }
      const width =
        args.width !== undefined && Number.isFinite(Number(args.width))
          ? Math.max(320, Math.min(2560, Math.round(Number(args.width))))
          : 1280;
      const height =
        args.height !== undefined && Number.isFinite(Number(args.height))
          ? Math.max(320, Math.min(1800, Math.round(Number(args.height))))
          : 800;
      const waitMs =
        args.wait_ms !== undefined && Number.isFinite(Number(args.wait_ms))
          ? Math.max(0, Math.min(8000, Math.round(Number(args.wait_ms))))
          : 600;
      const actions = Array.isArray(args.actions)
        ? (args.actions as Array<{
            type: 'click' | 'fill' | 'press' | 'wait';
            selector?: string;
            value?: string;
            key?: string;
            ms?: number;
          }>)
        : undefined;
      const res = await inspectBrowserApi({
        url,
        viewport: { width, height },
        waitMs,
        actions,
        captureScreenshot: Boolean(ctx.visionSupported),
        signal: ctx.signal,
      });
      if (!res.ok) {
        return { status: 'error', output: res.error || `Browser inspection failed for ${url}.` };
      }
      const sections: string[] = [
        `URL: ${res.url}`,
        res.title ? `Title: ${res.title}` : '',
        `Viewport: ${res.viewport.width}x${res.viewport.height} (${res.durationMs}ms)`,
        `Console errors (${res.consoleErrors.length}): ${
          res.consoleErrors.length > 0 ? '\n' + res.consoleErrors.join('\n') : 'none'
        }`,
        `Failed network requests (${res.failedRequests.length}): ${
          res.failedRequests.length > 0 ? '\n' + res.failedRequests.join('\n') : 'none'
        }`,
        res.domSummary ? `DOM Summary:\n${res.domSummary}` : '',
      ].filter(Boolean);
      const images: InspectedImagePayload[] | undefined =
        res.screenshotBase64 && ctx.visionSupported
          ? [
              {
                source: res.url,
                label: res.title || res.url,
                mimeType: 'image/png',
                base64: res.screenshotBase64,
              },
            ]
          : undefined;
      return {
        status: 'completed',
        output: truncateToolOutputSmart(sections.join('\n\n'), { maxChars: 10_000 }),
        ...(images ? { images } : {}),
      };
    }

    if (name === 'memory_read') {
      if (!ctx.memoryActions) {
        return { status: 'error', output: 'Persistent memory is disabled.' };
      }
      const query = typeof args.query === 'string' ? args.query : undefined;
      const list = await ctx.memoryActions.read(query);
      if (list.length === 0) {
        return { status: 'completed', output: 'No saved memories found.' };
      }
      return {
        status: 'completed',
        output: list
          .map((m) => `[${m.scope}] ${m.title} (${m.id}): ${m.content}`)
          .join('\n'),
      };
    }

    if (name === 'memory_write') {
      if (!ctx.memoryActions) {
        return { status: 'error', output: 'Persistent memory is disabled.' };
      }
      const title = String(args.title || '').trim();
      const content = String(args.content || '').trim();
      const scope = args.scope === 'session' ? 'session' : 'global';
      if (!title || !content) {
        return { status: 'error', output: 'Both title and content are required.' };
      }
      const saved = ctx.memoryActions.write(title, content, scope);
      return {
        status: 'completed',
        output: `Saved ${saved.scope} memory "${saved.title}" (${saved.id}).`,
      };
    }

    if (name === 'memory_delete') {
      if (!ctx.memoryActions) {
        return { status: 'error', output: 'Persistent memory is disabled.' };
      }
      const target = String(args.target || '').trim();
      if (!target) return { status: 'error', output: 'Missing memory id or title.' };
      const removed = ctx.memoryActions.remove(target);
      return {
        status: removed ? 'completed' : 'error',
        output: removed ? `Deleted memory "${target}".` : `Memory not found: ${target}`,
      };
    }

    if (name === 'web_search') {
      if (!ctx.webActions) {
        return { status: 'error', output: 'Web search is disabled in Engine Settings.' };
      }
      const query = String(args.query || '').trim();
      if (!query) return { status: 'error', output: 'Empty web search query.' };
      const maxResults = Math.max(1, Math.min(10, Number(args.max_results || 6)));
      const rawTopic = typeof args.topic === 'string' ? args.topic.trim().toLowerCase() : '';
      const rawRecency = typeof args.recency === 'string' ? args.recency.trim().toLowerCase() : '';
      const searchOptions: WebSearchRequestOptions = {
        ...(rawTopic === 'news' || rawTopic === 'general' ? { topic: rawTopic } : {}),
        ...(rawRecency === 'day' || rawRecency === 'week' || rawRecency === 'month' || rawRecency === 'year'
          ? { recency: rawRecency }
          : {}),
      };
      const res = await ctx.webActions.search(query, maxResults, searchOptions);
      if (!res.ok || res.results.length === 0) {
        return {
          status: 'error',
          output: res.error || `No web results found for "${query}".`,
        };
      }
      const formatted = res.results
        .map(
          (item, i) =>
            `${i + 1}. **${item.title}**\n   URL: ${item.url}${item.snippet ? `\n   ${item.snippet}` : ''}`
        )
        .join('\n\n');
      return {
        status: 'completed',
        output: `Web search results for "${query}"${res.provider ? ` (${res.provider})` : ''}:\n\n${formatted}\n\nUse fetch_url(url) to read a full page.`,
      };
    }

    if (name === 'fetch_url') {
      if (!ctx.webActions) {
        return { status: 'error', output: 'URL fetch is disabled in Engine Settings.' };
      }
      const url = String(args.url || '').trim();
      if (!url) return { status: 'error', output: 'URL is required.' };
      const maxChars = Math.max(500, Math.min(30000, Number(args.max_chars || 12000)));
      const res = await ctx.webActions.fetchUrl(url, maxChars);
      if (!res.ok || !res.markdown) {
        return {
          status: 'error',
          output: res.error || `Failed to fetch ${url}.`,
        };
      }
      const header = `Fetched: ${res.finalUrl || res.url}${res.title ? ` (${res.title})` : ''}${
        res.truncated ? ' [truncated]' : ''
      }`;
      return {
        status: 'completed',
        output: `${header}\n\n${res.markdown}`,
      };
    }

    if (name === 'search_images') {
      if (!ctx.webActions?.searchImages) {
        return { status: 'error', output: 'Web image search is disabled in Engine Settings.' };
      }
      const query = String(args.query || '').trim();
      if (!query) return { status: 'error', output: 'Empty image search query.' };
      const maxResults = Math.max(1, Math.min(10, Number(args.max_results || 6)));
      const res = await ctx.webActions.searchImages(query, maxResults);
      if (!res.ok) {
        return {
          status: 'error',
          output: res.error || `Image search failed for "${query}".`,
        };
      }
      if (res.images.length === 0) {
        return {
          status: 'completed',
          output: `No public raster images found for "${query}". Try a broader or more concrete visual search query.`,
        };
      }
      const formatted = res.images
        .map((img, i) => {
          const safeAlt = (img.title || 'Web image').replace(/[\[\]\r\n]/g, ' ').trim();
          const dims = img.width && img.height ? ` (${img.width}x${img.height})` : '';
          const credit = img.attribution ? `\n   Attribution: ${img.attribution}` : '';
          return `${i + 1}. **${safeAlt}**${dims}\n   Image URL: ${img.imageUrl}\n   Markdown: ![${safeAlt}](${img.imageUrl})\n   Source: ${img.sourceUrl}${credit}`;
        })
        .join('\n\n');
      const visionHint = ctx.visionSupported
        ? ' Because you have vision, you may call read_image(source) on 1-2 promising URLs above to visually inspect quality/relevance before embedding them (or search again if none fit).'
        : '';
      return {
        status: 'completed',
        output: `Image search results for "${query}"${res.provider ? ` (${res.provider})` : ''}:\n\n${formatted}\n\nTo display any of these images inline to the user, include its exact Markdown syntax \`![alt](image_url)\` in your reply (Foundry fetches and displays it through its secure image proxy). Only use exact URLs returned above—never invent image URLs.${visionHint}`,
      };
    }

    if (name === 'generate_image') {
      if (!ctx.generateImage) {
        return {
          status: 'error',
          output: 'Image generation is disabled. Enable it in Settings → Image Generation.',
        };
      }
      const prompt = String(args.prompt || '').trim();
      if (!prompt) {
        return {
          status: 'error',
          output: 'Provide a non-empty prompt to generate_image.',
        };
      }
      const rawSourceImage =
        typeof args.source_image === 'string' ? args.source_image.trim() : '';
      let referenceImage: import('./imageGen').ImageReferenceInput | undefined;
      if (rawSourceImage) {
        const sessionImgs = ctx.sessionImages || [];
        const isLastAlias = /^(last|latest)$/i.test(rawSourceImage);
        const matched = isLastAlias
          ? sessionImgs[sessionImgs.length - 1] || null
          : findSessionImageAttachment(sessionImgs, rawSourceImage);
        if (!matched) {
          return {
            status: 'error',
            output: `Could not find reference image "${rawSourceImage}" in this conversation. Attach an image or generate one first.`,
          };
        }
        referenceImage = {
          base64: matched.base64,
          mimeType: matched.mimeType,
          name: matched.name,
        };
      }
      const res = await ctx.generateImage({
        prompt,
        negativePrompt:
          typeof args.negative_prompt === 'string' ? args.negative_prompt.trim() : undefined,
        aspectRatio:
          typeof args.aspect_ratio === 'string' ? args.aspect_ratio.trim() : undefined,
        steps: typeof args.steps === 'number' ? args.steps : undefined,
        seed: typeof args.seed === 'number' ? args.seed : undefined,
        referenceImage,
        strength: typeof args.strength === 'number' ? args.strength : undefined,
        signal: ctx.signal,
      });
      if (!res.ok || !res.dataUrl || !res.base64) {
        return {
          status: 'error',
          output: `Image ${referenceImage ? 'editing' : 'generation'} failed: ${res.error || 'Unknown image backend error.'}`,
        };
      }
      const filename = res.filename || 'generated-image.png';
      const mimeType = res.mimeType || 'image/png';
      const approxBytes = Math.round((res.base64.length * 3) / 4);
      const attachmentId = `img-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      ctx.onAttachFile?.({
        id: attachmentId,
        name: filename,
        mimeType,
        size: approxBytes,
        kind: 'image',
        base64: res.base64,
        dataUrl: res.dataUrl,
        source: 'model',
        caption: prompt.slice(0, 140),
      });
      if (ctx.sessionImages) {
        ctx.sessionImages.push({
          index: ctx.sessionImages.length + 1,
          id: attachmentId,
          name: filename,
          mimeType,
          size: approxBytes,
          messageIndex: ctx.sessionImages.length,
          base64: res.base64,
        });
      }
      const dims = res.width && res.height ? `${res.width}x${res.height}` : 'image';
      const dur = typeof res.durationMs === 'number' ? ` in ${(res.durationMs / 1000).toFixed(1)}s` : '';
      return {
        status: 'completed',
        output: `${referenceImage ? `Edited ${referenceImage.name || 'reference image'} into` : 'Generated'} ${filename} (${dims}, ${mimeType}) via ${res.backend || 'image backend'}${res.model ? ` (${res.model})` : ''}${dur}. The image is now attached directly to your reply for the user.`,
      };
    }

    if (name === 'read_image') {
      if (!ctx.visionSupported) {
        return {
          status: 'error',
          output: 'Image inspection is unavailable because the active model does not support vision.',
        };
      }
      const rawSource = String(
        args.source || args.url || args.image_url || args.path || args.attachment || args.id || ''
      ).trim();
      const sessionImages = ctx.sessionImages || [];

      if (!rawSource || rawSource === '*') {
        return {
          status: 'completed',
          output: formatSessionAttachmentsManifest(sessionImages),
        };
      }

      if (ctx.readImageBudget && ctx.readImageBudget.used >= ctx.readImageBudget.max) {
        return {
          status: 'error',
          output: `Image inspection limit reached for this turn (max ${ctx.readImageBudget.max} images per turn). Use the images you have already inspected to decide or reply.`,
        };
      }

      if (/^https?:\/\//i.test(rawSource)) {
        if (!ctx.webActions?.readImage) {
          return {
            status: 'error',
            output: 'Web image inspection is disabled in Engine Settings.',
          };
        }
        const fetched = await ctx.webActions.readImage(rawSource);
        if (!fetched.ok) {
          return {
            status: 'error',
            output: `Could not load image from ${rawSource}: ${fetched.error}. Try another candidate URL or run a refined search_images query.`,
          };
        }
        if (ctx.readImageBudget) {
          ctx.readImageBudget.used += 1;
        }
        const dims =
          fetched.width && fetched.height ? `${fetched.width}x${fetched.height}` : undefined;
        const kb = `${Math.max(1, Math.round(fetched.byteSize / 1024))} KB`;
        const meta = [dims, fetched.mimeType, kb].filter(Boolean).join(', ');
        return {
          status: 'completed',
          output: `Loaded image from ${rawSource} (${meta}). Image pixels are attached in the visual observation message immediately following this tool turn.`,
          images: [
            {
              label: rawSource.split('/').pop()?.split('?')[0] || 'Web image',
              source: rawSource,
              base64: fetched.base64,
              mimeType: fetched.mimeType,
              dimensions: dims,
            },
          ],
        };
      }

      const matchedAttachment = findSessionImageAttachment(sessionImages, rawSource);
      if (matchedAttachment) {
        if (ctx.readImageBudget) {
          ctx.readImageBudget.used += 1;
        }
        const kb =
          matchedAttachment.size > 0
            ? `${Math.max(1, Math.round(matchedAttachment.size / 1024))} KB`
            : 'uploaded';
        return {
          status: 'completed',
          output: `Loaded uploaded image attachment:${matchedAttachment.index} "${matchedAttachment.name}" (${matchedAttachment.mimeType}, ${kb}). Image pixels are attached in the visual observation message immediately following this tool turn.`,
          images: [
            {
              label: matchedAttachment.name,
              source: `attachment:${matchedAttachment.index}`,
              base64: matchedAttachment.base64,
              mimeType: matchedAttachment.mimeType,
            },
          ],
        };
      }

      const normalizedPath = normalizeFilePath(rawSource);
      if (normalizedPath && ctx.files[normalizedPath]) {
        return {
          status: 'error',
          output: `"${normalizedPath}" is a text/code workspace file, not a raster image. Use read_file("${normalizedPath}") instead.`,
        };
      }

      const availableNote =
        sessionImages.length > 0
          ? `\n\n${formatSessionAttachmentsManifest(sessionImages)}`
          : ' Pass a public http(s) image URL (from search_images or fetch_url) or upload an image first.';
      return {
        status: 'error',
        output: `Image source not found: "${rawSource}".${availableNote}`,
      };
    }

    if (name === 'compact_context') {
      if (!ctx.compactContext) {
        return { status: 'error', output: 'Context compaction is unavailable in this session.' };
      }
      const keepRecent =
        args.keep_recent !== undefined ? Math.max(2, Math.min(12, Number(args.keep_recent))) : 4;
      const focus = typeof args.focus === 'string' && args.focus.trim() ? args.focus.trim() : undefined;
      const res = await ctx.compactContext({ keepRecent, focus });
      return {
        status: 'completed',
        output: res.message,
      };
    }

    if (name === 'routine_list') {
      if (!ctx.routineActions) {
        return { status: 'error', output: 'Routines are unavailable in this session.' };
      }
      const list = ctx.routineActions.list();
      if (list.length === 0) {
        return { status: 'completed', output: 'No scheduled routines configured.' };
      }
      const lines = list.map((r) => {
        const status = r.enabled ? (r.queuedAt ? 'queued (offline)' : 'active') : 'paused';
        const nextStr = new Date(r.nextRunAt).toLocaleString();
        const wsScope = formatRoutineWorkspaceScope(r);
        return `- ${r.name} (${r.id}) · ${formatRoutineSchedule(r)} · ${status} · offline: ${r.offlinePolicy} · workspace: ${wsScope}${r.model ? ` · model: ${r.model}` : ''} · next: ${nextStr}\n  Prompt: ${r.prompt}`;
      });
      return { status: 'completed', output: lines.join('\n') };
    }

    if (name === 'routine_create') {
      if (!ctx.routineActions) {
        return { status: 'error', output: 'Routines are unavailable in this session.' };
      }
      const rName = String(args.name || '').trim();
      const rPrompt = String(args.prompt || '').trim();
      if (!rName || !rPrompt) {
        return { status: 'error', output: 'Both name and prompt are required to create a routine.' };
      }
      const workspaceScope =
        args.workspace_scope !== undefined
          ? normalizeWorkspaceScope(args.workspace_scope)
          : typeof args.workspace_session_id === 'string' && args.workspace_session_id.trim()
          ? 'session'
          : 'none';
      const res = ctx.routineActions.create({
        name: rName,
        prompt: rPrompt,
        cadence: normalizeCadence(args.cadence),
        hour: args.hour !== undefined ? Number(args.hour) : undefined,
        minute: args.minute !== undefined ? Number(args.minute) : undefined,
        dayOfWeek:
          args.day_of_week !== undefined ? parseDayOfWeek(args.day_of_week, 1) : undefined,
        model: typeof args.model === 'string' && args.model.trim() ? args.model.trim() : undefined,
        offlinePolicy:
          args.offline_policy !== undefined
            ? normalizeOfflinePolicy(args.offline_policy)
            : 'queue',
        workspaceScope,
        workspaceSessionId:
          typeof args.workspace_session_id === 'string' && args.workspace_session_id.trim()
            ? args.workspace_session_id.trim()
            : undefined,
        enabled: args.enabled !== undefined ? Boolean(args.enabled) : true,
        source: 'model',
      });
      if (!res.saved) {
        return { status: 'error', output: res.error || 'Failed to create routine.' };
      }
      const s = res.saved;
      return {
        status: 'completed',
        output: `Created routine "${s.name}" (${s.id}) — ${formatRoutineSchedule(s)}, workspace: ${formatRoutineWorkspaceScope(s)}, offline policy: ${s.offlinePolicy}, next run: ${new Date(s.nextRunAt).toLocaleString()}.`,
      };
    }

    if (name === 'routine_update') {
      if (!ctx.routineActions) {
        return { status: 'error', output: 'Routines are unavailable in this session.' };
      }
      const target = String(args.target || args.id || '').trim();
      if (!target) {
        return { status: 'error', output: 'Missing target routine ID or name.' };
      }
      const patch: Partial<Omit<RoutineInput, 'id'>> = {};
      if (typeof args.name === 'string') patch.name = args.name;
      if (typeof args.prompt === 'string') patch.prompt = args.prompt;
      if (args.cadence !== undefined) patch.cadence = normalizeCadence(args.cadence);
      if (args.hour !== undefined) patch.hour = Number(args.hour);
      if (args.minute !== undefined) patch.minute = Number(args.minute);
      if (args.day_of_week !== undefined) patch.dayOfWeek = parseDayOfWeek(args.day_of_week, 1);
      if (typeof args.model === 'string') patch.model = args.model;
      if (args.offline_policy !== undefined) {
        patch.offlinePolicy = normalizeOfflinePolicy(args.offline_policy);
      }
      if (args.workspace_scope !== undefined) {
        patch.workspaceScope = normalizeWorkspaceScope(args.workspace_scope);
      }
      if (typeof args.workspace_session_id === 'string') {
        patch.workspaceSessionId = args.workspace_session_id;
        if (args.workspace_scope === undefined && args.workspace_session_id.trim()) {
          patch.workspaceScope = 'session';
        }
      }
      if (args.enabled !== undefined) patch.enabled = Boolean(args.enabled);

      const res = ctx.routineActions.update(target, patch);
      if (!res.updated) {
        return { status: 'error', output: res.error || `Routine not found: ${target}` };
      }
      const u = res.updated;
      return {
        status: 'completed',
        output: `Updated routine "${u.name}" (${u.id}) — ${formatRoutineSchedule(u)}, ${u.enabled ? 'active' : 'paused'}, workspace: ${formatRoutineWorkspaceScope(u)}, offline policy: ${u.offlinePolicy}, next run: ${new Date(u.nextRunAt).toLocaleString()}.`,
      };
    }

    if (name === 'routine_delete') {
      if (!ctx.routineActions) {
        return { status: 'error', output: 'Routines are unavailable in this session.' };
      }
      const target = String(args.target || args.id || '').trim();
      if (!target) {
        return { status: 'error', output: 'Missing target routine ID or name.' };
      }
      const res = ctx.routineActions.remove(target);
      if (!res.deleted) {
        return { status: 'error', output: `Routine not found: ${target}` };
      }
      return {
        status: 'completed',
        output: `Deleted routine "${res.deleted.name}" (${res.deleted.id}).`,
      };
    }

    if (name === 'read_skill') {
      const allSkills = ctx.skillActions ? ctx.skillActions.list() : ctx.skills || [];
      const enabledSkills = allSkills.filter((s) => s.enabled);
      if (enabledSkills.length === 0) {
        return { status: 'completed', output: 'No enabled skills are configured.' };
      }
      const requested = typeof args.name === 'string' ? args.name.trim() : '';
      if (!requested || requested === '*') {
        const list = enabledSkills
          .map((s) => `- ${s.slug} (${s.name}): ${s.description}`)
          .join('\n');
        return { status: 'completed', output: `Enabled skills:\n${list}` };
      }
      const matched = findSkillByTarget(enabledSkills, requested);
      if (!matched) {
        const available = enabledSkills.map((s) => s.slug).join(', ');
        return {
          status: 'error',
          output: `Skill not found: "${requested}". Available skills: ${available}`,
        };
      }
      return {
        status: 'completed',
        output: `# Skill: ${matched.name} (${matched.slug})\n\n${matched.instructions}`,
      };
    }

    if (name === 'write_skill') {
      if (!ctx.skillActions) {
        return { status: 'error', output: 'Writing skills is unavailable in this session.' };
      }
      const sTarget = String(args.target || args.id || '').trim();
      const sName = typeof args.name === 'string' ? args.name.trim() : '';
      const sSlug = typeof args.slug === 'string' ? args.slug.trim() : '';
      const sDesc = typeof args.description === 'string' ? args.description.trim() : undefined;
      const sInstructions =
        typeof args.instructions === 'string' ? args.instructions.trim() : undefined;

      const existingSkills = ctx.skillActions.list();
      const matchedExisting =
        (sTarget ? findSkillByTarget(existingSkills, sTarget) : undefined) ||
        (sSlug ? findSkillByTarget(existingSkills, sSlug) : undefined) ||
        (sName
          ? existingSkills.find((s) => s.name.toLowerCase() === sName.toLowerCase())
          : undefined);

      if (!matchedExisting && (!sName || !sInstructions)) {
        return {
          status: 'error',
          output:
            'When creating a new skill, both name and instructions are required (or pass target to edit an existing skill).',
        };
      }

      const { saved, updatedExisting } = ctx.skillActions.write({
        id: matchedExisting?.id,
        target: sTarget || undefined,
        name: sName || undefined,
        slug: sSlug || undefined,
        description: sDesc,
        instructions: sInstructions,
        alwaysActive: args.always_active !== undefined ? Boolean(args.always_active) : undefined,
        enabled: args.enabled !== undefined ? Boolean(args.enabled) : undefined,
        source: 'model',
      });
      const verb = updatedExisting || Boolean(matchedExisting) ? 'Updated' : 'Created';
      return {
        status: 'completed',
        output: `${verb} skill "${saved.name}" (/${saved.slug}) — ${saved.alwaysActive ? 'Always Active' : 'On-Demand (read_skill or /' + saved.slug + ')'}.`,
      };
    }

    if (name === 'delete_skill') {
      if (!ctx.skillActions) {
        return { status: 'error', output: 'Deleting skills is unavailable in this session.' };
      }
      const target = String(args.target || args.name || args.slug || '').trim();
      if (!target) {
        return { status: 'error', output: 'Missing skill slug, name, or ID to delete.' };
      }
      const { deleted } = ctx.skillActions.remove(target);
      if (!deleted) {
        return { status: 'error', output: `Skill not found: "${target}".` };
      }
      return {
        status: 'completed',
        output: `Deleted skill "${deleted.name}" (/${deleted.slug}).`,
      };
    }

    return { status: 'error', output: `Unknown tool: ${name}` };
  } catch (err) {
    return {
      status: 'error',
      output: err instanceof Error ? err.message : 'Tool execution error',
    };
  }
}

export async function runLiveOllamaAgentLoop(params: {
  model: string;
  messages: ChatMessage[];
  settings: InferenceSettings;
  workspaceFiles: Record<string, WorkspaceFile>;
  artifactVersions?: Record<string, ArtifactVersion[]>;
  diskRoot?: string;
  disk?: WorkspaceDiskAccess;
  workspaceReadOnly?: boolean;
  workspaceAccessDisabled?: boolean;
  workspaceToolsEnabled?: boolean;
  enableFindFiles?: boolean;
  disableRunCommand?: boolean;
  planMode?: boolean;
  deepResearchMode?: boolean;
  allowSubAgents?: boolean;
  ragContextBlock?: string;
  promptOptions?: HarnessPromptOptions;
  compactedMessageCount?: number;
  signal: AbortSignal;
  onUpdate: (
    text: string,
    steps: AgentToolStep[],
    stats?: GenerationStats,
    thinking?: StreamThinkingMeta,
    rounds?: AgentRound[]
  ) => void;
  onUpsertFile: UpsertFileHandler;
  onWriteArtifact?: (artifact: ParsedArtifact) => void;
  onPatchArtifact?: (
    artifactId: string,
    patchedContent: string,
    meta?: { title?: string; type?: ArtifactType; language?: string; lineStart?: number; matchType?: string }
  ) => void;
  onDeleteFile?: DeleteFileHandler;
  onAttachFile?: (attachment: UploadedAttachment) => void;
  readDiskFile?: ToolExecutionContext['readDiskFile'];
  execCommand: ToolExecutionContext['execCommand'];
  execPython?: ToolExecutionContext['execPython'];
  requestPatchApproval?: (targetLabel: string, stepId: string) => Promise<boolean>;
  requestCommandApproval?: (command: string, stepId: string) => Promise<boolean>;
  requestDeleteApproval?: (path: string, stepId: string) => Promise<boolean>;
  /** Returns active session + persistent approval rules (evaluated dynamically before each gated call). */
  getApprovalRules?: () => readonly ToolApprovalRule[];
  requestUserClarification?: (request: AskUserRequest) => Promise<AskUserAnswerMap | null>;
  mcpServers?: readonly McpServerConfig[];
  mcpTools?: readonly McpToolDescriptor[];
  semanticSearch?: (query: string, topK?: number) => Promise<SemanticSearchHit[]>;
  memoryActions?: ToolExecutionContext['memoryActions'];
  webActions?: ToolExecutionContext['webActions'];
  generateImage?: ToolExecutionContext['generateImage'];
  visionSupported?: boolean;
  compactContext?: ToolExecutionContext['compactContext'];
  routineActions?: ToolExecutionContext['routineActions'];
  skills?: SkillEntry[];
  skillActions?: ToolExecutionContext['skillActions'];
  consumeSteeringNotes?: () => string[];
  shouldSynthesizeNow?: () => boolean;
  streamTurn?: typeof streamOllamaWireTurn;
}): Promise<{
    text: string;
    thinking: string;
    steps: AgentToolStep[];
    rounds: AgentRound[];
    stats: GenerationStats;
    attachments?: UploadedAttachment[];
    interruption?: StreamInterruption;
    postTurnCachePrefix?: OllamaCachePrefix;
  }> {
  const {
    model,
    messages,
    settings,
    workspaceFiles,
    artifactVersions,
    diskRoot,
    disk,
    workspaceReadOnly = false,
    workspaceAccessDisabled = false,
    workspaceToolsEnabled = true,
    enableFindFiles = false,
    disableRunCommand = false,
    planMode = false,
    deepResearchMode = false,
    allowSubAgents = true,
    ragContextBlock,
    promptOptions,
    compactedMessageCount,
    signal,
    onUpdate,
    onUpsertFile,
    onWriteArtifact,
    onPatchArtifact,
    onDeleteFile,
    onAttachFile,
    readDiskFile,
    execCommand,
    execPython,
    requestPatchApproval,
    requestCommandApproval,
    requestDeleteApproval,
    getApprovalRules,
    requestUserClarification,
    mcpServers = [],
    mcpTools = [],
    semanticSearch,
    memoryActions,
    webActions,
    generateImage,
    visionSupported = false,
    compactContext,
    routineActions,
    skills,
    skillActions,
    consumeSteeringNotes,
    shouldSynthesizeNow,
    streamTurn = streamOllamaWireTurn,
  } = params;

  const effectiveReadOnly = workspaceReadOnly || planMode;
  const effectiveDisableRunCommand = disableRunCommand || planMode;
  const localFiles: Record<string, WorkspaceFile> = { ...workspaceFiles };
  const localArtifacts: Record<string, ArtifactVersion[]> = {};
  for (const [artId, list] of Object.entries(artifactVersions || promptOptions?.artifactVersions || {})) {
    if (Array.isArray(list) && list.length > 0) {
      localArtifacts[artId] = [...list];
    }
  }
  const mutatedArtifactIds = new Set<string>();
  const sessionImages = collectSessionImageAttachments(messages);
  const unlockedDeferredTools = new Set<string>(
    collectUnlockedDeferredToolsFromMessages(messages)
  );
  const routedVision = resolveRoutedModel({
    task: 'vision',
    activeModel: model,
    settings,
  });
  const hasVisionCapability = Boolean(visionSupported) || routedVision.routed;
  const canReadImage =
    hasVisionCapability && (Boolean(webActions?.readImage) || sessionImages.length > 0);
  const readImageBudget = { used: 0, max: MAX_READ_IMAGES_PER_TURN };
  const mcpToolByName = new Map<string, McpToolDescriptor>();
  for (const t of mcpTools) {
    mcpToolByName.set(t.namespacedName, t);
  }
  const mcpServerById = new Map<string, McpServerConfig>();
  for (const s of mcpServers) {
    mcpServerById.set(s.id, s);
  }
  const autoVerifyCommand = (settings.autoVerifyCommand || 'auto').trim() || 'auto';
  const autoVerifyActive =
    Boolean(settings.autoVerifyEnabled) &&
    Boolean(autoVerifyCommand) &&
    !effectiveReadOnly &&
    !workspaceAccessDisabled &&
    !effectiveDisableRunCommand;
  const autoVerifyMaxRetries = Math.max(1, Math.min(3, Number(settings.autoVerifyMaxRetries || 2)));
  const { maxSteps } = resolveEffectiveAgentMaxSteps({
    maxAgentSteps: settings.maxAgentSteps,
    deepResearchMode,
    autoVerifyActive,
    autoVerifyMaxRetries,
  });
  const evaluateToolApproval = (toolName: string, toolArgs: Record<string, unknown>) => {
    const targetInfo = extractApprovalTarget(toolName, toolArgs);
    if (!targetInfo) return { decision: 'ask' as const };
    const rules = getApprovalRules ? getApprovalRules() : settings.approvalRules || [];
    return evaluateApprovalRules(rules, targetInfo.tool, targetInfo.target);
  };
  let activePromptOptions: HarnessPromptOptions | undefined = {
    ...(promptOptions || {}),
    visionSupported: hasVisionCapability,
    readImageToolEnabled: canReadImage,
    autoVerifyEnabled: autoVerifyActive,
    subAgentsEnabled: allowSubAgents,
    askUserEnabled: Boolean(requestUserClarification),
    mcpToolNames: mcpTools.map((t) => t.namespacedName),
    workspaceAccessDisabled,
    workspaceToolsEnabled,
    workspaceReadOnly: effectiveReadOnly,
    findFilesToolEnabled: enableFindFiles,
    runCommandEnabled: !effectiveDisableRunCommand,
    pythonToolEnabled: settings.pythonToolEnabled !== false,
    compactionToolEnabled: Boolean(compactContext),
    routinesToolEnabled: Boolean(routineActions),
    skillsWriteEnabled: Boolean(skillActions),
    memoryEnabled: Boolean(memoryActions),
    webToolsEnabled: Boolean(webActions),
    ...(planMode ? { planMode: true } : {}),
    ...(deepResearchMode ? { deepResearchMode: true } : {}),
  };
  let activeCompactedCount = compactedMessageCount || 0;
  let wireMessages: OllamaWireMessage[] = buildOllamaMessagesPayload(
    messages,
    settings,
    localFiles,
    ragContextBlock,
    activePromptOptions,
    activeCompactedCount
  );
  let historyBoundaryIndex = wireMessages.length;

  const steps: AgentToolStep[] = [];
  const rounds: AgentRound[] = [];
  let attachedFiles: UploadedAttachment[] = [];
  let finalText = '';
  let lastThinking = '';
  let lastStats: GenerationStats = {};
  let interruption: StreamInterruption | undefined;
  let finishedCleanly = false;
  let lastActiveTools: unknown[] = [];
  let lastVerifyStepIndex = 0;
  let verifyAttempts = 0;
  let forcedSynthesisRequested = false;
  let forcedSynthesisExecuted = false;
  const loopGuard = new ToolLoopGuard();

  const injectForcedSynthesisDirective = (
    targetRound: AgentRound | null,
    latestVisibleText: string
  ) => {
    if (forcedSynthesisRequested) return;
    forcedSynthesisRequested = true;
    const synthStep: AgentToolStep = {
      id: `synth-now-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      name: 'synthesize_now',
      arguments: { reason: 'user_requested' },
      status: 'completed',
      output: 'Stopping further research and synthesizing the final answer from gathered evidence.',
    };
    steps.push(synthStep);
    if (targetRound) {
      targetRound.stepIds.push(synthStep.id);
    }
    wireMessages.push({
      role: 'user',
      content:
        '[User clicked "Synthesize now" — stop all further searches, browsing, and tool calls immediately. Synthesize your complete, well-structured final answer right now using all evidence and sources gathered up to this point. Clearly cite the sources already collected and briefly note any areas that were not yet verified due to stopping early.]',
    });
    onUpdate(
      latestVisibleText,
      steps.map((s) => ({ ...s })),
      lastStats,
      {
        thinking: lastThinking || undefined,
        isThinking: false,
      },
      [...rounds]
    );
  };

  const drainSteeringNotes = (
    targetRound: AgentRound | null,
    latestVisibleText: string,
    onBeforePushSteering?: () => void
  ): boolean => {
    if (!consumeSteeringNotes || signal.aborted) return false;
    const rawNotes = consumeSteeringNotes()
      .map((n) => n.trim())
      .filter(Boolean);
    if (rawNotes.length === 0) return false;
    onBeforePushSteering?.();
    const combinedNote =
      rawNotes.length === 1
        ? rawNotes[0]
        : rawNotes.map((n, idx) => `${idx + 1}. ${n}`).join('\n');
    const steerStep: AgentToolStep = {
      id: `steer-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      name: 'user_steering',
      arguments: { note: combinedNote },
      status: 'completed',
      output: combinedNote,
    };
    steps.push(steerStep);
    if (targetRound) {
      targetRound.stepIds.push(steerStep.id);
    }
    wireMessages.push({
      role: 'user',
      content: `[Live steering note from user — incorporate this immediately on your next step without restarting completed work:]\n${combinedNote}`,
    });
    onUpdate(
      latestVisibleText,
      steps.map((s) => ({ ...s })),
      lastStats,
      {
        thinking: lastThinking || undefined,
        isThinking: false,
      },
      [...rounds]
    );
    return true;
  };

  for (
    let turn = 0;
    turn < maxSteps || (forcedSynthesisRequested && !forcedSynthesisExecuted);
    turn++
  ) {
    if (signal.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }

    if (!forcedSynthesisRequested && shouldSynthesizeNow?.()) {
      injectForcedSynthesisDirective(null, '');
    }

    const activeTools = forcedSynthesisRequested
      ? []
      : filterActiveAgentTools({
          allowSubAgents: allowSubAgents && !deepResearchMode,
          allowAskUser: Boolean(requestUserClarification),
          workspaceAccessDisabled,
          workspaceToolsEnabled,
          workspaceReadOnly: effectiveReadOnly,
          disableRunCommand: effectiveDisableRunCommand,
          pythonToolEnabled: settings.pythonToolEnabled !== false,
          enableFindFiles,
          semanticSearchEnabled: Boolean(semanticSearch),
          webToolsEnabled: Boolean(webActions),
          searchImagesEnabled: Boolean(webActions?.searchImages),
          readImageEnabled: canReadImage,
          compactContextEnabled: Boolean(compactContext),
          memoryEnabled: Boolean(memoryActions),
          routinesEnabled: Boolean(routineActions),
          hasEnabledSkills: (skillActions ? skillActions.list() : skills || []).some((s) => s.enabled),
          skillsWriteEnabled: Boolean(skillActions),
          imageGenEnabled: Boolean(generateImage && settings.imageGen?.enabled),
          unlockedDeferredTools,
          mcpTools,
        });
    if (forcedSynthesisRequested) {
      forcedSynthesisExecuted = true;
    }
    lastActiveTools = activeTools;
    const resolveValidationToolsForCall = (toolName: string): ToolSchemaDefinition[] => {
      if (
        DEFERRED_TOOL_NAMES.has(toolName) &&
        !activeTools.some((t) => t.function.name === toolName)
      ) {
        const def = AGENT_TOOL_DEFINITIONS.find((t) => t.function.name === toolName);
        if (def) {
          unlockedDeferredTools.add(toolName);
          return [...activeTools, def];
        }
      }
      return activeTools;
    };

    if (turn > 0) {
      onUpdate(
        '',
        [...steps],
        lastStats,
        { thinking: undefined, isThinking: false },
        [...rounds]
      );
    }

    // Condense older bulky tool outputs (beyond the latest 3) into multi-line digests so long loops fit num_ctx
    const prunedTurn = pruneHistoricalToolMessages(wireMessages, {
      keepRecentCount: 3,
      minCharsToPrune: 900,
      maxDigestChars: 760,
    });
    const turnWireMessages = prunedTurn.prunedCount > 0 ? prunedTurn.messages : wireMessages;

    const turnResult = await streamTurn({
      model,
      wireMessages: turnWireMessages,
      settings,
      tools: activeTools,
      signal,
      onChunk: (accumulated, stats, thinking) => {
        if (stats) lastStats = stats;
        if (thinking?.thinking) lastThinking = thinking.thinking;
        const liveSteps = extractStreamingToolSteps(
          accumulated,
          thinking?.toolCalls,
          turn,
          Boolean(thinking?.bufferingToolCall)
        );
        const visibleText = stripStreamingToolCallMarkup(accumulated);
        onUpdate(
          visibleText,
          liveSteps.length > 0 ? [...steps, ...liveSteps] : [...steps],
          stats,
          thinking,
          [...rounds]
        );
      },
    });

    lastStats = turnResult.stats;
    lastThinking = turnResult.thinking;
    const nativeCalls = turnResult.toolCalls.map(normalizeNativeToolCall);
    const xmlCalls = nativeCalls.length === 0 ? parseXmlToolCalls(turnResult.text) : [];
    const calls = [...nativeCalls, ...xmlCalls];

    if (calls.length === 0) {
      const hasTagMarkup =
        turnResult.text.includes('<artifact') ||
        turnResult.text.includes('<antArtifact') ||
        turnResult.text.includes('<foundry_file') ||
        turnResult.text.includes('<file ') ||
        turnResult.text.includes('<foundry_patch') ||
        turnResult.text.includes('<foundry_artifact_patch') ||
        turnResult.text.includes('<artifact_patch') ||
        turnResult.text.includes('<patch ') ||
        turnResult.text.includes('```');
      const parsedTurn =
        autoVerifyActive || hasTagMarkup
          ? parseAssistantResponse(turnResult.text, { isFinal: true })
          : null;
      const completedTagSteps: AgentToolStep[] = [];
      if (parsedTurn) {
        parsedTurn.artifacts.forEach((a, idx) => {
          const lines = a.content ? a.content.split('\n').length : 0;
          completedTagSteps.push({
            id: `tag-artifact-${turn}-${idx}`,
            name: 'write_artifact',
            arguments: {
              id: a.id,
              title: a.title,
              type: a.type,
              language: a.language,
            },
            status: 'completed',
            output: `Wrote artifact "${a.title}" (${lines} lines).`,
          });
        });
        parsedTurn.files.forEach((f, idx) => {
          const lines = f.content ? f.content.split('\n').length : 0;
          completedTagSteps.push({
            id: `tag-file-${turn}-${idx}`,
            name: 'write_file',
            arguments: { path: f.path },
            status: 'completed',
            output: `Wrote ${f.path} (${lines} lines).`,
          });
        });
        parsedTurn.patches.forEach((p, idx) => {
          const isArtifact = p.targetType === 'artifact' || Boolean(p.artifactId);
          completedTagSteps.push({
            id: `tag-patch-${turn}-${idx}`,
            name: isArtifact ? 'patch_artifact' : 'patch_file',
            arguments: {
              ...(isArtifact ? { id: p.artifactId || p.path } : { path: p.path }),
            },
            status: 'completed',
            output: `Emitted patch for ${isArtifact ? p.artifactId || p.path : p.path}.`,
          });
        });
      }
      const verifyFiles: Record<string, WorkspaceFile> = { ...localFiles };
      const pendingTagUpserts: Array<{ path: string; content: string; previousContent?: string }> = [];
      const pendingArtifactTagPatches: Array<{
        artifactId: string;
        patchedContent: string;
        lineStart?: number;
        matchType?: string;
      }> = [];
      const verifyArtifactsMap = new Map<string, ParsedArtifact>();
      for (const artId of mutatedArtifactIds) {
        const list = localArtifacts[artId];
        if (list && list.length > 0) {
          verifyArtifactsMap.set(artId, list[list.length - 1].artifact);
        }
      }

      if (parsedTurn) {
        for (const art of parsedTurn.artifacts) {
          verifyArtifactsMap.set(art.id, art);
        }
        for (const f of parsedTurn.files) {
          const p = normalizeFilePath(f.path);
          if (!p) continue;
          const prev = verifyFiles[p]?.content;
          verifyFiles[p] = {
            path: p,
            content: f.content,
            language: f.language || inferLanguageFromPath(p),
            updatedAt: Date.now(),
            createdBy: 'model',
            previousContent: prev !== f.content ? prev : undefined,
          };
          pendingTagUpserts.push({ path: p, content: f.content, previousContent: prev });
        }
        if (!settings.requirePatchApproval) {
          for (const patch of parsedTurn.patches) {
            const isExplicitArtifact = patch.targetType === 'artifact' || Boolean(patch.artifactId);
            const p = normalizeFilePath(patch.path);
            const existingFile = !isExplicitArtifact ? verifyFiles[p] : undefined;
            if (existingFile) {
              const patched = applySurgicalPatch(existingFile.content, patch.hunks);
              if (patched.success) {
                verifyFiles[p] = {
                  ...existingFile,
                  content: patched.patchedContent,
                  updatedAt: Date.now(),
                  createdBy: 'model',
                  previousContent: existingFile.content,
                };
                pendingTagUpserts.push({
                  path: p,
                  content: patched.patchedContent,
                  previousContent: existingFile.content,
                });
              }
              continue;
            }
            const resolvedArt = resolveArtifactVersionEntry(
              localArtifacts,
              patch.artifactId || patch.path
            );
            if (resolvedArt) {
              const currentArt = verifyArtifactsMap.get(resolvedArt.id) || resolvedArt.latest.artifact;
              const patched = applySurgicalPatch(currentArt.content, patch.hunks);
              if (patched.success) {
                const updatedArt: ParsedArtifact = {
                  ...currentArt,
                  content: patched.patchedContent,
                  isStreaming: false,
                };
                verifyArtifactsMap.set(resolvedArt.id, updatedArt);
                pendingArtifactTagPatches.push({
                  artifactId: resolvedArt.id,
                  patchedContent: patched.patchedContent,
                  lineStart: patched.hunkResults[0]?.lineStart,
                  matchType: patched.hunkResults[0]?.matchType,
                });
              }
            }
          }
        }
      }

      const verifyArtifacts = Array.from(verifyArtifactsMap.values());
      const hasTagCodeEdits = Boolean(
        parsedTurn &&
          (parsedTurn.files.length > 0 ||
            parsedTurn.patches.length > 0 ||
            verifyArtifacts.some(
              (a) => a.type === 'react' || (a.type === 'code' && isPythonLanguage(a.language))
            ))
      );
      const didMutateCode =
        hasWorkspaceMutationSince(steps, lastVerifyStepIndex) || hasTagCodeEdits;
      const verifyPlan =
        autoVerifyActive && didMutateCode
          ? resolveAutoVerifyPlan(
              autoVerifyCommand,
              verifyFiles,
              diskRoot,
              verifyArtifacts
            )
          : { mode: 'skip' as const, command: '' };

      const canExecutePlan =
        verifyPlan.mode === 'static' || (verifyPlan.mode === 'command' && Boolean(execCommand));

      const shouldRunAutoVerify =
        autoVerifyActive &&
        !turnResult.interruption &&
        didMutateCode &&
        canExecutePlan &&
        !alreadyRanSameVerifyAfterLastEdit(steps, verifyPlan.command) &&
        verifyAttempts <= autoVerifyMaxRetries;

      if (completedTagSteps.length > 0) {
        steps.push(...completedTagSteps);
      }

      if (shouldRunAutoVerify) {
        verifyAttempts += 1;
        const maxAttempts = autoVerifyMaxRetries + 1;
        const verifyStepId = `verify-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
        const verifyRuleEval =
          verifyPlan.mode === 'command'
            ? evaluateToolApproval('auto_verify', { command: verifyPlan.command })
            : { decision: 'ask' as const };
        const needsShellApproval =
          verifyPlan.mode === 'command' &&
          verifyRuleEval.decision === 'ask' &&
          Boolean(settings.requireCommandApproval) &&
          typeof requestCommandApproval === 'function';
        const verifyStep: AgentToolStep = {
          id: verifyStepId,
          name: 'auto_verify',
          arguments: {
            command: verifyPlan.command,
            attempt: verifyAttempts,
            maxAttempts,
          },
          status:
            verifyRuleEval.decision === 'deny'
              ? 'rejected'
              : needsShellApproval
              ? 'awaiting_approval'
              : 'running',
        };
        steps.push(verifyStep);
        onUpdate(
          turnResult.text,
          [...steps],
          lastStats,
          { thinking: lastThinking || undefined, isThinking: false },
          [...rounds]
        );

        let verifyRejected = false;
        if (verifyRuleEval.decision === 'deny') {
          verifyRejected = true;
          verifyStep.status = 'rejected';
          verifyStep.output = `Auto-verify command blocked by approval rule (${verifyRuleEval.matchedRule?.pattern || 'deny'}).`;
          onUpdate(
            turnResult.text,
            [...steps],
            lastStats,
            { thinking: lastThinking || undefined, isThinking: false },
            [...rounds]
          );
        } else if (needsShellApproval && requestCommandApproval) {
          const approved = await requestCommandApproval(verifyPlan.command, verifyStepId);
          if (!approved) {
            verifyRejected = true;
            verifyStep.status = 'rejected';
            verifyStep.output = 'Auto-verify command rejected by user.';
            onUpdate(
              turnResult.text,
              [...steps],
              lastStats,
              { thinking: lastThinking || undefined, isThinking: false },
              [...rounds]
            );
          } else {
            verifyStep.status = 'running';
            onUpdate(
              turnResult.text,
              [...steps],
              lastStats,
              { thinking: lastThinking || undefined, isThinking: false },
              [...rounds]
            );
          }
        }

        if (!verifyRejected) {
          const verifyStarted = performance.now();
          let executedCommand = verifyPlan.command;
          let verifyExitCode = 1;
          let verifyStdout = '';
          let verifyStderr = '';
          let flushedPendingUpserts = false;
          try {
            if (verifyPlan.mode === 'static') {
              const res = verifyWorkspaceStatic(verifyFiles, verifyArtifacts);
              verifyExitCode = res.exitCode;
              verifyStdout = res.stdout;
              verifyStderr = res.stderr;
            } else if (execCommand) {
              // Ensure tag-emitted files exist on disk before running shell verification in a bound folder
              if (diskRoot && pendingTagUpserts.length > 0) {
                for (const up of pendingTagUpserts) {
                  localFiles[up.path] = verifyFiles[up.path];
                  onUpsertFile(up.path, up.content, up.previousContent);
                }
                flushedPendingUpserts = true;
              }
              let res = await execCommand(executedCommand, verifyFiles, diskRoot);
              if (
                autoVerifyCommand.toLowerCase() === 'auto' &&
                isMissingCommandError(res.exitCode, res.stdout || '', res.stderr || '')
              ) {
                const fallbacks = getAutoVerifyFallbackCommands(executedCommand, verifyFiles);
                let resolvedByFallback = false;
                for (const fallbackCmd of fallbacks) {
                  const fbRes = await execCommand(fallbackCmd, verifyFiles, diskRoot);
                  if (!isMissingCommandError(fbRes.exitCode, fbRes.stdout || '', fbRes.stderr || '')) {
                    executedCommand = fallbackCmd;
                    verifyStep.arguments = { ...verifyStep.arguments, command: executedCommand };
                    res = fbRes;
                    resolvedByFallback = true;
                    break;
                  }
                }
                if (!resolvedByFallback) {
                  // Host shell lacks python3/pytest; fall back cleanly to built-in static checker
                  executedCommand = 'static syntax & import check';
                  verifyStep.arguments = { ...verifyStep.arguments, command: executedCommand };
                  res = verifyWorkspaceStatic(verifyFiles, verifyArtifacts);
                }
              }
              verifyExitCode = res.exitCode;
              verifyStdout = res.stdout || '';
              verifyStderr = res.stderr || '';
              if (disk) {
                const applied = applyDiskChanges(localFiles, await disk.sync());
                applyDiskChanges(verifyFiles, applied);
              }
            }
          } catch (err) {
            verifyExitCode = 1;
            verifyStderr = err instanceof Error ? err.message : String(err);
          }

          verifyStep.status = verifyExitCode === 0 ? 'completed' : 'error';
          verifyStep.durationMs = Math.round(performance.now() - verifyStarted);
          verifyStep.output = formatAutoVerifyStepOutput({
            command: executedCommand,
            exitCode: verifyExitCode,
            stdout: verifyStdout,
            stderr: verifyStderr,
            attempt: verifyAttempts,
            maxAttempts,
          });
          lastVerifyStepIndex = steps.length;

          const canRetryAutoFix =
            verifyExitCode !== 0 &&
            verifyAttempts <= autoVerifyMaxRetries &&
            turn + 1 < maxSteps &&
          !signal.aborted;

        if (canRetryAutoFix) {
          // Persist any XML file/patch edits into localFiles/localArtifacts before looping so the model can patch them
          if (!flushedPendingUpserts) {
            for (const up of pendingTagUpserts) {
              localFiles[up.path] = verifyFiles[up.path];
              onUpsertFile(up.path, up.content, up.previousContent);
            }
          }
          for (const ap of pendingArtifactTagPatches) {
            if (localArtifacts[ap.artifactId]) {
              localArtifacts[ap.artifactId] = createPatchedVersion(
                localArtifacts[ap.artifactId],
                ap.patchedContent,
                { label: `Surgical patch · line ${ap.lineStart || 1}` }
              );
              mutatedArtifactIds.add(ap.artifactId);
              onPatchArtifact?.(ap.artifactId, ap.patchedContent, {
                lineStart: ap.lineStart,
                matchType: ap.matchType,
              });
            }
          }
          rounds.push({
            thinking: turnResult.thinking || undefined,
            text: turnResult.text,
            stepIds: [verifyStepId],
          });
          onUpdate(
            turnResult.text,
            [...steps],
            lastStats,
            { thinking: lastThinking || undefined, isThinking: false },
            [...rounds]
          );
          wireMessages.push({
            role: 'assistant',
            content: turnResult.text || '(Completed edits.)',
            ...(turnResult.thinking ? { thinking: turnResult.thinking } : {}),
          });
          wireMessages.push({
            role: 'user',
            content: buildAutoVerifyFeedbackMessage({
              command: executedCommand,
              exitCode: verifyExitCode,
              stdout: verifyStdout,
              stderr: verifyStderr,
              attempt: verifyAttempts,
              maxRetries: autoVerifyMaxRetries,
            }),
          });
          continue;
        }
        }
      }

      if (!turnResult.interruption && turn + 1 < maxSteps) {
        const steeringRound: AgentRound = {
          thinking: turnResult.thinking || undefined,
          text: turnResult.text,
          stepIds: [],
        };
        const steered = drainSteeringNotes(steeringRound, turnResult.text, () => {
          wireMessages.push({
            role: 'assistant',
            content: turnResult.text || '(Completed response.)',
            ...(turnResult.thinking ? { thinking: turnResult.thinking } : {}),
          });
        });
        if (steered) {
          rounds.push(steeringRound);
          onUpdate(
            turnResult.text,
            steps.map((s) => ({ ...s })),
            lastStats,
            {
              thinking: lastThinking || undefined,
              isThinking: false,
            },
            [...rounds]
          );
          continue;
        }
      }

      finalText = turnResult.text;
      lastThinking = turnResult.thinking;
      interruption = turnResult.interruption;
      finishedCleanly = true;
      onUpdate(
        finalText,
        [...steps],
        lastStats,
        {
          thinking: lastThinking || undefined,
          isThinking: false,
        },
        [...rounds]
      );
      break;
    }

    wireMessages.push({
      role: 'assistant',
      content: turnResult.text,
      ...(turnResult.thinking ? { thinking: turnResult.thinking } : {}),
      ...(turnResult.toolCalls.length > 0 ? { tool_calls: turnResult.toolCalls } : {}),
    });

    const visibleTurnText = stripStreamingToolCallMarkup(turnResult.text);
    const round: AgentRound = {
      thinking: turnResult.thinking || undefined,
      text: visibleTurnText,
      stepIds: [],
    };
    const roundInspectedImages: InspectedImagePayload[] = [];
    const turnSeenReadSignatures = new Set<string>();
    const emitStepUpdate = () => {
      onUpdate(
        visibleTurnText,
        steps.map((s) => ({ ...s })),
        lastStats,
        {
          thinking: lastThinking || undefined,
          isThinking: false,
        },
        [...rounds]
      );
    };

    const batches = partitionToolCallBatches(calls);
    let synthInterruptedBatch = false;

    const pushSkippedToolResponses = (skippedCalls: ParsedToolCall[]) => {
      for (const skipped of skippedCalls) {
        wireMessages.push({
          role: 'tool',
          tool_name: skipped.name,
          ...(skipped.id ? { tool_call_id: skipped.id } : {}),
          content:
            'Stopped searching early at user request. Synthesize the final answer now from the findings already gathered.',
        });
      }
    };

    for (let batchIdxOuter = 0; batchIdxOuter < batches.length; batchIdxOuter++) {
      const batch = batches[batchIdxOuter];
      if (!forcedSynthesisRequested && shouldSynthesizeNow?.()) {
        for (let rem = batchIdxOuter; rem < batches.length; rem++) {
          pushSkippedToolResponses(batches[rem].calls);
        }
        injectForcedSynthesisDirective(round, visibleTurnText);
        synthInterruptedBatch = true;
        break;
      }

      if (batch.parallel) {
        // Prepare all parallel read-only steps upfront in exact call order so UI shows concurrency
        // and in-turn duplicate detection is deterministic.
        const parallelBatchId = `pbatch-${Date.now()}-${turn}-${Math.random().toString(36).slice(2, 6)}`;
        const batchWallStart = performance.now();
        const prepared = batch.calls.map((call, batchIdx) => {
          const stepId = `tool-${Date.now()}-${turn}-${steps.length}-${batchIdx}-${Math.random().toString(36).slice(2, 6)}`;
          const step: AgentToolStep = {
            id: stepId,
            name: call.name,
            arguments: call.arguments,
            status: 'running',
            parallelBatchId,
          };
          steps.push(step);
          round.stepIds.push(stepId);

          const validation = validateToolCallArguments(
            call.name,
            call.arguments,
            call.parseError,
            resolveValidationToolsForCall(call.name)
          );
          if (!validation.valid) {
            const errText = validation.error || `Invalid arguments for tool "${call.name}".`;
            return {
              call,
              step,
              resolvedArgs: call.arguments,
              preError: errText,
              isValidationError: true,
            };
          }
          const resolvedArgs = validation.coercedArgs || call.arguments;
          step.arguments = resolvedArgs;
          const guardDecision = loopGuard.checkBeforeExecution(
            call.name,
            resolvedArgs,
            turnSeenReadSignatures
          );
          if (guardDecision.action === 'block') {
            return {
              call,
              step,
              resolvedArgs,
              preError: guardDecision.reason || `Skipped duplicate "${call.name}" call.`,
              isValidationError: false,
            };
          }
          return {
            call,
            step,
            resolvedArgs,
            preError: undefined as string | undefined,
            isValidationError: false,
          };
        });

        emitStepUpdate();

        const batchWireMessages = await runWithConcurrencyLimit(
          prepared,
          6,
          async (entry): Promise<OllamaWireMessage> => {
            const started = performance.now();
            if (entry.preError) {
              entry.step.status = 'error';
              entry.step.output = entry.preError;
              entry.step.durationMs = Math.round(performance.now() - started);
              if (entry.isValidationError) {
                loopGuard.recordResult(
                  entry.call.name,
                  {
                    ...entry.resolvedArgs,
                    ...(entry.call.parseError ? { _parseError: entry.call.parseError } : {}),
                  },
                  'error'
                );
              }
              emitStepUpdate();
              return {
                role: 'tool',
                tool_name: entry.call.name,
                ...(entry.call.id ? { tool_call_id: entry.call.id } : {}),
                content: entry.preError,
              };
            }

            const result = await executeWorkspaceTool(entry.call.name, entry.resolvedArgs, {
              files: localFiles,
              artifactVersions: localArtifacts,
              diskRoot,
              disk,
              workspaceReadOnly: effectiveReadOnly,
              workspaceAccessDisabled,
              disableRunCommand: effectiveDisableRunCommand,
              onUpsertFile,
              onWriteArtifact: (art) => {
                mutatedArtifactIds.add(art.id);
                onWriteArtifact?.(art);
              },
              onPatchArtifact: (artId, patchedContent, meta) => {
                mutatedArtifactIds.add(artId);
                onPatchArtifact?.(artId, patchedContent, meta);
              },
              onDeleteFile,
              execCommand,
              signal,
              semanticSearch,
              memoryActions,
              webActions,
              generateImage,
              visionSupported: hasVisionCapability,
              sessionImages,
              readImageBudget,
              routineActions,
              skills,
              skillActions,
              onUnlockDeferredTool: (toolName) => {
                unlockedDeferredTools.add(toolName);
              },
              sandboxMode: settings.sandboxMode || 'off',
              sandboxAllowNetwork: Boolean(settings.sandboxAllowNetwork),
            });

            const outcome = loopGuard.recordResult(
              entry.call.name,
              entry.resolvedArgs,
              result.status,
              { didMutate: false }
            );
            const finalOutput = outcome.hint ? `${result.output}${outcome.hint}` : result.output;

            entry.step.status = result.status;
            entry.step.output = finalOutput;
            if (result.chessboard) {
              entry.step.chessboard = result.chessboard;
            }
            entry.step.durationMs = Math.round(performance.now() - started);
            emitStepUpdate();

            return {
              role: 'tool',
              tool_name: entry.call.name,
              ...(entry.call.id ? { tool_call_id: entry.call.id } : {}),
              content: finalOutput,
            };
          }
        );

        const batchWallMs = Math.round(performance.now() - batchWallStart);
        for (const entry of prepared) {
          entry.step.parallelBatchDurationMs = batchWallMs;
        }
        emitStepUpdate();

        for (const msg of batchWireMessages) {
          wireMessages.push(msg);
        }
        continue;
      }

      // Sequential execution path (single read-only tool, mutating tool, approval tool, MCP, or sub-agents)
      for (let callIdx = 0; callIdx < batch.calls.length; callIdx++) {
        const call = batch.calls[callIdx];
        if (!forcedSynthesisRequested && shouldSynthesizeNow?.()) {
          pushSkippedToolResponses(batch.calls.slice(callIdx));
          for (let rem = batchIdxOuter + 1; rem < batches.length; rem++) {
            pushSkippedToolResponses(batches[rem].calls);
          }
          injectForcedSynthesisDirective(round, visibleTurnText);
          synthInterruptedBatch = true;
          break;
        }
        const stepId = `tool-${Date.now()}-${turn}-${steps.length}-${Math.random().toString(36).slice(2, 6)}`;
        const mcpToolDesc = mcpToolByName.get(call.name);
        const initialRuleEval = evaluateToolApproval(call.name, call.arguments);
        const needsMcpApproval = Boolean(
          mcpToolDesc &&
            !mcpToolDesc.autoApprove &&
            initialRuleEval.decision === 'ask' &&
            requestCommandApproval
        );
        const step: AgentToolStep = {
          id: stepId,
          name: call.name,
          arguments: call.arguments,
          status:
            initialRuleEval.decision === 'deny'
              ? 'rejected'
              : initialRuleEval.decision === 'allow'
              ? 'running'
              : ((call.name === 'run_command' ||
                  call.name === 'start_terminal' ||
                  (call.name === 'terminal' && String(call.arguments?.action || '') === 'start') ||
                  call.name === 'inspect_browser') &&
                  settings.requireCommandApproval &&
                  Boolean(requestCommandApproval)) ||
                (call.name === 'delete_file' &&
                  settings.requireDeleteApproval &&
                  Boolean(requestDeleteApproval)) ||
                ((call.name === 'patch_file' || call.name === 'patch_artifact') &&
                  settings.requirePatchApproval &&
                  Boolean(requestPatchApproval)) ||
                needsMcpApproval ||
                (call.name === 'ask_user' && Boolean(requestUserClarification))
              ? 'awaiting_approval'
              : 'running',
        };

        steps.push(step);
        round.stepIds.push(stepId);
        emitStepUpdate();

        const started = performance.now();

        // 1. Graceful JSON & schema validation — feed clear validation errors back for self-correction
        const validation = validateToolCallArguments(
          call.name,
          call.arguments,
          call.parseError,
          resolveValidationToolsForCall(call.name)
        );
        if (!validation.valid) {
          const valErr = validation.error || `Invalid arguments for tool "${call.name}".`;
          const outcome = loopGuard.recordResult(
            call.name,
            {
              ...call.arguments,
              ...(call.parseError ? { _parseError: call.parseError } : {}),
            },
            'error'
          );
          step.status = 'error';
          step.output = outcome.hint ? `${valErr}${outcome.hint}` : valErr;
          step.durationMs = Math.round(performance.now() - started);
          emitStepUpdate();
          wireMessages.push({
            role: 'tool',
            tool_name: call.name,
            ...(call.id ? { tool_call_id: call.id } : {}),
            content: step.output,
          });
          continue;
        }

        const resolvedArgs = validation.coercedArgs || call.arguments;
        step.arguments = resolvedArgs;

        // 1a-0. Fine-grained allow/deny approval rules check (re-evaluated with coerced args & live session rules)
        const ruleEval = evaluateToolApproval(call.name, resolvedArgs);
        if (ruleEval.decision === 'deny') {
          const ruleLabel = ruleEval.matchedRule?.pattern || 'deny rule';
          step.status = 'rejected';
          step.output = `Blocked by approval rule (${ruleLabel}).`;
          step.durationMs = Math.round(performance.now() - started);
          loopGuard.recordResult(call.name, resolvedArgs, 'rejected');
          emitStepUpdate();
          wireMessages.push({
            role: 'tool',
            tool_name: call.name,
            ...(call.id ? { tool_call_id: call.id } : {}),
            content: step.output,
          });
          continue;
        }

        // 1a. Stuck-loop & duplicate call guard
        const guardDecision = loopGuard.checkBeforeExecution(
          call.name,
          resolvedArgs,
          turnSeenReadSignatures
        );
        if (guardDecision.action === 'block') {
          step.status = 'error';
          step.output = guardDecision.reason || `Skipped repeated "${call.name}" call.`;
          step.durationMs = Math.round(performance.now() - started);
          emitStepUpdate();
          wireMessages.push({
            role: 'tool',
            tool_name: call.name,
            ...(call.id ? { tool_call_id: call.id } : {}),
            content: step.output,
          });
          continue;
        }

        // 1b. Interactive clarification tool (`ask_user`)
        if (call.name === 'ask_user') {
          const normalizedAsk = normalizeAskUserQuestions(resolvedArgs);
          if (normalizedAsk.error || normalizedAsk.questions.length === 0) {
            step.status = 'error';
            step.output = normalizedAsk.error || 'Invalid ask_user payload.';
            step.durationMs = Math.round(performance.now() - started);
            loopGuard.recordResult(call.name, resolvedArgs, 'error');
            emitStepUpdate();
            wireMessages.push({
              role: 'tool',
              tool_name: call.name,
              ...(call.id ? { tool_call_id: call.id } : {}),
              content: step.output,
            });
            continue;
          }
          if (!requestUserClarification) {
            step.status = 'error';
            step.output = 'Interactive user clarification is unavailable in this mode; proceed with sensible defaults.';
            step.durationMs = Math.round(performance.now() - started);
            loopGuard.recordResult(call.name, resolvedArgs, 'error');
            emitStepUpdate();
            wireMessages.push({
              role: 'tool',
              tool_name: call.name,
              ...(call.id ? { tool_call_id: call.id } : {}),
              content: step.output,
            });
            continue;
          }
          step.status = 'awaiting_approval';
          step.askUserQuestions = normalizedAsk.questions;
          emitStepUpdate();
          const answers = await requestUserClarification({
            stepId,
            title: normalizedAsk.title,
            questions: normalizedAsk.questions,
          });
          const formatted = formatAskUserAnswersForModel(normalizedAsk.questions, answers);
          step.askUserAnswers = answers || undefined;
          step.status = formatted.status;
          step.output = formatted.output;
          step.durationMs = Math.round(performance.now() - started);
          loopGuard.recordResult(call.name, resolvedArgs, formatted.status, { didMutate: false });
          emitStepUpdate();
          wireMessages.push({
            role: 'tool',
            tool_name: call.name,
            ...(call.id ? { tool_call_id: call.id } : {}),
            content: formatted.output,
          });
          continue;
        }

        // 1c. Model Context Protocol (MCP) external tool execution
        if (mcpToolDesc) {
          const serverCfg = mcpServerById.get(mcpToolDesc.serverId);
          if (!serverCfg || !serverCfg.enabled) {
            step.status = 'error';
            step.output = `MCP server "${mcpToolDesc.serverName}" is no longer enabled.`;
            step.durationMs = Math.round(performance.now() - started);
            loopGuard.recordResult(call.name, resolvedArgs, 'error');
            emitStepUpdate();
            wireMessages.push({
              role: 'tool',
              tool_name: call.name,
              ...(call.id ? { tool_call_id: call.id } : {}),
              content: step.output,
            });
            continue;
          }
          if (needsMcpApproval && ruleEval.decision === 'ask' && requestCommandApproval) {
            step.status = 'awaiting_approval';
            emitStepUpdate();
            const approved = await requestCommandApproval(
              `MCP ${mcpToolDesc.serverName}: ${mcpToolDesc.originalName}(${JSON.stringify(resolvedArgs)})`,
              stepId
            );
            if (!approved) {
              step.status = 'rejected';
              step.output = `MCP tool call ${mcpToolDesc.serverName}/${mcpToolDesc.originalName} rejected by user.`;
              step.durationMs = Math.round(performance.now() - started);
              loopGuard.recordResult(call.name, resolvedArgs, 'rejected');
              emitStepUpdate();
              wireMessages.push({
                role: 'tool',
                tool_name: call.name,
                ...(call.id ? { tool_call_id: call.id } : {}),
                content: step.output,
              });
              continue;
            }
            step.status = 'running';
            emitStepUpdate();
          }
          const mcpRes = await invokeMcpTool({
            server: serverCfg,
            toolName: mcpToolDesc.originalName,
            args: resolvedArgs,
          });
          const mcpStatus = mcpRes.ok ? 'completed' : 'error';
          const outcome = loopGuard.recordResult(call.name, resolvedArgs, mcpStatus);
          const truncatedMcp = truncateToolOutputSmart(mcpRes.output, {
            maxChars: 12_000,
            headRatio: 0.65,
            hint: 'Narrow the MCP tool query if you need specific fields.',
          });
          step.status = mcpStatus;
          step.output = outcome.hint ? `${truncatedMcp}${outcome.hint}` : truncatedMcp;
          step.durationMs = Math.round(performance.now() - started);
          emitStepUpdate();
          wireMessages.push({
            role: 'tool',
            tool_name: call.name,
            ...(call.id ? { tool_call_id: call.id } : {}),
            content: step.output,
          });
          continue;
        }

        // 2. Parallel isolated sub-agent orchestration (`spawn_subagents`)
        if (call.name === 'spawn_subagents') {
          const normalized = normalizeSubAgentTasks(resolvedArgs, {
            forceReadOnly: effectiveReadOnly,
          });
          if (normalized.error || normalized.tasks.length === 0) {
            step.status = 'error';
            step.output = normalized.error || 'No valid sub-agent tasks supplied.';
            step.durationMs = Math.round(performance.now() - started);
            loopGuard.recordResult(call.name, resolvedArgs, 'error');
            emitStepUpdate();
            wireMessages.push({
              role: 'tool',
              tool_name: call.name,
              ...(call.id ? { tool_call_id: call.id } : {}),
              content: step.output,
            });
            continue;
          }

          const batchStartedAt = Date.now();
          const subSummaries: SubAgentRunSummary[] = normalized.tasks.map((spec) => {
            const resolvedModel =
              spec.model ||
              (spec.mode === 'edit'
                ? resolveRoutedModel({ task: 'coding', activeModel: model, settings }).model
                : model);
            return {
              id: spec.id,
              role: spec.role,
              task: spec.task,
              mode: spec.mode,
              model: resolvedModel,
              status: 'running',
              toolCount: 0,
              startedAt: batchStartedAt,
              steps: [],
              modifiedFiles: [],
            };
          });
          const cloneSubToolSteps = (rawSteps: AgentToolStep[]): AgentToolStep[] =>
            rawSteps.map((st) => ({
              id: st.id,
              name: st.name,
              arguments: st.arguments ? { ...st.arguments } : {},
              status: st.status,
              durationMs: st.durationMs,
              ...(st.parallelBatchId ? { parallelBatchId: st.parallelBatchId } : {}),
              ...(st.parallelBatchDurationMs !== undefined
                ? { parallelBatchDurationMs: st.parallelBatchDurationMs }
                : {}),
              output:
                typeof st.output === 'string' && st.output.length > 4000
                  ? `${st.output.slice(0, 4000)}\n... [truncated]`
                  : st.output,
            }));
          const snapshotSubAgents = () =>
            subSummaries.map((s) => ({
              ...s,
              steps: s.steps ? s.steps.map((st) => ({ ...st })) : undefined,
              toolSteps: s.toolSteps ? cloneSubToolSteps(s.toolSteps) : undefined,
              modifiedFiles: s.modifiedFiles ? [...s.modifiedFiles] : undefined,
            }));
          step.subAgents = snapshotSubAgents();
          emitStepUpdate();
          let subMutatedArtifacts = false;

          await Promise.all(
            normalized.tasks.map(async (spec, idx) => {
              const subStart = performance.now();
              const subModel = subSummaries[idx].model || model;
              const subReadOnly = effectiveReadOnly || spec.mode === 'readonly';
              const subModifiedFiles = new Set<string>();
              const subSettings: InferenceSettings = {
                ...settings,
                maxAgentSteps: Math.min(
                  settings.maxAgentSteps > 0 ? settings.maxAgentSteps : SUBAGENT_DEFAULT_MAX_STEPS,
                  SUBAGENT_DEFAULT_MAX_STEPS
                ),
                autoVerifyEnabled: false,
              };
              const subUserMessage: ChatMessage = {
                id: `sub-msg-${spec.id}`,
                role: 'user',
                content: spec.task,
                createdAt: Date.now(),
              };
              try {
                const subResult = await runLiveOllamaAgentLoop({
                  model: subModel,
                  messages: [subUserMessage],
                  settings: subSettings,
                  workspaceFiles: localFiles,
                  artifactVersions: localArtifacts,
                  diskRoot,
                  disk: disk && {
                    ...disk,
                    sync: async () => {
                      const changes = await disk.sync();
                      applyDiskChanges(localFiles, changes);
                      return changes;
                    },
                    onExternalChange: (filePath, content) => {
                      applyDiskChanges(
                        localFiles,
                        content === null
                          ? { changed: {}, removed: [filePath] }
                          : { changed: { [filePath]: content }, removed: [] }
                      );
                      disk.onExternalChange(filePath, content);
                    },
                  },
                  workspaceReadOnly: subReadOnly,
                  workspaceAccessDisabled,
                  enableFindFiles: true,
                  disableRunCommand: effectiveDisableRunCommand || subReadOnly,
                  allowSubAgents: false,
                  promptOptions: {
                    ...(promptOptions || {}),
                    turnDirective: buildSubAgentDirective(spec),
                    planMode: false,
                    subAgentsEnabled: false,
                    workspaceReadOnly: subReadOnly,
                    runCommandEnabled: !(effectiveDisableRunCommand || subReadOnly),
                  },
                  signal,
                  onUpdate: (subText, subSteps, _subStats, subThinking) => {
                    const trace = extractSubAgentTrace(subSteps);
                    subSummaries[idx].toolCount = subSteps.length;
                    subSummaries[idx].activeTool = trace.activeTool;
                    subSummaries[idx].steps = trace.steps;
                    subSummaries[idx].toolSteps = cloneSubToolSteps(subSteps);
                    if (subText) subSummaries[idx].fullText = subText;
                    if (subThinking) {
                      subSummaries[idx].thinking =
                        subThinking.thinking || subSummaries[idx].thinking;
                      subSummaries[idx].isThinking = Boolean(subThinking.isThinking);
                    }
                    subSummaries[idx].modifiedFiles = Array.from(subModifiedFiles);
                    step.subAgents = snapshotSubAgents();
                    emitStepUpdate();
                  },
                  onUpsertFile: (filePath, content, prev) => {
                    subModifiedFiles.add(filePath);
                    subSummaries[idx].modifiedFiles = Array.from(subModifiedFiles);
                    localFiles[filePath] = {
                      path: filePath,
                      content,
                      language: inferLanguageFromPath(filePath),
                      updatedAt: Date.now(),
                      createdBy: 'model',
                      previousContent: prev !== content ? prev : undefined,
                    };
                    return onUpsertFile(filePath, content, prev);
                  },
                  onWriteArtifact: (art) => {
                    subMutatedArtifacts = true;
                    mutatedArtifactIds.add(art.id);
                    const prevList = localArtifacts[art.id] || [];
                    const nextVer = (prevList[prevList.length - 1]?.version ?? prevList.length) + 1;
                    localArtifacts[art.id] = [
                      ...prevList,
                      {
                        version: nextVer,
                        timestamp: Date.now(),
                        messageId: `sub-artifact-${art.id}-v${nextVer}`,
                        label: prevList.length > 0 ? 'Updated via write_artifact' : 'Created via write_artifact',
                        source: 'model',
                        artifact: art,
                      },
                    ];
                    onWriteArtifact?.(art);
                  },
                  onPatchArtifact: (artId, patchedContent, meta) => {
                    subMutatedArtifacts = true;
                    mutatedArtifactIds.add(artId);
                    onPatchArtifact?.(artId, patchedContent, meta);
                  },
                  onDeleteFile: (filePath) => {
                    subModifiedFiles.add(filePath);
                    subSummaries[idx].modifiedFiles = Array.from(subModifiedFiles);
                    delete localFiles[filePath];
                    return onDeleteFile?.(filePath);
                  },
                  execCommand,
                  requestPatchApproval,
                  requestCommandApproval,
                  requestDeleteApproval,
                  semanticSearch,
                  memoryActions,
                  webActions,
                  visionSupported,
                  skills,
                  streamTurn,
                });
                const finalTrace = extractSubAgentTrace(subResult.steps);
                subSummaries[idx].status = 'completed';
                subSummaries[idx].toolCount = subResult.steps.length;
                subSummaries[idx].activeTool = undefined;
                subSummaries[idx].isThinking = false;
                if (subResult.thinking) subSummaries[idx].thinking = subResult.thinking;
                subSummaries[idx].steps = finalTrace.steps;
                subSummaries[idx].toolSteps = cloneSubToolSteps(subResult.steps);
                subSummaries[idx].fullText = subResult.text;
                subSummaries[idx].modifiedFiles = Array.from(subModifiedFiles);
                subSummaries[idx].durationMs = Math.round(performance.now() - subStart);
                subSummaries[idx].summary = summarizeSubAgentOutput(subResult.text);
              } catch (err) {
                subSummaries[idx].status = 'error';
                subSummaries[idx].activeTool = undefined;
                subSummaries[idx].isThinking = false;
                subSummaries[idx].modifiedFiles = Array.from(subModifiedFiles);
                subSummaries[idx].durationMs = Math.round(performance.now() - subStart);
                subSummaries[idx].summary =
                  err instanceof Error ? `Sub-agent failed: ${err.message}` : 'Sub-agent failed.';
              }
              step.subAgents = snapshotSubAgents();
              emitStepUpdate();
            })
          );

          const conflicts = detectSubAgentFileConflicts(subSummaries);
          if (conflicts.size > 0) {
            for (const sub of subSummaries) {
              const overlapping = (sub.modifiedFiles || []).filter((p) => conflicts.has(p));
              if (overlapping.length > 0) {
                sub.conflictWarning = `Parallel edit overlap on ${overlapping.join(', ')}`;
              }
            }
          }

          const allErrored = subSummaries.every((s) => s.status === 'error');
          const subAgentsMutated =
            subMutatedArtifacts || subSummaries.some((s) => (s.modifiedFiles?.length || 0) > 0);
          step.status = allErrored ? 'error' : 'completed';
          step.output = formatSubAgentBatchReport(subSummaries, normalized.cappedFrom);
          step.durationMs = Math.round(performance.now() - started);
          step.subAgents = snapshotSubAgents();
          loopGuard.recordResult(call.name, resolvedArgs, step.status, {
            didMutate: subAgentsMutated,
          });
          emitStepUpdate();

          wireMessages.push({
            role: 'tool',
            tool_name: call.name,
            ...(call.id ? { tool_call_id: call.id } : {}),
            content: step.output,
          });
          continue;
        }

        let compactionUpdate: CompactContextToolResult | null = null;
        const wrappedCompactContext: ToolExecutionContext['compactContext'] = compactContext
          ? async (opts) => {
              const res = await compactContext(opts);
              compactionUpdate = res;
              return res;
            }
          : undefined;

        const wrapApproval = <A extends unknown[]>(
          fn: ((...args: A) => Promise<boolean>) | undefined
        ) =>
          fn
            ? async (...args: A): Promise<boolean> => {
                const approved = await fn(...args);
                step.status = approved ? 'running' : 'rejected';
                emitStepUpdate();
                return approved;
              }
            : undefined;

        let liveCommandBuffer = '';
        let lastLiveEmit = 0;
        const result = await executeWorkspaceTool(call.name, resolvedArgs, {
          files: localFiles,
          artifactVersions: localArtifacts,
          diskRoot,
          disk,
          workspaceReadOnly: effectiveReadOnly,
          workspaceAccessDisabled,
          disableRunCommand: effectiveDisableRunCommand,
          onUpsertFile,
          onWriteArtifact: (art) => {
            mutatedArtifactIds.add(art.id);
            onWriteArtifact?.(art);
          },
          onPatchArtifact: (artId, patchedContent, meta) => {
            mutatedArtifactIds.add(artId);
            onPatchArtifact?.(artId, patchedContent, meta);
          },
          onDeleteFile,
          onAttachFile: (att) => {
            attachedFiles = mergeMessageAttachments(attachedFiles, att);
            onAttachFile?.(att);
          },
          readDiskFile: readDiskFile || readWorkspaceDiskFile,
          execCommand,
          execPython,
          conversationMessages: messages,
          conversationAttachments: attachedFiles,
          signal,
          onCommandChunk:
            call.name === 'run_command'
              ? (_stream, chunk) => {
                  liveCommandBuffer = (liveCommandBuffer + chunk).slice(-8000);
                  step.streamingOutput = liveCommandBuffer;
                  const now = performance.now();
                  if (now - lastLiveEmit > 80) {
                    lastLiveEmit = now;
                    emitStepUpdate();
                  }
                }
              : undefined,
          requestPatchApproval:
            (call.name === 'patch_file' || call.name === 'patch_artifact') &&
            ruleEval.decision === 'ask' &&
            settings.requirePatchApproval &&
            requestPatchApproval
              ? wrapApproval((targetLabel) => requestPatchApproval(targetLabel, stepId))
              : undefined,
          requestCommandApproval:
            (call.name === 'run_command' ||
              call.name === 'start_terminal' ||
              (call.name === 'terminal' && String(resolvedArgs?.action || '') === 'start') ||
              call.name === 'inspect_browser') &&
            ruleEval.decision === 'ask' &&
            settings.requireCommandApproval &&
            requestCommandApproval
              ? wrapApproval((cmd) => requestCommandApproval(cmd, stepId))
              : undefined,
          requestDeleteApproval:
            call.name === 'delete_file' &&
            ruleEval.decision === 'ask' &&
            settings.requireDeleteApproval &&
            requestDeleteApproval
              ? wrapApproval((filePath) => requestDeleteApproval(filePath, stepId))
              : undefined,
          semanticSearch,
          memoryActions,
          webActions,
          generateImage,
          visionSupported: hasVisionCapability,
          sessionImages,
          readImageBudget,
          compactContext: wrappedCompactContext,
          routineActions,
          skills,
          skillActions,
          onUnlockDeferredTool: (toolName) => {
            unlockedDeferredTools.add(toolName);
          },
          sandboxMode: settings.sandboxMode || 'off',
          sandboxAllowNetwork: Boolean(settings.sandboxAllowNetwork),
        });

        let finalToolOutput = result.output;
        if (result.images && result.images.length > 0) {
          if (routedVision.routed && !visionSupported) {
            // Delegate visual inspection to the configured routed vision model and return a rich text observation.
            try {
              const visionTurn = await streamTurn({
                model: routedVision.model,
                wireMessages: [
                  {
                    role: 'system',
                    content:
                      'You are a precise vision inspection helper. Describe the attached image clearly, noting subject, text/labels, quality, clarity, and any watermarks or issues in 3-6 concise sentences.',
                  },
                  {
                    role: 'user',
                    content: `Inspect this image (${result.images[0].label || result.images[0].source}) and summarize what is visible.`,
                    images: result.images.map((img) => img.base64),
                  },
                ],
                settings: { ...settings, maxTokens: Math.min(settings.maxTokens || 512, 512) },
                signal,
                onChunk: () => {},
              });
              const description = (visionTurn.text || '').trim();
              if (description) {
                finalToolOutput = `${result.output}\n\n[Vision analysis via ${routedVision.model}]\n${description}`;
              }
            } catch (visionErr) {
              finalToolOutput = `${result.output}\n\n[Vision routing note: ${visionErr instanceof Error ? visionErr.message : 'vision model unavailable'}]`;
            }
          } else {
            roundInspectedImages.push(...result.images);
          }
        }

        const outcome = loopGuard.recordResult(call.name, resolvedArgs, result.status);
        if (outcome.hint) {
          finalToolOutput = `${finalToolOutput}${outcome.hint}`;
        }

        step.status = result.status;
        step.output = finalToolOutput;
        if (result.chessboard) {
          step.chessboard = result.chessboard;
        }
        step.streamingOutput = undefined;
        step.durationMs = Math.round(performance.now() - started);
        emitStepUpdate();

        wireMessages.push({
          role: 'tool',
          tool_name: call.name,
          ...(call.id ? { tool_call_id: call.id } : {}),
          content: finalToolOutput,
        });

        // Immediately refresh live wireMessages with the compacted summary & trimmed history
        if (compactionUpdate && (compactionUpdate as CompactContextToolResult).compacted) {
          const update = compactionUpdate as CompactContextToolResult;
          activeCompactedCount = update.compactedMessageCount;
          activePromptOptions = {
            ...(activePromptOptions || {}),
            compactedSummary: update.compactedSummary,
          };
          const rebuiltPrefix = buildOllamaMessagesPayload(
            messages,
            settings,
            localFiles,
            ragContextBlock,
            activePromptOptions,
            activeCompactedCount
          );
          const activeTurnMessages = wireMessages.slice(historyBoundaryIndex);
          wireMessages = [...rebuiltPrefix, ...activeTurnMessages];
          historyBoundaryIndex = rebuiltPrefix.length;
        }
      }
      if (synthInterruptedBatch) {
        break;
      }
    }

    if (roundInspectedImages.length > 0) {
      const visualMsg = buildVisualObservationMessage(roundInspectedImages);
      if (visualMsg) {
        wireMessages.push(visualMsg);
      }
    }

    if (!forcedSynthesisRequested && shouldSynthesizeNow?.()) {
      injectForcedSynthesisDirective(round, visibleTurnText);
    }

    if (
      !forcedSynthesisRequested &&
      turn + 1 < maxSteps &&
      !(turnResult.interruption && turnResult.interruption.kind !== 'length')
    ) {
      drainSteeringNotes(round, visibleTurnText);
    }

    rounds.push(round);
    finalText = turnResult.text;
    if (turnResult.interruption && turnResult.interruption.kind !== 'length') {
      interruption = turnResult.interruption;
      finishedCleanly = true;
      break;
    }
  }

  if (!finishedCleanly && !interruption && !signal.aborted) {
    interruption = createMaxAgentStepsInterruption(maxSteps);
  }

  const systemContent = wireMessages[0]?.role === 'system' ? wireMessages[0].content : '';
  const postTurnCachePrefix =
    systemContent && finalText
      ? buildPostTurnCachePrefix({
          systemContent,
          messages,
          assistantReply: finalText,
          compactedMessageCount: activeCompactedCount,
          tools: lastActiveTools,
        })
      : undefined;

  return {
    text: finalText,
    thinking: lastThinking,
    steps,
    rounds,
    stats: lastStats,
    ...(attachedFiles.length > 0 ? { attachments: attachedFiles } : {}),
    interruption,
    postTurnCachePrefix,
  };
}
