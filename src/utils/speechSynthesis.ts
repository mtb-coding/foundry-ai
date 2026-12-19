/**
 * Browser Web Speech API (SpeechSynthesis) utilities with clean Markdown-to-speech
 * normalization so assistant replies read naturally without raw syntax noise.
 */

export function stripMarkdownForSpeech(raw: string): string {
  if (!raw) return '';
  let text = raw.replace(/\r\n/g, '\n');

  // Remove <think>...</think> blocks, Deep Research <step> tags, and Foundry XML tags if any slipped through
  text = text.replace(/<think>[\s\S]*?<\/think>/gi, ' ');
  text = text.replace(/<step\b[^>]*>[\s\S]{0,200}?<\/step>/gi, ' ');
  text = text.replace(/<step\b[^>]*>[^\n<]*(?=\n|$)/gi, ' ');
  text = text.replace(/<(?:artifact|foundry_file|foundry_patch|foundry_memory|foundry_plan)\b[^>]*>[\s\S]*?<\/(?:artifact|foundry_file|foundry_patch|foundry_memory|foundry_plan)>/gi, ' ');

  // Replace fenced code blocks with a brief spoken cue
  text = text.replace(/```[\w-]*\n[\s\S]*?```/g, ' Code block omitted. ');

  // Convert markdown images to alt text (or drop empty)
  text = text.replace(/!\[([^\]]*)\]\([^)]+\)/g, (_, alt: string) => (alt.trim() ? ` ${alt.trim()} ` : ' '));

  // Convert markdown links [label](url) -> label
  text = text.replace(/\[([^\]]+)\]\((?:https?:\/\/|\/|#)[^)]+\)/g, '$1');

  // Remove bare numeric citation markers like [1], [2, 3]
  text = text.replace(/\s*\[\d+(?:\s*,\s*\d+)*\]/g, '');

  // Strip inline code backticks while preserving the identifier/text
  text = text.replace(/`([^`]+)`/g, '$1');

  // Strip display/inline LaTeX delimiters while keeping readable content
  text = text.replace(/\$\$([\s\S]*?)\$\$/g, ' $1 ');
  text = text.replace(/\$([^$\n]+)\$/g, '$1');

  // Remove horizontal rules and markdown table separator lines
  text = text.replace(/^\s*[-*_]{3,}\s*$/gm, ' ');
  text = text.replace(/^\s*\|?(?:\s*:?-+:?\s*\|)+\s*$/gm, ' ');

  // Flatten table cell pipes into natural pauses
  text = text.replace(/\|/g, ', ');

  // Remove heading hashes, blockquote markers, and list bullets
  text = text.replace(/^\s{0,3}#{1,6}\s+/gm, '');
  text = text.replace(/^\s{0,3}>\s?/gm, '');
  text = text.replace(/^\s*[-*+•]\s+/gm, '');
  text = text.replace(/^\s*\d+[.)]\s+/gm, '');

  // Strip bold, italic, and strikethrough wrappers
  text = text.replace(/(\*\*|__)(.*?)\1/g, '$2');
  text = text.replace(/(\*|_)(.*?)\1/g, '$2');
  text = text.replace(/~~(.*?)~~/g, '$1');

  // Strip residual HTML tags
  text = text.replace(/<\/?[a-z][^>]*>/gi, ' ');

  // Collapse paragraphs to natural sentence pauses & normalize spaces
  text = text.trim();
  if (!text) return '';

  text = text
    .replace(/\n{2,}/g, '. ')
    .replace(/\n/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .replace(/\.\s*\./g, '.')
    .trim();

  return text;
}

export function isSpeechSynthesisSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.speechSynthesis !== 'undefined' &&
    typeof window.SpeechSynthesisUtterance !== 'undefined'
  );
}

export function getBrowserSpeechVoices(): SpeechSynthesisVoice[] {
  if (!isSpeechSynthesisSupported()) return [];
  try {
    return window.speechSynthesis.getVoices() || [];
  } catch {
    return [];
  }
}

export function stopSpeaking(): void {
  if (!isSpeechSynthesisSupported()) return;
  try {
    window.speechSynthesis.cancel();
  } catch {
    // ignore browser speech cancellation errors
  }
}

export function speakText(
  rawText: string,
  options?: {
    rate?: number;
    voiceName?: string;
    onStart?: () => void;
    onEnd?: () => void;
    onError?: () => void;
  }
): boolean {
  if (!isSpeechSynthesisSupported()) return false;
  const clean = stripMarkdownForSpeech(rawText);
  if (!clean) return false;

  try {
    window.speechSynthesis.cancel();
    const utterance = new window.SpeechSynthesisUtterance(clean);
    utterance.rate = Math.max(0.5, Math.min(2.0, options?.rate ?? 1.02));
    if (options?.voiceName) {
      const voices = getBrowserSpeechVoices();
      const matched = voices.find(
        (v) => v.voiceURI === options.voiceName || v.name === options.voiceName
      );
      if (matched) utterance.voice = matched;
    }
    utterance.onstart = () => options?.onStart?.();
    utterance.onend = () => options?.onEnd?.();
    utterance.onerror = () => options?.onError?.();
    window.speechSynthesis.speak(utterance);
    return true;
  } catch {
    options?.onError?.();
    return false;
  }
}
