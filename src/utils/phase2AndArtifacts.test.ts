import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildOpenAiThinkingOverrides,
  isLlamaOrVllmSettings,
} from './openaiClient';
import {
  DEFAULT_LLAMACPP_CONFIG,
  formatLoopbackUrl,
  generateLlamaLaunchScript,
  normalizeLlamaCppConfig,
  quotePosixArg,
  quoteWindowsBatchArg,
} from './llamaCppManager';
import {
  buildPatchMismatchExcerpt,
  collectLibraryArtifacts,
  createFormatChangedVersion,
  formatArtifactsForSystemPrompt,
} from './artifactVersions';
import {
  filterActiveAgentTools,
  resolveWriteArtifactSpec,
} from './agentRunner';
import { classifyModelError } from './modelErrorRecovery';
import {
  buildDefaultComfyWorkflow,
  injectComfyWorkflowPlaceholders,
  MAX_GENERATED_IMAGE_BYTES,
  normalizeImageGenSettings,
  parseImageSlashCommand,
  resolveImageDimensions,
  UNSUPPORTED_CLOUD_IMAGE_PROVIDERS_NOTE,
  validateGeneratedImagePayload,
} from './imageGen';
import {
  ACTION_SLASH_COMMANDS,
  MODE_SLASH_COMMANDS,
  rankSlashSuggestions,
} from './modeSlashCommands';
import { TOGGLE_THINKING_CAPABILITY } from './thinkingLevels';
import type { ArtifactVersion, StudioSession } from '../types/harness';

test('openaiClient: detects llama.cpp/vLLM endpoints and builds thinking overrides', () => {
  assert.equal(
    isLlamaOrVllmSettings({ openaiPreset: 'llamacpp', openaiEndpoint: 'http://127.0.0.1:8080/v1' }),
    true
  );
  assert.equal(
    isLlamaOrVllmSettings({ openaiPreset: 'lmstudio', openaiEndpoint: 'http://127.0.0.1:1234/v1' }),
    false
  );

  const disabled = buildOpenAiThinkingOverrides({
    capability: TOGGLE_THINKING_CAPABILITY,
    thinkEnabled: false,
    isLlamaOrVllm: true,
  });
  assert.deepEqual(disabled.chat_template_kwargs, { enable_thinking: false });

  const forcedOff = buildOpenAiThinkingOverrides({
    capability: TOGGLE_THINKING_CAPABILITY,
    thinkEnabled: true,
    isLlamaOrVllm: true,
    forceDisable: true,
  });
  assert.deepEqual(forcedOff.chat_template_kwargs, { enable_thinking: false });

  const levelsHigh = buildOpenAiThinkingOverrides({
    capability: { mode: 'levels', levels: ['low', 'medium', 'high'], defaultLevel: 'medium', canDisable: false },
    thinkEnabled: true,
    thinkingLevel: 'high',
    isLlamaOrVllm: true,
  });
  assert.equal(levelsHigh.reasoning_effort, 'high');
});

test('llamaCppManager: normalizes autoStartOnLaunch and safely quotes exported scripts', () => {
  const normalized = normalizeLlamaCppConfig({ autoStartOnLaunch: true, port: 8081 });
  assert.equal(normalized.autoStartOnLaunch, true);
  assert.equal(normalized.port, 8081);
  assert.equal(DEFAULT_LLAMACPP_CONFIG.autoStartOnLaunch, false);

  const dangerous = normalizeLlamaCppConfig({
    binaryPath: '/usr/local/bin/llama-server',
    modelsDir: '/tmp/models; rm -rf /',
  });
  const sh = generateLlamaLaunchScript(dangerous, { platform: 'unix' });
  assert.equal(sh.filename.endsWith('.sh'), true);
  assert.ok(sh.content.includes('#!/usr/bin/env bash'));
  assert.ok(sh.content.includes("'/tmp/models; rm -rf /'"));

  const bat = generateLlamaLaunchScript(dangerous, { platform: 'win' });
  assert.equal(bat.filename.endsWith('.bat'), true);
  assert.ok(bat.content.includes('@echo off'));
  assert.ok(bat.content.includes('"/tmp/models; rm -rf /"'));

  assert.equal(quotePosixArg("a'b"), "'a'\\''b'");
  const winQuoted = quoteWindowsBatchArg('100% & echo hi');
  assert.ok(winQuoted.includes('100%%'));
  assert.equal(winQuoted.includes('&'), false);

  assert.equal(formatLoopbackUrl('127.0.0.1', 8080), 'http://127.0.0.1:8080/v1');
  assert.equal(formatLoopbackUrl('::1', 8080), 'http://[::1]:8080/v1');
  assert.equal(formatLoopbackUrl('::1', 8080, ''), 'http://[::1]:8080');
  const ipv6Script = generateLlamaLaunchScript(
    normalizeLlamaCppConfig({ host: '::1', port: 8090 }),
    { platform: 'unix' }
  );
  assert.ok(ipv6Script.content.includes('http://[::1]:8090/v1'));

  const wideFromArOnly = resolveImageDimensions('16:9', undefined);
  assert.equal(wideFromArOnly.width, 1344);
  assert.equal(wideFromArOnly.height, 768);
});

