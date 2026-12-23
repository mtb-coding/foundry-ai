import { spawn } from 'child_process';
import fs from 'fs';
import path from 'path';
import express from 'express';
import type { NextFunction, Request, Response, Router } from 'express';
import type { FetchWithBoundedTimeout } from './serverVoiceRoutes';
import {
  FOUNDRY_GITHUB_REPO,
  FOUNDRY_RELEASES_URL,
  isNewerVersion,
  normalizeGitHubRelease,
  pickLatestRelease,
  type AppReleasesPayload,
  type GitHubReleaseEntry,
} from './src/utils/appVersion';

export const GITHUB_RELEASES_API_URL = `https://api.github.com/repos/${FOUNDRY_GITHUB_REPO}/releases?per_page=20`;
export const DEFAULT_RELEASES_CACHE_TTL_MS = 15 * 60 * 1000;
export const DEFAULT_RELEASES_MAX_BYTES = 1 * 1024 * 1024;
export const DEFAULT_RELEASES_TIMEOUT_MS = 8_000;
export const MAX_RELEASES_RETURNED = 20;
export const UPDATER_SCRIPT_NAME = 'update.bat';
export const UPDATER_HANDOFF_EXIT_CODE = 42;

export interface UpdaterLaunchSpec {
  appRoot: string;
  scriptPath: string;
  waitPid: number;
}

export type LaunchUpdaterFn = (spec: UpdaterLaunchSpec) => void;

export interface ReleasesRouterOptions {
  requireFoundryToken: (req: Request, res: Response, next: NextFunction) => void;
  fetchWithBoundedTimeout: FetchWithBoundedTimeout;
  currentVersion: string;
  appRoot?: string;
  platform?: NodeJS.Platform;
  serverPid?: number;
  launchUpdater?: LaunchUpdaterFn;
  onShutdownForUpdate?: () => void;
  env?: NodeJS.ProcessEnv;
  cacheTtlMs?: number;
  maxResponseBytes?: number;
  timeoutMs?: number;
  now?: () => number;
}

export function resolveTrustedUpdaterScript(appRoot: string): string | null {
  const resolvedRoot = path.resolve(appRoot);
  const candidate = path.resolve(resolvedRoot, UPDATER_SCRIPT_NAME);
  if (!candidate.startsWith(resolvedRoot + path.sep)) {
    return null;
  }
  try {
    const stat = fs.statSync(candidate);
    if (!stat.isFile()) return null;
    return candidate;
  } catch {
    return null;
  }
}

function defaultLaunchWindowsUpdater(spec: UpdaterLaunchSpec): void {
  const safePid = Number.isInteger(spec.waitPid) && spec.waitPid > 0 ? spec.waitPid : 0;
  const pidArg = safePid > 0 ? ` --wait-pid ${safePid}` : '';
  // Open update.bat in a fresh visible Windows console window detached from this Node process.
  // Only server-owned, validated paths and integer PID are passed — never client input.
  const cmdLine = `start "Foundry Updater" /d "${spec.appRoot}" "${spec.scriptPath}"${pidArg} --restart`;
  const child = spawn('cmd.exe', ['/d', '/s', '/c', `"${cmdLine}"`], {
    cwd: spec.appRoot,
    detached: true,
    stdio: 'ignore',
    windowsHide: false,
    windowsVerbatimArguments: true,
  });
  child.unref();
}

async function readBoundedText(
  upstream: globalThis.Response,
  maxBytes: number
): Promise<string> {
  const contentLength = Number(upstream.headers.get('content-length') || '0');
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    throw new Error('GitHub releases response exceeded size limit.');
  }

  if (!upstream.body || typeof upstream.body.getReader !== 'function') {
    const text = await upstream.text();
    if (Buffer.byteLength(text, 'utf8') > maxBytes) {
      throw new Error('GitHub releases response exceeded size limit.');
    }
    return text;
  }

  const reader = upstream.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        totalBytes += value.byteLength;
        if (totalBytes > maxBytes) {
          await reader.cancel().catch(() => {});
          throw new Error('GitHub releases response exceeded size limit.');
        }
        chunks.push(value);
      }
    }
  } finally {
    reader.releaseLock();
  }

  return Buffer.concat(chunks).toString('utf8');
}

