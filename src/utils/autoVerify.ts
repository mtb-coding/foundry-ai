import { transform } from 'sucrase';
import type { AgentToolStep, ParsedArtifact, WorkspaceFile } from '../types/harness';
import { isPythonLanguage } from './harnessParser';
import { allowsJsonComments } from './jsonComments';
import { normalizeFilePath } from './workspaceTree';

export const AUTO_VERIFY_PRESETS = [
  { label: 'Auto-detect', command: 'auto' },
  { label: 'npm test', command: 'npm test' },
  { label: 'Typecheck', command: 'npx tsc --noEmit' },
  { label: 'npm build', command: 'npm run build' },
  { label: 'pytest', command: 'pytest' },
];

export type AutoVerifyPlan =
  | { mode: 'command'; command: string }
  | { mode: 'static'; command: string }
  | { mode: 'skip'; command: '' };

const WORKSPACE_MUTATING_TOOLS = new Set([
  'write_file',
  'write_artifact',
  'patch_file',
  'patch_artifact',
  'delete_file',
]);
const STATIC_CODE_EXT_RE = /\.(ts|tsx|js|jsx|mjs|cjs|json)$/i;
const JS_TS_EXT_RE = /\.(ts|tsx|js|jsx|mjs|cjs)$/i;
const PYTHON_EXT_RE = /\.(py|pyw|pyi)$/i;

/**
 * Returns true if any completed tool step modified workspace files since `sinceStepIndex`.
 */
export function hasWorkspaceMutationSince(
  steps: AgentToolStep[],
  sinceStepIndex = 0
): boolean {
  for (let i = Math.max(0, sinceStepIndex); i < steps.length; i++) {
    const step = steps[i];
    if (step.status === 'completed' && WORKSPACE_MUTATING_TOOLS.has(step.name)) {
      return true;
    }
  }
  return false;
}

/**
 * Returns true if the model already manually ran the exact same verification command
 * cleanly after the last workspace-mutating step.
 */
export function alreadyRanSameVerifyAfterLastEdit(
  steps: AgentToolStep[],
  verifyCommand: string
): boolean {
  const normalizedTarget = verifyCommand.trim().replace(/\s+/g, ' ');
  if (!normalizedTarget) return false;

  let lastEditIdx = -1;
  for (let i = 0; i < steps.length; i++) {
    if (steps[i].status === 'completed' && WORKSPACE_MUTATING_TOOLS.has(steps[i].name)) {
      lastEditIdx = i;
    }
  }
  if (lastEditIdx === -1) return false;

  for (let i = lastEditIdx + 1; i < steps.length; i++) {
    const step = steps[i];
    if (
      (step.name === 'run_command' || step.name === 'auto_verify') &&
      step.status === 'completed'
    ) {
      const cmd = String(step.arguments?.command || '')
        .trim()
        .replace(/\s+/g, ' ');
      if (cmd === normalizedTarget) return true;
    }
  }
  return false;
}

function resolveRelativeImportPath(
  fromPath: string,
  specifier: string,
  normalizedFileSet: Set<string>
): boolean {
  const baseParts = normalizeFilePath(fromPath).split('/');
  baseParts.pop(); // remove filename
  for (const part of specifier.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') {
      baseParts.pop();
    } else {
      baseParts.push(part);
    }
  }
  const joined = baseParts.join('/');
  const candidates = [
    joined,
    `${joined}.ts`,
    `${joined}.tsx`,
    `${joined}.js`,
    `${joined}.jsx`,
    `${joined}.mjs`,
    `${joined}.json`,
    `${joined}.css`,
    `${joined}/index.ts`,
    `${joined}/index.tsx`,
    `${joined}/index.js`,
    `${joined}/index.jsx`,
  ];
  return candidates.some((c) => normalizedFileSet.has(c));
}

