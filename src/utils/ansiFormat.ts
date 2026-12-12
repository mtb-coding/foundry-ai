/**
 * Lightweight ANSI SGR color segment parser & control-sequence sanitizer for
 * rendering PTY terminal output cleanly without raw escape noise.
 */

export interface AnsiSegment {
  text: string;
  colorClass?: string;
  bold?: boolean;
  dim?: boolean;
}

const ANSI_FG_CLASSES: Record<number, string> = {
  30: 'text-zinc-500',
  31: 'text-red-400',
  32: 'text-emerald-400',
  33: 'text-amber-300',
  34: 'text-blue-400',
  35: 'text-fuchsia-400',
  36: 'text-cyan-400',
  37: 'text-zinc-200',
  90: 'text-zinc-400',
  91: 'text-red-300',
  92: 'text-emerald-300',
  93: 'text-amber-200',
  94: 'text-blue-300',
  95: 'text-fuchsia-300',
  96: 'text-cyan-300',
  97: 'text-white',
};

// Strip OSC (window title etc.), non-SGR CSI cursor/bracketed-paste sequences, and bare \r
const OSC_RE = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g;
const NON_SGR_CSI_RE = /\x1b\[[0-?]*[ -/]*[@-~]/g;
const SGR_TOKEN_RE = /\x1b\[([0-9;]*)m/g;

export function stripAnsi(raw: string): string {
  return raw
    .replace(OSC_RE, '')
    .replace(NON_SGR_CSI_RE, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '');
}

/**
 * Cleans shell/PTY output before sending it into an LLM tool response:
 * - Strips ANSI SGR/OSC/CSI escape sequences and control bytes
 * - Resolves `\r` spinner/progress-bar overwrites (keeping only the final redraw per line)
 * - Trims trailing whitespace and collapses 3+ blank lines into 2
 */
export function sanitizeShellOutputForModel(raw: string): string {
  if (!raw) return '';
  const withoutEscapes = raw
    .replace(OSC_RE, '')
    .replace(NON_SGR_CSI_RE, '')
    .replace(/\x00/g, '')
    .replace(/\r\n/g, '\n');

  const resolvedLines = withoutEscapes.split('\n').map((line) => {
    if (!line.includes('\r')) return line.replace(/[ \t]+$/, '');
    const parts = line.split('\r').filter((p) => p.length > 0);
    return (parts[parts.length - 1] ?? '').replace(/[ \t]+$/, '');
  });

  return resolvedLines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

export function parseAnsiSegments(raw: string): AnsiSegment[] {
  if (!raw) return [];
  // Normalize CRLF and strip OSC + non-SGR CSI while keeping SGR (`...m`)
  const cleaned = raw
    .replace(OSC_RE, '')
    .replace(/\x1b\[[0-?]*[ -/]*[@-ln-~]/g, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '');

  const segments: AnsiSegment[] = [];
  let lastIndex = 0;
  let colorClass: string | undefined;
  let bold = false;
  let dim = false;

  const pushText = (chunk: string) => {
    if (!chunk) return;
    const prev = segments[segments.length - 1];
    if (prev && prev.colorClass === colorClass && prev.bold === bold && prev.dim === dim) {
      prev.text += chunk;
      return;
    }
    segments.push({ text: chunk, colorClass, bold, dim });
  };

  SGR_TOKEN_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = SGR_TOKEN_RE.exec(cleaned)) !== null) {
    if (match.index > lastIndex) {
      pushText(cleaned.slice(lastIndex, match.index));
    }
    const codes = (match[1] || '0')
      .split(';')
      .map((n) => Number.parseInt(n || '0', 10))
      .filter((n) => Number.isFinite(n));
    for (const code of codes) {
      if (code === 0) {
        colorClass = undefined;
        bold = false;
        dim = false;
      } else if (code === 1) {
        bold = true;
      } else if (code === 2) {
        dim = true;
      } else if (code === 22) {
        bold = false;
        dim = false;
      } else if (code === 39) {
        colorClass = undefined;
      } else if (ANSI_FG_CLASSES[code]) {
        colorClass = ANSI_FG_CLASSES[code];
      }
    }
    lastIndex = match.index + match[0].length;
  }

  if (lastIndex < cleaned.length) {
    pushText(cleaned.slice(lastIndex));
  }

  return segments;
}
