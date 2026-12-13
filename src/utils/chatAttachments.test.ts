import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildAssistantAttachmentsWireSummary,
  createModelBinaryAttachment,
  createModelTextAttachment,
  formatAttachmentSize,
  inferMimeTypeFromFilename,
  isRasterImageMime,
  mergeMessageAttachments,
  sanitizeAttachmentFilename,
} from './chatAttachments';
import { buildOllamaMessagesPayload } from './ollamaClient';
import { executeWorkspaceTool, filterActiveAgentTools, runLiveOllamaAgentLoop } from './agentRunner';
import type { ChatMessage, InferenceSettings, UploadedAttachment, WorkspaceFile } from '../types/harness';

const BASE_SETTINGS: InferenceSettings = {
  provider: 'ollama',
  endpoint: 'http://127.0.0.1:11434',
  transport: 'proxy',
  demoMode: false,
  agentMode: true,
  requirePatchApproval: false,
  requireCommandApproval: false,
  requireDeleteApproval: false,
  autoVerifyEnabled: false,
  autoVerifyCommand: 'auto',
  autoVerifyMaxRetries: 2,
  temperature: 0.2,
  topP: 0.9,
  topK: 40,
  numCtx: 16384,
  maxTokens: 2048,
  systemPreset: 'standard',
  customSystemPrompt: '',
  autoApplyFiles: true,
  autoOpenArtifact: true,
  embeddingModel: '',
  ragEnabled: false,
  ragTopK: 4,
  autoCompact: false,
  compactThresholdRatio: 0.72,
  memoryEnabled: false,
  webToolsEnabled: false,
  thinkEnabled: false,
  maxThinkingTokens: 0,
  maxAgentSteps: 4,
};

test('sanitizeAttachmentFilename strips directories, traversal dots, and unsafe chars', () => {
  assert.equal(sanitizeAttachmentFilename('../../etc/passwd'), 'passwd');
  assert.equal(sanitizeAttachmentFilename('reports/q4:metrics?.csv'), 'q4metrics.csv');
  assert.equal(sanitizeAttachmentFilename('...hidden.txt'), 'hidden.txt');
  assert.equal(sanitizeAttachmentFilename('   '), 'attachment.txt');
});

test('MIME inference and raster image classification handle text, raster, SVG, and binary files', () => {
  assert.equal(inferMimeTypeFromFilename('metrics.csv'), 'text/csv');
  assert.equal(inferMimeTypeFromFilename('report.pdf'), 'application/pdf');
  assert.equal(inferMimeTypeFromFilename('chart.png'), 'image/png');
  assert.equal(isRasterImageMime('image/png'), true);
  assert.equal(isRasterImageMime('image/webp'), true);
  assert.equal(isRasterImageMime('image/svg+xml'), false);
  assert.equal(formatAttachmentSize(512), '512 B');
  assert.equal(formatAttachmentSize(2048), '2.0 KB');
});

test('createModelBinaryAttachment produces dataUrl only for safe raster images', () => {
  const png = createModelBinaryAttachment({
    name: 'plot.png',
    base64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    caption: 'Loss curve',
  });
  assert.equal(png.kind, 'image');
  assert.equal(png.source, 'model');
  assert.ok(png.dataUrl?.startsWith('data:image/png;base64,'));

  const pdf = createModelBinaryAttachment({
    name: 'report.pdf',
    base64: 'JVBERi0xLjQK',
  });
  assert.equal(pdf.kind, 'file');
  assert.equal(pdf.mimeType, 'application/pdf');
  assert.equal(pdf.dataUrl, undefined);
});

test('mergeMessageAttachments updates matching model attachments instead of duplicating', () => {
  const first = createModelTextAttachment({
    id: 'a1',
    name: 'data.csv',
    content: 'a,b\n1,2',
  });
  const second = createModelTextAttachment({
    id: 'a2',
    name: 'data.csv',
    content: 'a,b\n1,2\n3,4',
  });
  const merged = mergeMessageAttachments([first], second);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].textContent, 'a,b\n1,2\n3,4');
});

test('buildOllamaMessagesPayload summarizes assistant attachments without dumping raw content or assistant images', () => {
  const userImg: UploadedAttachment = {
    id: 'u-img',
    name: 'screenshot.png',
    size: 120,
    mimeType: 'image/png',
    kind: 'image',
    base64: 'AAAA',
    dataUrl: 'data:image/png;base64,AAAA',
  };
  const modelCsv = createModelTextAttachment({
    id: 'm-csv',
    name: 'export.csv',
    content: 'col1,col2\nsecret_row_1,100\nsecret_row_2,200',
    caption: 'Exported table',
  });
  const modelPng = createModelBinaryAttachment({
    id: 'm-png',
    name: 'chart.png',
    base64: 'BBBB',
  });

  const messages: ChatMessage[] = [
    {
      id: 'u1',
      role: 'user',
      content: 'Analyze this screenshot and attach a CSV + chart.',
      createdAt: 1,
      attachments: [userImg],
    },
    {
      id: 'a1',
      role: 'assistant',
      content: 'Here are the exported files.',
      createdAt: 2,
      attachments: [modelCsv, modelPng],
    },
    {
      id: 'u2',
      role: 'user',
      content: 'Thanks!',
      createdAt: 3,
    },
  ];

  const wire = buildOllamaMessagesPayload(messages, BASE_SETTINGS, {});
  const userWire = wire.find((m) => m.role === 'user' && m.content.includes('Analyze'));
  const assistantWire = wire.find((m) => m.role === 'assistant');

  assert.deepEqual(userWire?.images, ['AAAA']);
  assert.ok(assistantWire);
  assert.equal(assistantWire.images, undefined);
  assert.ok(assistantWire.content.includes('[Attached file in chat: export.csv'));
  assert.ok(assistantWire.content.includes('[Attached file in chat: chart.png'));
  assert.ok(!assistantWire.content.includes('secret_row_1'));
  assert.ok(buildAssistantAttachmentsWireSummary([modelCsv]).includes('3 lines'));
});

