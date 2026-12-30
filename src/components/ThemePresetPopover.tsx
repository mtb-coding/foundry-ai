import React, { useEffect, useRef, useState } from 'react';
import { Check, Monitor, Moon, Palette, Sun } from 'lucide-react';
import {
  STUDIO_THEME_PRESETS,
  type StudioThemePresetId,
  type ThemePreference,
} from '../utils/studioTheme';

interface ThemePresetPopoverProps {
  theme: 'dark' | 'light';
  themePreference?: ThemePreference;
  preset: StudioThemePresetId;
  onChangeTheme: (theme: 'dark' | 'light') => void;
  onChangeThemePreference?: (preference: ThemePreference) => void;
  onChangePreset: (preset: StudioThemePresetId) => void;
}

export const ThemePresetPopover: React.FC<ThemePresetPopoverProps> = ({
  theme,
  themePreference,
  preset,
  onChangeTheme,
  onChangeThemePreference,
  onChangePreset,
}) => {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const activeMode: ThemePreference = themePreference ?? theme;

  const selectMode = (mode: ThemePreference) => {
    if (onChangeThemePreference) {
      onChangeThemePreference(mode);
    } else if (mode !== 'system') {
      onChangeTheme(mode);
    }
  };

  useEffect(() => {
    if (!open) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);

  return (
    <div ref={rootRef} className="relative flex items-center gap-0.5 shrink-0">
      <button
        type="button"
        data-testid="sidebar-theme-presets-btn"
        onClick={() => setOpen((v) => !v)}
        aria-label="Studio theme presets"
        aria-expanded={open}
        aria-haspopup="dialog"
        title="Studio theme presets"
        className={`p-1.5 rounded-lg transition-colors shrink-0 cursor-pointer ${
          open
            ? 'text-zinc-950 dark:text-white bg-zinc-200/70 dark:bg-white/[0.1]'
            : 'text-zinc-500 dark:text-zinc-400 hover:text-zinc-950 dark:hover:text-white hover:bg-zinc-200/60 dark:hover:bg-white/[0.06]'
        }`}
      >
        <Palette className="w-3.5 h-3.5" />
      </button>

      <button
        type="button"
        onClick={() => selectMode(theme === 'dark' ? 'light' : 'dark')}
        aria-label="Toggle theme"
        title={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
        className="p-1.5 rounded-lg text-zinc-500 dark:text-zinc-400 hover:text-zinc-950 dark:hover:text-white hover:bg-zinc-200/60 dark:hover:bg-white/[0.06] transition-colors shrink-0 cursor-pointer"
      >
        {theme === 'dark' ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="Studio appearance"
          data-testid="theme-preset-popover"
          className="absolute bottom-full right-0 mb-2 w-[236px] rounded-2xl border border-zinc-200/90 dark:border-white/[0.12] bg-[var(--surface-elevated)] shadow-2xl shadow-black/25 dark:shadow-black/70 p-3 space-y-2.5 z-50"
        >
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-zinc-900 dark:text-zinc-100 whitespace-nowrap">
                Studio Theme
              </span>
              <span className="text-[10.5px] text-zinc-500 dark:text-zinc-400 whitespace-nowrap">
                {activeMode === 'system'
                  ? theme === 'dark'
                    ? 'Auto · Dark'
                    : 'Auto · Light'
                  : activeMode === 'dark'
                  ? 'Dark'
                  : 'Light'}
              </span>
            </div>
            <div className="grid grid-cols-3 gap-0.5 p-0.5 rounded-lg bg-[var(--surface-subtle)] border border-zinc-200/60 dark:border-white/[0.06]">
              <button
                type="button"
                data-testid="theme-mode-system-btn"
                aria-pressed={activeMode === 'system'}
                onClick={() => selectMode('system')}
                title="Follow system appearance"
                className={`inline-flex items-center justify-center gap-1 px-1.5 py-1 rounded-md text-[11px] font-medium transition-colors cursor-pointer ${
                  activeMode === 'system'
                    ? 'bg-[var(--surface-elevated)] text-zinc-900 dark:text-zinc-50 shadow-xs'
                    : 'text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200'
                }`}
              >
                <Monitor className="w-3 h-3 shrink-0" />
                <span>Auto</span>
              </button>
              <button
                type="button"
                data-testid="theme-mode-dark-btn"
                aria-pressed={activeMode === 'dark'}
                onClick={() => selectMode('dark')}
                className={`inline-flex items-center justify-center gap-1 px-1.5 py-1 rounded-md text-[11px] font-medium transition-colors cursor-pointer ${
                  activeMode === 'dark'
                    ? 'bg-[var(--surface-elevated)] text-zinc-900 dark:text-zinc-50 shadow-xs'
                    : 'text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200'
                }`}
              >
                <Moon className="w-3 h-3 shrink-0" />
                <span>Dark</span>
              </button>
              <button
                type="button"
                data-testid="theme-mode-light-btn"
                aria-pressed={activeMode === 'light'}
                onClick={() => selectMode('light')}
                className={`inline-flex items-center justify-center gap-1 px-1.5 py-1 rounded-md text-[11px] font-medium transition-colors cursor-pointer ${
                  activeMode === 'light'
                    ? 'bg-[var(--surface-elevated)] text-zinc-900 dark:text-zinc-50 shadow-xs'
                    : 'text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200'
                }`}
              >
                <Sun className="w-3 h-3 shrink-0" />
                <span>Light</span>
              </button>
            </div>
          </div>

          <div className="space-y-1.5">
            {STUDIO_THEME_PRESETS.map((item) => {
              const isSelected = preset === item.id;
              const swatches = theme === 'dark' ? item.darkSwatches : item.lightSwatches;
              return (
                <button
                  key={item.id}
                  type="button"
                  data-testid={`theme-preset-option-${item.id}`}
                  aria-pressed={isSelected}
                  onClick={() => onChangePreset(item.id)}
                  className={`w-full flex items-center gap-2.5 p-2 rounded-xl border text-left transition-colors cursor-pointer ${
                    isSelected
                      ? 'border-[var(--accent-border)] bg-[var(--accent-soft)]'
                      : 'border-transparent hover:bg-zinc-100/90 dark:hover:bg-white/[0.05]'
                  }`}
                >
                  <span
                    aria-hidden="true"
                    className="flex items-center shrink-0 rounded-lg overflow-hidden border border-black/10 dark:border-white/[0.14] w-9 h-6"
                  >
                    <span className="w-1/3 h-full" style={{ backgroundColor: swatches[0] }} />
                    <span className="w-1/3 h-full" style={{ backgroundColor: swatches[1] }} />
                    <span className="w-1/3 h-full" style={{ backgroundColor: swatches[2] }} />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-xs font-medium text-zinc-900 dark:text-zinc-100 truncate">
                      {item.name}
                    </span>
                    <span className="block text-[10.5px] text-zinc-500 dark:text-zinc-400 truncate">
                      {item.tagline}
                    </span>
                  </span>
                  {isSelected && (
                    <Check
                      className="w-3.5 h-3.5 shrink-0"
                      style={{ color: 'var(--accent-hex)' }}
                    />
                  )}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
};
