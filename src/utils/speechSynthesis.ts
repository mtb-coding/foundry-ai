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

  // Replace fenced code blocks (including languages like c++, c#, or info strings with metadata) with a brief spoken cue
  text = text.replace(/```[^\n]*\n[\s\S]*?```/g, ' Code block omitted. ');

  // Convert markdown images to alt text (or drop empty)
  text = text.replace(/!\[([^\]]*)\]\([^)]+\)/g, (_, alt: string) => (alt.trim() ? ` ${alt.trim()} ` : ' '));

  // Convert markdown links [label](url) -> label
  text = text.replace(/\[([^\]]+)\]\((?:https?:\/\/|\/|#)[^)]+\)/g, '$1');

  // Remove bare numeric citation markers like [1], [2, 3]
  text = text.replace(/\s*\[\d+(?:\s*,\s*\d+)*\]/g, '');

  // Protect inline code spans while stripping markdown formatting so identifiers like `__init__`, `_foo_`, or `$HOME` stay intact
  const inlineCodeTokens: string[] = [];
  text = text.replace(/`([^`]+)`/g, (_, code: string) => {
    const token = `\uE000IC${inlineCodeTokens.length}\uE001`;
    inlineCodeTokens.push(code);
    return token;
  });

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

  // Strip bold, italic, and strikethrough wrappers without mangling snake_case or __dunder__ identifiers
  text = text.replace(/\*\*([^\n*]+?)\*\*/g, '$1');
  text = text.replace(/(^|[\s([{"'])__([^\n_]*\s[^\n_]*)__(?=$|[\s.,!?;:)\]}"'])/g, '$1$2');
  text = text.replace(/(?<!\*)\*([^*\n]+?)\*(?!\*)/g, '$1');
  text = text.replace(/(^|[\s([{"'])_([^_\n]+?)_(?=$|[\s.,!?;:)\]}"'])/g, '$1$2');
  text = text.replace(/~~(.*?)~~/g, '$1');

  // Strip residual HTML tags
  text = text.replace(/<\/?[a-z][^>]*>/gi, ' ');

  // Restore inline code spans
  if (inlineCodeTokens.length > 0) {
    text = text.replace(/\uE000IC(\d+)\uE001/g, (_, idx: string) => inlineCodeTokens[Number(idx)] ?? '');
  }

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

const CJK_CHAR_RE = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uac00-\ud7af]/;

function joinSpokenParts(a: string, b: string): string {
  if (!a) return b;
  if (!b) return a;
  const lastA = a[a.length - 1];
  const firstB = b[0];
  if (CJK_CHAR_RE.test(lastA) || CJK_CHAR_RE.test(firstB) || /[。！？，、；：]/.test(lastA)) {
    return `${a}${b}`;
  }
  return `${a} ${b}`;
}

function segmentSentencesUnicode(clean: string): string[] {
  const intlObj = Intl as unknown as {
    Segmenter?: new (
      locale?: string | string[],
      options?: { granularity: 'sentence' | 'word' | 'grapheme' }
    ) => { segment: (input: string) => Iterable<{ segment: string }> };
  };
  if (typeof intlObj?.Segmenter === 'function') {
    try {
      const segmenter = new intlObj.Segmenter(undefined, { granularity: 'sentence' });
      const out: string[] = [];
      for (const seg of segmenter.segment(clean)) {
        const trimmed = seg.segment.trim();
        if (trimmed) out.push(trimmed);
      }
      if (out.length > 0) return out;
    } catch {
      // fall back to regex splitting
    }
  }
  return clean
    .split(/(?<=[.!?])\s+|(?<=[。！？]+)/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * Splits cleaned spoken text into natural sentence-aligned chunks (Unicode & CJK aware)
 * so both local neural TTS and browser SpeechSynthesis stay responsive and never stall.
 */
export function splitSpeechIntoChunks(rawText: string, maxChunkChars = 280): string[] {
  const clean = stripMarkdownForSpeech(rawText);
  if (!clean) return [];
  const cap = Math.max(80, Math.min(1200, Math.round(maxChunkChars)));
  if (clean.length <= cap) return [clean];

  const sentences = segmentSentencesUnicode(clean);
  const chunks: string[] = [];
  let buffer = '';

  const sliceHard = (token: string) => {
    let remaining = token;
    while (remaining.length > cap) {
      // Prefer breaking on CJK/ASCII clause punctuation within the cap window
      let splitAt = -1;
      for (let i = cap - 1; i >= Math.floor(cap * 0.45); i -= 1) {
        if (/[，、；：,;:]/.test(remaining[i])) {
          splitAt = i + 1;
          break;
        }
      }
      if (splitAt === -1) splitAt = cap;
      const head = remaining.slice(0, splitAt).trim();
      if (head) chunks.push(head);
      remaining = remaining.slice(splitAt).trim();
    }
    if (remaining) chunks.push(remaining);
  };

  const pushOversized = (sentence: string) => {
    const words = sentence.split(/\s+/).filter(Boolean);
    if (words.length <= 1) {
      sliceHard(sentence);
      return;
    }
    let part = '';
    for (const word of words) {
      if (word.length > cap) {
        if (part) {
          chunks.push(part);
          part = '';
        }
        sliceHard(word);
        continue;
      }
      if (!part) {
        part = word;
      } else if (part.length + 1 + word.length <= cap) {
        part = `${part} ${word}`;
      } else {
        chunks.push(part);
        part = word;
      }
    }
    if (part) chunks.push(part);
  };

  for (const sentence of sentences) {
    if (sentence.length > cap) {
      if (buffer) {
        chunks.push(buffer);
        buffer = '';
      }
      pushOversized(sentence);
      continue;
    }

    const joined = joinSpokenParts(buffer, sentence);
    if (!buffer) {
      buffer = sentence;
    } else if (joined.length <= cap) {
      buffer = joined;
    } else {
      chunks.push(buffer);
      buffer = sentence;
    }
  }

  if (buffer) chunks.push(buffer);
  return chunks;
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

let activeBrowserSpeechSeq = 0;
let retainedUtterance: SpeechSynthesisUtterance | null = null;

export function stopSpeaking(): void {
  activeBrowserSpeechSeq += 1;
  retainedUtterance = null;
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
  const chunks = splitSpeechIntoChunks(rawText, 220);
  if (chunks.length === 0) return false;

  const token = ++activeBrowserSpeechSeq;
  try {
    window.speechSynthesis.cancel();
    const rate = Math.max(0.5, Math.min(2.0, options?.rate ?? 1.02));
    let matchedVoice: SpeechSynthesisVoice | undefined;
    if (options?.voiceName) {
      const voices = getBrowserSpeechVoices();
      matchedVoice = voices.find(
        (v) => v.voiceURI === options.voiceName || v.name === options.voiceName
      );
    }

    let started = false;
    const speakChunk = (idx: number) => {
      if (token !== activeBrowserSpeechSeq) return;
      if (idx >= chunks.length) {
        retainedUtterance = null;
        options?.onEnd?.();
        return;
      }
      const utterance = new window.SpeechSynthesisUtterance(chunks[idx]);
      utterance.rate = rate;
      if (matchedVoice) utterance.voice = matchedVoice;
      retainedUtterance = utterance;

      utterance.onstart = () => {
        if (token !== activeBrowserSpeechSeq) return;
        if (!started) {
          started = true;
          options?.onStart?.();
        }
      };
      utterance.onend = () => {
        if (token !== activeBrowserSpeechSeq) return;
        speakChunk(idx + 1);
      };
      utterance.onerror = (ev) => {
        if (token !== activeBrowserSpeechSeq) return;
        const errCode = (ev as unknown as { error?: string })?.error;
        if (errCode === 'canceled' || errCode === 'interrupted') return;
        retainedUtterance = null;
        options?.onError?.();
      };
      window.speechSynthesis.speak(utterance);
    };

    speakChunk(0);
    return true;
  } catch {
    if (token === activeBrowserSpeechSeq) {
      retainedUtterance = null;
      options?.onError?.();
    }
    return false;
  }
}
