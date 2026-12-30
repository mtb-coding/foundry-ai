const LANGUAGE_EXTENSION_MAP: Record<string, string> = {
  js: 'js',
  javascript: 'js',
  mjs: 'mjs',
  cjs: 'cjs',
  jsx: 'jsx',
  ts: 'ts',
  typescript: 'ts',
  tsx: 'tsx',
  py: 'py',
  python: 'py',
  rb: 'rb',
  ruby: 'rb',
  rs: 'rs',
  rust: 'rs',
  go: 'go',
  golang: 'go',
  java: 'java',
  kt: 'kt',
  kotlin: 'kt',
  swift: 'swift',
  c: 'c',
  h: 'h',
  cpp: 'cpp',
  cxx: 'cpp',
  cc: 'cpp',
  cs: 'cs',
  csharp: 'cs',
  php: 'php',
  sh: 'sh',
  bash: 'sh',
  zsh: 'sh',
  shell: 'sh',
  ps1: 'ps1',
  powershell: 'ps1',
  sql: 'sql',
  html: 'html',
  htm: 'html',
  xml: 'xml',
  svg: 'svg',
  css: 'css',
  scss: 'scss',
  less: 'less',
  json: 'json',
  jsonc: 'json',
  yaml: 'yaml',
  yml: 'yaml',
  toml: 'toml',
  ini: 'ini',
  md: 'md',
  markdown: 'md',
  tex: 'tex',
  latex: 'tex',
  csv: 'csv',
  mermaid: 'mmd',
  dockerfile: 'Dockerfile',
  docker: 'Dockerfile',
  makefile: 'Makefile',
  graphql: 'graphql',
  gql: 'graphql',
  r: 'r',
  lua: 'lua',
  dart: 'dart',
  zig: 'zig',
  elixir: 'ex',
  ex: 'ex',
  txt: 'txt',
  text: 'txt',
  plaintext: 'txt',
};

/**
 * Produces a clean download filename for a fenced code block based on its language tag.
 */
export function getCodeBlockFilename(language: string | undefined): string {
  const normalized = (language || '').trim().toLowerCase();
  if (!normalized || normalized === 'code') return 'snippet.txt';

  const mapped = LANGUAGE_EXTENSION_MAP[normalized];
  if (mapped === 'Dockerfile' || mapped === 'Makefile') {
    return mapped;
  }
  if (mapped) {
    return `snippet.${mapped}`;
  }

  const safeExt = normalized.replace(/[^a-z0-9]/g, '').slice(0, 8);
  return safeExt ? `snippet.${safeExt}` : 'snippet.txt';
}

/**
 * Splits code content into lines for stable gutter line numbering.
 */
export function splitCodeLines(code: string): string[] {
  if (code.length === 0) return [''];
  return code.split('\n');
}

export const CODE_BLOCK_COLLAPSE_THRESHOLD = 35;
export const CODE_BLOCK_PREVIEW_LINES = 18;

/**
 * Determines whether a fenced code block is tall enough to collapse and whether
 * it should default to collapsed (never while streaming).
 */
export function shouldAutoCollapseCodeBlock(
  code: string,
  options?: { isStreaming?: boolean }
): { lineCount: number; collapsible: boolean; defaultCollapsed: boolean } {
  const lineCount = splitCodeLines(code).length;
  const collapsible = lineCount > CODE_BLOCK_COLLAPSE_THRESHOLD;
  return {
    lineCount,
    collapsible,
    defaultCollapsed: collapsible && !options?.isStreaming,
  };
}

/**
 * Generates a unique `snippets/<filename>` workspace path for a fenced code block
 * without colliding with existing files (case-insensitive).
 */
export function buildStudioFilePathForCodeBlock(
  language: string | undefined,
  existingPaths: Iterable<string>
): string {
  const taken = new Set<string>();
  for (const p of existingPaths) {
    taken.add(p.replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase());
  }

  const base = getCodeBlockFilename(language);
  const candidate = `snippets/${base}`;
  if (!taken.has(candidate.toLowerCase())) {
    return candidate;
  }

  const dotIdx = base.lastIndexOf('.');
  const hasExt = dotIdx > 0;
  const stem = hasExt ? base.slice(0, dotIdx) : base;
  const ext = hasExt ? base.slice(dotIdx) : '';

  let counter = 2;
  while (counter < 1000) {
    const next = `snippets/${stem}-${counter}${ext}`;
    if (!taken.has(next.toLowerCase())) {
      return next;
    }
    counter += 1;
  }
  return `snippets/${stem}-${Date.now()}${ext}`;
}
