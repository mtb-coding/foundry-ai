import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildVoiceSessionTitle,
  clampVadSensitivity,
  clampVadSilenceMs,
  computeFrequencyBins,
  computeRmsFromPcm,
  computeVocalBandEnergy,
  createBargeInState,
  createSentenceStreamBuffer,
  createVadState,
  flushSentenceStreamBuffer,
  normalizeSttLanguage,
  pushSentenceStreamText,
  resolveBrowserSttLang,
  sensitivityToVadThreshold,
  smoothWaveformBars,
  stepBargeInState,
  stepVadState,
} from './voiceActivity';
import { stripMarkdownForSpeech } from './speechSynthesis';

test('clampVadSilenceMs and clampVadSensitivity enforce bounds and handle NaN', () => {
  assert.equal(clampVadSilenceMs(200), 600);
  assert.equal(clampVadSilenceMs(9000), 3000);
  assert.equal(clampVadSilenceMs(1400), 1400);
  assert.equal(clampVadSilenceMs(Number.NaN), 1250);

  assert.equal(clampVadSensitivity(-2), 0.1);
  assert.equal(clampVadSensitivity(3), 1.0);
  assert.equal(clampVadSensitivity(0.65), 0.65);
  assert.equal(clampVadSensitivity(Number.NaN), 0.55);
});

test('sensitivityToVadThreshold lowers threshold as sensitivity increases and keeps barge-in stricter', () => {
  const low = sensitivityToVadThreshold(0.2);
  const mid = sensitivityToVadThreshold(0.55);
  const high = sensitivityToVadThreshold(0.95);

  assert.ok(low.speechThreshold > mid.speechThreshold);
  assert.ok(mid.speechThreshold > high.speechThreshold);
  assert.ok(low.bargeInThreshold > low.speechThreshold);
  assert.ok(mid.bargeInThreshold > mid.speechThreshold);
  assert.ok(high.bargeInThreshold > high.speechThreshold);
});

test('computeRmsFromPcm handles silence and active signal for byte and float PCM', () => {
  const byteSilence = new Uint8Array(64).fill(128);
  assert.equal(computeRmsFromPcm(byteSilence, true), 0);

  const byteSignal = new Uint8Array(64).map((_, i) => (i % 2 === 0 ? 192 : 64));
  const byteRms = computeRmsFromPcm(byteSignal, true);
  assert.ok(Math.abs(byteRms - 0.5) < 0.01);

  const floatSignal = new Float32Array([0.5, -0.5, 0.5, -0.5]);
  assert.ok(Math.abs(computeRmsFromPcm(floatSignal, false) - 0.5) < 0.001);
});

test('computeFrequencyBins produces symmetric normalized bars and smoothWaveformBars applies attack/release', () => {
  const freq = new Uint8Array(128);
  for (let i = 0; i < 40; i++) freq[i] = 180;
  const bars = computeFrequencyBins(freq, 15);
  assert.equal(bars.length, 15);
  for (const v of bars) {
    assert.ok(v >= 0 && v <= 1);
  }
  // Symmetric around center
  assert.ok(Math.abs(bars[0] - bars[14]) < 0.001);
  assert.ok(Math.abs(bars[3] - bars[11]) < 0.001);
  // Center vocal band should be stronger than outer edge
  assert.ok(bars[7] > bars[0]);

  const risen = smoothWaveformBars([0, 0, 0], [1, 1, 1], 0.6, 0.2);
  assert.ok(Math.abs(risen[0] - 0.6) < 0.001);
  const decayed = smoothWaveformBars([1, 1, 1], [0, 0, 0], 0.6, 0.2);
  assert.ok(Math.abs(decayed[0] - 0.8) < 0.001);
});

test('stepVadState detects speech, tracks silence countdown, and auto-sends after silenceMs', () => {
  const cfg = {
    speechThreshold: 0.03,
    minSpeechMs: 300,
    silenceMs: 1000,
    maxUtteranceMs: 25_000,
  };

  let state = createVadState(0);
  // Ambient silence
  let res = stepVadState(state, { rms: 0.005, nowMs: 100 }, cfg);
  assert.equal(res.action, 'none');
  assert.equal(res.state.hasDetectedSpeech, false);
  state = res.state;

  // Speech starts
  res = stepVadState(state, { rms: 0.08, nowMs: 200 }, cfg);
  assert.equal(res.action, 'speech_started');
  assert.equal(res.state.isSpeechActive, true);
  state = res.state;

  // Sustained speech for 450ms (> minSpeechMs)
  res = stepVadState(state, { rms: 0.07, nowMs: 650 }, cfg);
  assert.equal(res.action, 'none');
  assert.equal(res.state.silenceProgress, 0);
  state = res.state;

  // Pause halfway through silenceMs (500ms after last speech)
  res = stepVadState(state, { rms: 0.008, nowMs: 1150 }, cfg);
  assert.equal(res.action, 'none');
  assert.ok(Math.abs(res.state.silenceProgress - 0.5) < 0.01);
  assert.equal(res.silenceRemainingMs, 500);
  state = res.state;

  // Silence reaches 1000ms -> triggers auto_send
  res = stepVadState(state, { rms: 0.006, nowMs: 1650 }, cfg);
  assert.equal(res.action, 'auto_send');
  assert.equal(res.state.silenceProgress, 1);
  assert.equal(res.silenceRemainingMs, 0);
});

