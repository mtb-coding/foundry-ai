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
