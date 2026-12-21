import React, { useEffect, useRef, useState } from 'react';
import { useModalFocusTrap } from '../utils/useModalFocusTrap';
import {
  AlertCircle,
  CheckCircle2,
  Download,
  HardDriveDownload,
  Upload,
  X,
} from 'lucide-react';
import {
  parseFoundryBackup,
  type FoundryBackupBundle,
} from '../utils/sessionBackup';

interface BackupModalProps {
  open: boolean;
  sessionCount: number;
  memoryCount: number;
  routineCount: number;
  skillCount?: number;
  onClose: () => void;
  onExportBackup: () => void;
  onImportBackup: (bundle: FoundryBackupBundle, mode: 'merge' | 'replace') => void;
}

export const BackupModal: React.FC<BackupModalProps> = ({
  open,
  sessionCount,
  memoryCount,
  routineCount,
  skillCount = 0,
  onClose,
  onExportBackup,
  onImportBackup,
}) => {
  const [importMode, setImportMode] = useState<'merge' | 'replace'>('merge');
  const [statusMessage, setStatusMessage] = useState<{
    kind: 'success' | 'error';
    text: string;
  } | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);

  useModalFocusTrap({ open, containerRef: dialogRef, onClose });

  useEffect(() => {
    if (!open) return;
    setStatusMessage(null);
  }, [open]);

  if (!open) return null;

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = parseFoundryBackup(text);
      if (!parsed.ok) {
        setStatusMessage({ kind: 'error', text: parsed.error });
        return;
      }
      onImportBackup(parsed.bundle, importMode);
      const restoredSkills = parsed.bundle.skills?.length || 0;
      setStatusMessage({
        kind: 'success',
        text: `${importMode === 'merge' ? 'Merged' : 'Restored'} ${parsed.bundle.sessions.length} sessions, ${parsed.bundle.memories.length} memories, ${parsed.bundle.routines.length} routines${restoredSkills > 0 ? `, and ${restoredSkills} skills` : ''}.`,
      });
    } catch {
      setStatusMessage({ kind: 'error', text: 'Failed to read backup file.' });
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Backup and Restore"
      data-testid="backup-modal"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/65 backdrop-blur-[2px]"
      onClick={onClose}
    >
      <div
        ref={dialogRef}
        className="w-full max-w-lg rounded-2xl border border-zinc-200 dark:border-white/[0.1] bg-[var(--surface-elevated)] shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-4 border-b border-zinc-200/80 dark:border-white/[0.07] flex items-center justify-between">
          <div className="flex items-center gap-2">
            <HardDriveDownload className="w-4 h-4 text-zinc-600 dark:text-zinc-300" />
            <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
              Backup & Restore
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close backup modal"
            className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-white/[0.06] transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-5">
          {/* Export section */}
          <div className="rounded-xl border border-zinc-200/80 dark:border-white/[0.07] bg-zinc-50/70 dark:bg-[#111113] p-4 space-y-3">
            <div>
              <div className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                Export Full Local Backup
              </div>
              <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5 leading-relaxed">
                Downloads a single JSON snapshot of your {sessionCount}{' '}
                {sessionCount === 1 ? 'session' : 'sessions'}, {memoryCount}{' '}
                {memoryCount === 1 ? 'memory' : 'memories'}, {routineCount}{' '}
                {routineCount === 1 ? 'routine' : 'routines'}, {skillCount}{' '}
                {skillCount === 1 ? 'skill' : 'skills'}, run history, and engine settings.
              </p>
            </div>
            <button
              type="button"
              data-testid="backup-export-btn"
              onClick={() => {
                onExportBackup();
                setStatusMessage({
                  kind: 'success',
                  text: 'Backup JSON downloaded.',
                });
              }}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-zinc-900 hover:bg-zinc-800 dark:bg-zinc-100 dark:hover:bg-white text-white dark:text-zinc-950 text-xs font-medium transition-colors"
            >
              <Download className="w-3.5 h-3.5" />
              Export Backup (.json)
            </button>
          </div>

          {/* Import section */}
          <div className="rounded-xl border border-zinc-200/80 dark:border-white/[0.07] bg-zinc-50/70 dark:bg-[#111113] p-4 space-y-3">
            <div>
              <div className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                Restore From Backup
              </div>
              <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5 leading-relaxed">
                Import a previously exported Foundry backup file. Choose whether to merge newer items or replace local data.
              </p>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                data-testid="backup-mode-merge"
                onClick={() => setImportMode('merge')}
                className={`p-2.5 rounded-xl border text-left transition-colors ${
                  importMode === 'merge'
                    ? 'border-zinc-400 dark:border-white/[0.22] bg-zinc-900/[0.04] dark:bg-white/[0.06] text-zinc-900 dark:text-zinc-100'
                    : 'border-zinc-200 dark:border-white/[0.08] text-zinc-600 dark:text-zinc-400 hover:border-zinc-300 dark:hover:border-white/[0.14]'
                }`}
              >
                <div className="text-xs font-medium">Merge</div>
                <div className="text-[11px] text-zinc-500 dark:text-zinc-400 mt-0.5">
                  Keep existing data & add imported items
                </div>
              </button>
              <button
                type="button"
                data-testid="backup-mode-replace"
                onClick={() => setImportMode('replace')}
                className={`p-2.5 rounded-xl border text-left transition-colors ${
                  importMode === 'replace'
                    ? 'border-amber-500/50 bg-amber-500/[0.08] text-zinc-900 dark:text-zinc-100'
                    : 'border-zinc-200 dark:border-white/[0.08] text-zinc-600 dark:text-zinc-400 hover:border-zinc-300 dark:hover:border-white/[0.14]'
                }`}
              >
                <div className="text-xs font-medium">Replace All</div>
                <div className="text-[11px] text-zinc-500 dark:text-zinc-400 mt-0.5">
                  Overwrite current sessions & routines
                </div>
              </button>
            </div>

            <input
              ref={fileInputRef}
              type="file"
              accept=".json,application/json"
              data-testid="backup-file-input"
              onChange={handleFileChange}
              className="hidden"
            />
            <button
              type="button"
              data-testid="backup-import-btn"
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-zinc-200 dark:border-white/[0.1] bg-white dark:bg-[#16161A] hover:bg-zinc-100 dark:hover:bg-white/[0.06] text-zinc-800 dark:text-zinc-200 text-xs font-medium transition-colors"
            >
              <Upload className="w-3.5 h-3.5" />
              Import Backup File...
            </button>
          </div>

          {statusMessage && (
            <div
              role="status"
              data-testid="backup-status-msg"
              className={`flex items-center gap-2 px-3 py-2 rounded-lg text-xs border ${
                statusMessage.kind === 'success'
                  ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                  : 'border-red-500/30 bg-red-500/10 text-red-600 dark:text-red-300'
              }`}
            >
              {statusMessage.kind === 'success' ? (
                <CheckCircle2 className="w-4 h-4 shrink-0" />
              ) : (
                <AlertCircle className="w-4 h-4 shrink-0" />
              )}
              <span>{statusMessage.text}</span>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
