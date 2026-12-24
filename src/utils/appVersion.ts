import { foundryAuthHeaders } from './foundryAuth';

declare const __APP_VERSION__: string | undefined;

export const FOUNDRY_GITHUB_REPO = 'mtb-coding/foundry-ai';
export const FOUNDRY_RELEASES_URL = `https://github.com/${FOUNDRY_GITHUB_REPO}/releases`;

export const APP_VERSION: string =
  typeof __APP_VERSION__ === 'string' && __APP_VERSION__.trim()
    ? __APP_VERSION__.trim()
    : '1.25.0';

export interface ParsedSemver {
  major: number;
  minor: number;
  patch: number;
  prerelease: string[];
}

export interface GitHubReleaseEntry {
  id: number;
  tagName: string;
  name: string;
  body: string;
  htmlUrl: string;
  publishedAt: string | null;
  prerelease: boolean;
}

export interface AppReleasesPayload {
  ok: boolean;
  repo: string;
  releasesUrl: string;
  currentVersion: string;
  latestVersion: string | null;
  latestReleaseUrl: string;
  updateAvailable: boolean;
  releases: GitHubReleaseEntry[];
  checkedAt: number;
  cached?: boolean;
  updaterSupported?: boolean;
  updaterScript?: string;
  error?: string;
}

export interface AppUpdateLaunchResult {
  ok: boolean;
  supported: boolean;
  launched?: boolean;
  scriptName: string;
  message?: string;
  error?: string;
}

export interface AppReleasesState extends AppReleasesPayload {
  loading: boolean;
}

const SEMVER_RE =
  /^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

export function parseSemver(raw: string | null | undefined): ParsedSemver | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const match = SEMVER_RE.exec(trimmed);
  if (!match) return null;

  const major = Number.parseInt(match[1], 10);
  const minor = match[2] !== undefined ? Number.parseInt(match[2], 10) : 0;
  const patch = match[3] !== undefined ? Number.parseInt(match[3], 10) : 0;
  if (!Number.isFinite(major) || !Number.isFinite(minor) || !Number.isFinite(patch)) {
    return null;
  }
  const prerelease = match[4]
    ? match[4]
        .split('.')
        .map((part) => part.trim())
        .filter(Boolean)
    : [];

  return { major, minor, patch, prerelease };
}

function comparePrereleaseIdentifiers(a: string[], b: string[]): number {
  if (a.length === 0 && b.length === 0) return 0;
  // A normal release has higher precedence than a pre-release with the same major.minor.patch
  if (a.length === 0) return 1;
  if (b.length === 0) return -1;

  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i += 1) {
    const partA = a[i];
    const partB = b[i];
    if (partA === undefined) return -1;
    if (partB === undefined) return 1;
    if (partA === partB) continue;

    const aIsNum = /^\d+$/.test(partA);
    const bIsNum = /^\d+$/.test(partB);
    if (aIsNum && bIsNum) {
      const diff = Number.parseInt(partA, 10) - Number.parseInt(partB, 10);
      if (diff !== 0) return diff > 0 ? 1 : -1;
    } else if (aIsNum) {
      // Numeric identifiers always have lower precedence than non-numeric identifiers
      return -1;
    } else if (bIsNum) {
      return 1;
    } else {
      return partA < partB ? -1 : 1;
    }
  }
  return 0;
}

/**
 * Compares two SemVer strings. Returns 1 if a > b, -1 if a < b, 0 if equal,
 * or null if either string cannot be parsed as SemVer.
 */
export function compareSemver(
  a: string | null | undefined,
  b: string | null | undefined
): -1 | 0 | 1 | null {
  const parsedA = parseSemver(a);
  const parsedB = parseSemver(b);
  if (!parsedA || !parsedB) return null;

  if (parsedA.major !== parsedB.major) {
    return parsedA.major > parsedB.major ? 1 : -1;
  }
  if (parsedA.minor !== parsedB.minor) {
    return parsedA.minor > parsedB.minor ? 1 : -1;
  }
  if (parsedA.patch !== parsedB.patch) {
    return parsedA.patch > parsedB.patch ? 1 : -1;
  }

  const pre = comparePrereleaseIdentifiers(parsedA.prerelease, parsedB.prerelease);
  if (pre === 0) return 0;
  return pre > 0 ? 1 : -1;
}

