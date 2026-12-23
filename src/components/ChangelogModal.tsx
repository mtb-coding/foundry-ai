import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowUpRight,
  CheckCircle2,
  Download,
  ExternalLink,
  History,
  Loader2,
  RefreshCw,
  Tag,
  X,
} from 'lucide-react';
import {
  FOUNDRY_GITHUB_REPO,
  FOUNDRY_RELEASES_URL,
  formatReleaseDate,
  formatVersionTag,
  isSameVersion,
  pickLatestRelease,
  triggerAppUpdate,
  type AppReleasesState,
  type AppUpdateLaunchResult,
} from '../utils/appVersion';
import { useModalFocusTrap } from '../utils/useModalFocusTrap';
import { MarkdownRenderer } from './MarkdownRenderer';

interface ChangelogModalProps {
  open: boolean;
  onClose: () => void;
  releasesState: AppReleasesState;
  onRefresh: () => void;
  theme: 'dark' | 'light';
}

export const ChangelogModal: React.FC<ChangelogModalProps> = ({
  open,
  onClose,
  releasesState,
  onRefresh,
  theme,
}) => {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  useModalFocusTrap({ open, containerRef: dialogRef, onClose });

  const [updateLaunching, setUpdateLaunching] = useState(false);
  const [updateResult, setUpdateResult] = useState<AppUpdateLaunchResult | null>(null);

  useEffect(() => {
    if (!open && !updateResult?.launched) {
      setUpdateResult(null);
    }
  }, [open, updateResult?.launched]);

  const handleRunUpdate = async () => {
    if (updateLaunching || updateResult?.launched) return;
    setUpdateLaunching(true);
    setUpdateResult(null);
    try {
      const result = await triggerAppUpdate();
      setUpdateResult(result);
    } finally {
      setUpdateLaunching(false);
    }
  };

  const latestRelease = useMemo(
    () => pickLatestRelease(releasesState.releases),
    [releasesState.releases]
  );

  const checkedTimeLabel = useMemo(() => {
    if (!releasesState.checkedAt) return null;
    try {
      return new Date(releasesState.checkedAt).toLocaleTimeString([], {
        hour: 'numeric',
        minute: '2-digit',
      });
    } catch {
      return null;
    }
  }, [releasesState.checkedAt]);

  if (!open) return null;

  const currentTag = formatVersionTag(releasesState.currentVersion);
  const latestTag = releasesState.latestVersion
    ? formatVersionTag(releasesState.latestVersion)
    : null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Version and Changelog"
      data-testid="changelog-modal"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/65 backdrop-blur-[2px]"
      onClick={onClose}
    >
      <div
        ref={dialogRef}
        className="w-full max-w-2xl max-h-[84vh] flex flex-col rounded-2xl border border-zinc-200 dark:border-white/[0.1] bg-[var(--surface-elevated)] shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-5 py-4 border-b border-zinc-200/80 dark:border-white/[0.07] flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-xl border border-zinc-200 dark:border-white/[0.08] bg-zinc-100/80 dark:bg-white/[0.04] flex items-center justify-center shrink-0">
              <History className="w-4 h-4 text-zinc-700 dark:text-zinc-200" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100 tracking-tight">
                  Changelog & Releases
                </h2>
                <span
                  data-testid="changelog-current-version"
                  className="px-1.5 py-0.5 rounded-md border border-zinc-200 dark:border-white/[0.09] bg-zinc-100/80 dark:bg-white/[0.05] text-[11px] font-mono text-zinc-700 dark:text-zinc-300 tabular-nums"
                >
                  {currentTag}
                </span>
              </div>
              <p className="text-[11.5px] text-zinc-500 dark:text-zinc-400 truncate">
                {FOUNDRY_GITHUB_REPO}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              data-testid="changelog-refresh-btn"
              onClick={onRefresh}
              disabled={releasesState.loading}
              aria-label="Check for updates"
              title="Check mtb-coding/foundry-ai for new releases"
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-zinc-200 dark:border-white/[0.09] bg-white dark:bg-[#16161A] hover:bg-zinc-100 dark:hover:bg-white/[0.06] text-xs font-medium text-zinc-700 dark:text-zinc-200 transition-colors disabled:opacity-60"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${releasesState.loading ? 'animate-spin' : ''}`}
              />
              <span className="hidden sm:inline">Check now</span>
            </button>
            <a
              href={FOUNDRY_RELEASES_URL}
              target="_blank"
              rel="noopener noreferrer"
              data-testid="changelog-github-link"
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-zinc-200 dark:border-white/[0.09] bg-white dark:bg-[#16161A] hover:bg-zinc-100 dark:hover:bg-white/[0.06] text-xs font-medium text-zinc-700 dark:text-zinc-200 transition-colors"
            >
              <span>GitHub</span>
              <ExternalLink className="w-3 h-3 text-zinc-400" />
            </a>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close changelog modal"
              data-testid="changelog-close-btn"
              className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-white/[0.06] transition-colors"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Status Banner */}
        <div className="px-5 py-3 border-b border-zinc-200/70 dark:border-white/[0.06] bg-zinc-50/70 dark:bg-[#111113] flex flex-wrap items-center justify-between gap-2.5 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            {releasesState.loading ? (
              <>
                <Loader2 className="w-3.5 h-3.5 text-zinc-500 dark:text-zinc-400 animate-spin shrink-0" />
                <span className="text-xs text-zinc-600 dark:text-zinc-300">
                  Checking {FOUNDRY_GITHUB_REPO} releases…
                </span>
              </>
            ) : releasesState.updateAvailable && latestTag ? (
              <>
                <span
                  aria-hidden="true"
                  className="w-2 h-2 rounded-full bg-amber-500 shrink-0"
                />
                <span
                  data-testid="changelog-status-label"
                  className="text-xs font-medium text-zinc-900 dark:text-zinc-100"
                >
                  Update available:{' '}
                  <span className="font-mono text-amber-600 dark:text-amber-400">
                    {latestTag}
                  </span>
                </span>
              </>
            ) : releasesState.ok && latestTag ? (
              <>
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
                <span
                  data-testid="changelog-status-label"
                  className="text-xs text-zinc-700 dark:text-zinc-200"
                >
                  Up to date with latest release{' '}
                  <span className="font-mono text-zinc-900 dark:text-zinc-100">{latestTag}</span>
                </span>
              </>
            ) : releasesState.error ? (
              <>
                <AlertCircle className="w-3.5 h-3.5 text-amber-500 shrink-0" />
                <span
                  data-testid="changelog-status-label"
                  className="text-xs text-zinc-600 dark:text-zinc-300"
                >
                  {releasesState.error}
                </span>
              </>
            ) : (
              <>
                <Tag className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
                <span
                  data-testid="changelog-status-label"
                  className="text-xs text-zinc-600 dark:text-zinc-300"
                >
                  Running Foundry <span className="font-mono">{currentTag}</span>
                </span>
              </>
            )}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {releasesState.updateAvailable && latestTag && (
              <>
                <button
                  type="button"
                  data-testid="changelog-run-update-btn"
                  onClick={handleRunUpdate}
                  disabled={updateLaunching || Boolean(updateResult?.launched)}
                  aria-label={`Run ${releasesState.updaterScript || 'update.bat'} to update to ${latestTag}`}
                  title={
                    releasesState.updaterSupported === false
                      ? `Runs ${releasesState.updaterScript || 'update.bat'} on local Windows PCs`
                      : `Run ${releasesState.updaterScript || 'update.bat'} to pull ${latestTag} and restart Foundry`
                  }
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-zinc-900 hover:bg-zinc-800 dark:bg-zinc-100 dark:hover:bg-white text-white dark:text-zinc-950 text-[11.5px] font-medium transition-colors disabled:opacity-60"
                >
                  {updateLaunching ? (
                    <Loader2 className="w-3 h-3 animate-spin" />
                  ) : updateResult?.launched ? (
                    <CheckCircle2 className="w-3 h-3 text-emerald-400 dark:text-emerald-600" />
                  ) : (
                    <Download className="w-3 h-3" />
                  )}
                  <span>
                    {updateLaunching
                      ? 'Launching…'
                      : updateResult?.launched
                      ? 'Updater running'
                      : `Update to ${latestTag}`}
                  </span>
                </button>
                <a
                  href={releasesState.latestReleaseUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-zinc-200 dark:border-white/[0.1] bg-white dark:bg-[#16161A] hover:bg-zinc-100 dark:hover:bg-white/[0.06] text-[11.5px] font-medium text-zinc-700 dark:text-zinc-200 transition-colors"
                >
                  <span>Notes</span>
                  <ArrowUpRight className="w-3 h-3 text-zinc-400" />
                </a>
              </>
            )}
            {checkedTimeLabel && !releasesState.loading && (
              <span className="text-[11px] font-mono text-zinc-400 dark:text-zinc-500 tabular-nums">
                Checked {checkedTimeLabel}
              </span>
            )}
          </div>
        </div>

        {/* Updater launch feedback */}
        {updateResult && (
          <div
            data-testid="changelog-update-feedback"
            role={updateResult.ok ? 'status' : 'alert'}
            className={`px-5 py-2.5 border-b text-xs flex flex-wrap items-center justify-between gap-2.5 shrink-0 ${
              updateResult.ok
                ? 'border-emerald-500/20 bg-emerald-500/[0.07] text-emerald-800 dark:text-emerald-200'
                : 'border-amber-500/20 bg-amber-500/[0.07] text-amber-900 dark:text-amber-200'
            }`}
          >
            <div className="flex items-start gap-2 min-w-0 flex-1">
              {updateResult.ok ? (
                <CheckCircle2 className="w-3.5 h-3.5 mt-0.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
              ) : (
                <AlertCircle className="w-3.5 h-3.5 mt-0.5 text-amber-600 dark:text-amber-400 shrink-0" />
              )}
              <span className="leading-relaxed">
                {updateResult.ok
                  ? updateResult.message ||
                    `Launched ${updateResult.scriptName}. Wait for the updater window to finish, then reload.`
                  : updateResult.error || `Could not run ${updateResult.scriptName}.`}
              </span>
            </div>
            {updateResult.ok && (
              <button
                type="button"
                data-testid="changelog-reload-btn"
                onClick={() => window.location.reload()}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-emerald-600/25 dark:border-emerald-400/30 bg-white/80 dark:bg-emerald-950/50 hover:bg-white dark:hover:bg-emerald-900/60 text-[11.5px] font-medium text-emerald-800 dark:text-emerald-200 transition-colors shrink-0"
              >
                <RefreshCw className="w-3 h-3" />
                <span>Reload</span>
              </button>
            )}
          </div>
        )}

        {/* Release Notes Timeline */}
        <div
          data-testid="changelog-release-list"
          className="flex-1 min-h-0 overflow-y-auto px-5 py-4 space-y-3"
        >
          {releasesState.loading && releasesState.releases.length === 0 ? (
            <div className="py-12 flex flex-col items-center justify-center gap-2.5 text-center">
              <Loader2 className="w-5 h-5 text-zinc-400 animate-spin" />
              <p className="text-xs text-zinc-500 dark:text-zinc-400">
                Loading releases from {FOUNDRY_GITHUB_REPO}…
              </p>
            </div>
          ) : releasesState.releases.length === 0 ? (
            <div className="py-12 flex flex-col items-center justify-center gap-3 text-center">
              <History className="w-6 h-6 text-zinc-400 dark:text-zinc-500" />
              <div className="space-y-1 max-w-sm">
                <p className="text-xs font-medium text-zinc-800 dark:text-zinc-200">
                  {releasesState.error
                    ? 'Could not load GitHub releases'
                    : 'No published releases found yet'}
                </p>
                <p className="text-[11.5px] text-zinc-500 dark:text-zinc-400 leading-relaxed">
                  {releasesState.error
                    ? 'Check your internet connection or open the repository directly on GitHub.'
                    : `Releases published on ${FOUNDRY_GITHUB_REPO} will appear here automatically on startup.`}
                </p>
              </div>
              <div className="flex items-center gap-2 pt-1">
                <button
                  type="button"
                  onClick={onRefresh}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 dark:bg-zinc-100 dark:hover:bg-white text-white dark:text-zinc-950 text-xs font-medium transition-colors"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  Try again
                </button>
                <a
                  href={FOUNDRY_RELEASES_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-zinc-200 dark:border-white/[0.1] text-xs font-medium text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-white/[0.06] transition-colors"
                >
                  Open GitHub
                  <ExternalLink className="w-3 h-3" />
                </a>
              </div>
            </div>
          ) : (
            releasesState.releases.map((release) => {
              const isLatest = latestRelease?.tagName === release.tagName;
              const isInstalled = isSameVersion(release.tagName, releasesState.currentVersion);
              const dateLabel = formatReleaseDate(release.publishedAt);
              const showDistinctName =
                release.name &&
                release.name.trim().toLowerCase() !== release.tagName.trim().toLowerCase();

              return (
                <article
                  key={release.id || release.tagName}
                  data-testid="changelog-release-card"
                  className={`rounded-xl border p-4 transition-colors ${
                    isLatest
                      ? 'border-zinc-300 dark:border-white/[0.14] bg-white dark:bg-[#141418]'
                      : 'border-zinc-200/80 dark:border-white/[0.07] bg-zinc-50/60 dark:bg-[#111113]'
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-zinc-200/70 dark:border-white/[0.06]">
                    <div className="flex flex-wrap items-center gap-2 min-w-0">
                      <span className="text-[13px] font-mono font-semibold text-zinc-950 dark:text-zinc-50 tabular-nums">
                        {formatVersionTag(release.tagName)}
                      </span>
                      {showDistinctName && (
                        <span className="text-xs font-medium text-zinc-700 dark:text-zinc-300 truncate">
                          {release.name}
                        </span>
                      )}
                      {isLatest && (
                        <span className="px-1.5 py-0.5 rounded-md bg-emerald-500/12 border border-emerald-500/25 text-[10px] font-medium text-emerald-700 dark:text-emerald-300">
                          Latest
                        </span>
                      )}
                      {isInstalled && (
                        <span className="px-1.5 py-0.5 rounded-md bg-zinc-200/80 dark:bg-white/[0.08] text-[10px] font-medium text-zinc-700 dark:text-zinc-300">
                          Installed
                        </span>
                      )}
                      {release.prerelease && (
                        <span className="px-1.5 py-0.5 rounded-md bg-amber-500/12 border border-amber-500/25 text-[10px] font-medium text-amber-700 dark:text-amber-300">
                          Pre-release
                        </span>
                      )}
                    </div>

                    <div className="flex items-center gap-2.5 shrink-0">
                      {dateLabel && (
                        <span className="text-[11px] text-zinc-400 dark:text-zinc-500 tabular-nums">
                          {dateLabel}
                        </span>
                      )}
                      <a
                        href={release.htmlUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        aria-label={`View ${release.tagName} on GitHub`}
                        title={`Open ${release.tagName} on GitHub`}
                        className="inline-flex items-center gap-1 text-[11px] text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100 transition-colors"
                      >
                        <span>Release</span>
                        <ExternalLink className="w-3 h-3" />
                      </a>
                    </div>
                  </div>

                  <div className="pt-2.5">
                    {release.body ? (
                      <MarkdownRenderer text={release.body} theme={theme} compact />
                    ) : (
                      <p className="text-xs text-zinc-400 dark:text-zinc-500 italic">
                        No release notes provided for this version.
                      </p>
                    )}
                  </div>
                </article>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
};
