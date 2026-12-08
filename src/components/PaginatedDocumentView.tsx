import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { DocumentPageSize } from '../utils/documentExport';
import {
  getPageDimensions,
  paginateBlocks,
  type PaginatableBlockMetrics,
} from '../utils/documentPagination';

export type DocumentZoomMode = 'fit' | 0.75 | 1 | 1.25 | 1.5;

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
  zoom?: DocumentZoomMode;
  jumpRequest?: { page: number; nonce: number } | null;
  onPaginationChange?: (info: { currentPage: number; totalPages: number }) => void;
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
 * paper sheets with zero flicker during streaming, optional zoom scaling, and page jump tracking.
 */
export const PaginatedDocumentView: React.FC<PaginatedDocumentViewProps> = ({
  items,
  pageSize,
  variant,
  title,
  isStreaming,
  streamingLabel,
  testId,
  zoom = 'fit',
  jumpRequest = null,
  onPaginationChange,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const measureRef = useRef<HTMLDivElement | null>(null);
  const pageRefs = useRef<Record<number, HTMLElement | null>>({});
  const [availableWidth, setAvailableWidth] = useState<number>(816);
  const [pageGroups, setPageGroups] = useState<number[][]>(() => [items.map((_, idx) => idx)]);
  const [currentPage, setCurrentPage] = useState<number>(1);
  const [sheetHeights, setSheetHeights] = useState<Record<number, number>>({});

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

  const zoomScale = zoom === 'fit' ? 1 : zoom;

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

  // Measure natural rendered sheet heights when zoomed so scaled wrappers have exact scroll bounds
  useLayoutEffect(() => {
    if (zoomScale === 1) return;
    const next: Record<number, number> = {};
    pageGroups.forEach((_, idx) => {
      const el = pageRefs.current[idx + 1];
      if (el) {
        next[idx + 1] = Math.max(dims.heightPx, Math.ceil(el.offsetHeight));
      }
    });
    setSheetHeights((prev) => {
      const prevKeys = Object.keys(prev);
      const nextKeys = Object.keys(next);
      if (
        prevKeys.length === nextKeys.length &&
        nextKeys.every((k) => prev[Number(k)] === next[Number(k)])
      ) {
        return prev;
      }
      return next;
    });
  }, [pageGroups, zoomScale, dims.heightPx, dims.widthPx]);

  const totalPages = pageGroups.length;

  useEffect(() => {
    setCurrentPage((prev) => Math.min(Math.max(1, prev), Math.max(1, totalPages)));
  }, [totalPages]);

  useEffect(() => {
    onPaginationChange?.({ currentPage, totalPages });
  }, [currentPage, totalPages, onPaginationChange]);

  // Update active page indicator on scroll
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const handleScroll = () => {
      const containerRect = container.getBoundingClientRect();
      const probeY = containerRect.top + containerRect.height * 0.35;
      let bestPage = 1;
      let bestDist = Infinity;

      for (let p = 1; p <= totalPages; p += 1) {
        const el = pageRefs.current[p];
        if (!el) continue;
        const r = el.getBoundingClientRect();
        if (r.top <= probeY && r.bottom >= probeY) {
          bestPage = p;
          bestDist = 0;
          break;
        }
        const dist = Math.min(Math.abs(r.top - probeY), Math.abs(r.bottom - probeY));
        if (dist < bestDist) {
          bestDist = dist;
          bestPage = p;
        }
      }
      setCurrentPage((prev) => (prev === bestPage ? prev : bestPage));
    };

    container.addEventListener('scroll', handleScroll, { passive: true });
    return () => container.removeEventListener('scroll', handleScroll);
  }, [totalPages]);

  // Smooth jump to requested page number
  useEffect(() => {
    if (!jumpRequest) return;
    const clamped = Math.min(Math.max(1, jumpRequest.page), totalPages);
    const target = pageRefs.current[clamped];
    const container = containerRef.current;
    if (target && container) {
      const containerRect = container.getBoundingClientRect();
      const targetRect = target.getBoundingClientRect();
      const topOffset = targetRect.top - containerRect.top + container.scrollTop - 20;
      container.scrollTo({ top: Math.max(0, topOffset), behavior: 'smooth' });
      setCurrentPage(clamped);
    }
  }, [jumpRequest, totalPages]);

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

  return (
    <div
      ref={containerRef}
      data-testid="document-paper-preview"
      className="relative w-full h-full overflow-auto p-5 sm:p-8 bg-zinc-200/80 dark:bg-[#09090B] flex flex-col items-center"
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
        className="w-full flex flex-col items-start gap-6 pb-8"
      >
        {pageGroups.map((blockIndices, pageIdx) => {
          const pageNum = pageIdx + 1;
          const isLastPage = pageIdx === totalPages - 1;
          const naturalHeight = sheetHeights[pageNum] ?? dims.heightPx;
          const scaledWidth = Math.round(dims.widthPx * zoomScale);
          const scaledHeight = Math.round(naturalHeight * zoomScale);

          const sheetNode = (
            <section
              ref={(el) => {
                pageRefs.current[pageNum] = el;
              }}
              key={`page-${pageNum}`}
              data-testid="document-page-sheet"
              data-page-number={pageNum}
              aria-label={`Page ${pageNum} of ${totalPages}`}
              style={{
                ...fontStyle,
                width: `${dims.widthPx}px`,
                minHeight: `${dims.heightPx}px`,
                ...(zoomScale !== 1
                  ? {
                      transform: `scale(${zoomScale})`,
                      transformOrigin: 'top left',
                    }
                  : {}),
              }}
              className={`max-w-none shrink-0 bg-white rounded-[2px] shadow-md dark:shadow-black/45 border border-zinc-300/85 dark:border-white/[0.08] flex flex-col justify-between ${
                zoomScale === 1 ? 'mx-auto' : ''
              } ${textBaseClass}`}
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
                  <span className="tabular-nums text-slate-500">{pageNum}</span>
                ) : (
                  <>
                    <span className="truncate max-w-[70%]">{title || 'Document'}</span>
                    <span className="tabular-nums">
                      Page {pageNum} of {totalPages}
                    </span>
                  </>
                )}
              </footer>
            </section>
          );

          if (zoomScale === 1) {
            return sheetNode;
          }

          return (
            <div
              key={`page-wrap-${pageNum}`}
              style={{
                width: `${scaledWidth}px`,
                minHeight: `${scaledHeight}px`,
              }}
              className="shrink-0 relative mx-auto"
            >
              {sheetNode}
            </div>
          );
        })}
      </div>
    </div>
  );
};
