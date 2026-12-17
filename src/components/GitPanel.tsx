import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronRight,
  FolderGit2,
  GitBranch,
  GitCommitHorizontal,
  History,
  Minus,
  Plus,
  RefreshCw,
  RotateCcw,
  Sparkles,
  AlertCircle,
} from 'lucide-react';
import {
  checkoutGitBranchApi,
  commitGitApi,
  discardGitApi,
  fetchGitDiffApi,
  fetchGitStatusApi,
  stageGitApi,
  unstageGitApi,
  type GitStatusEntryDto,
  type GitStatusResponseDto,
} from '../utils/harnessAdvancedApi';

interface GitPanelProps {
  diskRoot?: string;
  onRequestBindDisk?: () => void;
  onSyncFromDisk?: () => void;
}

export const GitPanel: React.FC<GitPanelProps> = ({
  diskRoot,
  onRequestBindDisk,
  onSyncFromDisk,
}) => {
  const [inspectWorkspaceCwd, setInspectWorkspaceCwd] = useState(false);
  const effectiveDir = diskRoot || (inspectWorkspaceCwd ? '.' : '');

  const [status, setStatus] = useState<GitStatusResponseDto | null>(null);
  const [loading, setLoading] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [selectedFile, setSelectedFile] = useState<{ path: string; staged: boolean } | null>(null);
  const [diffText, setDiffText] = useState('');
  const [loadingDiff, setLoadingDiff] = useState(false);

  const [commitMsg, setCommitMsg] = useState('');
  const [showBranchCreate, setShowBranchCreate] = useState(false);
  const [newBranchName, setNewBranchName] = useState('');
  const [confirmDiscardPath, setConfirmDiscardPath] = useState<string | null>(null);
  const [showHistory, setShowHistory] = useState(false);

  const refreshStatus = useCallback(async () => {
    if (!effectiveDir) {
      setStatus(null);
      return;
    }
    setLoading(true);
    setError(null);
    const res = await fetchGitStatusApi(effectiveDir);
    setStatus(res);
    if (!res.ok && res.error) {
      setError(res.error);
    }
    setLoading(false);
  }, [effectiveDir]);

  useEffect(() => {
    void refreshStatus();
  }, [refreshStatus]);

  const loadDiff = useCallback(
    async (filePath: string, staged: boolean) => {
      if (!effectiveDir) return;
      setSelectedFile({ path: filePath, staged });
      setLoadingDiff(true);
      const res = await fetchGitDiffApi(effectiveDir, { filePath, staged });
      setDiffText(res.ok ? res.diff || '(No textual diff — new untracked or binary file)' : res.error || 'Failed to load diff');
      setLoadingDiff(false);
    },
    [effectiveDir]
  );

  const stagedEntries = useMemo(
    () => (status?.entries || []).filter((e) => e.staged),
    [status]
  );
  const unstagedEntries = useMemo(
    () => (status?.entries || []).filter((e) => e.unstaged || e.untracked),
    [status]
  );

  const runAction = async (label: string, fn: () => Promise<{ ok: boolean; error?: string }>) => {
    setBusyAction(label);
    setError(null);
    setNotice(null);
    const res = await fn();
    setBusyAction(null);
    if (!res.ok) {
      setError(res.error || `${label} failed.`);
      return false;
    }
    await refreshStatus();
    if (selectedFile) {
      void loadDiff(selectedFile.path, selectedFile.staged);
    }
    return true;
  };

  const handleStage = (paths: string[]) =>
    runAction('stage', () => stageGitApi(effectiveDir, paths));

  const handleUnstage = (paths: string[]) =>
    runAction('unstage', () => unstageGitApi(effectiveDir, paths));

  const handleDiscard = async (filePath: string) => {
    setConfirmDiscardPath(null);
    const ok = await runAction('discard', () => discardGitApi(effectiveDir, filePath));
    if (ok) {
      setNotice(`Restored ${filePath}`);
      onSyncFromDisk?.();
    }
  };

  const handleCommit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = commitMsg.trim();
    if (!trimmed) return;
    const res = await commitGitApi(effectiveDir, trimmed);
    if (!res.ok) {
      setError(res.error || 'Commit failed.');
      return;
    }
    setCommitMsg('');
    setNotice(res.hash ? `Committed ${res.hash.slice(0, 7)}` : 'Committed staged changes.');
    setSelectedFile(null);
    setDiffText('');
    await refreshStatus();
  };

  const handleCheckout = async (branch: string, create = false) => {
    const clean = branch.trim();
    if (!clean) return;
    const ok = await runAction('checkout', () => checkoutGitBranchApi(effectiveDir, clean, create));
    if (ok) {
      setShowBranchCreate(false);
      setNewBranchName('');
      setNotice(create ? `Created & switched to ${clean}` : `Switched to ${clean}`);
      onSyncFromDisk?.();
    }
  };

  const renderBadge = (entry: GitStatusEntryDto, mode: 'staged' | 'unstaged') => {
    const code = mode === 'staged' ? entry.indexStatus : entry.untracked ? 'U' : entry.workTreeStatus;
    const tone =
      code === 'A' || code === 'U'
        ? 'text-emerald-700 dark:text-emerald-400 bg-emerald-500/10 border-emerald-500/25'
        : code === 'D'
        ? 'text-red-700 dark:text-red-400 bg-red-500/10 border-red-500/25'
        : 'text-amber-700 dark:text-amber-300 bg-amber-500/10 border-amber-500/25';
    return (
      <span className={`px-1.5 py-0.5 text-[10px] font-mono rounded border ${tone}`}>
        {code || 'M'}
      </span>
    );
  };

  if (!effectiveDir) {
    return (
      <div className="h-full flex flex-col items-center justify-center p-6 text-center bg-white dark:bg-[#0E0E11]">
        <div className="w-11 h-11 rounded-xl bg-zinc-100 dark:bg-zinc-900 border border-zinc-200 dark:border-white/[0.08] flex items-center justify-center mb-3.5 text-zinc-500 dark:text-zinc-400">
          <FolderGit2 className="w-5 h-5" />
        </div>
        <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-200 mb-1">
          Git Workflow &amp; Worktrees
        </h3>
        <p className="text-xs text-zinc-500 dark:text-zinc-400 max-w-xs leading-relaxed mb-4">
          Link a local Git repository folder to inspect live diffs, stage &amp; commit changes, switch branches, and automatically isolate parallel edit sub-agents in separate worktrees.
        </p>
        <div className="flex flex-wrap items-center justify-center gap-2">
          {onRequestBindDisk && (
            <button
              type="button"
              onClick={onRequestBindDisk}
              className="px-3.5 py-2 rounded-lg bg-zinc-900 hover:bg-zinc-800 dark:bg-zinc-100 dark:hover:bg-white text-white dark:text-zinc-950 text-xs font-semibold transition-colors"
            >
              Link Local Folder
            </button>
          )}
          <button
            type="button"
            data-testid="git-inspect-cwd-btn"
            onClick={() => setInspectWorkspaceCwd(true)}
            className="px-3.5 py-2 rounded-lg bg-zinc-100 hover:bg-zinc-200/80 dark:bg-zinc-900 dark:hover:bg-zinc-800 border border-zinc-200 dark:border-white/[0.09] text-zinc-800 dark:text-zinc-300 text-xs font-medium transition-colors"
          >
            Inspect Server Repo
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="h-full flex flex-col bg-white dark:bg-[#0E0E11] text-zinc-900 dark:text-zinc-200 overflow-hidden">
      {/* Branch & Refresh Header */}
      <div className="px-3.5 py-2.5 border-b border-zinc-200/80 dark:border-white/[0.07] bg-[#FAFAFA] dark:bg-[#121216] flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <GitBranch className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
          {status?.isRepo && (status.branches?.length || 0) > 0 ? (
            <select
              aria-label="Active Git branch"
              value={status.branch || ''}
              disabled={busyAction !== null}
              onChange={(e) => void handleCheckout(e.target.value, false)}
              className="bg-white dark:bg-[#18181D] border border-zinc-200 dark:border-white/[0.09] rounded-md px-2 py-1 text-xs font-mono text-zinc-800 dark:text-zinc-200 max-w-[170px] truncate focus:outline-none focus:border-zinc-400 dark:focus:border-zinc-600"
            >
              {status.branches!.map((b) => (
                <option key={b} value={b} className="bg-white dark:bg-[#18181B]">
                  {b}
                </option>
              ))}
            </select>
          ) : (
            <span className="text-xs font-mono text-zinc-500 dark:text-zinc-400 truncate">
              {status?.branch || 'No repo'}
            </span>
          )}
          {status?.isRepo && ((status.ahead || 0) > 0 || (status.behind || 0) > 0) && (
            <span className="text-[10px] font-mono text-zinc-600 dark:text-zinc-400 px-1.5 py-0.5 rounded bg-zinc-100 dark:bg-zinc-900 border border-zinc-200 dark:border-white/[0.08]">
              ↑{status.ahead || 0} ↓{status.behind || 0}
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {status?.isRepo && (
            <button
              type="button"
              onClick={() => setShowBranchCreate((v) => !v)}
              title="Create new branch"
              className="px-2 py-1 rounded-md text-[11px] bg-white hover:bg-zinc-100 dark:bg-[#18181D] dark:hover:bg-white/[0.06] border border-zinc-200 dark:border-white/[0.09] text-zinc-700 dark:text-zinc-300 flex items-center gap-1 transition-colors"
            >
              <Plus className="w-3 h-3" />
              Branch
            </button>
          )}
          <button
            type="button"
            onClick={() => void refreshStatus()}
            disabled={loading}
            title="Refresh Git status"
            className="p-1.5 rounded-md bg-white hover:bg-zinc-100 dark:bg-[#18181D] dark:hover:bg-white/[0.06] border border-zinc-200 dark:border-white/[0.09] text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200 transition-colors"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {/* Create branch bar */}
      {showBranchCreate && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void handleCheckout(newBranchName, true);
          }}
          className="px-3.5 py-2 border-b border-zinc-200/80 dark:border-white/[0.07] bg-zinc-50 dark:bg-[#101014] flex items-center gap-2"
        >
          <input
            type="text"
            value={newBranchName}
            onChange={(e) => setNewBranchName(e.target.value)}
            placeholder="feature/my-branch"
            className="flex-1 bg-white dark:bg-[#18181D] border border-zinc-200 dark:border-white/[0.09] rounded-md px-2.5 py-1 text-xs font-mono text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 dark:placeholder:text-zinc-600 focus:outline-none focus:border-zinc-400 dark:focus:border-zinc-600"
          />
          <button
            type="submit"
            disabled={!newBranchName.trim() || busyAction !== null}
            className="px-2.5 py-1 rounded-md bg-zinc-900 hover:bg-zinc-800 dark:bg-zinc-100 dark:hover:bg-white disabled:opacity-40 text-white dark:text-zinc-950 text-[11px] font-semibold"
          >
            Create
          </button>
        </form>
      )}

      {/* Alerts */}
      {error && (
        <div className="mx-3.5 mt-2.5 px-3 py-2 rounded-lg bg-red-500/10 border border-red-500/25 text-xs text-red-700 dark:text-red-300 flex items-center gap-2">
          <AlertCircle className="w-3.5 h-3.5 shrink-0" />
          <span className="truncate">{error}</span>
        </div>
      )}
      {notice && (
        <div className="mx-3.5 mt-2.5 px-3 py-1.5 rounded-lg bg-emerald-500/10 border border-emerald-500/25 text-xs text-emerald-700 dark:text-emerald-300 flex items-center justify-between gap-2">
          <span className="flex items-center gap-1.5 truncate">
            <Check className="w-3.5 h-3.5 shrink-0" />
            {notice}
          </span>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="text-[10px] text-emerald-700/75 dark:text-emerald-300/70 hover:text-emerald-900 dark:hover:text-emerald-200"
          >
            Dismiss
          </button>
        </div>
      )}

      {!status?.isRepo ? (
        <div className="flex-1 flex flex-col items-center justify-center p-6 text-center">
          <p className="text-xs font-medium text-zinc-700 dark:text-zinc-400 mb-1">
            Not a Git repository
          </p>
          <p className="text-[11px] text-zinc-500 max-w-xs">
            {status?.error || 'The linked folder does not contain a .git directory.'}
          </p>
        </div>
      ) : (
        <div className="flex-1 overflow-y-auto px-3.5 py-3 space-y-3.5">
          {/* Commit Form */}
          <form onSubmit={handleCommit} className="space-y-2">
            <textarea
              rows={2}
              value={commitMsg}
              onChange={(e) => setCommitMsg(e.target.value)}
              placeholder={
                stagedEntries.length > 0
                  ? `Commit message for ${stagedEntries.length} staged file${stagedEntries.length === 1 ? '' : 's'}…`
                  : 'Stage files below, then write a commit message…'
              }
              className="w-full bg-zinc-50 dark:bg-[#16161A] border border-zinc-200 dark:border-white/[0.09] rounded-lg px-2.5 py-2 text-xs text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 dark:placeholder:text-zinc-500 focus:outline-none focus:border-zinc-400 dark:focus:border-zinc-600 resize-none"
            />
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] text-zinc-500 flex items-center gap-1">
                <Sparkles className="w-3 h-3 text-zinc-400 dark:text-zinc-500" />
                Parallel edit sub-agents auto-use isolated worktrees
              </span>
              <button
                type="submit"
                disabled={!commitMsg.trim() || stagedEntries.length === 0 || busyAction !== null}
                className="px-3 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 dark:bg-zinc-100 dark:hover:bg-white disabled:opacity-40 text-white dark:text-zinc-950 text-xs font-semibold flex items-center gap-1.5 transition-colors shrink-0"
              >
                <GitCommitHorizontal className="w-3.5 h-3.5" />
                Commit ({stagedEntries.length})
              </button>
            </div>
          </form>

          {/* Staged Changes */}
          <div className="rounded-lg border border-zinc-200/80 dark:border-white/[0.08] bg-zinc-50/70 dark:bg-[#121216] overflow-hidden">
            <div className="px-3 py-2 border-b border-zinc-200/70 dark:border-white/[0.07] flex items-center justify-between">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
                Staged Changes ({stagedEntries.length})
              </span>
              {stagedEntries.length > 0 && (
                <button
                  type="button"
                  onClick={() => void handleUnstage(stagedEntries.map((e) => e.path))}
                  className="text-[11px] text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200 transition-colors"
                >
                  Unstage All
                </button>
              )}
            </div>
            {stagedEntries.length === 0 ? (
              <div className="px-3 py-2.5 text-[11px] text-zinc-500 dark:text-zinc-600">
                No staged changes
              </div>
            ) : (
              <div className="divide-y divide-zinc-200/60 dark:divide-white/[0.05]">
                {stagedEntries.map((entry) => (
                  <div
                    key={`staged-${entry.path}`}
                    className={`px-3 py-1.5 flex items-center justify-between gap-2 text-xs hover:bg-zinc-100/80 dark:hover:bg-white/[0.04] cursor-pointer ${
                      selectedFile?.path === entry.path && selectedFile.staged
                        ? 'bg-zinc-200/70 dark:bg-white/[0.07]'
                        : ''
                    }`}
                    onClick={() => void loadDiff(entry.path, true)}
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      {renderBadge(entry, 'staged')}
                      <span className="font-mono text-[11px] text-zinc-800 dark:text-zinc-200 truncate">
                        {entry.path}
                      </span>
                    </div>
                    <button
                      type="button"
                      title="Unstage file"
                      onClick={(e) => {
                        e.stopPropagation();
                        void handleUnstage([entry.path]);
                      }}
                      className="p-1 rounded hover:bg-zinc-200 dark:hover:bg-white/[0.08] text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 shrink-0"
                    >
                      <Minus className="w-3 h-3" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Unstaged / Untracked Changes */}
          <div className="rounded-lg border border-zinc-200/80 dark:border-white/[0.08] bg-zinc-50/70 dark:bg-[#121216] overflow-hidden">
            <div className="px-3 py-2 border-b border-zinc-200/70 dark:border-white/[0.07] flex items-center justify-between">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
                Changes ({unstagedEntries.length})
              </span>
              {unstagedEntries.length > 0 && (
                <button
                  type="button"
                  onClick={() => void handleStage(unstagedEntries.map((e) => e.path))}
                  className="text-[11px] text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200 transition-colors"
                >
                  Stage All
                </button>
              )}
            </div>
            {unstagedEntries.length === 0 ? (
              <div className="px-3 py-2.5 text-[11px] text-zinc-500">Working tree clean</div>
            ) : (
              <div className="divide-y divide-zinc-200/60 dark:divide-white/[0.05]">
                {unstagedEntries.map((entry) => (
                  <div
                    key={`unstaged-${entry.path}`}
                    className={`px-3 py-1.5 flex items-center justify-between gap-2 text-xs hover:bg-zinc-100/80 dark:hover:bg-white/[0.04] cursor-pointer ${
                      selectedFile?.path === entry.path && !selectedFile.staged
                        ? 'bg-zinc-200/70 dark:bg-white/[0.07]'
                        : ''
                    }`}
                    onClick={() => void loadDiff(entry.path, false)}
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      {renderBadge(entry, 'unstaged')}
                      <span className="font-mono text-[11px] text-zinc-800 dark:text-zinc-200 truncate">
                        {entry.path}
                      </span>
                    </div>
                    <div className="flex items-center gap-1 shrink-0" onClick={(e) => e.stopPropagation()}>
                      {!entry.untracked && (
                        confirmDiscardPath === entry.path ? (
                          <button
                            type="button"
                            onClick={() => void handleDiscard(entry.path)}
                            className="px-1.5 py-0.5 rounded bg-red-500/15 border border-red-500/35 text-red-700 dark:text-red-300 text-[10px] font-semibold"
                          >
                            Confirm?
                          </button>
                        ) : (
                          <button
                            type="button"
                            title="Discard working changes"
                            onClick={() => setConfirmDiscardPath(entry.path)}
                            className="p-1 rounded hover:bg-zinc-200 dark:hover:bg-white/[0.08] text-zinc-500 hover:text-red-600 dark:hover:text-red-300"
                          >
                            <RotateCcw className="w-3 h-3" />
                          </button>
                        )
                      )}
                      <button
                        type="button"
                        title="Stage file"
                        onClick={() => void handleStage([entry.path])}
                        className="p-1 rounded hover:bg-zinc-200 dark:hover:bg-white/[0.08] text-zinc-500 dark:text-zinc-400 hover:text-emerald-600 dark:hover:text-emerald-300"
                      >
                        <Plus className="w-3 h-3" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Diff Viewer */}
          {selectedFile && (
            <div className="rounded-lg border border-zinc-200 dark:border-white/[0.08] bg-zinc-50 dark:bg-[#0B0B0E] overflow-hidden">
              <div className="px-3 py-1.5 border-b border-zinc-200 dark:border-white/[0.07] bg-white dark:bg-[#121216] flex items-center justify-between text-[11px]">
                <span className="font-mono text-zinc-700 dark:text-zinc-300 truncate">
                  {selectedFile.path}{' '}
                  <span className="text-zinc-500">({selectedFile.staged ? 'staged' : 'working'})</span>
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setSelectedFile(null);
                    setDiffText('');
                  }}
                  className="text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-200"
                >
                  Close
                </button>
              </div>
              <pre className="p-2.5 text-[11px] font-mono leading-relaxed overflow-x-auto max-h-64 whitespace-pre">
                {loadingDiff
                  ? 'Loading diff…'
                  : diffText.split('\n').map((line, i) => {
                      const cls = line.startsWith('+') && !line.startsWith('+++')
                        ? 'text-emerald-800 dark:text-emerald-300 bg-emerald-500/12 block px-1'
                        : line.startsWith('-') && !line.startsWith('---')
                        ? 'text-red-800 dark:text-red-300 bg-red-500/12 block px-1'
                        : line.startsWith('@@')
                        ? 'text-sky-700 dark:text-sky-300 block px-1'
                        : 'text-zinc-600 dark:text-zinc-400 block px-1';
                      return (
                        <span key={i} className={cls}>
                          {line}
                        </span>
                      );
                    })}
              </pre>
            </div>
          )}

          {/* Recent Commits Collapsible */}
          {(status.recentCommits?.length || 0) > 0 && (
            <div className="rounded-lg border border-zinc-200/80 dark:border-white/[0.08] bg-zinc-50/70 dark:bg-[#121216] overflow-hidden">
              <button
                type="button"
                onClick={() => setShowHistory((v) => !v)}
                className="w-full px-3 py-2 flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200"
              >
                <span className="flex items-center gap-1.5">
                  <History className="w-3.5 h-3.5" />
                  Recent Commits ({status.recentCommits!.length})
                </span>
                {showHistory ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
              </button>
              {showHistory && (
                <div className="divide-y divide-zinc-200/60 dark:divide-white/[0.05] border-t border-zinc-200/70 dark:border-white/[0.07]">
                  {status.recentCommits!.map((c) => (
                    <div key={c.hash} className="px-3 py-2 text-xs flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-zinc-800 dark:text-zinc-200 truncate">{c.subject}</div>
                        <div className="text-[10px] text-zinc-500 mt-0.5">
                          <span className="font-mono text-zinc-600 dark:text-zinc-400">{c.shortHash}</span> · {c.author}
                        </div>
                      </div>
                      <span className="text-[10px] text-zinc-500 shrink-0">{c.relativeDate}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