test('artifactVersions: format switcher, mismatch excerpt, library collector & system prompt rules', () => {
  const v1: ArtifactVersion = {
    version: 1,
    timestamp: 1000,
    messageId: 'm1',
    artifact: {
      id: 'aurora-svg',
      title: 'Aurora',
      type: 'html',
      language: 'html',
      content: '<svg viewBox="0 0 100 100"><circle cx="50" cy="50" r="40"/></svg>',
      isStreaming: false,
    },
  };
  const switched = createFormatChangedVersion([v1], 0, 'svg', 3000);
  assert.equal(switched.length, 2);
  assert.equal(switched[1].version, 2);
  assert.equal(switched[1].artifact.type, 'svg');
  assert.equal(switched[1].artifact.language, 'svg');
  assert.match(switched[1].label || '', /svg/i);

  const excerpt = buildPatchMismatchExcerpt(
    'line1\nline2\nconst alpha = 1;\nconst beta = 2;\nline5',
    'const alpha = 99;\nconst beta = 2;',
    6
  );
  assert.ok(excerpt.includes('const alpha = 1;'));
  assert.ok(excerpt.includes('const beta = 2;'));
  assert.ok(excerpt.includes('3:'));

  const sessions = [
    {
      id: 's1',
      title: 'First Chat',
      updatedAt: 1000,
      model: 'test',
      messages: [],
      files: {},
      artifactVersions: { 'aurora-svg': switched },
    },
    {
      id: 's2',
      title: 'Second Chat',
      updatedAt: 2000,
      model: 'test',
      messages: [],
      files: {},
      artifactVersions: {
        'dashboard-app': [
          {
            version: 1,
            timestamp: 5000,
            messageId: 'm2',
            artifact: {
              id: 'dashboard-app',
              title: 'Metrics Dashboard',
              type: 'react',
              language: 'tsx',
              content: 'export default function App() { return <div>Hi</div>; }',
              isStreaming: false,
            },
          },
        ],
      },
    },
  ] as unknown as StudioSession[];

  const lib = collectLibraryArtifacts(sessions);
  assert.equal(lib.length, 2);
  assert.equal(lib[0].id, 'dashboard-app'); // newest first
  assert.equal(lib[1].id, 'aurora-svg');
  assert.equal(lib[1].versionCount, 2);

  const promptBlock = formatArtifactsForSystemPrompt({ 'aurora-svg': switched });
  assert.ok(promptBlock.includes('read_artifact'));
  assert.ok(promptBlock.includes('new unique id'));
});

test('agentRunner: generic placeholder ID guard prevents overwriting unrelated artifacts', () => {
  const existing: Record<string, ArtifactVersion[]> = {
    artifact: [
      {
        version: 1,
        timestamp: 1000,
        messageId: 'm1',
        artifact: {
          id: 'artifact',
          title: 'Aurora Over the Fjords',
          type: 'svg',
          language: 'svg',
          content: '<svg></svg>',
          isStreaming: false,
        },
      },
    ],
  };

  // Different title with generic placeholder id "artifact" must get a fresh unique id
  const specNew = resolveWriteArtifactSpec(
    { id: 'artifact', title: 'Solar System Diagram', type: 'svg', content: '<svg><circle/></svg>' },
    existing
  );
  assert.ok(specNew);
  assert.notEqual(specNew.artifact.id, 'artifact');
  assert.equal(specNew.artifact.id, 'solar-system-diagram');

  // Same title still updates the existing artifact intentionally
  const specUpdate = resolveWriteArtifactSpec(
    { id: 'artifact', title: 'Aurora Over the Fjords', type: 'svg', content: '<svg><rect/></svg>' },
    existing
  );
  assert.ok(specUpdate);
  assert.equal(specUpdate.artifact.id, 'artifact');
});

test('agentRunner: generate_image tool is strictly omitted when disabled and registered when enabled', () => {
  const toolsOff = filterActiveAgentTools({ workspaceToolsEnabled: false, imageGenEnabled: false });
  assert.equal(
    toolsOff.some((t) => t.function.name === 'generate_image'),
    false
  );

  const toolsOn = filterActiveAgentTools({ workspaceToolsEnabled: false, imageGenEnabled: true });
  assert.equal(
    toolsOn.some((t) => t.function.name === 'generate_image'),
    true
  );
});

