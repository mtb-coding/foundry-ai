import { execFile, spawn, spawnSync, type ChildProcess } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { buildSafeSubprocessEnv } from './localSecurity';
import { buildSeatbeltProfile, detectSandboxCapabilities } from './commandSandbox';

export interface PythonRuntimeInfo {
  available: boolean;
  command: string;
  argsPrefix: string[];
  version: string;
  packages: string[];
  error?: string;
}

export interface PythonSafetyResult {
  safe: boolean;
  reason?: string;
}

export interface PythonOutputFile {
  name: string;
  mimeType: string;
  kind: 'image' | 'text';
  size: number;
  base64?: string;
  textContent?: string;
}

export interface PythonExecutionResult {
  ok: boolean;
  exitCode: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  durationMs: number;
  files: PythonOutputFile[];
  stagedFiles?: string[];
  pythonVersion?: string;
  sandboxBackend?: string;
  blockedReason?: string;
}

export interface RunPythonOptions {
  timeoutSec?: number;
  files?: Record<string, string>;
  signal?: AbortSignal;
}

const MAX_CODE_CHARS = 64 * 1024;
const MAX_STREAM_CHARS = 128 * 1024;
const MAX_OUTPUT_FILES = 6;
const MAX_OUTPUT_FILE_BYTES = 5 * 1024 * 1024;
const MAX_INPUT_FILES = 16;
const MAX_INPUT_FILE_BYTES = 512 * 1024;

const OUTPUT_MIME_BY_EXT: Record<string, { mimeType: string; kind: 'image' | 'text' }> = {
  '.png': { mimeType: 'image/png', kind: 'image' },
  '.jpg': { mimeType: 'image/jpeg', kind: 'image' },
  '.jpeg': { mimeType: 'image/jpeg', kind: 'image' },
  '.webp': { mimeType: 'image/webp', kind: 'image' },
  '.gif': { mimeType: 'image/gif', kind: 'image' },
  '.svg': { mimeType: 'image/svg+xml', kind: 'text' },
  '.csv': { mimeType: 'text/csv', kind: 'text' },
  '.tsv': { mimeType: 'text/tab-separated-values', kind: 'text' },
  '.json': { mimeType: 'application/json', kind: 'text' },
  '.txt': { mimeType: 'text/plain', kind: 'text' },
  '.md': { mimeType: 'text/markdown', kind: 'text' },
};

const BLOCKED_MODULES = new Set([
  'subprocess',
  'pty',
  'popen2',
  'commands',
  'socket',
  'ssl',
  'http',
  'urllib',
  'urllib2',
  'urllib3',
  'requests',
  'httpx',
  'aiohttp',
  'ftplib',
  'smtplib',
  'poplib',
  'imaplib',
  'telnetlib',
  'xmlrpc',
  'paramiko',
  'ctypes',
  'cffi',
  'importlib',
  'winreg',
  'msvcrt',
  'fcntl',
  'resource',
  'signal',
  'multiprocessing',
  'webbrowser',
  'pip',
  'ensurepip',
  'venv',
  'sysconfig',
  'pkgutil',
  'runpy',
  'code',
  'codeop',
  'inspect',
  'builtins',
  '__builtin__',
  'posix',
  'nt',
]);

const PROBED_PACKAGES = [
  'numpy',
  'matplotlib',
  'pandas',
  'scipy',
  'sympy',
  'mpmath',
  'PIL',
  'seaborn',
  'plotly',
] as const;

let cachedRuntime: PythonRuntimeInfo | null = null;

export function clampPythonTimeoutMs(rawSec: unknown): number {
  const n = typeof rawSec === 'number' ? rawSec : Number(rawSec);
  if (!Number.isFinite(n) || n <= 0) return 15_000;
  return Math.max(1_000, Math.min(30_000, Math.round(n * 1_000)));
}

export function classifyPythonOutputFile(
  filename: string
): { mimeType: string; kind: 'image' | 'text' } | null {
  const ext = path.extname(filename).toLowerCase();
  return OUTPUT_MIME_BY_EXT[ext] || null;
}

/**
 * Strips Python comments and string literals (replacing string bodies with empty quotes)
 * so import/call checks inspect real code tokens rather than chart titles or text labels.
 */
