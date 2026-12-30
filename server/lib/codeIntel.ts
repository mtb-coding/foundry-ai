import { spawn } from 'child_process';
import fs from 'fs';
import { createRequire } from 'module';
import os from 'os';
import path from 'path';
import { transform } from 'esbuild';
import { buildSafeSubprocessEnv } from './localSecurity';
import { allowsJsonComments } from '../../src/utils/jsonComments';
import { killChildTree } from './terminalManager';
import { resolveSafeWritePath } from './workspacePaths';

export type CodeSymbolKind =
  | 'function'
  | 'class'
  | 'interface'
  | 'type'
  | 'enum'
  | 'component'
  | 'const'
  | 'method'
  | 'heading';

export interface CodeSymbol {
  name: string;
  kind: CodeSymbolKind;
  path: string;
  line: number;
  signature: string;
  exported: boolean;
}

export interface RepoSymbolMapResult {
  fileCount: number;
  symbolCount: number;
  files: Array<{
    path: string;
    language: string;
    lineCount: number;
    symbols: CodeSymbol[];
  }>;
  text: string;
}

export interface SymbolDefinitionMatch {
  name: string;
  kind: CodeSymbolKind;
  path: string;
  line: number;
  signature: string;
  exported: boolean;
  preview: string;
}

export interface SymbolReferenceMatch {
  path: string;
  line: number;
  column: number;
  snippet: string;
  isDefinition: boolean;
}

export interface CodeDiagnostic {
  path: string;
  line: number;
  column: number;
  severity: 'error' | 'warning';
  code?: string;
  message: string;
  source: 'esbuild' | 'tsc' | 'json';
}

export interface WorkspaceDiagnosticsResult {
  ok: boolean;
  engines: string[];
  durationMs: number;
  errorCount: number;
  warningCount: number;
  diagnostics: CodeDiagnostic[];
}

function getExt(filePath: string): string {
  const idx = filePath.lastIndexOf('.');
  return idx === -1 ? '' : filePath.slice(idx).toLowerCase();
}

function detectLanguage(filePath: string): string {
  const ext = getExt(filePath);
  if (ext === '.ts' || ext === '.mts' || ext === '.cts') return 'typescript';
  if (ext === '.tsx') return 'tsx';
  if (ext === '.js' || ext === '.mjs' || ext === '.cjs') return 'javascript';
  if (ext === '.jsx') return 'jsx';
  if (ext === '.py') return 'python';
  if (ext === '.go') return 'go';
  if (ext === '.rs') return 'rust';
  if (ext === '.json') return 'json';
  if (ext === '.css') return 'css';
  if (ext === '.md' || ext === '.mdx') return 'markdown';
  return 'text';
}

