import type { DocumentPageSize } from './documentExport';

export interface PageDimensions {
  widthPx: number;
  heightPx: number;
  padX: number;
  padTop: number;
  padBottom: number;
  footerHeightPx: number;
  contentBudgetPx: number;
}

export interface PaginatableBlockMetrics {
  heightPx: number;
  forceBreakBefore?: boolean;
  keepWithNext?: boolean;
  isBreakMarkerOnly?: boolean;
}

const PAGE_SPECS: Record<DocumentPageSize, { maxWidthPx: number; aspectRatio: number }> = {
  // 8.5in x 11in at 96 DPI
  letter: { maxWidthPx: 816, aspectRatio: 11 / 8.5 },
  // 210mm x 297mm at 96 DPI
  a4: { maxWidthPx: 794, aspectRatio: 297 / 210 },
};

/**
 * Computes responsive, print-proportioned paper sheet dimensions and usable body height.
 */
export function getPageDimensions(
  pageSize: DocumentPageSize,
  availableWidthPx: number
): PageDimensions {
  const spec = PAGE_SPECS[pageSize] || PAGE_SPECS.letter;
  const clampedWidth = Math.max(
    320,
    Math.min(spec.maxWidthPx, Math.floor(availableWidthPx || spec.maxWidthPx))
  );
  const heightPx = Math.round(clampedWidth * spec.aspectRatio);
  const padX = Math.max(28, Math.round(clampedWidth * 0.088));
  const padTop = Math.max(32, Math.round(heightPx * 0.072));
  const padBottom = Math.max(28, Math.round(heightPx * 0.056));
  const footerHeightPx = 28;
  const contentBudgetPx = Math.max(220, heightPx - padTop - padBottom - footerHeightPx);

  return {
    widthPx: clampedWidth,
    heightPx,
    padX,
    padTop,
    padBottom,
    footerHeightPx,
    contentBudgetPx,
  };
}

/**
 * Groups sequential document blocks into discrete pages respecting:
 * - explicit page breaks (\newpage / \pagebreak)
 * - measured block heights vs. usable page body budget
 * - orphan heading prevention (keepWithNext)
 */
export function paginateBlocks(
  blocks: PaginatableBlockMetrics[],
  contentBudgetPx: number,
  blockGapPx = 12
): number[][] {
  if (blocks.length === 0) return [[]];

  const budget = Math.max(120, contentBudgetPx);
  const pages: number[][] = [];
  let currentPage: number[] = [];
  let usedHeight = 0;

  const commitPage = () => {
    if (currentPage.length > 0) {
      pages.push(currentPage);
      currentPage = [];
      usedHeight = 0;
    }
  };

  for (let i = 0; i < blocks.length; i += 1) {
    const block = blocks[i];
    const h = Math.max(0, block.heightPx);

    if (block.isBreakMarkerOnly) {
      commitPage();
      continue;
    }

    if (block.forceBreakBefore && currentPage.length > 0) {
      commitPage();
    }

    const gapBefore = currentPage.length > 0 ? blockGapPx : 0;

    // Prevent orphan headings at the very bottom of a page when heading + next block overflow
    if (block.keepWithNext && currentPage.length > 0 && i + 1 < blocks.length) {
      const next = blocks[i + 1];
      if (!next.isBreakMarkerOnly && !next.forceBreakBefore) {
        const pairHeight = gapBefore + h + blockGapPx + Math.min(Math.max(0, next.heightPx), 160);
        if (usedHeight + pairHeight > budget) {
          commitPage();
        }
      }
    }

    const effectiveGap = currentPage.length > 0 ? blockGapPx : 0;
    if (currentPage.length > 0 && usedHeight + effectiveGap + h > budget) {
      commitPage();
    }

    const finalGap = currentPage.length > 0 ? blockGapPx : 0;
    currentPage.push(i);
    usedHeight += finalGap + h;
  }

  commitPage();
  return pages.length > 0 ? pages : [[]];
}