export function isNewerVersion(
  candidate: string | null | undefined,
  current: string | null | undefined
): boolean {
  const cmp = compareSemver(candidate, current);
  return cmp === 1;
}

export function isSameVersion(
  a: string | null | undefined,
  b: string | null | undefined
): boolean {
  const cmp = compareSemver(a, b);
  if (cmp !== null) return cmp === 0;
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  return a.trim().replace(/^v/i, '') === b.trim().replace(/^v/i, '');
}

export function formatVersionTag(raw: string | null | undefined): string {
  if (typeof raw !== 'string') return 'v0.0.0';
  const trimmed = raw.trim();
  if (!trimmed) return 'v0.0.0';
  return /^v/i.test(trimmed) ? `v${trimmed.slice(1)}` : `v${trimmed}`;
}

export function isSafeGitHubReleaseUrl(
  rawUrl: unknown,
  repo: string = FOUNDRY_GITHUB_REPO
): rawUrl is string {
  if (typeof rawUrl !== 'string') return false;
  const trimmed = rawUrl.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') return false;
    if (parsed.hostname.toLowerCase() !== 'github.com') return false;
    const expectedPrefix = `/${repo.toLowerCase()}/releases`;
    const actualPath = parsed.pathname.toLowerCase();
    return actualPath === expectedPrefix || actualPath.startsWith(`${expectedPrefix}/`);
  } catch {
    return false;
  }
}

export function normalizeGitHubRelease(
  raw: unknown,
  repo: string = FOUNDRY_GITHUB_REPO
): GitHubReleaseEntry | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;
  if (record.draft === true) return null;

  const rawTag =
    typeof record.tag_name === 'string'
      ? record.tag_name
      : typeof record.tagName === 'string'
      ? record.tagName
      : '';
  const tagName = rawTag.trim().slice(0, 120);
  if (!tagName) return null;

  const rawName = typeof record.name === 'string' ? record.name.trim() : '';
  const name = (rawName || tagName).slice(0, 160);

  const rawBody = typeof record.body === 'string' ? record.body.replace(/\r\n/g, '\n').trim() : '';
  const body = rawBody.slice(0, 16000);

  const rawHtmlUrl = record.html_url ?? record.htmlUrl;
  const fallbackUrl = `https://github.com/${repo}/releases`;
  const htmlUrl = isSafeGitHubReleaseUrl(rawHtmlUrl, repo) ? rawHtmlUrl.trim() : fallbackUrl;

  const rawPublished =
    typeof record.published_at === 'string'
      ? record.published_at
      : typeof record.publishedAt === 'string'
      ? record.publishedAt
      : typeof record.created_at === 'string'
      ? record.created_at
      : null;
  const publishedAt =
    rawPublished && !Number.isNaN(Date.parse(rawPublished)) ? rawPublished : null;

  const rawId = typeof record.id === 'number' && Number.isFinite(record.id) ? record.id : 0;

  return {
    id: rawId,
    tagName,
    name,
    body,
    htmlUrl,
    publishedAt,
    prerelease: record.prerelease === true,
  };
}

export function pickLatestRelease(
  releases: readonly GitHubReleaseEntry[]
): GitHubReleaseEntry | null {
  if (releases.length === 0) return null;
  const stable = releases.filter((r) => !r.prerelease);
  const pool = stable.length > 0 ? stable : releases;

  let best = pool[0];
  for (let i = 1; i < pool.length; i += 1) {
    const candidate = pool[i];
    const cmp = compareSemver(candidate.tagName, best.tagName);
    if (cmp === 1) {
      best = candidate;
    }
  }
  return best;
}

export function formatReleaseDate(iso: string | null | undefined): string {
  if (!iso) return '';
  const parsed = Date.parse(iso);
  if (Number.isNaN(parsed)) return '';
  try {
    return new Date(parsed).toLocaleDateString(undefined, {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
    });
  } catch {
    return iso.slice(0, 10);
  }
}

export function createInitialReleasesState(currentVersion: string = APP_VERSION): AppReleasesState {
  return {
    loading: true,
    ok: false,
    repo: FOUNDRY_GITHUB_REPO,
    releasesUrl: FOUNDRY_RELEASES_URL,
    currentVersion,
    latestVersion: null,
    latestReleaseUrl: FOUNDRY_RELEASES_URL,
    updateAvailable: false,
    releases: [],
    checkedAt: 0,
  };
}

