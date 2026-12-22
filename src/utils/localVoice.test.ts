import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_VOICE_SETTINGS,
  LOCAL_TTS_PRESETS,
  RECOMMENDED_OLLAMA_VOICE_MODELS,
  buildLocalTtsRequestPayload,
  clampTtsSpeed,
  createStreamingSpeechSession,
  deriveOllamaVoiceEndpoint,
  getActiveVoiceDisplayLabel,
  isLikelyOllamaVoiceModel,
  normalizeVoiceEndpointBase,
  resolveVoiceSettings,
  speakWithLocalVoice,
  splitTextIntoSpeechChunks,
  stopLocalVoicePlayback,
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
  assert.equal(defaults.voiceChatInputMode, 'vad');
  assert.equal(defaults.sttLanguage, 'auto');
  assert.equal(defaults.inputDeviceId, '');
  assert.equal(defaults.outputDeviceId, '');

  const custom = resolveVoiceSettings({
    ttsProvider: 'browser',
    ttsSpeed: 5.5,
    ttsVoice: 'bm_george',
    voiceChatVadSilenceMs: 100,
    voiceChatVadSensitivity: 4.0,
    voiceChatBargeIn: false,
    voiceChatSaveToHistory: false,
    voiceChatInputMode: 'ptt',
    sttLanguage: 'es-ES',
    inputDeviceId: 'mic-usb-1',
    outputDeviceId: 'spk-dac-2',
  });
  assert.equal(custom.ttsProvider, 'browser');
  assert.equal(custom.ttsSpeed, 2.0);
  assert.equal(custom.ttsVoice, 'bm_george');
  assert.equal(custom.voiceChatAutoListen, true);
  assert.equal(custom.voiceChatBargeIn, false);
  assert.equal(custom.voiceChatVadSilenceMs, 600);
  assert.equal(custom.voiceChatVadSensitivity, 1.0);
  assert.equal(custom.voiceChatSaveToHistory, false);
  assert.equal(custom.voiceChatInputMode, 'ptt');
  assert.equal(custom.sttLanguage, 'es-ES');
  assert.equal(custom.inputDeviceId, 'mic-usb-1');
  assert.equal(custom.outputDeviceId, 'spk-dac-2');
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

test('interrupting local TTS playback cleans up audio, applies setSinkId, revokes URLs, and settles cleanly without dangling callbacks', async () => {
  const origFetch = globalThis.fetch;
  const origAudio = (globalThis as { Audio?: unknown }).Audio;
  const origCreateUrl = URL.createObjectURL;
  const origRevokeUrl = URL.revokeObjectURL;

  const createdAudios: Array<{
    src: string;
    paused: boolean;
    sinkIds: string[];
    onended: (() => void) | null;
    onerror: (() => void) | null;
  }> = [];
  const revokedUrls: string[] = [];
  let onPlayStarted: (() => void) | null = null;
  const playStartedPromise = new Promise<void>((resolve) => {
    onPlayStarted = resolve;
  });

  class MockAudio {
    src: string;
    crossOrigin = '';
    paused = false;
    sinkIds: string[] = [];
    onended: (() => void) | null = null;
    onerror: (() => void) | null = null;
    constructor(url: string) {
      this.src = url;
      createdAudios.push(this);
    }
    async setSinkId(id: string) {
      this.sinkIds.push(id);
    }
    play() {
      onPlayStarted?.();
      return Promise.resolve();
    }
    pause() {
      this.paused = true;
    }
  }

  let urlCounter = 0;
  (globalThis as { Audio?: unknown }).Audio = MockAudio;
  URL.createObjectURL = () => `blob:mock-${++urlCounter}`;
  URL.revokeObjectURL = (url: string) => {
    revokedUrls.push(url);
  };
  globalThis.fetch = (async () =>
    new Response(new Uint8Array([1, 2, 3, 4]), {
      status: 200,
      headers: { 'Content-Type': 'audio/mpeg' },
    })) as typeof fetch;

  let startedEngine = '';
  let endedCount = 0;
  let errorCount = 0;

  try {
    const ok = speakWithLocalVoice('First sentence plays while we interrupt it mid-playback.', {
      voiceSettings: {
        ttsProvider: 'local',
        ttsPreset: 'kokoro',
        ttsEndpoint: 'http://127.0.0.1:8880/v1',
        outputDeviceId: 'speaker-studio-1',
        fallbackToBrowserTts: false,
      },
      onStart: (engine) => {
        startedEngine = engine;
      },
      onEnd: () => {
        endedCount++;
      },
      onError: () => {
        errorCount++;
      },
    });
    assert.equal(ok, true);

    await playStartedPromise;
    assert.equal(startedEngine, 'local');
    assert.equal(createdAudios.length, 1);
    assert.deepEqual(createdAudios[0].sinkIds, ['speaker-studio-1']);

    // Interrupt playback while audio is actively playing (onended never fires)
    stopLocalVoicePlayback();
    // Yield a microtask tick to confirm settled promise exits cleanly without firing onEnd/onError
    await new Promise((r) => setTimeout(r, 15));

    assert.equal(createdAudios[0].paused, true);
    assert.equal(createdAudios[0].src, '');
    assert.ok(revokedUrls.includes('blob:mock-1'));
    assert.equal(endedCount, 0);
    assert.equal(errorCount, 0);
  } finally {
    stopLocalVoicePlayback();
    globalThis.fetch = origFetch;
    (globalThis as { Audio?: unknown }).Audio = origAudio;
    URL.createObjectURL = origCreateUrl;
    URL.revokeObjectURL = origRevokeUrl;
  }
});

