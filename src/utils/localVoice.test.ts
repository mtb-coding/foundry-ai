import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_VOICE_SETTINGS,
  LOCAL_TTS_PRESETS,
  RECOMMENDED_OLLAMA_VOICE_MODELS,
  buildLocalTtsRequestPayload,
  clampTtsSpeed,
  deriveOllamaVoiceEndpoint,
  getActiveVoiceDisplayLabel,
  isLikelyOllamaVoiceModel,
  normalizeVoiceEndpointBase,
  resolveVoiceSettings,
  splitTextIntoSpeechChunks,
} from './localVoice';

test('resolveVoiceSettings merges partial overrides onto defaults and clamps speed & VAD params', () => {
  const defaults = resolveVoiceSettings(undefined);
  assert.equal(defaults.ttsProvider, DEFAULT_VOICE_SETTINGS.ttsProvider);
  assert.equal(defaults.ttsPreset, 'ollama');
  assert.equal(defaults.ttsModel, 'lfm3-audio');
  assert.equal(defaults.ttsSpeed, 1);
  assert.equal(defaults.voiceChatBargeIn, true);
  assert.equal(defaults.voiceChatVadAutoSend, true);
  assert.equal(defaults.voiceChatVadSilenceMs, 1250);
  assert.equal(defaults.voiceChatVadSensitivity, 0.55);
  assert.equal(defaults.voiceChatSaveToHistory, true);

  const custom = resolveVoiceSettings({
    ttsProvider: 'browser',
    ttsSpeed: 5.5,
    ttsVoice: 'bm_george',
    voiceChatVadSilenceMs: 100,
    voiceChatVadSensitivity: 4.0,
    voiceChatBargeIn: false,
    voiceChatSaveToHistory: false,
  });
  assert.equal(custom.ttsProvider, 'browser');
  assert.equal(custom.ttsSpeed, 2.0);
  assert.equal(custom.ttsVoice, 'bm_george');
  assert.equal(custom.voiceChatAutoListen, true);
  assert.equal(custom.voiceChatBargeIn, false);
  assert.equal(custom.voiceChatVadSilenceMs, 600);
  assert.equal(custom.voiceChatVadSensitivity, 1.0);
  assert.equal(custom.voiceChatSaveToHistory, false);
});

test('clampTtsSpeed enforces [0.5, 2.0] and handles non-finite values', () => {
  assert.equal(clampTtsSpeed(0.1), 0.5);
  assert.equal(clampTtsSpeed(3.2), 2.0);
  assert.equal(clampTtsSpeed(1.15), 1.15);
  assert.equal(clampTtsSpeed(Number.NaN), 1.0);
});

test('normalizeVoiceEndpointBase trims trailing slashes and falls back when empty', () => {
  assert.equal(
    normalizeVoiceEndpointBase('http://127.0.0.1:8880/v1///', 'http://127.0.0.1:8880/v1'),
    'http://127.0.0.1:8880/v1'
  );
  assert.equal(
    normalizeVoiceEndpointBase('   ', 'http://127.0.0.1:8880/v1/'),
    'http://127.0.0.1:8880/v1'
  );
});

test('isLikelyOllamaVoiceModel identifies lfm3-audio, phonon, and lfm2.5-audio without false positives', () => {
  assert.ok(RECOMMENDED_OLLAMA_VOICE_MODELS.includes('lfm3-audio'));
  assert.equal(isLikelyOllamaVoiceModel('lfm3-audio'), true);
  assert.equal(isLikelyOllamaVoiceModel('lfm3-audio:latest'), true);
  assert.equal(isLikelyOllamaVoiceModel('lfm3-audio:2b-q4_K_M'), true);
  assert.equal(isLikelyOllamaVoiceModel('phonon:latest'), true);
  assert.equal(isLikelyOllamaVoiceModel('lfm2.5-audio'), true);
  assert.equal(isLikelyOllamaVoiceModel('qwen2.5-coder:32b'), false);
  assert.equal(isLikelyOllamaVoiceModel('llama3.3:70b'), false);
});