export function createReleasesRouter(options: ReleasesRouterOptions): Router {
  const {
    requireFoundryToken,
    fetchWithBoundedTimeout,
    currentVersion,
    appRoot = process.cwd(),
    platform = process.platform,
    serverPid = process.pid,
    launchUpdater = defaultLaunchWindowsUpdater,
    onShutdownForUpdate,
    env = process.env,
    cacheTtlMs = DEFAULT_RELEASES_CACHE_TTL_MS,
    maxResponseBytes = DEFAULT_RELEASES_MAX_BYTES,
    timeoutMs = DEFAULT_RELEASES_TIMEOUT_MS,
    now = () => Date.now(),
  } = options;

  const router = express.Router();
  let cachedPayload: AppReleasesPayload | null = null;
  let cachedAt = 0;
  let updateLaunched = false;

  const getUpdaterCapability = () => {
    const scriptPath = resolveTrustedUpdaterScript(appRoot);
    return {
      updaterSupported: platform === 'win32' && scriptPath !== null,
      updaterScript: UPDATER_SCRIPT_NAME,
      scriptPath,
    };
  };

  router.get('/api/app/releases', requireFoundryToken, async (req, res) => {
    const force = req.query.force === '1' || req.query.force === 'true';
    const currentTime = now();
    const { updaterSupported, updaterScript } = getUpdaterCapability();

    if (!force && cachedPayload && currentTime - cachedAt < cacheTtlMs) {
      res.json({ ...cachedPayload, cached: true, updaterSupported, updaterScript });
      return;
    }

    const headers: Record<string, string> = {
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': `Foundry-AI/${currentVersion}`,
    };
    const githubToken = (env.GITHUB_TOKEN || '').trim();
    if (githubToken) {
      headers.Authorization = `Bearer ${githubToken}`;
    }

    let clearTimer: (() => void) | undefined;
    try {
      const result = await fetchWithBoundedTimeout(
        GITHUB_RELEASES_API_URL,
        {
          method: 'GET',
          headers,
          redirect: 'error',
        },
        timeoutMs
      );
      clearTimer = result.clear;

      const { upstream } = result;
      if (!upstream.ok) {
        let errorMessage = `GitHub returned HTTP ${upstream.status}.`;
        if (upstream.status === 403 || upstream.status === 429) {
          errorMessage = 'GitHub API rate limit reached. Try again later or configure GITHUB_TOKEN.';
        } else if (upstream.status === 404) {
          errorMessage = `No public releases found for ${FOUNDRY_GITHUB_REPO}.`;
        }

        if (cachedPayload) {
          res.json({
            ...cachedPayload,
            cached: true,
            updaterSupported,
            updaterScript,
            error: errorMessage,
          });
          return;
        }

        res.json({
          ok: false,
          repo: FOUNDRY_GITHUB_REPO,
          releasesUrl: FOUNDRY_RELEASES_URL,
          currentVersion,
          latestVersion: null,
          latestReleaseUrl: FOUNDRY_RELEASES_URL,
          updateAvailable: false,
          releases: [],
          checkedAt: currentTime,
          cached: false,
          updaterSupported,
          updaterScript,
          error: errorMessage,
        } satisfies AppReleasesPayload);
        return;
      }

      const rawText = await readBoundedText(upstream, maxResponseBytes);
      const parsed = JSON.parse(rawText) as unknown;
      if (!Array.isArray(parsed)) {
        throw new Error('Unexpected GitHub releases response format.');
      }

      const releases: GitHubReleaseEntry[] = parsed
        .map((item) => normalizeGitHubRelease(item, FOUNDRY_GITHUB_REPO))
        .filter((item): item is GitHubReleaseEntry => item !== null)
        .slice(0, MAX_RELEASES_RETURNED);

      const latest = pickLatestRelease(releases);
      const latestVersion = latest?.tagName ?? null;
      const latestReleaseUrl = latest?.htmlUrl ?? FOUNDRY_RELEASES_URL;
      const updateAvailable = isNewerVersion(latestVersion, currentVersion);

      const payload: AppReleasesPayload = {
        ok: true,
        repo: FOUNDRY_GITHUB_REPO,
        releasesUrl: FOUNDRY_RELEASES_URL,
        currentVersion,
        latestVersion,
        latestReleaseUrl,
        updateAvailable,
        releases,
        checkedAt: currentTime,
        cached: false,
        updaterSupported,
        updaterScript,
      };

      cachedPayload = payload;
      cachedAt = currentTime;

      res.json(payload);
    } catch (err) {
      const errorMessage =
        err instanceof Error && err.name === 'AbortError'
          ? 'Timed out while checking GitHub releases.'
          : err instanceof Error && err.message
          ? err.message
          : 'Unable to reach GitHub releases.';

      if (cachedPayload) {
        res.json({
          ...cachedPayload,
          cached: true,
          updaterSupported,
          updaterScript,
          error: errorMessage,
        });
        return;
      }

      res.json({
        ok: false,
        repo: FOUNDRY_GITHUB_REPO,
        releasesUrl: FOUNDRY_RELEASES_URL,
        currentVersion,
        latestVersion: null,
        latestReleaseUrl: FOUNDRY_RELEASES_URL,
        updateAvailable: false,
        releases: [],
        checkedAt: currentTime,
        cached: false,
        updaterSupported,
        updaterScript,
        error: errorMessage,
      } satisfies AppReleasesPayload);
    } finally {
      clearTimer?.();
    }
  });

  router.post('/api/app/update', requireFoundryToken, (_req, res) => {
    if (platform !== 'win32') {
      res.status(400).json({
        ok: false,
        supported: false,
        scriptName: UPDATER_SCRIPT_NAME,
        error:
          'One-click update via update.bat is only available when running Foundry locally on Windows. Run update.bat directly on your Windows PC or download the latest release from GitHub.',
      });
      return;
    }

    const scriptPath = resolveTrustedUpdaterScript(appRoot);
    if (!scriptPath) {
      res.status(404).json({
        ok: false,
        supported: false,
        scriptName: UPDATER_SCRIPT_NAME,
        error: 'update.bat was not found in the Foundry installation folder.',
      });
      return;
    }

    if (updateLaunched) {
      res.status(409).json({
        ok: false,
        supported: true,
        launched: true,
        scriptName: UPDATER_SCRIPT_NAME,
        error: 'The updater is already running. Wait for the update window to finish.',
      });
      return;
    }

    try {
      updateLaunched = true;
      launchUpdater({
        appRoot: path.resolve(appRoot),
        scriptPath,
        waitPid: serverPid,
      });

      res.json({
        ok: true,
        supported: true,
        launched: true,
        scriptName: UPDATER_SCRIPT_NAME,
        message:
          'Launched update.bat. Foundry is shutting down to apply the latest release and will restart automatically.',
      });

      if (onShutdownForUpdate) {
        onShutdownForUpdate();
      }
    } catch (err) {
      updateLaunched = false;
      res.status(500).json({
        ok: false,
        supported: true,
        launched: false,
        scriptName: UPDATER_SCRIPT_NAME,
        error:
          err instanceof Error && err.message
            ? `Could not start update.bat: ${err.message}`
            : 'Could not start update.bat. Try double-clicking update.bat in your Foundry folder.',
      });
    }
  });

  return router;
}