function cleanSignature(line: string, maxLen = 110): string {
  const collapsed = line.trim().replace(/\s+/g, ' ').replace(/\{$/, '').trim();
  return collapsed.length > maxLen ? `${collapsed.slice(0, maxLen - 1)}…` : collapsed;
}

/**
 * Extracts top-level and class/module structural symbols across TS/JS/TSX/JSX,
 * Python, Go, Rust, and Markdown files for compact repo maps and symbol navigation.
 */
export function extractFileSymbols(filePath: string, content: string): CodeSymbol[] {
  const lang = detectLanguage(filePath);
  const lines = content.split(/\r?\n/);
  const symbols: CodeSymbol[] = [];
  const seen = new Set<string>();

  const pushSymbol = (
    name: string,
    kind: CodeSymbolKind,
    line: number,
    rawLine: string,
    exported: boolean
  ) => {
    const cleanName = name.trim();
    if (!cleanName || cleanName.length > 80) return;
    const key = `${line}:${cleanName}`;
    if (seen.has(key)) return;
    seen.add(key);
    symbols.push({
      name: cleanName,
      kind,
      path: filePath,
      line,
      signature: cleanSignature(rawLine),
      exported,
    });
  };

  if (lang === 'typescript' || lang === 'tsx' || lang === 'javascript' || lang === 'jsx') {
    for (let i = 0; i < lines.length; i++) {
      const raw = lines[i];
      const trimmed = raw.trim();
      if (!trimmed || trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*')) {
        continue;
      }

      const indent = raw.length - raw.trimStart().length;

      // Top-level declarations (indent === 0)
      if (indent === 0) {
        const fnMatch = trimmed.match(
          /^(export\s+(?:default\s+)?)?(?:declare\s+)?(?:async\s+)?function\s*\*?\s+([A-Za-z_$][\w$]*)/
        );
        if (fnMatch) {
          const isComp = lang.endsWith('x') && /^[A-Z]/.test(fnMatch[2]);
          pushSymbol(fnMatch[2], isComp ? 'component' : 'function', i + 1, trimmed, Boolean(fnMatch[1]));
          continue;
        }

        const classMatch = trimmed.match(
          /^(export\s+(?:default\s+)?)?(?:declare\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/
        );
        if (classMatch) {
          pushSymbol(classMatch[2], 'class', i + 1, trimmed, Boolean(classMatch[1]));
          continue;
        }

        const ifaceMatch = trimmed.match(/^(export\s+)?(?:declare\s+)?interface\s+([A-Za-z_$][\w$]*)/);
        if (ifaceMatch) {
          pushSymbol(ifaceMatch[2], 'interface', i + 1, trimmed, Boolean(ifaceMatch[1]));
          continue;
        }

        const typeMatch = trimmed.match(/^(export\s+)?(?:declare\s+)?type\s+([A-Za-z_$][\w$]*)\s*(?:<|=)/);
        if (typeMatch) {
          pushSymbol(typeMatch[2], 'type', i + 1, trimmed, Boolean(typeMatch[1]));
          continue;
        }

        const enumMatch = trimmed.match(/^(export\s+)?(?:declare\s+)?(?:const\s+)?enum\s+([A-Za-z_$][\w$]*)/);
        if (enumMatch) {
          pushSymbol(enumMatch[2], 'enum', i + 1, trimmed, Boolean(enumMatch[1]));
          continue;
        }

        const constMatch = trimmed.match(
          /^(export\s+)?(?:const|let)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(.+)/
        );
        if (constMatch) {
          const exported = Boolean(constMatch[1]);
          const name = constMatch[2];
          const rhs = constMatch[3];
          const isArrowOrFn =
            /^(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>|^function\b|^React\.(?:memo|forwardRef)/.test(
              rhs
            ) || /:\s*React\.FC\b/.test(trimmed);
          if (exported || isArrowOrFn) {
            const isComp = (lang === 'tsx' || lang === 'jsx') && /^[A-Z]/.test(name) && isArrowOrFn;
            pushSymbol(
              name,
              isComp ? 'component' : isArrowOrFn ? 'function' : 'const',
              i + 1,
              trimmed,
              exported
            );
          }
          continue;
        }
      } else if (indent === 2 || indent === 4) {
        // Class method signatures
        const methodMatch = trimmed.match(
          /^(?:(?:public|private|protected|static|readonly|override|async)\s+)*([a-zA-Z_$][\w$]*)\s*(?:<[^>]+>)?\s*\([^)]*\)\s*(?::[^{;]+)?\{/
        );
        if (
          methodMatch &&
          !/^(?:if|for|while|switch|catch|return|else|try|function|const|let|var)$/.test(
            methodMatch[1]
          )
        ) {
          pushSymbol(methodMatch[1], 'method', i + 1, trimmed, false);
        }
      }
    }
    return symbols;
  }

  if (lang === 'python') {
    for (let i = 0; i < lines.length; i++) {
      const raw = lines[i];
      const trimmed = raw.trim();
      const indent = raw.length - raw.trimStart().length;
      const cls = trimmed.match(/^class\s+([A-Za-z_][\w]*)/);
      if (cls) {
        pushSymbol(cls[1], 'class', i + 1, trimmed, indent === 0);
        continue;
      }
      const fn = trimmed.match(/^(?:async\s+)?def\s+([A-Za-z_][\w]*)/);
      if (fn) {
        pushSymbol(fn[1], indent > 0 ? 'method' : 'function', i + 1, trimmed, indent === 0 && !fn[1].startsWith('_'));
      }
    }
    return symbols;
  }

  if (lang === 'go') {
    for (let i = 0; i < lines.length; i++) {
      const trimmed = lines[i].trim();
      const fn = trimmed.match(/^func\s+(?:\([^)]+\)\s*)?([A-Za-z_][\w]*)\s*\(/);
      if (fn) {
        pushSymbol(fn[1], 'function', i + 1, trimmed, /^[A-Z]/.test(fn[1]));
        continue;
      }
      const tp = trimmed.match(/^type\s+([A-Za-z_][\w]*)\s+(struct|interface)\b/);
      if (tp) {
        pushSymbol(
          tp[1],
          tp[2] === 'interface' ? 'interface' : 'class',
          i + 1,
          trimmed,
          /^[A-Z]/.test(tp[1])
        );
      }
    }
    return symbols;
  }

  if (lang === 'rust') {
    for (let i = 0; i < lines.length; i++) {
      const trimmed = lines[i].trim();
      const m = trimmed.match(/^(pub(?:\([^)]*\))?\s+)?(?:async\s+)?(fn|struct|enum|trait)\s+([A-Za-z_][\w]*)/);
      if (m) {
        const kind: CodeSymbolKind =
          m[2] === 'fn' ? 'function' : m[2] === 'struct' ? 'class' : m[2] === 'enum' ? 'enum' : 'interface';
        pushSymbol(m[3], kind, i + 1, trimmed, Boolean(m[1]));
      }
    }
    return symbols;
  }

  if (lang === 'markdown') {
    for (let i = 0; i < lines.length; i++) {
      const trimmed = lines[i].trim();
      const h = trimmed.match(/^(#{1,3})\s+(.+)/);
      if (h) {
        pushSymbol(h[2].trim(), 'heading', i + 1, trimmed, h[1].length <= 2);
      }
    }
    return symbols;
  }

  return symbols;
}

export function buildRepoSymbolMap(
  files: Record<string, string>,
  options: {
    pathFilter?: string;
    maxFiles?: number;
    maxSymbolsPerFile?: number;
    maxChars?: number;
  } = {}
): RepoSymbolMapResult {
  const maxFiles = Math.max(1, Math.min(200, options.maxFiles ?? 80));
  const maxSymbolsPerFile = Math.max(1, Math.min(80, options.maxSymbolsPerFile ?? 30));
  const maxChars = Math.max(500, Math.min(40_000, options.maxChars ?? 12_000));
  const filter = (options.pathFilter || '').trim().toLowerCase();

  const entries = Object.entries(files)
    .filter(([p]) => !filter || p.toLowerCase().includes(filter))
    .sort(([a], [b]) => a.localeCompare(b));

  const mappedFiles: RepoSymbolMapResult['files'] = [];
  let totalSymbols = 0;
  const textLines: string[] = [];

  for (const [filePath, content] of entries.slice(0, maxFiles)) {
    const lineCount = content ? content.split(/\r?\n/).length : 0;
    const allSyms = extractFileSymbols(filePath, content);
    // Prioritize exported symbols when trimming large files
    const sortedSyms =
      allSyms.length > maxSymbolsPerFile
        ? [
            ...allSyms.filter((s) => s.exported),
            ...allSyms.filter((s) => !s.exported),
          ].slice(0, maxSymbolsPerFile)
        : allSyms;
    sortedSyms.sort((a, b) => a.line - b.line);

    totalSymbols += sortedSyms.length;
    mappedFiles.push({
      path: filePath,
      language: detectLanguage(filePath),
      lineCount,
      symbols: sortedSyms,
    });

    textLines.push(`${filePath} (${lineCount} lines)`);
    if (sortedSyms.length === 0) {
      textLines.push('  (no top-level symbols)');
    } else {
      for (const s of sortedSyms) {
        const exp = s.exported ? 'export ' : '';
        textLines.push(`  L${s.line}: ${exp}[${s.kind}] ${s.name} — ${s.signature}`);
      }
    }
  }

  let text = textLines.join('\n');
  if (text.length > maxChars) {
    text = `${text.slice(0, maxChars)}\n... (repo map truncated at ${maxChars} chars; pass path_filter to narrow)`;
  }

  return {
    fileCount: mappedFiles.length,
    symbolCount: totalSymbols,
    files: mappedFiles,
    text,
  };
}

export function findSymbolDefinition(
  files: Record<string, string>,
  symbolName: string,
  pathHint?: string
): SymbolDefinitionMatch[] {
  const target = symbolName.trim();
  if (!target) return [];
  const targetLower = target.toLowerCase();
  const hintLower = (pathHint || '').trim().toLowerCase();

  const matches: Array<{ score: number; item: SymbolDefinitionMatch }> = [];

  for (const [filePath, content] of Object.entries(files)) {
    const syms = extractFileSymbols(filePath, content);
    const lines = content.split(/\r?\n/);
    for (const s of syms) {
      const exact = s.name === target;
      const ciExact = !exact && s.name.toLowerCase() === targetLower;
      if (!exact && !ciExact) continue;

      const start = Math.max(0, s.line - 1);
      const end = Math.min(lines.length, s.line + 4);
      const preview = lines
        .slice(start, end)
        .map((l, idx) => `${start + idx + 1} | ${l}`)
        .join('\n');

      let score = exact ? 100 : 60;
      if (s.exported) score += 20;
      if (hintLower && filePath.toLowerCase().includes(hintLower)) score += 30;

      matches.push({
        score,
        item: {
          name: s.name,
          kind: s.kind,
          path: filePath,
          line: s.line,
          signature: s.signature,
          exported: s.exported,
          preview,
        },
      });
    }
  }

  return matches
    .sort((a, b) => b.score - a.score || a.item.path.localeCompare(b.item.path) || a.item.line - b.item.line)
    .map((m) => m.item)
    .slice(0, 25);
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function findSymbolReferences(
  files: Record<string, string>,
  symbolName: string,
  options: { maxResults?: number; includeDefinitions?: boolean } = {}
): SymbolReferenceMatch[] {
  const target = symbolName.trim();
  if (!target) return [];
  const maxResults = Math.max(1, Math.min(150, options.maxResults ?? 60));
  const includeDefinitions = options.includeDefinitions !== false;

  const wordRe = new RegExp(`(?<![A-Za-z0-9_$])${escapeRegExp(target)}(?![A-Za-z0-9_$])`, 'g');
  const results: SymbolReferenceMatch[] = [];

  for (const [filePath, content] of Object.entries(files).sort(([a], [b]) => a.localeCompare(b))) {
    const defLines = new Set(
      extractFileSymbols(filePath, content)
        .filter((s) => s.name === target)
        .map((s) => s.line)
    );
    const lines = content.split(/\r?\n/);
    let inBlockComment = false;

    for (let i = 0; i < lines.length; i++) {
      if (results.length >= maxResults) return results;
      const line = lines[i];
      const trimmed = line.trim();
      if (inBlockComment) {
        if (trimmed.includes('*/')) inBlockComment = false;
        continue;
      }
      if (trimmed.startsWith('/*')) {
        if (!trimmed.includes('*/')) inBlockComment = true;
        continue;
      }
      if (trimmed.startsWith('//') || trimmed.startsWith('#')) continue;

      wordRe.lastIndex = 0;
      const match = wordRe.exec(line);
      if (!match) continue;

      const isDefinition = defLines.has(i + 1);
      if (isDefinition && !includeDefinitions) continue;

      results.push({
        path: filePath,
        line: i + 1,
        column: match.index + 1,
        snippet: trimmed.slice(0, 140),
        isDefinition,
      });
    }
  }

  return results;
}

export function parseTscDiagnosticsOutput(output: string, baseDir?: string): CodeDiagnostic[] {
  const out: CodeDiagnostic[] = [];
  const lines = output.split(/\r?\n/);
  const re = /^(.+?)\((\d+),(\d+)\):\s+(error|warning)\s+(TS\d+):\s+(.+)$/;

  for (const rawLine of lines) {
    const match = rawLine.trim().match(re);
    if (!match) continue;
    let filePath = match[1].replace(/\\/g, '/');
    if (baseDir) {
      const normBase = baseDir.replace(/\\/g, '/').replace(/\/+$/, '');
      if (filePath.startsWith(`${normBase}/`)) {
        filePath = filePath.slice(normBase.length + 1);
      }
    }
    out.push({
      path: filePath,
      line: Number(match[2]),
      column: Number(match[3]),
      severity: match[4] === 'warning' ? 'warning' : 'error',
      code: match[5],
      message: match[6].trim(),
      source: 'tsc',
    });
  }
  return out;
}

/** Errors that only mean a package or its types aren't installed. */
const MISSING_PACKAGE_CODES = new Set([
  'TS2307', 'TS2580', 'TS2582', 'TS2591', 'TS2592', 'TS2593', 'TS2664', 'TS2688', 'TS2875',
  'TS2882', 'TS7016', 'TS7026',
]);
const MISSING_PACKAGE_MESSAGES = [
  /^Cannot find namespace '(?:React|JSX|NodeJS)'/,
  /^Cannot find name '(?:React|global|__dirname|__filename|expect|vi|jest|(?:before|after)(?:Each|All)?)'/,
  /^Property '(?:env|hot|glob)' does not exist on type 'ImportMeta'/,
  /^Property '(?:props|setState|context|forceUpdate)' does not exist on type/,
];
const IMPLICIT_ANY_CODES = new Set(['TS7005', 'TS7006', 'TS7019', 'TS7031', 'TS7034', 'TS7053']);

/**
 * A temporary copy of a workspace has no node_modules, so TypeScript reports every use of a package.
 * Values from those packages have no types either, which causes "implicitly has an 'any' type" errors.
 */
function withoutMissingPackageErrors(diagnostics: CodeDiagnostic[]): CodeDiagnostic[] {
  const isMissingPackage = (d: CodeDiagnostic) =>
    MISSING_PACKAGE_CODES.has(d.code ?? '') ||
    MISSING_PACKAGE_MESSAGES.some((pattern) => pattern.test(d.message));
  const own = diagnostics.filter((d) => !isMissingPackage(d));
  return own.length === diagnostics.length
    ? own
    : own.filter((d) => !IMPLICIT_ANY_CODES.has(d.code ?? ''));
}

/** Runs the JavaScript entry point, because Windows can't start the scripts in node_modules/.bin directly. */
function findTsc(): { bin: string; args: string[] } | null {
  try {
    const packageJson = createRequire(import.meta.url).resolve('typescript/package.json');
    return { bin: process.execPath, args: [path.join(path.dirname(packageJson), 'bin', 'tsc')] };
  } catch {
    // Windows would look for `tsc` in the checked folder first and could run a program from it.
    return process.platform === 'win32' ? null : { bin: 'tsc', args: [] };
  }
}

interface TscOutput {
  code: number | null;
  output: string;
  timedOut: boolean;
  spawnError?: string;
}

function runTsc(
  tsc: { bin: string; args: string[] },
  cwd: string,
  args: string[],
  timeoutMs: number
): Promise<TscOutput> {
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let settled = false;
    let timedOut = false;
    let killTimer: NodeJS.Timeout | undefined;
    const finish = (code: number | null, spawnError?: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(killTimer);
      resolve({ code, output: `${stdout}\n${stderr}`, timedOut, spawnError });
    };

    const child = spawn(tsc.bin, [...tsc.args, ...args, '--pretty', 'false'], {
      cwd,
      env: buildSafeSubprocessEnv(),
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });

    const timer = setTimeout(() => {
      timedOut = true;
      // Waits for `close`, because Windows can't delete the temporary folder while tsc runs in it.
      killChildTree(child, 'SIGTERM');
      killTimer = setTimeout(() => finish(null), 3_000);
    }, timeoutMs);

    child.stdout?.on('data', (buf: Buffer | string) => {
      if (stdout.length < 256 * 1024) stdout += buf.toString();
    });
    child.stderr?.on('data', (buf: Buffer | string) => {
      if (stderr.length < 256 * 1024) stderr += buf.toString();
    });
    child.on('error', (err) => finish(null, err.message));
    child.on('close', (code) => finish(code));
  });
}

/**
 * The configs to check. One that only lists `references`, as in Vite's templates, checks nothing
 * itself. `tsc -b` would check its projects, but it also writes build files into them.
 */
async function listProjectConfigs(
  cwd: string,
  config: string,
  showConfig: (config: string) => Promise<TscOutput>,
  seen = new Set<string>()
): Promise<string[]> {
  if (seen.has(config)) return [];
  seen.add(config);
  let resolved: { files?: string[]; references?: Array<{ path: string }> };
  try {
    if (!fs.readFileSync(path.join(cwd, config), 'utf-8').includes('"references"')) return [config];
    resolved = JSON.parse((await showConfig(config)).output);
  } catch {
    return [config];
  }
  if (resolved.files?.length || !resolved.references?.length) return [config];
  const configs: string[] = [];
  for (const reference of resolved.references) {
    const target = path.join(path.dirname(config), reference.path);
    const isFile = target.endsWith('.json');
    configs.push(
      ...(await listProjectConfigs(cwd, isFile ? target : path.join(target, 'tsconfig.json'), showConfig, seen))
    );
  }
  return configs;
}

interface TscRun {
  diagnostics: CodeDiagnostic[];
  /** Why the check didn't run or finish. Without it, no diagnostics means no errors. */
  failure?: string;
}

/** Type checks a folder without writing to it. `isCopy` means its packages aren't installed. */
export async function runTscNoEmit(
  cwd: string,
  { timeoutMs = 12_000, isCopy = false }: { timeoutMs?: number; isCopy?: boolean } = {}
): Promise<TscRun> {
  const tsc = findTsc();
  if (!tsc) return { diagnostics: [], failure: 'TypeScript is not installed with Foundry.' };

  const deadline = Date.now() + timeoutMs;
  const run = (args: string[]) => runTsc(tsc, cwd, args, Math.max(1, deadline - Date.now()));
  const flags = ['--noEmit', '--composite', 'false', '--incremental', 'false'];
  // A missing package in `types` would stop the whole check.
  if (isCopy) flags.push('--types', '');

  const found = new Map<string, CodeDiagnostic>();
  let failure: string | undefined;
  const configs = await listProjectConfigs(cwd, 'tsconfig.json', (config) =>
    run(['-p', config, '--showConfig'])
  );
  for (const config of configs) {
    const result = await run(['-p', config, ...flags]);
    const diagnostics = parseTscDiagnosticsOutput(result.output, cwd);
    for (const d of diagnostics) found.set(`${d.path}:${d.line}:${d.column}:${d.code}`, d);
    if (result.timedOut) {
      failure = `It was stopped after ${timeoutMs / 1000} seconds, so errors may be missing.`;
      break;
    }
    if (result.spawnError) {
      failure = result.spawnError;
    } else if (result.code !== 0 && diagnostics.length === 0) {
      const lines = result.output.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
      failure = lines.find((line) => /error/i.test(line)) ?? lines[0] ?? `tsc exited with code ${result.code}.`;
    }
  }

  const all = [...found.values()];
  const diagnostics = all.filter((d) => d.code !== 'TS6305');
  if (diagnostics.length < all.length) {
    failure ??= 'Some referenced projects are not built. Run "tsc -b" to check everything.';
  }
  return { diagnostics: isCopy ? withoutMissingPackageErrors(diagnostics) : diagnostics, failure };
}

/**
 * Runs instant syntax/parse diagnostics across workspace files using esbuild + JSON parser,
 * and optionally runs native TypeScript typechecking (`tsc --noEmit`) for real compiler errors.
 */
export async function runWorkspaceDiagnostics(
  files: Record<string, string>,
  options: { diskRoot?: string; runTsc?: boolean } = {}
): Promise<WorkspaceDiagnosticsResult> {
  const startedAt = Date.now();
  const diagnostics: CodeDiagnostic[] = [];
  const engines: string[] = [];

  // 1. Instant per-file syntax & JSX/TSX/CSS/JSON diagnostics via esbuild
  const syntaxTargets = Object.entries(files).filter(([p]) =>
    /\.(?:ts|tsx|js|jsx|mjs|cjs|json|css)$/i.test(p)
  );
  if (syntaxTargets.length > 0) {
    engines.push('esbuild');
  }

  for (const [filePath, content] of syntaxTargets.slice(0, 120)) {
    const ext = getExt(filePath);
    if (ext === '.json') {
      if (allowsJsonComments(filePath)) continue;
      try {
        JSON.parse(content);
      } catch (err) {
        diagnostics.push({
          path: filePath,
          line: 1,
          column: 1,
          severity: 'error',
          message: err instanceof Error ? err.message : 'Invalid JSON syntax',
          source: 'json',
        });
      }
      continue;
    }

    const loader =
      ext === '.tsx'
        ? 'tsx'
        : ext === '.ts' || ext === '.mts' || ext === '.cts'
        ? 'ts'
        : ext === '.jsx'
        ? 'jsx'
        : ext === '.css'
        ? 'css'
        : 'js';

    try {
      await transform(content, {
        loader,
        sourcefile: filePath,
        jsx: 'automatic',
      });
    } catch (err) {
      const esErr = err as {
        errors?: Array<{
          text: string;
          location?: { line?: number; column?: number };
        }>;
      };
      if (Array.isArray(esErr.errors) && esErr.errors.length > 0) {
        for (const item of esErr.errors.slice(0, 8)) {
          diagnostics.push({
            path: filePath,
            line: item.location?.line ?? 1,
            column: (item.location?.column ?? 0) + 1,
            severity: 'error',
            message: item.text,
            source: 'esbuild',
          });
        }
      }
    }
  }

  // 2. Real TypeScript compiler diagnostics via `tsc --noEmit`
  const hasTsFiles = Object.keys(files).some((p) => /\.(?:ts|tsx)$/i.test(p));
  const wantTsc = options.runTsc !== false && hasTsFiles;

  if (wantTsc) {
    let tscDir = '';
    let tempDir = '';
    try {
      if (options.diskRoot && fs.existsSync(path.join(options.diskRoot, 'tsconfig.json'))) {
        tscDir = options.diskRoot;
      } else if (Object.keys(files).length > 0) {
        tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'foundry-tsc-'));
        for (const [rel, content] of Object.entries(files)) {
          const safe = resolveSafeWritePath(tempDir, rel);
          if (safe.ok) {
            fs.mkdirSync(path.dirname(safe.target), { recursive: true });
            fs.writeFileSync(safe.target, content, 'utf-8');
          }
        }
        if (!files['tsconfig.json']) {
          fs.writeFileSync(
            path.join(tempDir, 'tsconfig.json'),
            JSON.stringify(
              {
                compilerOptions: {
                  target: 'ES2022',
                  module: 'ESNext',
                  moduleResolution: 'bundler',
                  jsx: 'react-jsx',
                  strict: true,
                  skipLibCheck: true,
                  noEmit: true,
                },
                include: ['**/*.ts', '**/*.tsx'],
              },
              null,
              2
            ),
            'utf-8'
          );
        }
        tscDir = tempDir;
      }

      if (tscDir) {
        engines.push('tsc');
        const tscRun = await runTscNoEmit(tscDir, { isCopy: Boolean(tempDir) });
        if (tscRun.failure) {
          diagnostics.push({
            path: 'tsconfig.json',
            line: 1,
            column: 1,
            severity: 'warning',
            message: `The TypeScript check did not finish: ${tscRun.failure}`,
            source: 'tsc',
          });
        }
        // Avoid duplicating syntax errors already reported on the exact same line by esbuild
        const existingKeys = new Set(diagnostics.map((d) => `${d.path}:${d.line}`));
        for (const d of tscRun.diagnostics) {
          if (!existingKeys.has(`${d.path}:${d.line}`)) {
            diagnostics.push(d);
          }
        }
      }
    } finally {
      if (tempDir) {
        try {
          fs.rmSync(tempDir, { recursive: true, force: true });
        } catch {
          // ignore cleanup failure
        }
      }
    }
  }

  diagnostics.sort(
    (a, b) => a.path.localeCompare(b.path) || a.line - b.line || a.column - b.column
  );

  const errorCount = diagnostics.filter((d) => d.severity === 'error').length;
  const warningCount = diagnostics.filter((d) => d.severity === 'warning').length;

  return {
    ok: errorCount === 0,
    engines,
    durationMs: Date.now() - startedAt,
    errorCount,
    warningCount,
    diagnostics: diagnostics.slice(0, 100),
  };
}