test('modelErrorRecovery: backend-accurate classifications for llama.cpp, image gen, and Ollama', () => {
  const loading = classifyModelError('503 Service Unavailable: Loading model', {
    provider: 'openai',
    isLlamaCpp: true,
  });
  assert.equal(loading.kind, 'loading');
  assert.equal(loading.recommendRetry, true);

  const jinja = classifyModelError('tools are not supported without --jinja', {
    provider: 'openai',
    isLlamaCpp: true,
  });
  assert.equal(jinja.kind, 'jinja_required');
  assert.match(jinja.guidance, /--jinja/);

  const kv = classifyModelError('request exceeds the available context size (n_ctx)', {
    provider: 'openai',
    isLlamaCpp: true,
  });
  assert.equal(kv.kind, 'context_limit');
  assert.equal(kv.recommendCompact, true);

  const offlineLlama = classifyModelError('fetch failed: ECONNREFUSED 127.0.0.1:8080', {
    provider: 'openai',
    isLlamaCpp: true,
  });
  assert.equal(offlineLlama.kind, 'offline');
  assert.equal(offlineLlama.recommendStartLlamaCpp, true);
  assert.equal(/ollama/i.test(offlineLlama.guidance), false);

  const offlineOllama = classifyModelError('fetch failed: ECONNREFUSED 127.0.0.1:11434', {
    provider: 'ollama',
  });
  assert.equal(offlineOllama.kind, 'offline');
  assert.equal(Boolean(offlineOllama.recommendStartLlamaCpp), false);
  assert.match(offlineOllama.guidance, /Ollama/);

  const imgErr = classifyModelError('ComfyUI rejected prompt: ECONNREFUSED', {
    isImageGen: true,
  });
  assert.equal(imgErr.kind, 'image_gen');
});

test('imageGen: settings normalization, ComfyUI workflow injection, MIME/size validation, /image parser & slash ranking', () => {
  const cfg = normalizeImageGenSettings({ backend: 'a1111', steps: 250 });
  assert.equal(cfg.backend, 'a1111');
  assert.equal(cfg.endpoint, 'http://127.0.0.1:7860');
  assert.equal(cfg.steps, 100);

  const dims = resolveImageDimensions('16:9');
  assert.equal(dims.width, 1344);
  assert.equal(dims.height, 768);

  const defWorkflow = buildDefaultComfyWorkflow({
    prompt: 'Nordic aurora',
    negativePrompt: 'blurry',
    width: 1024,
    height: 1024,
    steps: 20,
    seed: 42,
    model: 'sdxl.safetensors',
  });
  assert.equal(
    (defWorkflow['4'] as { inputs: { ckpt_name: string } }).inputs.ckpt_name,
    'sdxl.safetensors'
  );

  const injected = injectComfyWorkflowPlaceholders(
    JSON.stringify({
      '1': {
        inputs: {
          text: '__FOUNDRY_PROMPT__',
          width: '__FOUNDRY_WIDTH__',
          seed: '__FOUNDRY_SEED__',
        },
      },
    }),
    {
      prompt: 'A "quoted" mountain',
      width: 1152,
      height: 896,
      steps: 25,
      seed: 123,
      model: 'flux.safetensors',
    }
  );
  assert.equal(injected.ok, true);
  if (injected.ok) {
    const node1 = injected.workflow['1'] as {
      inputs: { text: string; width: number; seed: number };
    };
    assert.equal(node1.inputs.text, 'A "quoted" mountain');
    assert.equal(node1.inputs.width, 1152);
    assert.equal(node1.inputs.seed, 123);
  }

  assert.equal(validateGeneratedImagePayload('image/png', 1024).ok, true);
  assert.equal(validateGeneratedImagePayload('image/svg+xml', 1024).ok, false);
  assert.equal(validateGeneratedImagePayload('image/png', MAX_GENERATED_IMAGE_BYTES + 1).ok, false);

  const cmd = parseImageSlashCommand('/image Neon Tokyo street --ar 16:9');
  assert.deepEqual(cmd, { command: 'image', prompt: 'Neon Tokyo street', aspectRatio: '16:9' });
  assert.equal(parseImageSlashCommand('just a normal prompt'), null);

  assert.match(UNSUPPORTED_CLOUD_IMAGE_PROVIDERS_NOTE, /Anthropic/);
  assert.match(UNSUPPORTED_CLOUD_IMAGE_PROVIDERS_NOTE, /Groq/);

  const ranked = rankSlashSuggestions('im', MODE_SLASH_COMMANDS, [], 6, [], ACTION_SLASH_COMMANDS);
  assert.equal(ranked.items[0]?.kind, 'action');
});