test('stepVadState ignores brief transient clicks shorter than minSpeechMs', () => {
  const cfg = {
    speechThreshold: 0.03,
    minSpeechMs: 300,
    silenceMs: 1000,
    maxUtteranceMs: 25_000,
  };

  let state = createVadState(0);
  // Single 80ms tap
  state = stepVadState(state, { rms: 0.09, nowMs: 100 }, cfg).state;
  state = stepVadState(state, { rms: 0.08, nowMs: 180 }, cfg).state;
  // Silence for 700ms resets brief tap without auto-sending
  const res = stepVadState(state, { rms: 0.004, nowMs: 900 }, cfg);
  assert.equal(res.action, 'none');
  assert.equal(res.state.hasDetectedSpeech, false);
  assert.equal(res.state.silenceProgress, 0);
});

test('stepVadState enforces maxUtteranceMs cap', () => {
  const cfg = {
    speechThreshold: 0.03,
    minSpeechMs: 300,
    silenceMs: 1000,
    maxUtteranceMs: 5000,
  };
  let state = createVadState(1000);
  const res = stepVadState(state, { rms: 0.08, nowMs: 6000 }, cfg);
  assert.equal(res.action, 'max_duration');
});

test('stepBargeInState ignores transient clicks and triggers on sustained voice with dropout tolerance', () => {
  const cfg = { threshold: 0.06, holdMs: 220, dropoutToleranceMs: 90 };

  let state = createBargeInState();
  // Brief click (50ms) then silence > 90ms -> resets cleanly
  let res = stepBargeInState(state, { rms: 0.12, nowMs: 100 }, cfg);
  assert.equal(res.triggered, false);
  state = res.state;

  res = stepBargeInState(state, { rms: 0.01, nowMs: 250 }, cfg);
  assert.equal(res.triggered, false);
  assert.equal(res.progress, 0);
  state = res.state;

  // User starts speaking continuously with a tiny 60ms inter-syllable dip
  res = stepBargeInState(state, { rms: 0.11, nowMs: 1000 }, cfg);
  assert.equal(res.triggered, false);
  state = res.state;

  res = stepBargeInState(state, { rms: 0.09, nowMs: 1120 }, cfg);
  assert.equal(res.triggered, false);
  assert.ok(res.progress > 0.5);
  state = res.state;

  // 60ms dip (within 90ms dropoutToleranceMs) does not wipe progress
  res = stepBargeInState(state, { rms: 0.02, nowMs: 1180 }, cfg);
  assert.equal(res.triggered, false);
  assert.ok(res.progress > 0.5);
  state = res.state;

  // Next syllable completes 220ms hold -> triggers barge-in
  res = stepBargeInState(state, { rms: 0.1, nowMs: 1230 }, cfg);
  assert.equal(res.triggered, true);
  assert.equal(res.progress, 1);
});

test('buildVoiceSessionTitle extracts and truncates the first user utterance cleanly', () => {
  assert.equal(buildVoiceSessionTitle([]), 'Voice Chat');
  assert.equal(
    buildVoiceSessionTitle([
      { role: 'user', content: '  Explain vector databases briefly  ' },
    ]),
    'Explain vector databases briefly'
  );
  const longTitle = buildVoiceSessionTitle([
    {
      role: 'user',
      content: 'Can you walk me through how SQLite WAL mode handles concurrent readers and writers in embedded apps?',
    },
  ]);
  assert.ok(longTitle.endsWith('…'));
  assert.ok(longTitle.length <= 45);
});

test('computeVocalBandEnergy isolates human vocal frequencies and rejects sub-300Hz rumble', () => {
  const rumbleOnly = new Uint8Array(128);
  rumbleOnly[0] = 240; // DC / <187Hz at 48kHz / 256 FFT
  assert.equal(computeVocalBandEnergy(rumbleOnly, 48_000, 256), 0);

  const vocalSpectrum = new Uint8Array(128);
  for (let i = 2; i <= 18; i++) vocalSpectrum[i] = 200; // ~375Hz–3375Hz
  const vocalEnergy = computeVocalBandEnergy(vocalSpectrum, 48_000, 256);
  assert.ok(vocalEnergy > 0.7);
});