test('createStreamingSpeechSession prefetches sentence 1 before finish() and plays sentences sequentially', async () => {
  const origFetch = globalThis.fetch;
  const origAudio = (globalThis as { Audio?: unknown }).Audio;
  const origCreateUrl = URL.createObjectURL;
  const origRevokeUrl = URL.revokeObjectURL;

  const fetchedInputs: string[] = [];
  const playedAudios: Array<{ finishPlayback: () => void }> = [];

  class MockStreamingAudio {
    src: string;
    crossOrigin = '';
    onended: (() => void) | null = null;
    onerror: (() => void) | null = null;
    constructor(url: string) {
      this.src = url;
    }
    play() {
      playedAudios.push({
        finishPlayback: () => {
          this.onended?.();
        },
      });
      return Promise.resolve();
    }
    pause() {}
  }

  let urlCounter = 0;
  (globalThis as { Audio?: unknown }).Audio = MockStreamingAudio;
  URL.createObjectURL = () => `blob:stream-${++urlCounter}`;
  URL.revokeObjectURL = () => {};
  globalThis.fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
    const parsed = JSON.parse(String(init?.body || '{}')) as { input?: string };
    if (parsed.input) fetchedInputs.push(parsed.input);
    return new Response(new Uint8Array([9, 8, 7]), {
      status: 200,
      headers: { 'Content-Type': 'audio/mpeg' },
    });
  }) as typeof fetch;

  let starts = 0;
  let ends = 0;
  let endedResolve: (() => void) | null = null;
  const endedPromise = new Promise<void>((resolve) => {
    endedResolve = resolve;
  });

  try {
    const session = createStreamingSpeechSession({
      voiceSettings: {
        ttsProvider: 'local',
        ttsPreset: 'kokoro',
        ttsEndpoint: 'http://127.0.0.1:8880/v1',
        fallbackToBrowserTts: false,
      },
      onStart: () => {
        starts++;
      },
      onEnd: () => {
        ends++;
        endedResolve?.();
      },
    });

    // Push first completed sentence BEFORE LLM stream finishes
    session.pushText('The first sentence arrives right away. Second sentence is still stre');
    await new Promise((r) => setTimeout(r, 15));

    assert.equal(session.hasStarted(), true);
    assert.deepEqual(fetchedInputs, ['The first sentence arrives right away.']);
    assert.equal(starts, 1);
    assert.equal(playedAudios.length, 1);

    // Finish stream with remainder
    session.finish(
      'The first sentence arrives right away. Second sentence is still streaming and finishes now.'
    );
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(fetchedInputs.length, 2);
    assert.equal(
      fetchedInputs[1],
      'Second sentence is still streaming and finishes now.'
    );

    // Complete sentence 1 playback -> sentence 2 starts playing
    playedAudios[0].finishPlayback();
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(playedAudios.length, 2);

    // Complete sentence 2 playback -> session ends cleanly
    playedAudios[1].finishPlayback();
    await endedPromise;
    assert.equal(starts, 1);
    assert.equal(ends, 1);
  } finally {
    stopLocalVoicePlayback();
    globalThis.fetch = origFetch;
    (globalThis as { Audio?: unknown }).Audio = origAudio;
    URL.createObjectURL = origCreateUrl;
    URL.revokeObjectURL = origRevokeUrl;
  }
});
