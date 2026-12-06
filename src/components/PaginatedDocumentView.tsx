import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { DocumentPageSize } from '../utils/documentExport';
import {
  getPageDimensions,
  paginateBlocks,
  type PaginatableBlockMetrics,
} from '../utils/documentPagination';

export interface PaginatedBlockItem {
  key: string;
  node: React.ReactNode;
  keepWithNext?: boolean;
  forceBreakBefore?: boolean;
  isBreakMarkerOnly?: boolean;
}

interface PaginatedDocumentViewProps {
  items: PaginatedBlockItem[];
  pageSize: DocumentPageSize;
  variant: 'latex' | 'markdown';
  title: string;
  isStreaming: boolean;
  streamingLabel: string;
  testId?: string;
}

function pageGroupsEqual(a: number[][], b: number[][]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i].length !== b[i].length) return false;
    for (let j = 0; j < a[i].length; j += 1) {
      if (a[i][j] !== b[i][j]) return false;
    }
  }
  return true;
}

const BLOCK_GAP_PX = 14;

/**
 * Renders LaTeX or Markdown document blocks as discrete, print-proportioned Letter or A4
 * paper sheets with zero flicker during streaming.
 */
export const PaginatedDocumentView: React.FC<PaginatedDocumentViewProps> = ({
  items,
  pageSize,
  variant,
  title,
  isStreaming,
  streamingLabel,
  testId,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const measureRef = useRef<HTMLDivElement | null>(null);
  const [availableWidth, setAvailableWidth] = useState<number>(816);
  const [pageGroups, setPageGroups] = useState<number[][]>(() => [items.map((_, idx) => idx)]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const updateWidth = () => {
      const style = window.getComputedStyle(el);
      const padLeft = parseFloat(style.paddingLeft) || 0;
      const padRight = parseFloat(style.paddingRight) || 0;
      const inner = Math.max(320, el.clientWidth - padLeft - padRight);
      setAvailableWidth((prev) => (Math.abs(prev - inner) >= 2 ? inner : prev));
    };

    updateWidth();
    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(updateWidth);
      ro.observe(el);
      return () => ro.disconnect();
    }
    window.addEventListener('resize', updateWidth);
    return () => window.removeEventListener('resize', updateWidth);
  }, []);

  const dims = useMemo(
    () => getPageDimensions(pageSize, availableWidth),
    [pageSize, availableWidth]
  );

  useLayoutEffect(() => {
    const stage = measureRef.current;
    if (!stage || items.length === 0) {
      setPageGroups((prev) => (pageGroupsEqual(prev, [[]]) ? prev : [[]]));
      return;
    }

    const childNodes = stage.children;
    const metrics: PaginatableBlockMetrics[] = items.map((item, idx) => {
      if (item.isBreakMarkerOnly) {
        return { heightPx: 0, isBreakMarkerOnly: true };
      }
      const el = childNodes[idx] as HTMLElement | undefined;
      const heightPx = el ? Math.ceil(el.getBoundingClientRect().height) : 24;
      return {
        heightPx,
        keepWithNext: item.keepWithNext,
        forceBreakBefore: item.forceBreakBefore,
      };
    });

    const nextPages = paginateBlocks(metrics, dims.contentBudgetPx, BLOCK_GAP_PX);
    setPageGroups((prev) => (pageGroupsEqual(prev, nextPages) ? prev : nextPages));
  }, [items, dims.widthPx, dims.contentBudgetPx]);

  const fontStyle =
    variant === 'latex'
      ? {
          fontFamily:
            '"Computer Modern Serif", "Latin Modern Roman", Georgia, "Times New Roman", Times, serif',
        }
      : undefined;

  const textBaseClass =
    variant === 'latex'
      ? 'text-slate-900 text-[15px] leading-[1.65]'
      : 'text-slate-800 text-[14.5px] leading-[1.65]';

  const totalPages = pageGroups.length;

  return (
    <div
      ref={containerRef}
      data-testid="document-paper-preview"
      className="relative w-full h-full overflow-y-auto overflow-x-hidden p-5 sm:p-8 bg-slate-200/80 dark:bg-[#080A0F] flex flex-col items-center"
    >
      {/* Hidden synchronized measurement stage for exact zero-flicker pagination */}
      <div
        ref={measureRef}
        aria-hidden="true"
        style={{
          ...fontStyle,
          width: `${dims.widthPx}px`,
          paddingLeft: `${dims.padX}px`,
          paddingRight: `${dims.padX}px`,
        }}
        className={`pointer-events-none invisible fixed top-0 left-[-9999px] flex flex-col ${textBaseClass}`}
      >
        {items.map((item) => (
          <div key={`m-${item.key}`} className="w-full">
            {item.isBreakMarkerOnly ? null : item.node}
          </div>
        ))}
      </div>

      {/* Distinct paginated Letter / A4 paper sheets */}
      <div
        data-testid={testId}
        className="w-full flex flex-col items-center gap-6 pb-8"
      >
        {pageGroups.map((blockIndices, pageIdx) => {
          const isLastPage = pageIdx === totalPages - 1;
          return (
            <section
              key={`page-${pageIdx + 1}`}
              data-testid="document-page-sheet"
              data-page-number={pageIdx + 1}
              aria-label={`Page ${pageIdx + 1} of ${totalPages}`}
              style={{
                ...fontStyle,
                width: `${dims.widthPx}px`,
                minHeight: `${dims.heightPx}px`,
              }}
              className={`max-w-full shrink-0 bg-white rounded-[2px] shadow-md dark:shadow-black/45 border border-slate-300/85 dark:border-slate-800 flex flex-col justify-between ${textBaseClass}`}
            >
              <div
                style={{
                  paddingTop: `${dims.padTop}px`,
                  paddingLeft: `${dims.padX}px`,
                  paddingRight: `${dims.padX}px`,
                  gap: `${BLOCK_GAP_PX}px`,
                }}
                className="flex-1 flex flex-col"
              >
                {blockIndices.map((idx) => {
                  const item = items[idx];
                  if (!item || item.isBreakMarkerOnly) return null;
                  return (
                    <div key={item.key} className="w-full">
                      {item.node}
                    </div>
                  );
                })}

                {isLastPage && isStreaming && (
                  <div className="pt-1 text-xs font-mono text-blue-600">{streamingLabel}</div>
                )}
              </div>

              <footer
                style={{
                  paddingLeft: `${dims.padX}px`,
                  paddingRight: `${dims.padX}px`,
                  paddingBottom: `${Math.max(18, Math.round(dims.padBottom * 0.65))}px`,
                  paddingTop: '12px',
                }}
                className={`select-none text-[11.5px] text-slate-400 ${
                  variant === 'latex'
                    ? 'text-center'
                    : 'flex items-center justify-between font-sans'
                }`}
              >
                {variant === 'latex' ? (
                  <span className="tabular-nums text-slate-500">{pageIdx + 1}</span>
                ) : (
                  <>
                    <span className="truncate max-w-[70%]">{title || 'Document'}</span>
                    <span className="tabular-nums">
                      Page {pageIdx + 1} of {totalPages}
                    </span>
                  </>
                )}
              </footer>
            </section>
          );
        })}
      </div>
    </div>
  );
};
