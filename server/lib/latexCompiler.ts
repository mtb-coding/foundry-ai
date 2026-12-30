import { execFile } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { promisify } from 'util';

const execFileAsync = promisify(execFile);

export const LATEX_ENGINES = ['tectonic', 'xelatex', 'pdflatex', 'lualatex'] as const;
export type LatexEngineName = (typeof LATEX_ENGINES)[number];

export const MAX_LATEX_SOURCE_BYTES = 512 * 1024;
const COMPILE_TIMEOUT_MS = 25_000;

export interface LocalLatexCompileResponse {
  ok: boolean;
  available: boolean;
  engine?: string;
  pdfBase64?: string;
  error?: string;
}

export function findLocalLatexEngine(
  pathEnv = process.env.PATH || ''
): { name: LatexEngineName; binPath: string } | null {
  const dirs = pathEnv.split(path.delimiter).filter(Boolean);
  const exts = process.platform === 'win32' ? ['.exe', '.cmd', '.bat', ''] : [''];

  for (const name of LATEX_ENGINES) {
    for (const dir of dirs) {
      for (const ext of exts) {
        const candidate = path.join(dir, `${name}${ext}`);
        try {
          const stat = fs.statSync(candidate);
          if (!stat.isFile()) continue;
          if (process.platform !== 'win32') {
            fs.accessSync(candidate, fs.constants.X_OK);
          }
          return { name, binPath: candidate };
        } catch {
          // continue searching PATH
        }
      }
    }
  }
  return null;
}

function summarizeLatexLog(stdout: string, stderr: string): string {
  const combined = `${stdout || ''}\n${stderr || ''}`.trim();
  if (!combined) return 'LaTeX compilation failed without output.';
  const lines = combined.split(/\r?\n/);
  const bangIdx = lines.findIndex((l) => l.startsWith('!'));
  if (bangIdx !== -1) {
    return lines.slice(bangIdx, bangIdx + 12).join('\n').slice(0, 2000);
  }
  return lines.slice(-16).join('\n').slice(0, 2000);
}

const ALLOWED_LATEX_ENV_KEYS = new Set([
  'PATH',
  'HOME',
  'USERPROFILE',
  'HOMEDRIVE',
  'HOMEPATH',
  'LOCALAPPDATA',
  'APPDATA',
  'XDG_CACHE_HOME',
  'XDG_CONFIG_HOME',
  'TMPDIR',
  'TEMP',
  'TMP',
  'LANG',
  'LC_ALL',
  'LC_CTYPE',
  'SYSTEMROOT',
  'WINDIR',
]);

/**
 * Builds a minimal environment for TeX engines so secrets in the parent process
 * environment cannot be read via LuaTeX or engine extensions, while keeping
 * TeX font/package lookup working.
 */
export function buildSafeLatexEnv(sourceEnv: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const safeEnv: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(sourceEnv)) {
    if (value === undefined) continue;
    const upper = key.toUpperCase();
    if (
      ALLOWED_LATEX_ENV_KEYS.has(upper) ||
      upper.startsWith('TEX') ||
      upper.startsWith('KPSE')
    ) {
      safeEnv[key] = value;
    }
  }
  safeEnv.openin_any = 'p';
  safeEnv.openout_any = 'p';
  return safeEnv;
}

export function buildLatexEngineArgs(
  engineName: LatexEngineName,
  tmpDir: string,
  texPath: string
): string[] {
  if (engineName === 'tectonic') {
    return ['--untrusted', '-o', tmpDir, texPath];
  }
  return [
    '-no-shell-escape',
    '-interaction=nonstopmode',
    '-halt-on-error',
    '-output-directory',
    tmpDir,
    texPath,
  ];
}

/**
 * Compiles LaTeX source to PDF inside an isolated temporary directory with shell-escape disabled,
 * a minimal allowlisted environment, and paranoid TeX file-access boundaries (openin_any=p, openout_any=p).
 */
export async function compileLatexLocal(rawSource: string): Promise<LocalLatexCompileResponse> {
  const source = typeof rawSource === 'string' ? rawSource.trim() : '';
  if (!source) {
    return { ok: false, available: false, error: 'LaTeX source is required.' };
  }
  if (Buffer.byteLength(source, 'utf-8') > MAX_LATEX_SOURCE_BYTES) {
    return {
      ok: false,
      available: false,
      error: 'LaTeX source exceeds the 512 KB size limit.',
    };
  }

  const detected = findLocalLatexEngine();
  if (!detected) {
    return {
      ok: false,
      available: false,
      error:
        'No local TeX compiler installed (tectonic, xelatex, pdflatex, or lualatex). Using built-in PDF engine.',
    };
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'foundry-tex-'));
  const texPath = path.join(tmpDir, 'document.tex');
  const pdfPath = path.join(tmpDir, 'document.pdf');

  try {
    fs.writeFileSync(texPath, source, 'utf-8');

    const safeEnv = buildSafeLatexEnv(process.env);
    const args = buildLatexEngineArgs(detected.name, tmpDir, texPath);

    if (detected.name === 'tectonic') {
      await execFileAsync(detected.binPath, args, {
        cwd: tmpDir,
        env: safeEnv,
        timeout: COMPILE_TIMEOUT_MS,
        maxBuffer: 2 * 1024 * 1024,
      });
    } else {
      await execFileAsync(detected.binPath, args, {
        cwd: tmpDir,
        env: safeEnv,
        timeout: COMPILE_TIMEOUT_MS,
        maxBuffer: 2 * 1024 * 1024,
      });
      // Second pass resolves TOC, page counts, and \ref / \eqref references
      try {
        await execFileAsync(detected.binPath, args, {
          cwd: tmpDir,
          env: safeEnv,
          timeout: COMPILE_TIMEOUT_MS,
          maxBuffer: 2 * 1024 * 1024,
        });
      } catch {
        // Keep PDF from pass 1 if pass 2 encounters a non-fatal warning/timeout
      }
    }

    if (!fs.existsSync(pdfPath)) {
      return {
        ok: false,
        available: true,
        engine: detected.name,
        error: `${detected.name} finished without producing a PDF file.`,
      };
    }

    const pdfBytes = fs.readFileSync(pdfPath);
    if (pdfBytes.length < 8 || !pdfBytes.subarray(0, 5).equals(Buffer.from('%PDF-'))) {
      return {
        ok: false,
        available: true,
        engine: detected.name,
        error: `${detected.name} produced an invalid PDF output.`,
      };
    }

    return {
      ok: true,
      available: true,
      engine: detected.name,
      pdfBase64: pdfBytes.toString('base64'),
    };
  } catch (err: unknown) {
    const execErr = err as { stdout?: string; stderr?: string; message?: string; killed?: boolean };
    if (execErr?.killed) {
      return {
        ok: false,
        available: true,
        engine: detected.name,
        error: `${detected.name} timed out after 25 seconds.`,
      };
    }
    return {
      ok: false,
      available: true,
      engine: detected.name,
      error: summarizeLatexLog(execErr?.stdout || '', execErr?.stderr || execErr?.message || ''),
    };
  } finally {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // ignore temp cleanup failure
    }
  }
}