test('deriveOllamaVoiceEndpoint appends /v1 cleanly when needed', () => {
  assert.equal(deriveOllamaVoiceEndpoint('http://127.0.0.1:11434'), 'http://127.0.0.1:11434/v1');
  assert.equal(deriveOllamaVoiceEndpoint('http://127.0.0.1:11434/'), 'http://127.0.0.1:11434/v1');
  assert.equal(deriveOllamaVoiceEndpoint('http://127.0.0.1:11434/v1'), 'http://127.0.0.1:11434/v1');
  assert.equal(deriveOllamaVoiceEndpoint(undefined), 'http://127.0.0.1:11434/v1');
});

test('splitTextIntoSpeechChunks groups sentences cleanly and hard-wraps very long clauses', () => {
  const text =
    'First sentence explains the architecture. Second sentence adds performance context! Third sentence asks a short question? Fourth sentence finishes the thought.';
  const chunks = splitTextIntoSpeechChunks(text, 95);
  assert.ok(chunks.length >= 2);
  for (const chunk of chunks) {
    assert.ok(chunk.length <= 95, `Chunk exceeded 95 chars: ${chunk.length}`);
  }
  assert.equal(chunks.join(' '), text);

  const runOn = Array.from({ length: 40 }, (_, i) => `token${i}`).join(' ');
  const wrapped = splitTextIntoSpeechChunks(runOn, 80);
  assert.ok(wrapped.length >= 3);
  for (const chunk of wrapped) {
    assert.ok(chunk.length <= 80);
  }
});

test('buildLocalTtsRequestPayload uses wav for Ollama native voice models and mp3 for other presets', () => {
  const ollamaSettings = resolveVoiceSettings({
    ttsPreset: 'ollama',
    ttsEndpoint: 'http://127.0.0.1:11434/v1',
    ttsModel: 'lfm3-audio',
    ttsVoice: 'default',
    ttsSpeed: 1.0,
  });
  const ollamaPayload = buildLocalTtsRequestPayload('Hello from Ollama.', ollamaSettings);
  assert.equal(ollamaPayload.model, 'lfm3-audio');
  assert.equal(ollamaPayload.voice, 'default');
  assert.equal(ollamaPayload.response_format, 'wav');
  assert.equal(ollamaPayload.input, 'Hello from Ollama.');

  const orpheusSettings = resolveVoiceSettings({
    ttsPreset: 'orpheus',
    ttsEndpoint: 'http://127.0.0.1:5005/v1',
    ttsModel: 'orpheus',
    ttsVoice: 'tara',
    ttsSpeed: 1.2,
  });
  const orpheusPayload = buildLocalTtsRequestPayload('Hello from Foundry.', orpheusSettings);

  assert.equal(orpheusPayload.model, 'orpheus');
  assert.equal(orpheusPayload.voice, 'tara');
  assert.equal(orpheusPayload.response_format, 'mp3');
  assert.equal(orpheusPayload.speed, 1.2);
  assert.equal(orpheusPayload.input, 'Hello from Foundry.');
});

test('getActiveVoiceDisplayLabel reflects active local preset/voice or browser voice', () => {
  const ollamaLabel = getActiveVoiceDisplayLabel({
    ttsProvider: 'local',
    ttsPreset: 'ollama',
    ttsVoice: 'Zoey',
  });
  assert.equal(ollamaLabel, `${LOCAL_TTS_PRESETS.ollama.label} · Zoey`);

  const kokoroLabel = getActiveVoiceDisplayLabel({
    ttsProvider: 'local',
    ttsPreset: 'kokoro',
    ttsVoice: 'af_heart',
  });
  assert.equal(kokoroLabel, `${LOCAL_TTS_PRESETS.kokoro.label} · af_heart`);

  const browserDefault = getActiveVoiceDisplayLabel({
    ttsProvider: 'browser',
    browserVoiceName: '',
  });
  assert.equal(browserDefault, 'Browser Speech');

  const browserNamed = getActiveVoiceDisplayLabel({
    ttsProvider: 'browser',
    browserVoiceName: 'Samantha',
  });
  assert.equal(browserNamed, 'Browser · Samantha');
});
