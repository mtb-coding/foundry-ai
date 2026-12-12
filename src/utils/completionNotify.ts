const DEFAULT_APP_TITLE = 'Foundry — Local-First AI Harness';

/**
 * Plays a gentle, two-note Web Audio sine chime (C5 -> E5) when a long agent
 * generation completes. Uses zero external audio files and fails silently if
 * audio playback is blocked or unsupported.
 */
export function playCompletionChime(): boolean {
  try {
    if (typeof window === 'undefined') return false;
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return false;

    const ctx = new AudioCtx();
    const now = ctx.currentTime;

    const playNote = (freq: number, startOffset: number, duration: number, peakGain: number) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now + startOffset);

      gain.gain.setValueAtTime(0.0001, now + startOffset);
      gain.gain.exponentialRampToValueAtTime(peakGain, now + startOffset + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + startOffset + duration);

      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + startOffset);
      osc.stop(now + startOffset + duration + 0.02);
    };

    // Gentle C5 (523.25Hz) -> E5 (659.25Hz) soft bell chord
    playNote(523.25, 0, 0.24, 0.08);
    playNote(659.25, 0.11, 0.34, 0.07);

    window.setTimeout(() => {
      void ctx.close().catch(() => {});
    }, 650);

    return true;
  } catch {
    return false;
  }
}

/**
 * Updates the browser tab title to show a subtle ready badge when generation
 * finishes while the user is looking at another tab, and restores it on return.
 */
export function setTabCompletionBadge(active: boolean, baseTitle = DEFAULT_APP_TITLE): void {
  if (typeof document === 'undefined') return;
  if (active) {
    document.title = '✓ Ready · Foundry';
  } else {
    document.title = baseTitle;
  }
}
