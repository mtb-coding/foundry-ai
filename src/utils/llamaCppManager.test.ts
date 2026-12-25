import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_LLAMACPP_CONFIG,
  buildLlamaServerArgs,
  deriveLlamaServerOrigin,
  detectThinkingFromLlamaProps,
  formatLlamaServerCommandPreview,
  isAllowedLlamaBinaryName,
  isUnifiedLlamaCliBinary,
  matchLlamaScannedCapability,
  normalizeLlamaCppConfig,
  parseLlamaPropsResponse,
  parseLlamaRouterModelsResponse,
  serializeLlamaPresetIni,
} from './llamaCppManager';

test('deriveLlamaServerOrigin strips /v1 cleanly and rejects unsafe URLs', () => {
  assert.equal(deriveLlamaServerOrigin('http://127.0.0.1:8080/v1'), 'http://127.0.0.1:8080');
  assert.equal(deriveLlamaServerOrigin('http://127.0.0.1:8080/v1/'), 'http://127.0.0.1:8080');
  assert.equal(deriveLlamaServerOrigin('http://localhost:8080/api/v1'), 'http://localhost:8080/api');
  assert.equal(deriveLlamaServerOrigin('http://127.0.0.1:8080'), 'http://127.0.0.1:8080');
  assert.equal(deriveLlamaServerOrigin('http://user:pass@127.0.0.1:8080/v1'), null);
  assert.equal(deriveLlamaServerOrigin('file:///etc/passwd'), null);
  assert.equal(deriveLlamaServerOrigin(''), null);
});

test('isAllowedLlamaBinaryName permits llama-server/llama and blocks arbitrary executables', () => {
  assert.equal(isAllowedLlamaBinaryName('llama-server'), true);
  assert.equal(isAllowedLlamaBinaryName('llama-server.exe'), true);
  assert.equal(isAllowedLlamaBinaryName('llama'), true);
  assert.equal(isAllowedLlamaBinaryName('/usr/local/bin/llama-server'), true);
  assert.equal(isAllowedLlamaBinaryName('C:\\tools\\llama-server.exe'), true);
  assert.equal(isUnifiedLlamaCliBinary('llama'), true);
  assert.equal(isUnifiedLlamaCliBinary('C:\\bin\\llama.exe'), true);
  assert.equal(isUnifiedLlamaCliBinary('llama-server'), false);

  assert.equal(isAllowedLlamaBinaryName('bash'), false);
  assert.equal(isAllowedLlamaBinaryName('cmd.exe'), false);
  assert.equal(isAllowedLlamaBinaryName('powershell.exe'), false);
  assert.equal(isAllowedLlamaBinaryName('llama-server; rm -rf /'), false);
  assert.equal(isAllowedLlamaBinaryName(''), false);
});

test('parseLlamaPropsResponse reads n_ctx, modalities.vision, and model metadata', () => {
  const props = parseLlamaPropsResponse({
    default_generation_settings: { n_ctx: 32768 },
    modalities: { vision: true, audio: false },
    model_alias: 'qwen2.5-coder-32b',
    total_slots: 4,
  });
  assert.equal(props.nCtx, 32768);
  assert.equal(props.isVision, true);
  assert.equal(props.modelAlias, 'qwen2.5-coder-32b');
  assert.equal(props.totalSlots, 4);

  const empty = parseLlamaPropsResponse(null);
  assert.deepEqual(empty, {});
});