export async function fetchAppReleases(options?: {
  force?: boolean;
  signal?: AbortSignal;
}): Promise<AppReleasesPayload> {
  const url = options?.force ? '/api/app/releases?force=1' : '/api/app/releases';
  try {
    const resp = await fetch(url, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        ...foundryAuthHeaders(),
      },
      signal: options?.signal,
    });
    const data = (await resp.json().catch(() => null)) as Partial<AppReleasesPayload> | null;
    if (!resp.ok || !data || typeof data !== 'object') {
      return {
        ok: false,
        repo: FOUNDRY_GITHUB_REPO,
        releasesUrl: FOUNDRY_RELEASES_URL,
        currentVersion: APP_VERSION,
        latestVersion: null,
        latestReleaseUrl: FOUNDRY_RELEASES_URL,
        updateAvailable: false,
        releases: [],
        checkedAt: Date.now(),
        error: `Release check failed (HTTP ${resp.status}).`,
      };
    }

    const currentVersion =
      typeof data.currentVersion === 'string' && data.currentVersion.trim()
        ? data.currentVersion.trim()
        : APP_VERSION;
    const releases = Array.isArray(data.releases)
      ? data.releases
          .map((item) => normalizeGitHubRelease(item, FOUNDRY_GITHUB_REPO))
          .filter((item): item is GitHubReleaseEntry => item !== null)
      : [];
    const latest = pickLatestRelease(releases);
    const latestVersion =
      typeof data.latestVersion === 'string' && data.latestVersion.trim()
        ? data.latestVersion.trim()
        : latest?.tagName ?? null;
    const latestReleaseUrl = isSafeGitHubReleaseUrl(data.latestReleaseUrl, FOUNDRY_GITHUB_REPO)
      ? data.latestReleaseUrl
      : latest?.htmlUrl ?? FOUNDRY_RELEASES_URL;
    const updateAvailable =
      typeof data.updateAvailable === 'boolean'
        ? data.updateAvailable
        : isNewerVersion(latestVersion, currentVersion);

    return {
      ok: Boolean(data.ok),
      repo: FOUNDRY_GITHUB_REPO,
      releasesUrl: FOUNDRY_RELEASES_URL,
      currentVersion,
      latestVersion,
      latestReleaseUrl,
      updateAvailable,
      releases,
      checkedAt: typeof data.checkedAt === 'number' ? data.checkedAt : Date.now(),
      cached: Boolean(data.cached),
      updaterSupported: Boolean(data.updaterSupported),
      updaterScript:
        typeof data.updaterScript === 'string' && data.updaterScript.trim()
          ? data.updaterScript.trim()
          : 'update.bat',
      error: typeof data.error === 'string' ? data.error : undefined,
    };
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw err;
    }
    return {
      ok: false,
      repo: FOUNDRY_GITHUB_REPO,
      releasesUrl: FOUNDRY_RELEASES_URL,
      currentVersion: APP_VERSION,
      latestVersion: null,
      latestReleaseUrl: FOUNDRY_RELEASES_URL,
      updateAvailable: false,
      releases: [],
      checkedAt: Date.now(),
      error: 'Unable to reach GitHub releases right now.',
    };
  }
}

export async function triggerAppUpdate(): Promise<AppUpdateLaunchResult> {
  try {
    const resp = await fetch('/api/app/update', {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        ...foundryAuthHeaders(),
      },
      body: '{}',
    });
    const data = (await resp.json().catch(() => null)) as Partial<AppUpdateLaunchResult> | null;
    if (!data || typeof data !== 'object') {
      return {
        ok: false,
        supported: false,
        scriptName: 'update.bat',
        error: `Update request failed (HTTP ${resp.status}).`,
      };
    }
    return {
      ok: Boolean(resp.ok && data.ok),
      supported: Boolean(data.supported),
      launched: Boolean(data.launched),
      scriptName:
        typeof data.scriptName === 'string' && data.scriptName.trim()
          ? data.scriptName.trim()
          : 'update.bat',
      message: typeof data.message === 'string' ? data.message : undefined,
      error: typeof data.error === 'string' ? data.error : undefined,
    };
  } catch {
    return {
      ok: false,
      supported: false,
      scriptName: 'update.bat',
      error: 'Could not reach the local Foundry server to start update.bat.',
    };
  }
}