function stripPythonCommentsAndStrings(code: string): string {
  let out = '';
  let i = 0;
  while (i < code.length) {
    const ch = code[i];
    if (ch === '#') {
      while (i < code.length && code[i] !== '\n') i += 1;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const triple = code[i + 1] === ch && code[i + 2] === ch;
      const quote = triple ? ch.repeat(3) : ch;
      out += quote;
      i += quote.length;
      while (i < code.length) {
        if (code[i] === '\\' && i + 1 < code.length) {
          i += 2;
          continue;
        }
        if (triple ? code.startsWith(quote, i) : code[i] === ch) {
          i += quote.length;
          break;
        }
        if (!triple && code[i] === '\n') break;
        i += 1;
      }
      out += quote;
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

/**
 * Static safety validator for automatic zero-prompt Python execution.
 * Permits math, statistics, data processing, and chart generation inside the isolated
 * scratchpad while blocking shell execution, network access, destructive OS calls,
 * dynamic reflection escapes, and path traversal outside the scratch directory.
 */
export function analyzePythonScriptSafety(code: string): PythonSafetyResult {
  const trimmed = code.trim();
  if (!trimmed) {
    return { safe: false, reason: 'Empty Python script.' };
  }
  if (code.length > MAX_CODE_CHARS) {
    return {
      safe: false,
      reason: `Script exceeds the ${Math.round(MAX_CODE_CHARS / 1024)} KB scratchpad limit.`,
    };
  }

  const stripped = stripPythonCommentsAndStrings(code);

  // 1. Check `import ...` and `from ... import ...` statements
  const importLineRe = /(?:^|[;\n])\s*import\s+([^\n;#]+)/g;
  let match: RegExpExecArray | null;
  while ((match = importLineRe.exec(stripped)) !== null) {
    const clauses = match[1].split(',');
    for (const clause of clauses) {
      const mod = clause.trim().split(/\s+as\s+/i)[0]?.trim().split('.')[0];
      if (mod && BLOCKED_MODULES.has(mod)) {
        return {
          safe: false,
          reason: `Module "${mod}" is not permitted in automatic Python scratchpad mode. Use run_command if host/network access is explicitly required.`,
        };
      }
    }
  }

  const fromImportRe = /(?:^|[;\n])\s*from\s+([A-Za-z0-9_.]+)\s+import\b/g;
  while ((match = fromImportRe.exec(stripped)) !== null) {
    const rootMod = match[1].split('.')[0];
    if (rootMod && BLOCKED_MODULES.has(rootMod)) {
      return {
        safe: false,
        reason: `Module "${rootMod}" is not permitted in automatic Python scratchpad mode. Use run_command if host/network access is explicitly required.`,
      };
    }
  }

  // 2. Check dynamic import / exec / eval / reflection escapes (allow method calls like re.compile())
  if (
    /\b(?:__import__|eval|exec|breakpoint|globals)\s*\(/.test(stripped) ||
    /(?<!\.)\bcompile\s*\(/.test(stripped)
  ) {
    return {
      safe: false,
      reason: 'Dynamic execution primitives (exec/eval/__import__) are blocked in automatic Python scratchpad mode.',
    };
  }
  if (
    /\b__(?:subclasses|builtins|globals|loader|spec|bases|mro|dict|import)__\b/.test(stripped) ||
    /\bsys\.modules\b/.test(stripped) ||
    /\b(?:getattr|setattr|delattr|vars)\s*\(\s*(?:os|sys|builtins|__builtins__)\b/.test(stripped)
  ) {
    return {
      safe: false,
      reason: 'Python runtime reflection attributes are blocked in automatic Python scratchpad mode.',
    };
  }

  // 3. Check dangerous `os.*` and `shutil.*` calls (while permitting harmless `os.path`)
  const dangerousOsRe =
    /\bos\.(?:system|popen|exec\w*|spawn\w*|fork\w*|kill\w*|remove|unlink|rmdir|removedirs|chmod|chown|symlink|link|environ|getenv|putenv|unsetenv|chdir|chroot|startfile|fdopen|open|listdir|scandir|walk)\b/;
  if (dangerousOsRe.test(stripped)) {
    return {
      safe: false,
      reason: 'Host OS manipulation or environment inspection is blocked in automatic Python scratchpad mode.',
    };
  }

  if (/\bfrom\s+os\s+import\b/.test(stripped) && !/\bfrom\s+os\s+import\s+path\b/.test(stripped)) {
    return {
      safe: false,
      reason: 'Importing host OS helpers directly is blocked in automatic Python scratchpad mode.',
    };
  }

  if (/\bshutil\.(?:rmtree|move|copy|copy2|copytree|chown|make_archive|which)\b/.test(stripped)) {
    return {
      safe: false,
      reason: 'Destructive filesystem operations (shutil) are blocked in automatic Python scratchpad mode.',
    };
  }
  if (/(?:^|[;\n])\s*(?:import|from)\s+shutil\b/.test(stripped)) {
    return {
      safe: false,
      reason: 'Module "shutil" is not permitted in automatic Python scratchpad mode.',
    };
  }

  // 4. Check file I/O paths for absolute paths or parent traversal (inspect original code string literals)
  const fileCallRe =
    /\b(?:open|Path|savefig|to_csv|to_json|read_csv|read_json|loadtxt|genfromtxt)\s*\(\s*[rRuUbBfF]{0,2}(['"])([^'"\n]+)\1/g;
  while ((match = fileCallRe.exec(code)) !== null) {
    const fileArg = match[2].trim();
    if (
      fileArg.startsWith('/') ||
      fileArg.startsWith('\\') ||
      fileArg.startsWith('~') ||
      /^[A-Za-z]:[\\/]/.test(fileArg) ||
      /(?:^|[\\/])\.\.(?:[\\/]|$)/.test(fileArg)
    ) {
      return {
        safe: false,
        reason: `File path "${fileArg}" escapes the isolated Python scratchpad. Use simple relative filenames (e.g. "chart.png" or "chart.svg").`,
      };
    }
  }

  if (/\b(?:expanduser|expandvars)\s*\(|\bPath\.home\s*\(|\.\b(?:parent|parents)\b/.test(stripped)) {
    return {
      safe: false,
      reason: 'Accessing home or parent directories is blocked in automatic Python scratchpad mode.',
    };
  }

  return { safe: true };
}

/**
 * Probes host Python 3 runtime and common scientific/plotting packages once and caches the result.
 */
export function detectPythonRuntime(forceRefresh = false): PythonRuntimeInfo {
  if (cachedRuntime && !forceRefresh) {
    return cachedRuntime;
  }

  const venvCandidates =
    process.platform === 'win32'
      ? [
          path.join(process.cwd(), '.venv', 'Scripts', 'python.exe'),
          path.join(process.cwd(), 'venv', 'Scripts', 'python.exe'),
        ]
      : [
          path.join(process.cwd(), '.venv', 'bin', 'python'),
          path.join(process.cwd(), 'venv', 'bin', 'python'),
        ];

  const systemCandidates: Array<{ command: string; argsPrefix: string[] }> =
    process.platform === 'win32'
      ? [
          { command: 'py', argsPrefix: ['-3'] },
          { command: 'python', argsPrefix: [] },
          { command: 'python3', argsPrefix: [] },
        ]
      : [
          { command: 'python3', argsPrefix: [] },
          { command: 'python', argsPrefix: [] },
        ];

  const candidates: Array<{ command: string; argsPrefix: string[] }> = [
    ...venvCandidates
      .filter((p) => {
        try {
          return fs.existsSync(p);
        } catch {
          return false;
        }
      })
      .map((command) => ({ command, argsPrefix: [] })),
    ...systemCandidates,
  ];

  const probeScript = [
    'import json, sys, importlib.util',
    `pkgs = ${JSON.stringify(PROBED_PACKAGES)}`,
    'found = [p for p in pkgs if importlib.util.find_spec(p) is not None]',
    'print(json.dumps({"major": sys.version_info[0], "version": f"{sys.version_info[0]}.{sys.version_info[1]}.{sys.version_info[2]}", "packages": found}))',
  ].join('; ');

  for (const cand of candidates) {
    try {
      const res = spawnSync(cand.command, [...cand.argsPrefix, '-B', '-c', probeScript], {
        encoding: 'utf8',
        timeout: 4_000,
        windowsHide: true,
        env: buildSafeSubprocessEnv(process.env),
      });
      if (res.status === 0 && res.stdout) {
        const parsed = JSON.parse(res.stdout.trim()) as {
          major?: number;
          version?: string;
          packages?: string[];
        };
        if (parsed.major === 3 && parsed.version) {
          cachedRuntime = {
            available: true,
            command: cand.command,
            argsPrefix: cand.argsPrefix,
            version: parsed.version,
            packages: Array.isArray(parsed.packages) ? parsed.packages : [],
          };
          return cachedRuntime;
        }
      }
    } catch {
      // try next candidate
    }
  }

  cachedRuntime = {
    available: false,
    command: '',
    argsPrefix: [],
    version: '',
    packages: [],
    error: 'Python 3 was not found on PATH. Install Python 3 to enable automatic Python scripts.',
  };
  return cachedRuntime;
}

/**
 * Python runner harness written alongside `_foundry_script.py` inside the ephemeral temp directory.
 * Automatically configures matplotlib Agg backend and intercepts `plt.show()` (plus any unclosed
 * figures at script exit) so charts are captured as crisp PNGs even if `savefig()` wasn't called.
 */
function buildPythonRunnerScript(scriptFilename: string): string {
  return `import os, sys, runpy

_saved_fig_count = 0
_mpl_plt = None

def _save_open_figures():
    global _saved_fig_count
    if _mpl_plt is None:
        return
    fignums = list(_mpl_plt.get_fignums())
    for num in fignums:
        fig = _mpl_plt.figure(num)
        _saved_fig_count += 1
        out_name = f"chart_{_saved_fig_count}.png"
        while os.path.exists(out_name):
            _saved_fig_count += 1
            out_name = f"chart_{_saved_fig_count}.png"
        fig.savefig(out_name, dpi=150, bbox_inches="tight")
        _mpl_plt.close(fig)

try:
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as _plt
    _mpl_plt = _plt
    def _foundry_show(*args, **kwargs):
        _save_open_figures()
    _plt.show = _foundry_show
except Exception:
    pass

try:
    runpy.run_path(${JSON.stringify(scriptFilename)}, run_name="__main__")
finally:
    if _mpl_plt is None and "matplotlib.pyplot" in sys.modules:
        _mpl_plt = sys.modules["matplotlib.pyplot"]
    try:
        _save_open_figures()
    except Exception:
        pass
`;
}

function buildPythonSpawnSpec(
  runtime: PythonRuntimeInfo,
  runnerPath: string,
  tempDir: string
): { executable: string; args: string[]; env: NodeJS.ProcessEnv; sandboxBackend: string } {
  const safeEnv: NodeJS.ProcessEnv = {
    ...buildSafeSubprocessEnv(process.env),
    PYTHONDONTWRITEBYTECODE: '1',
    PYTHONIOENCODING: 'utf-8',
    PYTHONUTF8: '1',
    MPLBACKEND: 'Agg',
    MPLCONFIGDIR: path.join(tempDir, '.mplconfig'),
    HOME: tempDir,
    HTTP_PROXY: 'http://127.0.0.1:0',
    HTTPS_PROXY: 'http://127.0.0.1:0',
    NO_PROXY: '',
  };

  const pyArgs = [...runtime.argsPrefix, '-B', runnerPath];
  const caps = detectSandboxCapabilities();

  if (caps.recommendedBackend === 'bwrap') {
    return {
      executable: 'bwrap',
      args: [
        '--die-with-parent',
        '--ro-bind',
        '/',
        '/',
        '--dev',
        '/dev',
        '--proc',
        '/proc',
        '--bind',
        tempDir,
        tempDir,
        '--unshare-net',
        '--chdir',
        tempDir,
        '--',
        runtime.command,
        ...pyArgs,
      ],
      env: safeEnv,
      sandboxBackend: 'bwrap',
    };
  }

  if (caps.recommendedBackend === 'sandbox-exec') {
    const profile = buildSeatbeltProfile(tempDir, 'workspace-write', false);
    return {
      executable: 'sandbox-exec',
      args: ['-p', profile, runtime.command, ...pyArgs],
      env: safeEnv,
      sandboxBackend: 'sandbox-exec',
    };
  }

  return {
    executable: runtime.command,
    args: pyArgs,
    env: safeEnv,
    sandboxBackend: 'restricted-env',
  };
}

function sanitizeGeneratedSvg(svg: string): string {
  return svg
    .replace(/<script\b[\s\S]*?<\/script>/gi, '')
    .replace(/<foreignObject\b[\s\S]*?<\/foreignObject>/gi, '')
    .replace(/<(?:iframe|object|embed)\b[\s\S]*?(?:<\/(?:iframe|object|embed)>|\/>)/gi, '')
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/(?:javascript|vbscript)\s*:/gi, '')
    .replace(/data\s*:\s*text\/html/gi, '');
}

function collectGeneratedFiles(
  tempDir: string,
  ignoredRelativePaths: ReadonlySet<string>
): PythonOutputFile[] {
  const results: PythonOutputFile[] = [];
  const resolvedRoot = path.resolve(tempDir);

  const scanDir = (dir: string, depth: number) => {
    if (depth > 1 || results.length >= MAX_OUTPUT_FILES) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of entries) {
      if (results.length >= MAX_OUTPUT_FILES) break;
      if (
        entry.name.startsWith('_foundry_') ||
        entry.name.startsWith('.') ||
        entry.name === '__pycache__'
      ) {
        continue;
      }

      const fullPath = path.resolve(dir, entry.name);
      if (!fullPath.startsWith(resolvedRoot + path.sep)) continue;

      let stat: fs.Stats;
      try {
        stat = fs.lstatSync(fullPath);
      } catch {
        continue;
      }
      if (stat.isSymbolicLink()) continue;

      const relPath = path.relative(resolvedRoot, fullPath).replace(/\\/g, '/');
      if (stat.isDirectory()) {
        scanDir(fullPath, depth + 1);
        continue;
      }
      if (!stat.isFile()) continue;
      if (ignoredRelativePaths.has(relPath)) continue;
      if (stat.size <= 0 || stat.size > MAX_OUTPUT_FILE_BYTES) continue;

      const info = classifyPythonOutputFile(entry.name);
      if (!info) continue;

      try {
        const buf = fs.readFileSync(fullPath);
        if (info.kind === 'image') {
          results.push({
            name: entry.name,
            mimeType: info.mimeType,
            kind: 'image',
            size: buf.length,
            base64: buf.toString('base64'),
          });
        } else {
          let textContent = buf.toString('utf8');
          if (info.mimeType === 'image/svg+xml') {
            textContent = sanitizeGeneratedSvg(textContent);
          }
          results.push({
            name: entry.name,
            mimeType: info.mimeType,
            kind: 'text',
            size: Buffer.byteLength(textContent, 'utf8'),
            textContent,
          });
        }
      } catch {
        // skip unreadable output file
      }
    }
  };

  scanDir(resolvedRoot, 0);
  return results;
}

/**
 * Runs a Python 3 script inside an isolated, ephemeral scratch directory with safety checks,
 * automatic matplotlib figure capture, and bounded execution time.
 */
export async function runPythonScript(
  code: string,
  options: RunPythonOptions = {}
): Promise<PythonExecutionResult> {
  const started = Date.now();
  const safety = analyzePythonScriptSafety(code);
  if (!safety.safe) {
    return {
      ok: false,
      exitCode: 1,
      stdout: '',
      stderr: safety.reason || 'Python script blocked by scratchpad safety policy.',
      timedOut: false,
      durationMs: Date.now() - started,
      files: [],
      blockedReason: safety.reason,
    };
  }

  const runtime = detectPythonRuntime();
  if (!runtime.available) {
    return {
      ok: false,
      exitCode: 1,
      stdout: '',
      stderr: runtime.error || 'Python 3 is not installed on this machine.',
      timedOut: false,
      durationMs: Date.now() - started,
      files: [],
    };
  }

  const timeoutMs = clampPythonTimeoutMs(options.timeoutSec);
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'foundry-py-'));
  const resolvedRoot = path.resolve(tempDir);
  const inputRelPaths = new Set<string>();

  try {
    // Stage optional read-only input data files (e.g., workspace CSV/JSON) safely inside tempDir
    if (options.files && typeof options.files === 'object') {
      let staged = 0;
      for (const [rawRel, content] of Object.entries(options.files)) {
        if (staged >= MAX_INPUT_FILES) break;
        if (typeof content !== 'string' || Buffer.byteLength(content, 'utf8') > MAX_INPUT_FILE_BYTES) {
          continue;
        }
        const cleanRel = rawRel.replace(/\\/g, '/').replace(/^\/+/, '');
        if (!cleanRel || cleanRel.includes('\0') || cleanRel.includes('..') || cleanRel.startsWith('_foundry_')) continue;
        const target = path.resolve(resolvedRoot, cleanRel);
        if (!target.startsWith(resolvedRoot + path.sep)) continue;
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, content, 'utf8');
        inputRelPaths.add(cleanRel);
        staged += 1;
      }
    }

    const scriptFilename = '_foundry_script.py';
    const runnerFilename = '_foundry_runner.py';
    const scriptPath = path.join(resolvedRoot, scriptFilename);
    const runnerPath = path.join(resolvedRoot, runnerFilename);
    fs.writeFileSync(scriptPath, code, 'utf8');
    fs.writeFileSync(runnerPath, buildPythonRunnerScript(scriptFilename), 'utf8');

    const spec = buildPythonSpawnSpec(runtime, runnerPath, resolvedRoot);

    const execOutcome = await new Promise<{
      exitCode: number;
      stdout: string;
      stderr: string;
      timedOut: boolean;
    }>((resolve) => {
      let stdout = '';
      let stderr = '';
      let settled = false;
      let timedOut = false;

      const child = spawn(spec.executable, spec.args, {
        cwd: resolvedRoot,
        env: spec.env,
        shell: false,
        windowsHide: true,
        detached: process.platform !== 'win32',
        stdio: ['ignore', 'pipe', 'pipe'],
      });

      const killChild = () => {
        terminateChildProcessTree(child);
      };

      const timer = setTimeout(() => {
        timedOut = true;
        killChild();
      }, timeoutMs);

      const onAbort = () => {
        killChild();
      };
      options.signal?.addEventListener('abort', onAbort, { once: true });

      const finish = (exitCode: number) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        options.signal?.removeEventListener('abort', onAbort);
        resolve({ exitCode, stdout, stderr, timedOut });
      };

      child.stdout?.on('data', (chunk: Buffer) => {
        if (stdout.length < MAX_STREAM_CHARS) {
          stdout += chunk.toString('utf8').slice(0, MAX_STREAM_CHARS - stdout.length);
        }
      });

      child.stderr?.on('data', (chunk: Buffer) => {
        if (stderr.length < MAX_STREAM_CHARS) {
          stderr += chunk.toString('utf8').slice(0, MAX_STREAM_CHARS - stderr.length);
        }
      });

      child.on('error', (err) => {
        stderr = stderr ? `${stderr}\n${err.message}` : err.message;
        finish(1);
      });

      child.on('close', (codeNum) => {
        finish(typeof codeNum === 'number' ? codeNum : timedOut ? 124 : 1);
      });
    });

    const files = collectGeneratedFiles(resolvedRoot, inputRelPaths);
    const cleanedStderr = execOutcome.stderr
      .replaceAll(scriptPath, 'script.py')
      .replaceAll(runnerPath, 'foundry_runner.py');

    const stagedFiles = Array.from(inputRelPaths);
    return {
      ok: execOutcome.exitCode === 0 && !execOutcome.timedOut,
      exitCode: execOutcome.exitCode,
      stdout: execOutcome.stdout,
      stderr: execOutcome.timedOut
        ? `${cleanedStderr ? `${cleanedStderr}\n` : ''}Execution timed out after ${Math.round(timeoutMs / 1000)}s.`
        : cleanedStderr,
      timedOut: execOutcome.timedOut,
      durationMs: Date.now() - started,
      files,
      ...(stagedFiles.length > 0 ? { stagedFiles } : {}),
      pythonVersion: runtime.version,
      sandboxBackend: spec.sandboxBackend,
    };
  } finally {
    try {
      fs.rmSync(resolvedRoot, { recursive: true, force: true });
    } catch {
      // ignore cleanup failure
    }
  }
}

/**
 * Terminates a spawned Python process and any descendant processes cleanly on Windows
 * (via `taskkill /PID <pid> /T /F`) and POSIX (via negative process-group `SIGKILL`).
 */
function terminateChildProcessTree(child: ChildProcess): void {
  const pid = child.pid;
  if (typeof pid === 'number' && Number.isInteger(pid) && pid > 0) {
    if (process.platform === 'win32') {
      try {
        execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, () => {
          // Fallback in case taskkill failed
          try {
            child.kill('SIGKILL');
          } catch {
            // ignore
          }
        });
        return;
      } catch {
        // fall through to direct kill
      }
    } else {
      try {
        process.kill(-pid, 'SIGKILL');
        return;
      } catch {
        // fall through to direct kill
      }
    }
  }
  try {
    child.kill('SIGKILL');
  } catch {
    // ignore
  }
}