test('parseLlamaRouterModelsResponse extracts loaded/unloaded status and worker context args', () => {
  const models = parseLlamaRouterModelsResponse({
    data: [
      {
        id: 'qwen3-32b.gguf',
        status: { value: 'loaded', args: ['--ctx-size', '65536', '--jinja'] },
        modalities: { vision: false },
      },
      {
        id: 'gemma-3-12b.gguf',
        status: { value: 'unloaded' },
        meta: { n_ctx_train: 131072 },
      },
      {
        id: 'llava-v1.6.gguf',
        status: { value: 'loading', args: ['--ctx-size=16384'] },
        modalities: { vision: true },
      },
    ],
  });

  assert.equal(models.length, 3);
  const gemma = models.find((m) => m.id === 'gemma-3-12b.gguf');
  const llava = models.find((m) => m.id === 'llava-v1.6.gguf');
  const qwen = models.find((m) => m.id === 'qwen3-32b.gguf');

  assert.equal(qwen?.status, 'loaded');
  assert.equal(qwen?.nCtx, 65536);
  assert.equal(gemma?.status, 'unloaded');
  assert.equal(gemma?.nCtx, 131072);
  assert.equal(llava?.status, 'loading');
  assert.equal(llava?.nCtx, 16384);
  assert.equal(llava?.isVision, true);
});

test('serializeLlamaPresetIni builds global and per-model sections safely without INI injection', () => {
  const cfg = normalizeLlamaCppConfig({
    ...DEFAULT_LLAMACPP_CONFIG,
    ctxSize: 32768,
    flashAttn: 'on',
    gpuLayers: 99,
    jinja: true,
    modelPresets: {
      'qwen2.5-coder:32b\n[evil]\nctx-size = 1': { ctxSize: 65536, temperature: 0.2 },
      'gemma-3-4b': { ctxSize: 16384, flashAttn: 'auto' },
    },
  });

  const ini = serializeLlamaPresetIni(cfg);
  assert.match(ini, /\[\*\]/);
  assert.match(ini, /ctx-size = 32768/);
  assert.match(ini, /flash-attn = on/);
  assert.match(ini, /n-gpu-layers = 99/);
  assert.match(ini, /jinja = true/);
  assert.match(ini, /\[gemma-3-4b\]\nctx-size = 16384\nflash-attn = auto/);
  // Newline + brackets stripped so injected [evil] section cannot appear
  assert.equal(ini.includes('\n[evil]\n'), false);
});

test('buildLlamaServerArgs produces safe argv arrays for both llama-server and llama serve', () => {
  const cfg = normalizeLlamaCppConfig({
    ...DEFAULT_LLAMACPP_CONFIG,
    host: '0.0.0.0', // Must clamp back to loopback 127.0.0.1
    port: 8080,
    ctxSize: 32768,
    modelsMax: 3,
    memoryMarginMb: 1024,
    jinja: true,
  });

  assert.equal(cfg.host, '127.0.0.1');

  const serverArgs = buildLlamaServerArgs(cfg, '/Users/demo/llama-models', '/Users/demo/.foundry/llama-models.ini', false);
  assert.equal(serverArgs[0], '--models-dir');
  assert.equal(serverArgs[1], '/Users/demo/llama-models');
  assert.ok(serverArgs.includes('--models-preset'));
  assert.ok(serverArgs.includes('--models-max'));
  assert.ok(serverArgs.includes('--models-memory-margin'));
  assert.ok(serverArgs.includes('--jinja'));
  assert.ok(serverArgs.includes('-c'));
  assert.ok(serverArgs.includes('32768'));

  const serveArgs = buildLlamaServerArgs(cfg, 'C:\\Users\\Me\\llama models', 'C:\\Users\\Me\\.foundry\\llama-models.ini', true);
  assert.equal(serveArgs[0], 'serve');
  const preview = formatLlamaServerCommandPreview('llama', serveArgs);
  assert.match(preview, /^llama serve --models-dir "C:\\Users\\Me\\llama models"/);
});