test('stepVadState adapts to steady ambient noise floor, rejects low-vocal thumps, and applies hysteresis', () => {
  const cfg = {
    speechThreshold: 0.03,
    minSpeechMs: 300,
    silenceMs: 800,
    maxUtteranceMs: 25_000,
  };

  let state = createVadState(0);
  // Feed 8 frames of steady noisy room hum (rms=0.025 below base threshold)
  for (let i = 1; i <= 8; i++) {
    const r = stepVadState(state, { rms: 0.025, nowMs: i * 50, vocalEnergy: 0.02 }, cfg);
    assert.equal(r.action, 'none');
    state = r.state;
  }
  // Effective threshold should now be elevated above ambient hum (~0.025 * 2.1 + 0.008 = ~0.0605)
  const humSpike = stepVadState(state, { rms: 0.045, nowMs: 450, vocalEnergy: 0.02 }, cfg);
  assert.equal(humSpike.state.isSpeechActive, false);
  state = humSpike.state;

  // Low-frequency desk thump (high rms=0.08, near-zero vocalEnergy=0.01) is rejected
  const thump = stepVadState(state, { rms: 0.08, nowMs: 500, vocalEnergy: 0.01 }, cfg);
  assert.equal(thump.state.isSpeechActive, false);
  state = thump.state;

  // Clear human voice triggers speech_started
  const voiceStart = stepVadState(state, { rms: 0.14, nowMs: 550, vocalEnergy: 0.35 }, cfg);
  assert.equal(voiceStart.action, 'speech_started');
  assert.equal(voiceStart.state.isSpeechActive, true);
  state = voiceStart.state;

  // Hysteresis sustains speech across a quieter syllable strictly below the ~0.0626 start threshold yet above the ~0.0451 release threshold
  const quietSyllable = stepVadState(state, { rms: 0.052, nowMs: 650, vocalEnergy: 0.2 }, cfg);
  assert.equal(quietSyllable.state.isSpeechActive, true);
});

test('stepBargeInState ignores low-frequency bumps when vocalEnergy is absent', () => {
  const cfg = { threshold: 0.06, holdMs: 200, dropoutToleranceMs: 80 };
  let state = createBargeInState();
  // Desk bump with low vocal energy does not accumulate barge-in hold
  let res = stepBargeInState(state, { rms: 0.09, nowMs: 100, vocalEnergy: 0.01 }, cfg);
  assert.equal(res.triggered, false);
  assert.equal(res.progress, 0);
  state = res.state;

  // Genuine voice with vocalEnergy triggers after holdMs
  res = stepBargeInState(state, { rms: 0.09, nowMs: 200, vocalEnergy: 0.25 }, cfg);
  state = res.state;
  res = stepBargeInState(state, { rms: 0.09, nowMs: 420, vocalEnergy: 0.25 }, cfg);
  assert.equal(res.triggered, true);
});

test('normalizeSttLanguage and resolveBrowserSttLang normalize locales and reject invalid values', () => {
  assert.equal(normalizeSttLanguage(undefined), 'auto');
  assert.equal(normalizeSttLanguage('AUTO'), 'auto');
  assert.equal(normalizeSttLanguage('es_es'), 'es-ES');
  assert.equal(normalizeSttLanguage('ja'), 'ja');
  assert.equal(normalizeSttLanguage('en; drop table'), 'auto');

  assert.equal(resolveBrowserSttLang('auto', 'fr-CA'), 'fr-CA');
  assert.equal(resolveBrowserSttLang('es', 'en-US'), 'es-ES');
  assert.equal(resolveBrowserSttLang('pt-BR', 'en-US'), 'pt-BR');
});

test('sentence stream buffer emits completed sentences incrementally, skips code fences & thinking tags, and preserves abbreviations/decimals', () => {
  let buf = createSentenceStreamBuffer();
  const emitted: string[] = [];

  // Thinking block + first sentence streaming in
  let step = pushSentenceStreamText(
    buf,
    '<thinking>Internal reasoning should not be spoken.</thinking>Dr. Smith measured 3.14 volts today. Next ',
    stripMarkdownForSpeech
  );
  buf = step.buffer;
  emitted.push(...step.sentences);
  assert.deepEqual(emitted, ['Dr. Smith measured 3.14 volts today.']);

  // Second sentence followed by fenced code block that must be skipped
  step = pushSentenceStreamText(
    buf,
    '<thinking>Internal reasoning should not be spoken.</thinking>Dr. Smith measured 3.14 volts today. Next we inspect the code:\n```ts\nconsole.log("never speak this");\n```\nAnd finally the summary wraps up',
    stripMarkdownForSpeech
  );
  buf = step.buffer;
  emitted.push(...step.sentences);
  assert.equal(emitted.length, 2);
  assert.equal(emitted[1], 'Next we inspect the code:');

  // Flush trailing prose at stream completion
  const flushed = flushSentenceStreamBuffer(
    buf,
    '<thinking>Internal reasoning should not be spoken.</thinking>Dr. Smith measured 3.14 volts today. Next we inspect the code:\n```ts\nconsole.log("never speak this");\n```\nAnd finally the summary wraps up',
    stripMarkdownForSpeech
  );
  emitted.push(...flushed.sentences);
  assert.deepEqual(emitted, [
    'Dr. Smith measured 3.14 volts today.',
    'Next we inspect the code:',
    'And finally the summary wraps up',
  ]);
});


