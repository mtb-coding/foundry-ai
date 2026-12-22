import test from 'node:test';
import assert from 'node:assert/strict';
import {
  beginPendingDictation,
  cancelDictationGate,
  completeDictationTranscription,
  createDictationGateState,
  createInitialVoiceSessionState,
  finishRecordingForTranscription,
  isDictationActiveOrPending,
  resolvePendingDictation,
  transitionVoiceSession,
} from './voiceStateMachine';

test('VoiceChatView state machine: cancel during Local STT ignores late transcription results', () => {
  let state = createInitialVoiceSessionState();

  // Start listening
  let step = transitionVoiceSession(state, { type: 'START_LISTEN' });
  assert.equal(step.accepted, true);
  assert.equal(step.state.phase, 'listening');
  const listenToken = step.state.turnToken;
  state = step.state;

  // Stop mic and begin Local STT transcription
  step = transitionVoiceSession(state, { type: 'STOP_LISTEN_LOCAL_STT' });
  assert.equal(step.accepted, true);
  assert.equal(step.nextAction, 'transcribe');
  assert.equal(step.state.phase, 'transcribing');
  state = step.state;

  // User clicks cancel/stop while Local STT request is still in-flight
  step = transitionVoiceSession(state, { type: 'STOP_ALL', reason: 'cancel_local_stt' });
  assert.equal(step.accepted, true);
  assert.equal(step.state.phase, 'idle');
  assert.ok(step.state.turnToken > listenToken);
  state = step.state;

  // Late Local STT response arrives with old token -> rejected cleanly
  const staleRes = transitionVoiceSession(state, {
    type: 'LOCAL_STT_RESULT',
    token: listenToken,
    text: 'stale transcript',
  });
  assert.equal(staleRes.accepted, false);
  assert.equal(staleRes.state.phase, 'idle');
});

test('VoiceChatView state machine: stop during thinking aborts generation and rejects late response', () => {
  let state = createInitialVoiceSessionState();

  let step = transitionVoiceSession(state, { type: 'SUBMIT_TURN' });
  assert.equal(step.accepted, true);
  assert.equal(step.state.phase, 'thinking');
  const turnToken = step.state.turnToken;
  state = step.state;

  step = transitionVoiceSession(state, { type: 'STOP_ALL', reason: 'stop_thinking' });
  assert.equal(step.accepted, true);
  assert.equal(step.nextAction, 'abort_generation');
  assert.equal(step.state.phase, 'idle');
  state = step.state;

  // Late streaming TTS start or turn response for aborted token must be ignored
  const lateStream = transitionVoiceSession(state, { type: 'STREAM_TTS_START', token: turnToken });
  assert.equal(lateStream.accepted, false);
  assert.equal(lateStream.state.phase, 'idle');

  const lateReply = transitionVoiceSession(state, {
    type: 'TURN_RESPONSE_READY',
    token: turnToken,
    hasText: true,
  });
  assert.equal(lateReply.accepted, false);
  assert.equal(lateReply.state.phase, 'idle');
});

test('VoiceChatView state machine: barge-in lifecycle stops TTS, enters listening, and rejects stale TTS_ENDED', () => {
  let state = createInitialVoiceSessionState();

  let step = transitionVoiceSession(state, { type: 'SUBMIT_TURN' });
  const turnToken = step.state.turnToken;
  state = step.state;

  // Streaming sentence 1 starts speaking
  step = transitionVoiceSession(state, { type: 'STREAM_TTS_START', token: turnToken });
  assert.equal(step.accepted, true);
  assert.equal(step.state.phase, 'speaking');
  assert.equal(step.state.streamingTtsActive, true);
  assert.equal(step.state.bargeInArmed, true);
  state = step.state;

  // User speaks over assistant -> barge-in triggers
  step = transitionVoiceSession(state, { type: 'BARGE_IN', token: turnToken });
  assert.equal(step.accepted, true);
  assert.equal(step.nextAction, 'stop_tts');
  assert.equal(step.state.phase, 'listening');
  assert.equal(step.state.bargeInArmed, false);
  assert.equal(step.state.lastCancelReason, 'barge_in');
  assert.ok(step.state.turnToken > turnToken);
  state = step.state;

  // Stale TTS_ENDED from cancelled turn is ignored
  const staleEnd = transitionVoiceSession(state, {
    type: 'TTS_ENDED',
    token: turnToken,
    autoListen: true,
    inputMode: 'vad',
  });
  assert.equal(staleEnd.accepted, false);
  assert.equal(staleEnd.state.phase, 'listening');
});