test('detectThinkingFromLlamaProps detects multi-level effort and binary toggle Jinja templates', () => {
  const effortProps = parseLlamaPropsResponse({
    default_generation_settings: { n_ctx: 32768 },
    chat_template:
      "{% if reasoning_effort == 'low' %}L{% elif reasoning_effort == 'medium' %}M{% elif reasoning_effort == 'high' %}H{% endif %}",
  });
  assert.deepEqual(detectThinkingFromLlamaProps(effortProps), {
    supportsThinking: true,
    hasMultiLevelTemplate: true,
    effortLevels: ['low', 'medium', 'high'],
  });

  const qwenToggleProps = parseLlamaPropsResponse({
    chat_template:
      "{% if add_generation_prompt %}{% if enable_thinking is defined and enable_thinking is false %}<think>\n</think>{% endif %}{% endif %}",
  });
  assert.deepEqual(detectThinkingFromLlamaProps(qwenToggleProps), {
    supportsThinking: true,
  });

  const explicitCaps = parseLlamaPropsResponse({
    chat_template_caps: { supports_thinking: true },
  });
  assert.deepEqual(detectThinkingFromLlamaProps(explicitCaps), {
    supportsThinking: true,
  });

  // Real llama.cpp common/jinja/caps.cpp flags for unknown models (e.g. ornith-1.5)
  const preserveReasoningCaps = parseLlamaPropsResponse({
    chat_template_caps: { supports_preserve_reasoning: true },
  });
  assert.deepEqual(detectThinkingFromLlamaProps(preserveReasoningCaps), {
    supportsThinking: true,
  });

  const effortCaps = parseLlamaPropsResponse({
    chat_template_caps: { supports_reasoning_effort: true },
  });
  assert.deepEqual(detectThinkingFromLlamaProps(effortCaps), {
    supportsThinking: true,
    hasMultiLevelTemplate: true,
    effortLevels: ['low', 'medium', 'high'],
  });

  const reasoningContentTpl = parseLlamaPropsResponse({
    chat_template:
      "{% for m in messages %}{% if m.reasoning_content %}<think>{{ m.reasoning_content }}</think>{% endif %}{{ m.content }}{% endfor %}",
  });
  assert.deepEqual(detectThinkingFromLlamaProps(reasoningContentTpl), {
    supportsThinking: true,
  });

  const plainProps = parseLlamaPropsResponse({
    chat_template: '{% for m in messages %}{{ m.role }}: {{ m.content }}{% endfor %}',
  });
  assert.deepEqual(detectThinkingFromLlamaProps(plainProps), {});
});

test('llama.cpp parsers detect vision from modalities.image, capabilities, mmproj fields, and --mmproj args', () => {
  assert.equal(
    parseLlamaPropsResponse({ modalities: { image: true } }).isVision,
    true
  );
  assert.equal(
    parseLlamaPropsResponse({ capabilities: ['completion', 'vision'] }).isVision,
    true
  );
  assert.equal(
    parseLlamaPropsResponse({ mmproj_path: '/models/mmproj-ornith-f16.gguf' }).isVision,
    true
  );

  const routerModels = parseLlamaRouterModelsResponse({
    data: [
      {
        id: 'ornith-1.5-9b',
        status: { value: 'unloaded', args: ['--mmproj', '/models/mmproj-ornith-1.5-9b-f16.gguf'] },
        capabilities: ['vision', 'thinking'],
      },
      {
        id: 'custom-mm',
        status: { value: 'loaded', args: ['-mm=/models/mmproj-custom.gguf'] },
      },
    ],
  });
  const ornith = routerModels.find((m) => m.id === 'ornith-1.5-9b');
  const customMm = routerModels.find((m) => m.id === 'custom-mm');
  assert.equal(ornith?.isVision, true);
  assert.equal(ornith?.supportsThinking, true);
  assert.equal(customMm?.isVision, true);

  const scanned = [
    {
      id: 'ornith/ornith-1.5-9b-Q4_K_M.gguf',
      fileName: 'ornith-1.5-9b-Q4_K_M.gguf',
      isVision: true,
      hasMmproj: true,
    },
  ];
  assert.equal(matchLlamaScannedCapability('ornith-1.5-9b', scanned)?.isVision, true);
  assert.equal(matchLlamaScannedCapability('ornith/ornith-1.5-9b-Q4_K_M.gguf', scanned)?.hasMmproj, true);
  assert.equal(matchLlamaScannedCapability('unrelated-7b', scanned), undefined);
});

