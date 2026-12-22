export type VoiceTurnPhase = 'idle' | 'listening' | 'transcribing' | 'thinking' | 'speaking';

export type VoiceInputMode = 'vad' | 'ptt';

export interface VoiceSessionState {
  phase: VoiceTurnPhase;
  turnToken: number;
  pttActive: boolean;
  streamingTtsActive: boolean;
  bargeInArmed: boolean;
  lastCancelReason: string | null;
}

export type VoiceSessionEvent =
  | { type: 'START_LISTEN'; ptt?: boolean }
  | { type: 'PTT_PRESS' }
  | { type: 'PTT_RELEASE'; hasSpeechOrRecording: boolean }
  | { type: 'STOP_LISTEN_LOCAL_STT' }
  | { type: 'LOCAL_STT_RESULT'; token: number; text: string }
  | { type: 'LOCAL_STT_ERROR'; token: number }
  | { type: 'SUBMIT_TURN'; token?: number }
  | { type: 'STREAM_TTS_START'; token: number }
  | { type: 'TURN_RESPONSE_READY'; token: number; hasText: boolean; streamingAlreadyStarted?: boolean }
  | { type: 'TTS_ENDED'; token: number; autoListen: boolean; inputMode: VoiceInputMode }
  | { type: 'BARGE_IN'; token: number }
  | { type: 'STOP_ALL'; reason?: string };

export function createInitialVoiceSessionState(): VoiceSessionState {
  return {
    phase: 'idle',
    turnToken: 0,
    pttActive: false,
    streamingTtsActive: false,
    bargeInArmed: false,
    lastCancelReason: null,
  };
}

/**
 * Pure deterministic reducer modeling VoiceChatView's turn lifecycle,
 * turn-token stale-callback rejection, PTT press/release, cancel during Local STT,
 * stop during thinking, and barge-in interruption.
 */
export function transitionVoiceSession(
  state: VoiceSessionState,
  event: VoiceSessionEvent
): { state: VoiceSessionState; accepted: boolean; nextAction?: 'auto_listen' | 'abort_generation' | 'stop_tts' | 'start_listen' | 'transcribe' } {
  switch (event.type) {
    case 'START_LISTEN': {
      const nextToken = state.turnToken + 1;
      return {
        accepted: true,
        nextAction: 'start_listen',
        state: {
          phase: 'listening',
          turnToken: nextToken,
          pttActive: Boolean(event.ptt),
          streamingTtsActive: false,
          bargeInArmed: false,
          lastCancelReason: null,
        },
      };
    }

    case 'PTT_PRESS': {
      if (state.pttActive && state.phase === 'listening') {
        return { accepted: false, state };
      }
      const nextToken = state.turnToken + 1;
      const interrupting = state.phase === 'speaking' || state.phase === 'thinking';
      return {
        accepted: true,
        nextAction: interrupting ? 'stop_tts' : 'start_listen',
        state: {
          phase: 'listening',
          turnToken: nextToken,
          pttActive: true,
          streamingTtsActive: false,
          bargeInArmed: false,
          lastCancelReason: interrupting ? 'ptt_interrupt' : null,
        },
      };
    }

    case 'PTT_RELEASE': {
      if (!state.pttActive || state.phase !== 'listening') {
        return { accepted: false, state: { ...state, pttActive: false } };
      }
      if (!event.hasSpeechOrRecording) {
        return {
          accepted: true,
          state: {
            ...state,
            phase: 'idle',
            pttActive: false,
            bargeInArmed: false,
          },
        };
      }
      return {
        accepted: true,
        nextAction: 'transcribe',
        state: {
          ...state,
          phase: 'transcribing',
          pttActive: false,
          bargeInArmed: false,
        },
      };
    }

    case 'STOP_LISTEN_LOCAL_STT': {
      if (state.phase !== 'listening') {
        return { accepted: false, state };
      }
      return {
        accepted: true,
        nextAction: 'transcribe',
        state: {
          ...state,
          phase: 'transcribing',
          pttActive: false,
        },
      };
    }

    case 'LOCAL_STT_RESULT': {
      if (event.token !== state.turnToken || state.phase !== 'transcribing') {
        return { accepted: false, state };
      }
      const trimmed = event.text.trim();
      if (!trimmed) {
        return {
          accepted: true,
          state: {
            ...state,
            phase: 'idle',
            pttActive: false,
          },
        };
      }
      return {
        accepted: true,
        state: {
          ...state,
          phase: 'thinking',
          pttActive: false,
          streamingTtsActive: false,
        },
      };
    }

    case 'LOCAL_STT_ERROR': {
      if (event.token !== state.turnToken || state.phase !== 'transcribing') {
        return { accepted: false, state };
      }
      return {
        accepted: true,
        state: {
          ...state,
          phase: 'idle',
          pttActive: false,
        },
      };
    }

    case 'SUBMIT_TURN': {
      const nextToken = event.token ?? state.turnToken + 1;
      return {
        accepted: true,
        state: {
          phase: 'thinking',
          turnToken: nextToken,
          pttActive: false,
          streamingTtsActive: false,
          bargeInArmed: false,
          lastCancelReason: null,
        },
      };
    }

    case 'STREAM_TTS_START': {
      if (event.token !== state.turnToken || (state.phase !== 'thinking' && state.phase !== 'speaking')) {
        return { accepted: false, state };
      }
      return {
        accepted: true,
        state: {
          ...state,
          phase: 'speaking',
          streamingTtsActive: true,
          bargeInArmed: true,
        },
      };
    }

    case 'TURN_RESPONSE_READY': {
      if (event.token !== state.turnToken) {
        return { accepted: false, state };
      }
      if (!event.hasText) {
        return {
          accepted: true,
          state: {
            ...state,
            phase: 'idle',
            streamingTtsActive: false,
            bargeInArmed: false,
          },
        };
      }
      return {
        accepted: true,
        state: {
          ...state,
          phase: 'speaking',
          streamingTtsActive: Boolean(event.streamingAlreadyStarted || state.streamingTtsActive),
          bargeInArmed: true,
        },
      };
    }

    case 'TTS_ENDED': {
      if (event.token !== state.turnToken || state.phase !== 'speaking') {
        return { accepted: false, state };
      }
      const shouldAutoListen = event.autoListen && event.inputMode === 'vad';
      return {
        accepted: true,
        nextAction: shouldAutoListen ? 'auto_listen' : undefined,
        state: {
          ...state,
          phase: shouldAutoListen ? 'listening' : 'idle',
          streamingTtsActive: false,
          bargeInArmed: false,
        },
      };
    }

    case 'BARGE_IN': {
      if (event.token !== state.turnToken || state.phase !== 'speaking' || !state.bargeInArmed) {
        return { accepted: false, state };
      }
      const nextToken = state.turnToken + 1;
      return {
        accepted: true,
        nextAction: 'stop_tts',
        state: {
          phase: 'listening',
          turnToken: nextToken,
          pttActive: false,
          streamingTtsActive: false,
          bargeInArmed: false,
          lastCancelReason: 'barge_in',
        },
      };
    }

    case 'STOP_ALL': {
      const wasThinking = state.phase === 'thinking';
      const wasSpeaking = state.phase === 'speaking';
      const nextToken = state.turnToken + 1;
      return {
        accepted: true,
        nextAction: wasThinking ? 'abort_generation' : wasSpeaking ? 'stop_tts' : undefined,
        state: {
          phase: 'idle',
          turnToken: nextToken,
          pttActive: false,
          streamingTtsActive: false,
          bargeInArmed: false,
          lastCancelReason: event.reason || 'user_stop',
        },
      };
    }
  }
}