test('VoiceChatView state machine: PTT press interrupts speaking, release transitions properly, and TTS_ENDED never auto-listens in PTT mode', () => {
  let state = createInitialVoiceSessionState();

  // Reach speaking state
  let step = transitionVoiceSession(state, { type: 'SUBMIT_TURN' });
  const speakingToken = step.state.turnToken;
  state = step.state;
  step = transitionVoiceSession(state, {
    type: 'TURN_RESPONSE_READY',
    token: speakingToken,
    hasText: true,
  });
  state = step.state;
  assert.equal(state.phase, 'speaking');

  // TTS finishes in PTT mode -> returns to idle (never auto-listens even if autoListen=true)
  const pttEnd = transitionVoiceSession(state, {
    type: 'TTS_ENDED',
    token: speakingToken,
    autoListen: true,
    inputMode: 'ptt',
  });
  assert.equal(pttEnd.accepted, true);
  assert.equal(pttEnd.nextAction, undefined);
  assert.equal(pttEnd.state.phase, 'idle');

  // In contrast, VAD mode with autoListen=true transitions to listening
  const vadEnd = transitionVoiceSession(state, {
    type: 'TTS_ENDED',
    token: speakingToken,
    autoListen: true,
    inputMode: 'vad',
  });
  assert.equal(vadEnd.accepted, true);
  assert.equal(vadEnd.nextAction, 'auto_listen');
  assert.equal(vadEnd.state.phase, 'listening');

  // Pressing PTT while speaking interrupts playback and arms PTT listening
  step = transitionVoiceSession(state, { type: 'PTT_PRESS' });
  assert.equal(step.accepted, true);
  assert.equal(step.nextAction, 'stop_tts');
  assert.equal(step.state.phase, 'listening');
  assert.equal(step.state.pttActive, true);
  state = step.state;

  // Duplicate PTT_PRESS while already held is ignored
  const dupPress = transitionVoiceSession(state, { type: 'PTT_PRESS' });
  assert.equal(dupPress.accepted, false);

  // Release with speech -> transcribing
  step = transitionVoiceSession(state, { type: 'PTT_RELEASE', hasSpeechOrRecording: true });
  assert.equal(step.accepted, true);
  assert.equal(step.nextAction, 'transcribe');
  assert.equal(step.state.phase, 'transcribing');
  assert.equal(step.state.pttActive, false);

  // Release without speech -> idle
  let idleState = transitionVoiceSession(createInitialVoiceSessionState(), { type: 'PTT_PRESS' }).state;
  const emptyRelease = transitionVoiceSession(idleState, {
    type: 'PTT_RELEASE',
    hasSpeechOrRecording: false,
  });
  assert.equal(emptyRelease.accepted, true);
  assert.equal(emptyRelease.state.phase, 'idle');
});

test('Composer dictation gate prevents duplicate getUserMedia and releases stream when cancelled while mic permission is pending', () => {
  let gate = createDictationGateState();
  assert.equal(isDictationActiveOrPending(gate), false);

  // First click starts pending mic permission request
  const start1 = beginPendingDictation(gate);
  assert.equal(start1.started, true);
  assert.equal(start1.state.status, 'pending_permission');
  assert.equal(isDictationActiveOrPending(start1.state), true);
  gate = start1.state;

  // Second click before permission resolves cannot launch a parallel getUserMedia
  const start2 = beginPendingDictation(gate);
  assert.equal(start2.started, false);

  // User presses Enter / Send / Mic cancel / Open Voice Chat while permission is still pending
  gate = cancelDictationGate(gate);
  assert.equal(gate.status, 'idle');
  assert.equal(isDictationActiveOrPending(gate), false);

  // Late getUserMedia promise resolves with stale token -> caller MUST release tracks immediately
  const lateResolve = resolvePendingDictation(gate, start1.token);
  assert.equal(lateResolve.shouldReleaseStream, true);
  assert.equal(lateResolve.state.status, 'idle');
});

test('Composer dictation gate happy path and stale transcription rejection after cancel', () => {
  let gate = createDictationGateState();
  const started = beginPendingDictation(gate);
  gate = started.state;

  const resolved = resolvePendingDictation(gate, started.token);
  assert.equal(resolved.shouldReleaseStream, false);
  assert.equal(resolved.state.status, 'recording');
  gate = resolved.state;

  const toTranscribe = finishRecordingForTranscription(gate, started.token);
  assert.equal(toTranscribe.accepted, true);
  assert.equal(toTranscribe.state.status, 'transcribing');
  gate = toTranscribe.state;

  // Cancel during transcription invalidates late STT result
  const cancelledGate = cancelDictationGate(gate);
  const lateDone = completeDictationTranscription(cancelledGate, started.token);
  assert.equal(lateDone.accepted, false);

  // Uncancelled completion returns to idle cleanly
  const done = completeDictationTranscription(gate, started.token);
  assert.equal(done.accepted, true);
  assert.equal(done.state.status, 'idle');
});
