import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Code2,
  FileCode2,
  Globe,
  Link2,
  Loader2,
  RefreshCw,
  Search,
  Sparkles,
  Wrench,
} from 'lucide-react';
import type { WorkspaceFile } from '../types/harness';
import {
  fetchRepoMapApi,
  findReferencesApi,
  inspectBrowserApi,
  runDiagnosticsApi,
  type BrowserInspectResponseDto,
  type DiagnosticsResponseDto,
  type RepoMapResponseDto,
  type SymbolReferenceDto,
} from '../utils/harnessAdvancedApi';

export type CodeIntelSubTab = 'symbols' | 'diagnostics' | 'inspect';

interface CodeIntelPanelProps {
  workspaceFiles: Record<string, WorkspaceFile>;
  diskRoot?: string;
  initialSubTab?: CodeIntelSubTab;
  onOpenFilePath: (path: string) => void;
  onOpenFilesTab?: () => void;
  onFixDiagnosticsInChat?: (summary: string) => void;
}

export const CodeIntelPanel: React.FC<CodeIntelPanelProps> = ({
  workspaceFiles,
  diskRoot,
  initialSubTab,
  onOpenFilePath,
  onOpenFilesTab,
  onFixDiagnosticsInChat,
}) => {
  const [subTab, setSubTab] = useState<CodeIntelSubTab>(initialSubTab || 'symbols');
  const [repoMap, setRepoMap] = useState<RepoMapResponseDto | null>(null);
  const [loadingMap, setLoadingMap] = useState(false);
  const [symbolFilter, setSymbolFilter] = useState('');

  // Inline symbol references lookup
  const [expandedRefKey, setExpandedRefKey] = useState<string | null>(null);
  const [refsByKey, setRefsByKey] = useState<Record<string, SymbolReferenceDto[]>>({});
  const [loadingRefKey, setLoadingRefKey] = useState<string | null>(null);

  // Live diagnostics
  const [diagnostics, setDiagnostics] = useState<DiagnosticsResponseDto | null>(null);
  const [loadingDiag, setLoadingDiag] = useState(false);

  // Headless browser inspector
  const [inspectUrl, setInspectUrl] = useState('http://localhost:5173');
  const [inspecting, setInspecting] = useState(false);
  const [inspectResult, setInspectResult] = useState<BrowserInspectResponseDto | null>(null);

  const fileCount = Object.keys(workspaceFiles).length;

  useEffect(() => {
    if (initialSubTab) {
      setSubTab(initialSubTab);
    }
  }, [initialSubTab]);

  const refreshRepoMap = useCallback(async () => {
    setLoadingMap(true);
    const res = await fetchRepoMapApi({ workspaceFiles, maxFiles: 120 });
    setRepoMap(res);
    setRefsByKey({});
    setExpandedRefKey(null);
    setLoadingMap(false);
  }, [workspaceFiles]);

  const runDiagnostics = useCallback(async () => {
    setLoadingDiag(true);
    const res = await runDiagnosticsApi({
      workspaceFiles,
      diskRoot,
      runTsc: true,
    });
    setDiagnostics(res);
    setLoadingDiag(false);
  }, [workspaceFiles, diskRoot]);

  useEffect(() => {
    refreshRepoMap();
  }, [refreshRepoMap]);

  useEffect(() => {
    if (subTab === 'diagnostics' && !diagnostics && !loadingDiag) {
      runDiagnostics();
    }
  }, [subTab, diagnostics, loadingDiag, runDiagnostics]);

  const handleToggleReferences = async (refKey: string, symbolName: string) => {
    if (expandedRefKey === refKey) {
      setExpandedRefKey(null);
      return;
    }
    setExpandedRefKey(refKey);
    if (refsByKey[refKey]) return;
    setLoadingRefKey(refKey);
    const res = await findReferencesApi({
      workspaceFiles,
      symbol: symbolName,
      maxResults: 30,
    });
    setLoadingRefKey(null);
    if (res.ok) {
      setRefsByKey((prev) => ({ ...prev, [refKey]: res.matches }));
    }
  };

  const handleRunBrowserInspect = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const target = inspectUrl.trim();
    if (!target || inspecting) return;
    setInspecting(true);
    const res = await inspectBrowserApi({
      url: target,
      viewport: { width: 1280, height: 800 },
      waitMs: 500,
      captureScreenshot: true,
    });
    setInspectResult(res);
    setInspecting(false);
  };

  const filteredFiles = useMemo(() => {
    if (!repoMap?.files) return [];
    const q = symbolFilter.trim().toLowerCase();
    if (!q) return repoMap.files;
    return repoMap.files
      .map((file) => {
        const pathMatches = file.path.toLowerCase().includes(q);
        const matchingSymbols = pathMatches
          ? file.symbols
          : file.symbols.filter(
              (s) =>
                s.name.toLowerCase().includes(q) ||
                s.kind.toLowerCase().includes(q) ||
                s.signature.toLowerCase().includes(q)
            );
        if (!pathMatches && matchingSymbols.length === 0) return null;
        return { ...file, symbols: matchingSymbols };
      })
      .filter((f): f is NonNullable<typeof f> => f !== null);
  }, [repoMap, symbolFilter]);

  const handleFixDiagnosticsInChat = () => {
    if (!diagnostics || !onFixDiagnosticsInChat) return;
    const topIssues = diagnostics.diagnostics
      .slice(0, 20)
      .map(
        (d) =>
          `- [${d.severity.toUpperCase()}] ${d.path}:${d.line}:${d.column} (${d.source}${
            d.code ? ` ${d.code}` : ''
          }): ${d.message}`
      )
      .join('\n');
    onFixDiagnosticsInChat(
      `Please fix these workspace diagnostics (${diagnostics.errorCount} errors, ${diagnostics.warningCount} warnings):\n\n${topIssues}`
    );
  };

  const handleSendBrowserIssuesToChat = () => {
    if (!inspectResult || !onFixDiagnosticsInChat) return;
    const parts: string[] = [
      `Headless browser inspection of ${inspectResult.url}${
        inspectResult.title ? ` ("${inspectResult.title}")` : ''
      }:`,
    ];
    if (inspectResult.consoleErrors.length > 0) {
      parts.push(`Console errors:\n${inspectResult.consoleErrors.map((e) => `- ${e}`).join('\n')}`);
    }
    if (inspectResult.failedRequests.length > 0) {
      parts.push(
        `Failed network requests:\n${inspectResult.failedRequests.map((e) => `- ${e}`).join('\n')}`
      );
    }
    if (inspectResult.consoleErrors.length === 0 && inspectResult.failedRequests.length === 0) {
      parts.push(`DOM summary:\n${inspectResult.domSummary.slice(0, 1500)}`);
    }
    parts.push('Please diagnose and fix any issues found.');
    onFixDiagnosticsInChat(parts.join('\n\n'));
  };

  return (
    <div
      data-testid="code-intel-panel"
      className="h-full flex flex-col bg-white dark:bg-[#0E0E11] text-zinc-900 dark:text-zinc-100"
    >
      {/* Header & Sub-Tab Bar */}
      <div className="shrink-0 px-4 py-2.5 border-b border-zinc-200/80 dark:border-white/[0.06] bg-[#FAFAFA] dark:bg-[#121216] flex items-center justify-between gap-2">
        <div className="inline-flex items-center p-0.5 rounded-lg bg-zinc-200/60 dark:bg-white/[0.05]">
          <button
            type="button"
            data-testid="intel-tab-symbols"
            onClick={() => setSubTab('symbols')}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium transition-colors ${
              subTab === 'symbols'
                ? 'bg-white dark:bg-[#222228] text-zinc-950 dark:text-zinc-100 shadow-xs'
                : 'text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200'
            }`}
          >
            <Code2 className="w-3.5 h-3.5" />
            Symbols
            {repoMap && (
              <span className="text-[10px] font-mono text-zinc-400">({repoMap.symbolCount})</span>
            )}
          </button>
          <button
            type="button"
            data-testid="intel-tab-diagnostics"
            onClick={() => setSubTab('diagnostics')}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium transition-colors ${
              subTab === 'diagnostics'
                ? 'bg-white dark:bg-[#222228] text-zinc-950 dark:text-zinc-100 shadow-xs'
                : 'text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200'
            }`}
          >
            <Wrench className="w-3.5 h-3.5" />
            Diagnostics
            {diagnostics && (
              <span
                className={`text-[10px] font-mono ${
                  diagnostics.errorCount > 0
                    ? 'text-red-500'
                    : diagnostics.warningCount > 0
                    ? 'text-amber-500'
                    : 'text-emerald-500'
                }`}
              >
                ({diagnostics.errorCount})
              </span>
            )}
          </button>
          <button
            type="button"
            data-testid="intel-tab-inspect"
            onClick={() => setSubTab('inspect')}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium transition-colors ${
              subTab === 'inspect'
                ? 'bg-white dark:bg-[#222228] text-zinc-950 dark:text-zinc-100 shadow-xs'
                : 'text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200'
            }`}
          >
            <Globe className="w-3.5 h-3.5" />
            Browser
          </button>
        </div>

        {subTab !== 'inspect' && (
          <button
            type="button"
            data-testid="intel-refresh-btn"
            disabled={subTab === 'symbols' ? loadingMap : loadingDiag}
            onClick={() => (subTab === 'symbols' ? refreshRepoMap() : runDiagnostics())}
            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium border border-zinc-200 dark:border-white/[0.1] bg-white dark:bg-[#1B1B20] text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-white/[0.06] disabled:opacity-50 transition-colors"
          >
            <RefreshCw
              className={`w-3 h-3 ${
                (subTab === 'symbols' ? loadingMap : loadingDiag) ? 'animate-spin' : ''
              }`}
            />
            {subTab === 'symbols' ? 'Refresh' : 'Run Checks'}
          </button>
        )}
      </div>

      {subTab === 'symbols' ? (
        <div className="flex-1 min-h-0 flex flex-col">
          {/* Search Input */}
          <div className="shrink-0 px-4 py-2 border-b border-zinc-200/70 dark:border-white/[0.06]">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-zinc-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                aria-label="Filter symbols or file paths"
                data-testid="intel-symbol-filter"
                value={symbolFilter}
                onChange={(e) => setSymbolFilter(e.target.value)}
                placeholder="Filter symbols, functions, classes, or file paths..."
                className="w-full pl-8 pr-3 py-1.5 rounded-lg text-xs bg-zinc-50 dark:bg-[#16161B] border border-zinc-200/90 dark:border-white/[0.08] text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 focus:outline-none focus:ring-1 focus:ring-zinc-400 dark:focus:ring-zinc-600"
              />
            </div>
          </div>

          {/* Symbol Tree */}
          <div className="flex-1 min-h-0 overflow-y-auto px-4 py-3 space-y-3">
            {fileCount === 0 ? (
              <div className="py-12 text-center space-y-3">
                <p className="text-xs text-zinc-500 dark:text-zinc-400 max-w-xs mx-auto leading-relaxed">
                  No workspace files loaded yet. Create a file, upload a project, or link a local
                  folder to browse symbols and references.
                </p>
                {onOpenFilesTab && (
                  <button
                    type="button"
                    data-testid="intel-open-files-btn"
                    onClick={onOpenFilesTab}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-950 hover:opacity-90 transition-opacity"
                  >
                    <FileCode2 className="w-3.5 h-3.5" />
                    Open Workspace Files
                  </button>
                )}
              </div>
            ) : loadingMap && !repoMap ? (
              <div className="py-12 text-center text-xs text-zinc-500 dark:text-zinc-400">
                Indexing workspace symbols...
              </div>
            ) : filteredFiles.length === 0 ? (
              <div className="py-12 text-center text-xs text-zinc-500 dark:text-zinc-400">
                No matching symbols found.
              </div>
            ) : (
              filteredFiles.map((file) => (
                <div
                  key={file.path}
                  className="rounded-xl border border-zinc-200/80 dark:border-white/[0.07] bg-zinc-50/50 dark:bg-[#141418] overflow-hidden"
                >
                  <button
                    type="button"
                    onClick={() => onOpenFilePath(file.path)}
                    className="w-full flex items-center justify-between gap-2 px-3 py-2 text-left hover:bg-zinc-100/80 dark:hover:bg-white/[0.04] transition-colors"
                  >
                    <span className="text-xs font-mono font-medium text-zinc-800 dark:text-zinc-200 truncate">
                      {file.path}
                    </span>
                    <span className="text-[10px] font-mono text-zinc-400 shrink-0">
                      {file.lineCount} lines · {file.symbols.length} sym
                    </span>
                  </button>
                  {file.symbols.length > 0 && (
                    <div className="border-t border-zinc-200/70 dark:border-white/[0.06] divide-y divide-zinc-200/50 dark:divide-white/[0.04]">
                      {file.symbols.map((sym, idx) => {
                        const refKey = `${file.path}:${sym.line}:${sym.name}`;
                        const refsOpen = expandedRefKey === refKey;
                        const refs = refsByKey[refKey];
                        return (
                          <div key={`${refKey}-${idx}`}>
                            <div className="flex items-center justify-between gap-2 px-3 py-1.5 hover:bg-white dark:hover:bg-white/[0.03] transition-colors">
                              <button
                                type="button"
                                onClick={() => onOpenFilePath(file.path)}
                                className="flex-1 min-w-0 flex items-center gap-2 text-left"
                              >
                                <span className="text-[10px] font-mono uppercase px-1.5 py-0.5 rounded bg-zinc-200/70 dark:bg-white/[0.07] text-zinc-600 dark:text-zinc-300 shrink-0">
                                  {sym.kind.slice(0, 4)}
                                </span>
                                <span className="text-xs font-mono text-zinc-900 dark:text-zinc-100 truncate">
                                  {sym.name}
                                </span>
                              </button>
                              <div className="flex items-center gap-2 shrink-0">
                                <button
                                  type="button"
                                  data-testid={`symbol-refs-${sym.name}`}
                                  onClick={() => handleToggleReferences(refKey, sym.name)}
                                  title={`Find references to ${sym.name}`}
                                  className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-medium transition-colors ${
                                    refsOpen
                                      ? 'bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-950'
                                      : 'text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-200/70 dark:hover:bg-white/[0.08]'
                                  }`}
                                >
                                  <Link2 className="w-2.5 h-2.5" />
                                  Refs
                                </button>
                                <span className="text-[10px] font-mono text-zinc-400 tabular-nums">
                                  L{sym.line}
                                </span>
                              </div>
                            </div>
                            {refsOpen && (
                              <div
                                data-testid={`symbol-refs-list-${sym.name}`}
                                className="px-3 py-2 bg-zinc-100/70 dark:bg-black/25 border-t border-zinc-200/60 dark:border-white/[0.05] space-y-1"
                              >
                                {loadingRefKey === refKey ? (
                                  <div className="text-[11px] text-zinc-500">Finding references...</div>
                                ) : !refs || refs.length === 0 ? (
                                  <div className="text-[11px] text-zinc-500">No references found.</div>
                                ) : (
                                  refs.map((r, rIdx) => (
                                    <button
                                      key={`${r.path}-${r.line}-${rIdx}`}
                                      type="button"
                                      onClick={() => onOpenFilePath(r.path)}
                                      className="w-full text-left flex items-center justify-between gap-2 px-2 py-1 rounded hover:bg-white dark:hover:bg-white/[0.05] text-[11px] font-mono transition-colors"
                                    >
                                      <span className="truncate text-zinc-700 dark:text-zinc-300">
                                        {r.path}:{r.line}
                                        {r.isDefinition ? ' [def]' : ''}
                                      </span>
                                      <span className="truncate text-zinc-400 max-w-[55%]">
                                        {r.snippet}
                                      </span>
                                    </button>
                                  ))
                                )}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              ))
            )}
          </div>
        </div>
      ) : subTab === 'diagnostics' ? (
        <div className="flex-1 min-h-0 flex flex-col">
          {/* Summary Bar */}
          {diagnostics && (
            <div className="shrink-0 px-4 py-2 border-b border-zinc-200/70 dark:border-white/[0.06] flex items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-2.5">
                {diagnostics.error ? (
                  <span className="inline-flex items-center gap-1 text-red-600 dark:text-red-400 font-medium">
                    <AlertCircle className="w-3.5 h-3.5" />
                    Check failed
                  </span>
                ) : diagnostics.errorCount === 0 && diagnostics.warningCount === 0 ? (
                  <span
                    data-testid="intel-diagnostics-clean"
                    className="inline-flex items-center gap-1.5 text-emerald-600 dark:text-emerald-400 font-medium"
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    No issues found
                  </span>
                ) : (
                  <>
                    <span className="inline-flex items-center gap-1 text-red-600 dark:text-red-400 font-medium">
                      <AlertCircle className="w-3.5 h-3.5" />
                      {diagnostics.errorCount} error{diagnostics.errorCount === 1 ? '' : 's'}
                    </span>
                    {diagnostics.warningCount > 0 && (
                      <span className="inline-flex items-center gap-1 text-amber-600 dark:text-amber-400 font-medium">
                        <AlertTriangle className="w-3.5 h-3.5" />
                        {diagnostics.warningCount} warning{diagnostics.warningCount === 1 ? '' : 's'}
                      </span>
                    )}
                  </>
                )}
                <span className="text-[11px] font-mono text-zinc-400">
                  {diagnostics.engines.join(' + ')} · {diagnostics.durationMs}ms
                </span>
              </div>
              {diagnostics.errorCount > 0 && onFixDiagnosticsInChat && (
                <button
                  type="button"
                  data-testid="intel-fix-in-chat-btn"
                  onClick={handleFixDiagnosticsInChat}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-950 hover:opacity-90 transition-opacity"
                >
                  <Sparkles className="w-3 h-3" />
                  Fix in Chat
                </button>
              )}
            </div>
          )}

          {/* Diagnostics List */}
          <div className="flex-1 min-h-0 overflow-y-auto px-4 py-3 space-y-2">
            {loadingDiag ? (
              <div className="py-12 text-center text-xs text-zinc-500 dark:text-zinc-400">
                Running esbuild &amp; TypeScript diagnostics...
              </div>
            ) : !diagnostics ? (
              <div className="py-12 text-center space-y-2">
                <p className="text-xs text-zinc-500 dark:text-zinc-400">
                  Run live syntax and TypeScript checks across workspace files.
                </p>
                <button
                  type="button"
                  onClick={runDiagnostics}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-950"
                >
                  Run Diagnostics
                </button>
              </div>
            ) : diagnostics.error ? (
              <div role="alert" className="py-12 text-center text-xs text-red-600 dark:text-red-400">
                {diagnostics.error}
              </div>
            ) : diagnostics.diagnostics.length === 0 ? (
              <div className="py-12 text-center text-xs text-zinc-500 dark:text-zinc-400">
                All checked files passed with 0 errors.
              </div>
            ) : (
              diagnostics.diagnostics.map((d, idx) => (
                <button
                  key={`${d.path}-${d.line}-${d.column}-${idx}`}
                  type="button"
                  onClick={() => onOpenFilePath(d.path)}
                  className="w-full text-left p-3 rounded-xl border border-zinc-200/80 dark:border-white/[0.08] bg-zinc-50/70 dark:bg-[#141418] hover:border-zinc-300 dark:hover:border-white/[0.16] transition-colors space-y-1"
                >
                  <div className="flex items-center justify-between gap-2 text-[11px] font-mono">
                    <span className="text-zinc-800 dark:text-zinc-200 truncate">
                      {d.path}:{d.line}:{d.column}
                    </span>
                    <span
                      className={`shrink-0 uppercase text-[10px] px-1.5 py-0.5 rounded ${
                        d.severity === 'error'
                          ? 'bg-red-500/15 text-red-600 dark:text-red-400'
                          : 'bg-amber-500/15 text-amber-600 dark:text-amber-400'
                      }`}
                    >
                      {d.source}
                      {d.code ? ` ${d.code}` : ''}
                    </span>
                  </div>
                  <div className="text-xs text-zinc-600 dark:text-zinc-300 leading-relaxed">
                    {d.message}
                  </div>
                </button>
              ))
            )}
          </div>
        </div>
      ) : (
        /* Headless Browser Inspector Sub-Tab */
        <div className="flex-1 min-h-0 flex flex-col">
          <form
            onSubmit={handleRunBrowserInspect}
            className="shrink-0 px-4 py-2.5 border-b border-zinc-200/70 dark:border-white/[0.06] flex items-center gap-2"
          >
            <input
              type="url"
              aria-label="Target URL to inspect in headless Chromium"
              data-testid="browser-inspect-url-input"
              value={inspectUrl}
              onChange={(e) => setInspectUrl(e.target.value)}
              placeholder="http://localhost:5173 or https://example.com"
              className="flex-1 min-w-0 px-2.5 py-1.5 rounded-lg text-xs font-mono bg-zinc-50 dark:bg-[#16161B] border border-zinc-200/90 dark:border-white/[0.08] text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 focus:outline-none focus:ring-1 focus:ring-zinc-400 dark:focus:ring-zinc-600"
            />
            <button
              type="submit"
              data-testid="browser-inspect-run-btn"
              disabled={inspecting || !inspectUrl.trim()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-950 hover:opacity-90 disabled:opacity-50 transition-opacity shrink-0"
            >
              {inspecting ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Globe className="w-3.5 h-3.5" />
              )}
              {inspecting ? 'Inspecting...' : 'Inspect'}
            </button>
          </form>

          <div className="flex-1 min-h-0 overflow-y-auto px-4 py-3 space-y-3">
            {!inspectResult ? (
              <div className="py-12 text-center space-y-1.5 max-w-sm mx-auto">
                <div className="text-xs font-medium text-zinc-800 dark:text-zinc-200">
                  Headless Browser Verification
                </div>
                <p className="text-xs text-zinc-500 dark:text-zinc-400 leading-relaxed">
                  Enter a local dev server URL (e.g. <code className="font-mono">http://localhost:5173</code>)
                  or public HTTPS URL to capture a screenshot, console errors, failed requests, and DOM summary.
                </p>
              </div>
            ) : !inspectResult.ok ? (
              <div
                data-testid="browser-inspect-error"
                className="p-3 rounded-xl border border-red-500/25 bg-red-500/10 text-xs text-red-700 dark:text-red-300"
              >
                {inspectResult.error || 'Inspection failed.'}
              </div>
            ) : (
              <div data-testid="browser-inspect-result" className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="min-w-0">
                    <div className="font-medium text-zinc-900 dark:text-zinc-100 truncate">
                      {inspectResult.title || inspectResult.url}
                    </div>
                    <div className="text-[11px] font-mono text-zinc-400">
                      {inspectResult.viewport.width}×{inspectResult.viewport.height} ·{' '}
                      {inspectResult.durationMs}ms · {inspectResult.consoleErrors.length} console err ·{' '}
                      {inspectResult.failedRequests.length} net err
                    </div>
                  </div>
                  {onFixDiagnosticsInChat && (
                    <button
                      type="button"
                      data-testid="browser-inspect-send-chat-btn"
                      onClick={handleSendBrowserIssuesToChat}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-950 hover:opacity-90 transition-opacity shrink-0"
                    >
                      <Sparkles className="w-3 h-3" />
                      Send to Chat
                    </button>
                  )}
                </div>

                {inspectResult.screenshotBase64 && (
                  <div className="rounded-xl overflow-hidden border border-zinc-200 dark:border-white/[0.09] bg-black">
                    <img
                      src={`data:image/png;base64,${inspectResult.screenshotBase64}`}
                      alt={`Screenshot of ${inspectResult.url}`}
                      className="w-full h-auto block"
                    />
                  </div>
                )}

                {inspectResult.consoleErrors.length > 0 && (
                  <div className="rounded-xl border border-red-500/25 bg-red-500/5 p-3 space-y-1">
                    <div className="text-[11px] font-semibold text-red-600 dark:text-red-400">
                      Console Errors ({inspectResult.consoleErrors.length})
                    </div>
                    {inspectResult.consoleErrors.map((err, i) => (
                      <div key={i} className="text-[11px] font-mono text-red-700 dark:text-red-300 break-words">
                        {err}
                      </div>
                    ))}
                  </div>
                )}

                {inspectResult.failedRequests.length > 0 && (
                  <div className="rounded-xl border border-amber-500/25 bg-amber-500/5 p-3 space-y-1">
                    <div className="text-[11px] font-semibold text-amber-600 dark:text-amber-400">
                      Failed Network Requests ({inspectResult.failedRequests.length})
                    </div>
                    {inspectResult.failedRequests.map((req, i) => (
                      <div key={i} className="text-[11px] font-mono text-amber-700 dark:text-amber-300 break-words">
                        {req}
                      </div>
                    ))}
                  </div>
                )}

                {inspectResult.domSummary && (
                  <div className="rounded-xl border border-zinc-200/80 dark:border-white/[0.07] bg-zinc-50 dark:bg-[#141418] p-3 space-y-1">
                    <div className="text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
                      DOM Summary
                    </div>
                    <pre className="text-[11px] font-mono text-zinc-700 dark:text-zinc-300 whitespace-pre-wrap break-words max-h-56 overflow-auto">
                      {inspectResult.domSummary}
                    </pre>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
