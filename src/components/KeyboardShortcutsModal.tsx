import React, { useMemo, useRef } from 'react';
import { Keyboard, X } from 'lucide-react';
import {
  KEYBOARD_SHORTCUTS,
  detectIsMac,
  formatShortcutKeys,
  type ShortcutDefinition,
} from '../utils/keyboardShortcuts';
import { useModalFocusTrap } from '../utils/useModalFocusTrap';

interface KeyboardShortcutsModalProps {
  open: boolean;
  onClose: () => void;
}

const CATEGORY_ORDER: readonly ShortcutDefinition['category'][] = [
  'Navigation',
  'Chat & Composer',
  'Workspace & Studio',
  'Voice Mode',
];

export const KeyboardShortcutsModal: React.FC<KeyboardShortcutsModalProps> = ({
  open,
  onClose,
}) => {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const isMac = useMemo(() => detectIsMac(), []);

  useModalFocusTrap({
    open,
    containerRef: dialogRef,
    onClose,
    initialFocusRef: closeBtnRef,
  });

  const grouped = useMemo(() => {
    return CATEGORY_ORDER.map((category) => ({
      category,
      items: KEYBOARD_SHORTCUTS.filter((s) => s.category === category),
    })).filter((group) => group.items.length > 0);
  }, []);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label="Keyboard shortcuts"
        data-testid="keyboard-shortcuts-modal"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-2xl max-h-[85vh] flex flex-col rounded-2xl border border-zinc-200 dark:border-white/[0.1] bg-[var(--surface-panel)] shadow-2xl overflow-hidden"
      >
        <div className="shrink-0 flex items-center justify-between gap-3 px-5 py-4 border-b border-zinc-200/80 dark:border-white/[0.07]">
          <div className="flex items-center gap-2.5">
            <div
              className="w-8 h-8 rounded-xl flex items-center justify-center shrink-0"
              style={{
                backgroundColor: 'var(--accent-soft)',
                color: 'var(--accent-hex)',
              }}
            >
              <Keyboard className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                Keyboard Shortcuts
              </h2>
              <p className="text-[11.5px] text-zinc-500 dark:text-zinc-400">
                Navigate Foundry quickly with keyboard-first controls
              </p>
            </div>
          </div>
          <button
            ref={closeBtnRef}
            type="button"
            onClick={onClose}
            aria-label="Close keyboard shortcuts"
            className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-200/60 dark:hover:bg-white/[0.07] transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5 grid grid-cols-1 sm:grid-cols-2 gap-4">
          {grouped.map((group) => (
            <section
              key={group.category}
              className="rounded-xl border border-zinc-200/75 dark:border-white/[0.07] bg-[var(--surface-card)] p-3.5 space-y-2.5"
            >
              <h3 className="text-[11px] font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
                {group.category}
              </h3>
              <ul className="space-y-2">
                {group.items.map((item) => {
                  const keycaps = formatShortcutKeys(item.keys, isMac);
                  return (
                    <li
                      key={item.id}
                      className="flex items-start justify-between gap-3 text-xs"
                    >
                      <div className="min-w-0">
                        <div className="font-medium text-zinc-800 dark:text-zinc-100 leading-snug">
                          {item.label}
                        </div>
                        <div className="text-[11px] text-zinc-500 dark:text-zinc-400 leading-snug mt-0.5">
                          {item.description}
                        </div>
                      </div>
                      <div className="inline-flex items-center gap-1 shrink-0 pt-0.5">
                        {keycaps.map((cap, idx) => (
                          <kbd
                            key={`${item.id}-k-${idx}`}
                            className="inline-flex items-center justify-center min-w-[22px] px-1.5 py-0.5 rounded-md border border-zinc-300/80 dark:border-white/[0.14] bg-[var(--surface-subtle)] text-[10.5px] font-mono font-medium text-zinc-700 dark:text-zinc-200 shadow-2xs"
                          >
                            {cap}
                          </kbd>
                        ))}
                      </div>
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}
        </div>

        <div className="shrink-0 flex items-center justify-between gap-2 px-5 py-3 border-t border-zinc-200/80 dark:border-white/[0.07] bg-[var(--surface-card)] text-[11px] text-zinc-500 dark:text-zinc-400">
          <span>
            Press <kbd className="px-1.5 py-0.5 rounded bg-[var(--surface-subtle)] border border-zinc-300/70 dark:border-white/[0.12] font-mono text-[10.5px] text-zinc-700 dark:text-zinc-200">?</kbd> outside inputs or{' '}
            <kbd className="px-1.5 py-0.5 rounded bg-[var(--surface-subtle)] border border-zinc-300/70 dark:border-white/[0.12] font-mono text-[10.5px] text-zinc-700 dark:text-zinc-200">
              {isMac ? '⌘/' : 'Ctrl+/'}
            </kbd>{' '}
            anytime to toggle.
          </span>
          <span className="font-mono text-[10.5px] text-zinc-400">ESC to close</span>
        </div>
      </div>
    </div>
  );
};