function extractRelativeImports(code: string): Array<{ specifier: string; line: number }> {
  const results: Array<{ specifier: string; line: number }> = [];
  const regex =
    /(?:import\s+(?:[\s\S]*?\s+from\s+)?|export\s+[\s\S]*?\s+from\s+|import\s*\(\s*)['"](\.\.?\/[^'"]+)['"]/g;
  let m: RegExpExecArray | null;
  while ((m = regex.exec(code)) !== null) {
    const line = code.slice(0, m.index).split('\n').length;
    results.push({ specifier: m[1], line });
  }
  return results;
}

const PY_STRING_PREFIX_RE = /^(?:[rRbBuUfF]{1,2})$/;
const PY_OPEN_BRACKETS = new Set(['(', '[', '{']);
const PY_MATCHING_OPEN: Record<string, string> = { ')': '(', ']': '[', '}': '{' };

/**
 * Zero-false-positive static Python 3 lexer check:
 * Validates balanced brackets (), [], {} and properly terminated single/triple-quoted strings
 * (including raw strings, byte strings, and Python 3.12+ nested quotes inside f-string `{...}` expressions).
 */
export function checkPythonSyntaxStatic(code: string, label: string): string[] {
  const errors: string[] = [];
  const src = code.replace(/\r\n/g, '\n');
  const len = src.length;
  let i = 0;
  let line = 1;
  const bracketStack: Array<{ ch: string; line: number }> = [];

  const isWordChar = (c: string) => /[A-Za-z0-9_]/.test(c);

  const scanString = (quote: string, triple: boolean, isFString: boolean): boolean => {
    const startLine = line;
    i += triple ? 3 : 1;
    while (i < len) {
      const ch = src[i];
      if (ch === '\\') {
        if (i + 1 < len && src[i + 1] === '\n') {
          line += 1;
        }
        i += 2;
        continue;
      }
      if (!triple && ch === '\n') {
        errors.push(`${label}:${startLine}: Syntax error — Unterminated string literal`);
        line += 1;
        i += 1;
        return false;
      }
      if (isFString && ch === '{') {
        if (src[i + 1] === '{') {
          i += 2;
          continue;
        }
        i += 1;
        // Scan nested expression inside f-string `{ ... }` until matching `}`
        let exprDepth = 1;
        while (i < len && exprDepth > 0) {
          const ec = src[i];
          if (ec === '\n') {
            line += 1;
            i += 1;
            continue;
          }
          if (ec === '#') {
            while (i < len && src[i] !== '\n') i += 1;
            continue;
          }
          if (ec === '{') {
            exprDepth += 1;
            i += 1;
            continue;
          }
          if (ec === '}') {
            exprDepth -= 1;
            i += 1;
            continue;
          }
          if (ec === '"' || ec === "'") {
            let prefix = '';
            let pIdx = i - 1;
            while (pIdx >= 0 && isWordChar(src[pIdx]) && prefix.length < 3) {
              prefix = src[pIdx] + prefix;
              pIdx -= 1;
            }
            const nestedIsF =
              PY_STRING_PREFIX_RE.test(prefix) &&
              (pIdx < 0 || !isWordChar(src[pIdx])) &&
              /[fF]/.test(prefix);
            const nestedTriple = src.slice(i, i + 3) === ec.repeat(3);
            if (!scanString(ec, nestedTriple, nestedIsF)) return false;
            continue;
          }
          i += 1;
        }
        if (exprDepth > 0) {
          errors.push(`${label}:${startLine}: Syntax error — Unclosed '{' inside f-string`);
          return false;
        }
        continue;
      }
      if (ch === '\n') {
        line += 1;
        i += 1;
        continue;
      }
      if (triple) {
        if (src.slice(i, i + 3) === quote.repeat(3)) {
          i += 3;
          return true;
        }
      } else if (ch === quote) {
        i += 1;
        return true;
      }
      i += 1;
    }
    errors.push(
      `${label}:${startLine}: Syntax error — Unterminated ${triple ? 'triple-quoted ' : ''}string literal`
    );
    return false;
  };

  while (i < len) {
    const ch = src[i];
    if (ch === '\n') {
      line += 1;
      i += 1;
      continue;
    }
    if (ch === '#') {
      while (i < len && src[i] !== '\n') i += 1;
      continue;
    }
    if (ch === '"' || ch === "'") {
      let prefix = '';
      let pIdx = i - 1;
      while (pIdx >= 0 && isWordChar(src[pIdx]) && prefix.length < 3) {
        prefix = src[pIdx] + prefix;
        pIdx -= 1;
      }
      const hasValidPrefix =
        PY_STRING_PREFIX_RE.test(prefix) && (pIdx < 0 || !isWordChar(src[pIdx]));
      const isFString = hasValidPrefix && /[fF]/.test(prefix);
      const triple = src.slice(i, i + 3) === ch.repeat(3);
      if (!scanString(ch, triple, isFString)) break;
      continue;
    }
    if (PY_OPEN_BRACKETS.has(ch)) {
      bracketStack.push({ ch, line });
      i += 1;
      continue;
    }
    if (ch in PY_MATCHING_OPEN) {
      const expected = PY_MATCHING_OPEN[ch];
      const top = bracketStack[bracketStack.length - 1];
      if (!top) {
        errors.push(`${label}:${line}: Syntax error — Unmatched closing '${ch}'`);
        break;
      }
      if (top.ch !== expected) {
        errors.push(
          `${label}:${line}: Syntax error — Closing '${ch}' does not match '${top.ch}' opened at line ${top.line}`
        );
        break;
      }
      bracketStack.pop();
      i += 1;
      continue;
    }
    i += 1;
  }

  if (errors.length === 0 && bracketStack.length > 0) {
    const unclosed = bracketStack[bracketStack.length - 1];
    errors.push(`${label}:${unclosed.line}: Syntax error — Unclosed '${unclosed.ch}'`);
  }

  return errors;
}

/**
 * Fast, deterministic built-in verification for JS/TS/JSX/TSX/JSON/Python workspace files and artifacts:
 * - Compiles every JS/TS/JSX/TSX module with Sucrase to catch syntax & JSX tag errors
 * - Parses every JSON file to catch malformed JSON
 * - Validates relative workspace imports so missing/mistyped module paths are caught immediately
 * - Lexes Python 3 (.py/.pyw/.pyi) files and Python code artifacts for bracket and string syntax errors
 */
export function verifyWorkspaceStatic(
  files: Record<string, WorkspaceFile>,
  artifacts: ParsedArtifact[] = []
): { exitCode: number; stdout: string; stderr: string } {
  const errors: string[] = [];
  const normalizedMap = new Map<string, WorkspaceFile>();
  for (const [rawPath, file] of Object.entries(files)) {
    normalizedMap.set(normalizeFilePath(rawPath), file);
  }
  const fileSet = new Set(normalizedMap.keys());
  let checkedCount = 0;

  for (const [path, file] of normalizedMap.entries()) {
    if (PYTHON_EXT_RE.test(path)) {
      checkedCount += 1;
      errors.push(...checkPythonSyntaxStatic(file.content, path));
      continue;
    }

    if (!STATIC_CODE_EXT_RE.test(path)) continue;
    checkedCount += 1;

    if (path.toLowerCase().endsWith('.json')) {
      if (allowsJsonComments(path)) continue;
      try {
        JSON.parse(file.content);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        errors.push(`${path}: Invalid JSON — ${msg}`);
      }
      continue;
    }

    const isTs = /\.tsx?$/i.test(path);
    const isJsx = /\.(tsx|jsx)$/i.test(path);
    const transforms: Array<'typescript' | 'jsx'> = [];
    if (isTs) transforms.push('typescript');
    if (isJsx) transforms.push('jsx');

    try {
      transform(file.content, {
        transforms,
        filePath: path,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      errors.push(`${path}: Syntax error — ${msg}`);
      continue;
    }

    // Check relative imports against the workspace files
    const imports = extractRelativeImports(file.content);
    for (const imp of imports) {
      if (!resolveRelativeImportPath(path, imp.specifier, fileSet)) {
        errors.push(
          `${path}:${imp.line}: Unresolved relative import "${imp.specifier}" (file not found in workspace)`
        );
      }
    }
  }

  for (const art of artifacts) {
    if (art.type === 'code' && isPythonLanguage(art.language)) {
      checkedCount += 1;
      errors.push(
        ...checkPythonSyntaxStatic(art.content, `Artifact "${art.title}" (${art.id})`)
      );
      continue;
    }
    if (art.type !== 'react') continue;
    checkedCount += 1;
    const virtualPath = `src/__artifact_${art.id}.tsx`;
    try {
      transform(art.content, {
        transforms: ['typescript', 'jsx'],
        filePath: virtualPath,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      errors.push(`Artifact "${art.title}" (${art.id}): Syntax error — ${msg}`);
      continue;
    }

    const imports = extractRelativeImports(art.content);
    for (const imp of imports) {
      // React artifacts resolve relative imports from either src/ or workspace root
      const foundFromSrc = resolveRelativeImportPath('src/App.tsx', imp.specifier, fileSet);
      const foundFromRoot = resolveRelativeImportPath('App.tsx', imp.specifier, fileSet);
      if (!foundFromSrc && !foundFromRoot) {
        errors.push(
          `Artifact "${art.title}" (${art.id}):${imp.line}: Unresolved relative import "${imp.specifier}" (file not found in workspace)`
        );
      }
    }
  }

  if (errors.length > 0) {
    return {
      exitCode: 1,
      stdout: '',
      stderr: errors.join('\n'),
    };
  }

  return {
    exitCode: 0,
    stdout: `Verified ${checkedCount} file${checkedCount === 1 ? '' : 's'} with 0 syntax or import errors.`,
    stderr: '',
  };
}

function formatPyCompileArgs(normalizedPaths: string[]): string {
  return normalizedPaths
    .filter((p) => PYTHON_EXT_RE.test(p))
    .slice(0, 12)
    .filter((p) => /^[a-zA-Z0-9._/ -]+$/.test(p))
    .map((p) => (p.includes(' ') ? `"${p}"` : p))
    .join(' ');
}

/**
 * Returns true when a shell command failed because the executable/tool itself is missing
 * (e.g., `python3` missing on Windows, Windows Store alias exit code 9009, or `pytest` not installed),
 * rather than because the user's source code has a bug.
 */
export function isMissingCommandError(
  exitCode: number,
  stdout: string,
  stderr: string
): boolean {
  if (exitCode === 0) return false;
  if (exitCode === 127 || exitCode === 9009) return true;
  const combined = `${stdout}\n${stderr}`;
  return (
    /'[^']+'\s+is not recognized as an internal or external command/i.test(combined) ||
    /is not recognized as the name of a cmdlet/i.test(combined) ||
    /command not found/i.test(combined) ||
    /:\s*not found\s*$/im.test(combined) ||
    /Python was not found/i.test(combined) ||
    /No module named ['"]?pytest['"]?/i.test(combined) ||
    /The system cannot find the file specified/i.test(combined)
  );
}

/**
 * Generates cross-platform fallback commands when an auto-detected Python/pytest command
 * fails because `python3` or `pytest` is not available on PATH (common on Windows).
 */
export function getAutoVerifyFallbackCommands(
  command: string,
  files: Record<string, WorkspaceFile>
): string[] {
  const trimmed = command.trim();
  const candidates: string[] = [];
  const normalizedPaths = Object.keys(files).map((p) => normalizeFilePath(p));
  const safePyArgs = formatPyCompileArgs(normalizedPaths);

  if (/^python3\s+/i.test(trimmed)) {
    const rest = trimmed.replace(/^python3\s+/i, '');
    candidates.push(`python ${rest}`, `py -3 ${rest}`);
  } else if (/^pytest(?:\s|$)/i.test(trimmed)) {
    const rest = trimmed.replace(/^pytest\b/i, '').trim();
    const suffix = rest ? ` ${rest}` : '';
    candidates.push(
      `python3 -m pytest${suffix}`,
      `python -m pytest${suffix}`,
      `py -3 -m pytest${suffix}`
    );
    if (safePyArgs) {
      candidates.push(
        `python3 -m py_compile ${safePyArgs}`,
        `python -m py_compile ${safePyArgs}`,
        `py -3 -m py_compile ${safePyArgs}`
      );
    }
  }

  return Array.from(new Set(candidates)).filter((c) => c !== trimmed);
}

/**
 * Resolves what verification step to run after the model finishes writing code.
 * - Explicit user command (anything other than 'auto') always runs via shell.
 * - 'auto' inspects the workspace to pick the best project command (package.json scripts,
 *   pytest/py_compile, cargo, go) or falls back to Foundry's built-in syntax & import checker
 *   for virtual JS/TS/React/JSON/Python workspaces and artifacts.
 */
export function resolveAutoVerifyPlan(
  configuredCommand: string,
  files: Record<string, WorkspaceFile>,
  diskRoot?: string,
  artifacts: ParsedArtifact[] = []
): AutoVerifyPlan {
  const trimmed = (configuredCommand || '').trim();
  if (!trimmed) return { mode: 'skip', command: '' };

  if (trimmed.toLowerCase() !== 'auto') {
    return { mode: 'command', command: trimmed };
  }

  const normalizedPaths = Object.keys(files).map((p) => normalizeFilePath(p));
  const pkgFile =
    files['package.json'] ||
    files[Object.keys(files).find((k) => normalizeFilePath(k) === 'package.json') || ''];

  if (pkgFile) {
    try {
      const pkg = JSON.parse(pkgFile.content) as { scripts?: Record<string, string> };
      const scripts = pkg.scripts || {};
      const testScript = (scripts.test || '').trim();
      if (testScript && !/no test specified/i.test(testScript)) {
        return { mode: 'command', command: 'npm test' };
      }
      if (scripts.typecheck?.trim()) {
        return { mode: 'command', command: 'npm run typecheck' };
      }
      if (scripts.lint?.trim()) {
        return { mode: 'command', command: 'npm run lint' };
      }
      if (scripts.build?.trim()) {
        return { mode: 'command', command: 'npm run build' };
      }
    } catch {
      // Malformed package.json — let static verifier report the exact JSON syntax error!
      return { mode: 'static', command: 'static syntax & import check' };
    }
  }

  const hasPyTests = normalizedPaths.some(
    (p) =>
      p === 'pytest.ini' ||
      p === 'pyproject.toml' ||
      /(^|\/)(test_[^/]+\.py|[^/]+_test\.py)$/i.test(p)
  );
  if (hasPyTests) {
    return { mode: 'command', command: 'pytest' };
  }

  const safePyArgs = formatPyCompileArgs(normalizedPaths);
  if (safePyArgs) {
    return { mode: 'command', command: `python3 -m py_compile ${safePyArgs}` };
  }

  if (normalizedPaths.includes('Cargo.toml')) {
    return { mode: 'command', command: 'cargo check' };
  }

  if (normalizedPaths.includes('go.mod')) {
    return { mode: 'command', command: 'go test ./...' };
  }

  const hasStaticVerifiableCode =
    normalizedPaths.some(
      (p) => STATIC_CODE_EXT_RE.test(p) || JS_TS_EXT_RE.test(p) || PYTHON_EXT_RE.test(p)
    ) ||
    artifacts.some(
      (a) => a.type === 'react' || (a.type === 'code' && isPythonLanguage(a.language))
    );

  if (hasStaticVerifiableCode) {
    return { mode: 'static', command: 'static syntax & import check' };
  }

  if (diskRoot && diskRoot.trim()) {
    return { mode: 'command', command: 'npm test' };
  }

  return { mode: 'skip', command: '' };
}

/**
 * Keeps verification output concise while preserving the tail where test failures and
 * compiler error summaries usually appear.
 */
export function truncateVerifyOutput(text: string, maxChars = 4000): string {
  const trimmed = text.trim();
  if (trimmed.length <= maxChars) return trimmed;
  const headSize = Math.floor(maxChars * 0.25);
  const tailSize = maxChars - headSize - 40;
  return `${trimmed.slice(0, headSize)}\n... [truncated ${trimmed.length - maxChars} chars] ...\n${trimmed.slice(
    trimmed.length - tailSize
  )}`;
}

export function formatAutoVerifyStepOutput(params: {
  command: string;
  exitCode: number;
  stdout: string;
  stderr: string;
  attempt: number;
  maxAttempts: number;
}): string {
  const { command, exitCode, stdout, stderr, attempt, maxAttempts } = params;
  const statusLine =
    exitCode === 0
      ? `Verification passed (exit code 0) — \`${command}\` [attempt ${attempt}/${maxAttempts}]`
      : `Verification failed (exit code ${exitCode}) — \`${command}\` [attempt ${attempt}/${maxAttempts}]`;

  const parts = [statusLine];
  if (stdout.trim()) parts.push(`STDOUT:\n${truncateVerifyOutput(stdout, 3500)}`);
  if (stderr.trim()) parts.push(`STDERR:\n${truncateVerifyOutput(stderr, 3500)}`);
  return parts.join('\n\n');
}

export function buildAutoVerifyFeedbackMessage(params: {
  command: string;
  exitCode: number;
  stdout: string;
  stderr: string;
  attempt: number;
  maxRetries: number;
}): string {
  const { command, exitCode, stdout, stderr, attempt, maxRetries } = params;
  const combined = [
    stdout.trim() ? `STDOUT:\n${truncateVerifyOutput(stdout, 2600)}` : '',
    stderr.trim() ? `STDERR:\n${truncateVerifyOutput(stderr, 2600)}` : '',
  ]
    .filter(Boolean)
    .join('\n\n');

  return `[Auto-Verify Failed — Attempt ${attempt} of ${maxRetries + 1}]
Check: \`${command}\`
Exit code: ${exitCode}

${combined || '(No command output captured)'}

Please diagnose the exact failure above, fix the broken code (using surgical \`patch_file\` / \`patch_artifact\` / \`write_file\` / \`write_artifact\` edits or an updated \`<artifact>\` without touching unrelated code), and then confirm once fixed. Foundry will automatically re-verify after your edits.`;
}
