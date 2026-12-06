import { transform } from 'sucrase';
import type { AgentToolStep, ParsedArtifact, WorkspaceFile } from '../types/harness';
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
  'patch_file',
  'patch_artifact',
  'delete_file',
]);
const STATIC_CODE_EXT_RE = /\.(ts|tsx|js|jsx|mjs|cjs|json)$/i;
const JS_TS_EXT_RE = /\.(ts|tsx|js|jsx|mjs|cjs)$/i;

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

/**
 * Fast, deterministic built-in verification for JS/TS/JSX/TSX/JSON workspace files and React artifacts:
 * - Compiles every JS/TS/JSX/TSX module with Sucrase to catch syntax & JSX tag errors
 * - Parses every JSON file to catch malformed JSON
 * - Validates relative workspace imports so missing/mistyped module paths are caught immediately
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
    if (!STATIC_CODE_EXT_RE.test(path)) continue;
    checkedCount += 1;

    if (path.toLowerCase().endsWith('.json')) {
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

/**
 * Resolves what verification step to run after the model finishes writing code.
 * - Explicit user command (anything other than 'auto') always runs via shell.
 * - 'auto' inspects the workspace to pick the best project command (package.json scripts,
 *   pytest/py_compile, cargo, go) or falls back to Foundry's built-in syntax & import checker
 *   for virtual JS/TS/React/JSON workspaces.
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

  const pyFiles = normalizedPaths.filter((p) => p.endsWith('.py'));
  if (pyFiles.length > 0) {
    const safePyArgs = pyFiles
      .slice(0, 12)
      .filter((p) => /^[a-zA-Z0-9._/-]+$/.test(p))
      .join(' ');
    if (safePyArgs) {
      return { mode: 'command', command: `python3 -m py_compile ${safePyArgs}` };
    }
  }

  if (normalizedPaths.includes('Cargo.toml')) {
    return { mode: 'command', command: 'cargo check' };
  }

  if (normalizedPaths.includes('go.mod')) {
    return { mode: 'command', command: 'go test ./...' };
  }

  const hasStaticVerifiableCode =
    normalizedPaths.some((p) => STATIC_CODE_EXT_RE.test(p) || JS_TS_EXT_RE.test(p)) ||
    artifacts.some((a) => a.type === 'react');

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

Please diagnose the exact failure above, fix the broken code (using surgical \`patch_file\` / \`patch_artifact\` / \`write_file\` edits or an updated \`<artifact>\` without touching unrelated code), and then confirm once fixed. Foundry will automatically re-verify after your edits.`;
}