test('attach_file tool is exposed in active agent tools even in read-only mode', () => {
  const tools = filterActiveAgentTools({ workspaceReadOnly: true });
  assert.ok(tools.some((t) => t.function.name === 'attach_file'));
});

test('executeWorkspaceTool attach_file handles inline content, workspace files, artifacts, disk files, and errors', async () => {
  const attached: UploadedAttachment[] = [];
  const files: Record<string, WorkspaceFile> = {
    'src/config.json': {
      path: 'src/config.json',
      content: '{"ok":true}\n',
      language: 'json',
      updatedAt: 1,
      createdBy: 'user',
    },
  };
  const baseCtx = {
    files,
    artifactVersions: {
      'demo-art': [
        {
          version: 1,
          timestamp: 1,
          messageId: 'm1',
          label: 'Initial',
          source: 'model' as const,
          artifact: {
            id: 'demo-art',
            type: 'markdown' as const,
            title: 'Summary Doc',
            language: 'markdown',
            content: '# Summary\nAll good.',
            isStreaming: false,
          },
        },
      ],
    },
    diskRoot: '/tmp/fake-repo',
    onUpsertFile: () => {},
    onAttachFile: (att: UploadedAttachment) => attached.push(att),
    readDiskFile: async (_dir: string, relPath: string) => {
      if (relPath === 'plots/chart.png') {
        return {
          ok: true,
          name: 'chart.png',
          path: 'plots/chart.png',
          mimeType: 'image/png',
          size: 68,
          kind: 'image' as const,
          base64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
        };
      }
      return { ok: false, error: 'File not found on disk' };
    },
    execCommand: async () => ({ exitCode: 0, stdout: '', stderr: '' }),
  };

  // 1. Inline CSV
  const r1 = await executeWorkspaceTool(
    'attach_file',
    { name: 'metrics.csv', content: 'k,v\na,1\nb,2', caption: 'Metrics export' },
    baseCtx
  );
  assert.equal(r1.status, 'completed');
  assert.equal(r1.attachment?.name, 'metrics.csv');
  assert.equal(r1.attachment?.mimeType, 'text/csv');
  assert.equal(r1.attachment?.lineCount, 3);

  // 2. Existing workspace file
  const r2 = await executeWorkspaceTool('attach_file', { path: 'src/config.json' }, baseCtx);
  assert.equal(r2.status, 'completed');
  assert.equal(r2.attachment?.workspacePath, 'src/config.json');
  assert.equal(r2.attachment?.name, 'config.json');

  // 3. Existing session artifact
  const r3 = await executeWorkspaceTool('attach_file', { artifact_id: 'demo-art' }, baseCtx);
  assert.equal(r3.status, 'completed');
  assert.equal(r3.attachment?.name, 'demo-art.md');

  // 4. Disk-linked binary PNG
  const r4 = await executeWorkspaceTool('attach_file', { path: 'plots/chart.png' }, baseCtx);
  assert.equal(r4.status, 'completed');
  assert.equal(r4.attachment?.kind, 'image');
  assert.ok(r4.attachment?.dataUrl?.startsWith('data:image/png;base64,'));

  // 5. Missing file returns error
  const r5 = await executeWorkspaceTool('attach_file', { path: 'missing.txt' }, baseCtx);
  assert.equal(r5.status, 'error');

  // 6. Workspace access disabled still allows inline content but blocks workspace paths
  const r6 = await executeWorkspaceTool(
    'attach_file',
    { name: 'note.txt', content: 'hello' },
    { ...baseCtx, workspaceAccessDisabled: true }
  );
  assert.equal(r6.status, 'completed');
  const r7 = await executeWorkspaceTool(
    'attach_file',
    { path: 'src/config.json' },
    { ...baseCtx, workspaceAccessDisabled: true }
  );
  assert.equal(r7.status, 'error');

  assert.equal(attached.length, 5);
});

test('runLiveOllamaAgentLoop emits onAttachFile live and returns attached files', async () => {
  const liveAttached: UploadedAttachment[] = [];
  let callNum = 0;

  const res = await runLiveOllamaAgentLoop({
    model: 'qwen2.5-coder:32b',
    messages: [{ id: 'u1', role: 'user', content: 'Attach a CSV file.', createdAt: 1 }],
    settings: BASE_SETTINGS,
    workspaceFiles: {},
    signal: new AbortController().signal,
    onUpdate: () => {},
    onUpsertFile: () => {},
    onAttachFile: (att) => liveAttached.push(att),
    execCommand: async () => ({ exitCode: 0, stdout: '', stderr: '' }),
    streamTurn: async () => {
      callNum += 1;
      if (callNum === 1) {
        return {
          text: '',
          thinking: '',
          toolCalls: [
            {
              id: 'tc-attach-1',
              function: {
                name: 'attach_file',
                arguments: {
                  name: 'summary.csv',
                  content: 'metric,value\nlatency_ms,18',
                  caption: 'Latency report',
                },
              },
            },
          ],
          stats: {},
        };
      }
      return {
        text: 'I attached summary.csv for you.',
        thinking: '',
        toolCalls: [],
        stats: {},
      };
    },
  });

  assert.equal(liveAttached.length, 1);
  assert.equal(liveAttached[0].name, 'summary.csv');
  assert.equal(res.attachments?.length, 1);
  assert.equal(res.attachments?.[0].caption, 'Latency report');
  assert.equal(res.text, 'I attached summary.csv for you.');
});