/**
 * Pure monotonic token guard for Composer local dictation so cancelling while
 * getUserMedia() mic permission is still pending cleanly prevents a second
 * overlapping capture and immediately releases any late-resolving MediaStream.
 */
export interface DictationGateState {
  token: number;
  status: 'idle' | 'pending_permission' | 'recording' | 'transcribing';
}

export function createDictationGateState(): DictationGateState {
  return { token: 0, status: 'idle' };
}

export function isDictationActiveOrPending(state: DictationGateState): boolean {
  return state.status !== 'idle';
}

export function beginPendingDictation(state: DictationGateState): {
  state: DictationGateState;
  token: number;
  started: boolean;
} {
  if (state.status !== 'idle') {
    return { state, token: state.token, started: false };
  }
  const nextToken = state.token + 1;
  return {
    started: true,
    token: nextToken,
    state: {
      token: nextToken,
      status: 'pending_permission',
    },
  };
}

export function resolvePendingDictation(
  state: DictationGateState,
  token: number
): { state: DictationGateState; shouldReleaseStream: boolean } {
  if (state.token !== token || state.status !== 'pending_permission') {
    return { state, shouldReleaseStream: true };
  }
  return {
    shouldReleaseStream: false,
    state: {
      token,
      status: 'recording',
    },
  };
}

export function finishRecordingForTranscription(
  state: DictationGateState,
  token: number
): { state: DictationGateState; accepted: boolean } {
  if (state.token !== token || state.status !== 'recording') {
    return { state, accepted: false };
  }
  return {
    accepted: true,
    state: {
      token,
      status: 'transcribing',
    },
  };
}

export function completeDictationTranscription(
  state: DictationGateState,
  token: number
): { state: DictationGateState; accepted: boolean } {
  if (state.token !== token || state.status !== 'transcribing') {
    return { state, accepted: false };
  }
  return {
    accepted: true,
    state: {
      token,
      status: 'idle',
    },
  };
}

export function cancelDictationGate(state: DictationGateState): DictationGateState {
  return {
    token: state.token + 1,
    status: 'idle',
  };
}
