import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Brain, Check, ChevronDown, Eye, Search, Sparkles, X } from 'lucide-react';
import type { OllamaModelInfo } from '../types/harness';

export interface SettingsSelectOption {
  value: string;
  label: string;
  group?: string;
  meta?: string;
  description?: string;
  badge?: 'reasoning' | 'vision' | 'systemone';
  disabled?: boolean;
}

export interface SettingsSelectProps {
  id?: string;
  value: string;
  onChange: (value: string) => void;
  options: SettingsSelectOption[];
  placeholder?: string;
  ariaLabel?: string;
  testId?: string;
  mono?: boolean;
  compact?: boolean;
  searchable?: boolean;
  searchPlaceholder?: string;
  allowCustom?: boolean;
  customValuePrefix?: string;
  customLabelPrefix?: string;
  clearable?: boolean;
  clearLabel?: string;
  disabled?: boolean;
  className?: string;
}

export const SettingsSelect: React.FC<SettingsSelectProps> = ({
  id,
  value,
  onChange,
  options,
  placeholder = 'Select…',
  ariaLabel,
  testId,
  mono = false,
  compact = false,
  searchable = false,
  searchPlaceholder = 'Filter or type model tag…',
  allowCustom = false,
  customValuePrefix = '',
  customLabelPrefix = 'Use',
  clearable = false,
  clearLabel = 'Use active default',
  disabled = false,
  className = '',
}) => {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const [coords, setCoords] = useState<{
    top: number;
    left: number;
    width: number;
    openUp: boolean;
    maxHeight: number;
  } | null>(null);

  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const selectedOption = useMemo(
    () => options.find((opt) => opt.value === value) || null,
    [options, value]
  );

  const showSearch = searchable || allowCustom || options.length >= 9;

  const filteredOptions = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return options;
    return options.filter((opt) => {
      const hay = `${opt.label} ${opt.value} ${opt.group || ''} ${opt.meta || ''} ${opt.description || ''}`.toLowerCase();
      return hay.includes(q);
    });
  }, [options, query]);

  const trimmedQuery = query.trim();
  const customCandidateValue = trimmedQuery
    ? customValuePrefix && !trimmedQuery.startsWith(customValuePrefix)
      ? `${customValuePrefix}${trimmedQuery}`
      : trimmedQuery
    : '';
  const showCustomEntry =
    allowCustom &&
    Boolean(trimmedQuery) &&
    !options.some(
      (opt) =>
        opt.value.toLowerCase() === customCandidateValue.toLowerCase() ||
        opt.label.toLowerCase() === trimmedQuery.toLowerCase()
    );

  // Build flat selectable list for keyboard navigation
  const selectableItems = useMemo(() => {
    const items: Array<
      | { kind: 'clear'; value: string; label: string }
      | { kind: 'option'; option: SettingsSelectOption }
      | { kind: 'custom'; value: string; label: string }
    > = [];
    if (clearable && !trimmedQuery) {
      items.push({ kind: 'clear', value: '', label: clearLabel });
    }
    for (const opt of filteredOptions) {
      if (!opt.disabled) {
        items.push({ kind: 'option', option: opt });
      }
    }
    if (showCustomEntry) {
      items.push({
        kind: 'custom',
        value: customCandidateValue,
        label: trimmedQuery,
      });
    }
    return items;
  }, [clearable, clearLabel, filteredOptions, showCustomEntry, customCandidateValue, trimmedQuery]);

  const updatePosition = () => {
    const el = triggerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const viewportH = window.innerHeight;
    const viewportW = window.innerWidth;
    const spaceBelow = viewportH - rect.bottom - 12;
    const spaceAbove = rect.top - 12;
    const desiredHeight = Math.min(320, Math.max(180, options.length * 40 + (showSearch ? 52 : 16)));
    const openUp = spaceBelow < Math.min(220, desiredHeight) && spaceAbove > spaceBelow;
    const maxHeight = Math.max(150, Math.min(320, openUp ? spaceAbove - 8 : spaceBelow - 8));
    const width = Math.max(rect.width, compact ? 184 : 210);
    const clampedLeft = Math.min(Math.max(8, rect.left), Math.max(8, viewportW - width - 8));
    setCoords((prev) => {
      const next = {
        top: openUp ? rect.top - 6 : rect.bottom + 6,
        left: clampedLeft,
        width,
        openUp,
        maxHeight,
      };
      if (
        prev &&
        prev.top === next.top &&
        prev.left === next.left &&
        prev.width === next.width &&
        prev.openUp === next.openUp &&
        prev.maxHeight === next.maxHeight
      ) {
        return prev;
      }
      return next;
    });
  };

  useLayoutEffect(() => {
    if (!open) {
      setCoords(null);
      return;
    }
    updatePosition();
    const onResize = () => updatePosition();
    const onScroll = (e: Event) => {
      if (e.target instanceof Node && menuRef.current?.contains(e.target)) {
        return;
      }
      updatePosition();
    };
    window.addEventListener('resize', onResize);
    window.addEventListener('scroll', onScroll, true);
    return () => {
      window.removeEventListener('resize', onResize);
      window.removeEventListener('scroll', onScroll, true);
    };
  }, [open, options.length]);

  useEffect(() => {
    if (!open) return;
    const idx = selectableItems.findIndex((item) =>
      item.kind === 'option' ? item.option.value === value : item.value === value
    );
    setActiveIndex(idx >= 0 ? idx : 0);
  }, [open, query, value]);

  useEffect(() => {
    if (!open) return;
    const raf = requestAnimationFrame(() => {
      if (showSearch) {
        searchRef.current?.focus();
      }
    });
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        triggerRef.current?.contains(target) ||
        menuRef.current?.contains(target)
      ) {
        return;
      }
      setOpen(false);
      setQuery('');
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
        setQuery('');
        triggerRef.current?.focus();
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      cancelAnimationFrame(raf);
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown, true);
    };
  }, [open, showSearch]);

  useEffect(() => {
    if (!open) return;
    optionRefs.current[activeIndex]?.scrollIntoView({ block: 'nearest' });
  }, [open, activeIndex]);

  const commitValue = (nextVal: string) => {
    onChange(nextVal);
    setOpen(false);
    setQuery('');
    triggerRef.current?.focus();
  };

  const handleKeyNav = (e: React.KeyboardEvent) => {
    if (!open) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        setOpen(true);
      }
      return;
    }
    if (selectableItems.length === 0) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIndex((i) => (i + 1) % selectableItems.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIndex((i) => (i - 1 + selectableItems.length) % selectableItems.length);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const target = selectableItems[activeIndex] || selectableItems[0];
      if (!target) return;
      commitValue(target.kind === 'option' ? target.option.value : target.value);
    }
  };

  const displayLabel = selectedOption
    ? selectedOption.label
    : value
    ? customValuePrefix && value.startsWith(customValuePrefix)
      ? value.slice(customValuePrefix.length)
      : value
    : placeholder;

  const isPlaceholder = !selectedOption && !value;

  // Group filtered options while preserving insertion order
  const groupedRenderBlocks = useMemo(() => {
    const blocks: Array<{ group: string | null; items: Array<{ opt: SettingsSelectOption; flatIdx: number }> }> = [];
    const byGroup = new Map<string | null, Array<{ opt: SettingsSelectOption; flatIdx: number }>>();
    const clearOffset = clearable && !trimmedQuery ? 1 : 0;
    let enabledCounter = clearOffset;
    for (const opt of filteredOptions) {
      const flatIdx = opt.disabled ? -1 : enabledCounter++;
      const g = opt.group || null;
      if (!byGroup.has(g)) {
        const arr: Array<{ opt: SettingsSelectOption; flatIdx: number }> = [];
        byGroup.set(g, arr);
        blocks.push({ group: g, items: arr });
      }
      byGroup.get(g)!.push({ opt, flatIdx });
    }
    return blocks;
  }, [filteredOptions, clearable, trimmedQuery]);

  const customFlatIdx = selectableItems.length - 1;

  return (
    <div className={`relative ${className}`}>
      <button
        id={id}
        ref={triggerRef}
        type="button"
        disabled={disabled}
        data-testid={testId}
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => !disabled && setOpen((v) => !v)}
        onKeyDown={handleKeyNav}
        className={`w-full inline-flex items-center justify-between gap-2 text-left transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed focus:outline-none ${
          compact
            ? 'px-2.5 py-1.5 text-xs rounded-lg'
            : 'px-3 py-2 text-xs rounded-xl'
        } ${mono ? 'font-mono' : ''} bg-[var(--surface-panel)] border ${
          open
            ? 'border-zinc-400 dark:border-white/[0.28] ring-2 ring-zinc-900/[0.06] dark:ring-white/[0.06]'
            : 'border-zinc-200 dark:border-white/[0.1] hover:border-zinc-300 dark:hover:border-white/[0.18]'
        }`}
      >
        <span className="flex items-center gap-1.5 min-w-0 flex-1 truncate">
          <span
            className={`truncate ${
              isPlaceholder
                ? 'text-zinc-400 dark:text-zinc-500 font-sans'
                : 'text-zinc-900 dark:text-zinc-100'
            }`}
          >
            {displayLabel}
          </span>
          {selectedOption?.meta && !compact && (
            <span className="text-[10.5px] font-mono text-zinc-400 dark:text-zinc-500 shrink-0 tabular-nums">
              {selectedOption.meta}
            </span>
          )}
        </span>
        <span className="flex items-center gap-1 shrink-0">
          {clearable && value && !disabled && (
            <span
              role="button"
              tabIndex={-1}
              aria-label={`Clear ${ariaLabel || 'selection'}`}
              title="Reset to active default"
              onClick={(e) => {
                e.stopPropagation();
                onChange('');
              }}
              className="p-0.5 rounded-md text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-white/[0.08] transition-colors"
            >
              <X className="w-3 h-3" />
            </span>
          )}
          <ChevronDown
            className={`w-3.5 h-3.5 text-zinc-400 dark:text-zinc-500 transition-transform duration-150 ${
              open ? 'rotate-180 text-zinc-700 dark:text-zinc-300' : ''
            }`}
          />
        </span>
      </button>

      {open &&
        coords &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={menuRef}
            role="listbox"
            aria-label={ariaLabel || 'Options'}
            data-testid={testId ? `${testId}-listbox` : undefined}
            style={{
              position: 'fixed',
              top: coords.top,
              left: coords.left,
              width: coords.width,
              transform: coords.openUp ? 'translateY(-100%)' : undefined,
            }}
            className="z-[130] rounded-xl border border-zinc-200/95 dark:border-white/[0.12] bg-[var(--surface-elevated)] shadow-2xl shadow-black/15 dark:shadow-black/65 overflow-hidden"
          >
            {showSearch && (
              <div className="flex items-center gap-2 px-2.5 py-2 border-b border-zinc-200/75 dark:border-white/[0.07]">
                <Search className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
                <input
                  ref={searchRef}
                  type="text"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  onKeyDown={handleKeyNav}
                  placeholder={searchPlaceholder}
                  className="w-full bg-transparent text-xs text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 dark:placeholder:text-zinc-500 focus:outline-none"
                />
                {query && (
                  <button
                    type="button"
                    aria-label="Clear filter"
                    onClick={() => setQuery('')}
                    className="p-0.5 rounded text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200 cursor-pointer"
                  >
                    <X className="w-3 h-3" />
                  </button>
                )}
              </div>
            )}

            <div
              style={{ maxHeight: coords.maxHeight }}
              className="overflow-y-auto p-1 space-y-0.5"
            >
              {clearable && !trimmedQuery && (
                <button
                  ref={(el) => {
                    optionRefs.current[0] = el;
                  }}
                  type="button"
                  role="option"
                  aria-selected={!value}
                  onMouseEnter={() => setActiveIndex(0)}
                  onClick={() => commitValue('')}
                  className={`w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-xs text-left transition-colors cursor-pointer ${
                    activeIndex === 0
                      ? 'bg-zinc-100 dark:bg-white/[0.08] text-zinc-950 dark:text-zinc-50'
                      : 'text-zinc-500 dark:text-zinc-400 hover:bg-zinc-100/80 dark:hover:bg-white/[0.05]'
                  }`}
                >
                  <span className="truncate italic">{clearLabel}</span>
                  {!value && <Check className="w-3.5 h-3.5 text-zinc-900 dark:text-zinc-100 shrink-0" />}
                </button>
              )}

              {groupedRenderBlocks.map((block, bIdx) => (
                <div key={block.group || `ungrouped-${bIdx}`} className={bIdx > 0 || (clearable && !trimmedQuery) ? 'pt-1' : ''}>
                  {block.group && (
                    <div className="px-2.5 pt-1 pb-1 text-[10px] font-semibold uppercase tracking-wider text-zinc-400 dark:text-zinc-500 select-none">
                      {block.group}
                    </div>
                  )}
                  <div className="space-y-0.5">
                    {block.items.map(({ opt, flatIdx }) => {
                      const isSelected = opt.value === value;
                      const isActive = flatIdx === activeIndex;
                      return (
                        <button
                          key={`${opt.group || ''}:${opt.value}`}
                          ref={(el) => {
                            if (flatIdx >= 0) optionRefs.current[flatIdx] = el;
                          }}
                          type="button"
                          role="option"
                          disabled={opt.disabled}
                          aria-selected={isSelected}
                          onMouseEnter={() => flatIdx >= 0 && setActiveIndex(flatIdx)}
                          onClick={() => !opt.disabled && commitValue(opt.value)}
                          className={`w-full flex items-center justify-between gap-2.5 px-2.5 py-1.5 rounded-lg text-xs text-left transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                            isActive
                              ? 'bg-zinc-100 dark:bg-white/[0.08] text-zinc-950 dark:text-zinc-50'
                              : isSelected
                              ? 'bg-zinc-100/60 dark:bg-white/[0.05] text-zinc-950 dark:text-zinc-100'
                              : 'text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100/80 dark:hover:bg-white/[0.06]'
                          }`}
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5 min-w-0">
                              <span
                                className={`truncate ${mono ? 'font-mono' : ''} ${
                                  isSelected ? 'font-medium' : ''
                                }`}
                              >
                                {opt.label}
                              </span>
                              {opt.badge === 'reasoning' && (
                                <Brain className="w-3 h-3 text-indigo-500 dark:text-indigo-400 shrink-0" />
                              )}
                              {opt.badge === 'vision' && (
                                <Eye className="w-3 h-3 text-cyan-500 dark:text-cyan-400 shrink-0" />
                              )}
                              {opt.badge === 'systemone' && (
                                <Sparkles className="w-3 h-3 text-emerald-500 dark:text-emerald-400 shrink-0" />
                              )}
                            </div>
                            {opt.description && (
                              <div className="text-[10.5px] text-zinc-400 dark:text-zinc-500 truncate mt-0.5 font-sans">
                                {opt.description}
                              </div>
                            )}
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0">
                            {opt.meta && (
                              <span className="text-[10.5px] font-mono text-zinc-400 dark:text-zinc-500 tabular-nums">
                                {opt.meta}
                              </span>
                            )}
                            {isSelected && (
                              <Check className="w-3.5 h-3.5 text-zinc-900 dark:text-zinc-100 shrink-0" />
                            )}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}

              {showCustomEntry && (
                <div className="pt-1 mt-1 border-t border-zinc-200/70 dark:border-white/[0.07]">
                  <button
                    ref={(el) => {
                      optionRefs.current[customFlatIdx] = el;
                    }}
                    type="button"
                    role="option"
                    aria-selected={false}
                    onMouseEnter={() => setActiveIndex(customFlatIdx)}
                    onClick={() => commitValue(customCandidateValue)}
                    className={`w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-xs text-left transition-colors cursor-pointer ${
                      activeIndex === customFlatIdx
                        ? 'bg-zinc-100 dark:bg-white/[0.08] text-zinc-950 dark:text-zinc-50'
                        : 'text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100/80 dark:hover:bg-white/[0.06]'
                    }`}
                  >
                    <span className="truncate">
                      <span className="text-zinc-500 dark:text-zinc-400">{customLabelPrefix} </span>
                      <span className="font-mono font-medium">{trimmedQuery}</span>
                    </span>
                    <span className="text-[10px] text-zinc-400 dark:text-zinc-500 shrink-0">Enter</span>
                  </button>
                </div>
              )}

              {filteredOptions.length === 0 && !showCustomEntry && (
                <div className="px-2.5 py-3 text-center text-xs text-zinc-400 dark:text-zinc-500">
                  No matching options
                </div>
              )}
            </div>
          </div>,
          document.body
        )}
    </div>
  );
};

/**
 * Helper to convert installed Ollama models into rich `SettingsSelectOption` entries
 * for Local Specialist Lanes (`Coding`, `Reasoning`, `Fast`, `Vision`).
 */
export function buildLaneModelOptions(
  models: readonly OllamaModelInfo[],
  lane: 'coding' | 'reasoning' | 'fast' | 'vision'
): SettingsSelectOption[] {
  const recommendedRe =
    lane === 'coding'
      ? /coder|code|devstral|starcoder|codellama/i
      : lane === 'reasoning'
      ? /r1|qwq|gpt-oss|think|o1|o3/i
      : lane === 'vision'
      ? /llava|vl|vision|gemma3|minicpm|qwen2\.5vl|pixtral/i
      : /0\.5b|1b|1\.5b|2b|3b|4b|mini|nano|flash|haiku|small/i;

  const isRecommended = (m: OllamaModelInfo) => {
    if (lane === 'reasoning' && m.isReasoning) return true;
    if (lane === 'vision' && m.isVision) return true;
    return recommendedRe.test(m.name);
  };

  const sorted = [...models].sort((a, b) => {
    const aRec = isRecommended(a) ? 0 : 1;
    const bRec = isRecommended(b) ? 0 : 1;
    if (aRec !== bRec) return aRec - bRec;
    if (lane === 'fast') {
      return (a.sizeBytes || Infinity) - (b.sizeBytes || Infinity);
    }
    return a.name.localeCompare(b.name);
  });

  const hasRecommended = sorted.some(isRecommended);
  return sorted.map((m) => {
    const rec = isRecommended(m);
    return {
      value: m.name,
      label: m.name,
      group: hasRecommended ? (rec ? `Recommended for ${lane}` : 'Other installed models') : 'Installed models',
      meta: m.parameterSize || undefined,
      badge: m.isVision ? 'vision' : m.isReasoning ? 'reasoning' : undefined,
    };
  });
}
