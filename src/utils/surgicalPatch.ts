import type { PatchHunk } from '../types/harness';

export interface HunkApplyResult {
  index: number;
  applied: boolean;
  matchType: 'exact' | 'whitespace_tolerant' | 'none';
  lineStart?: number;
  error?: string;
}

export interface PatchApplyResult {
  success: boolean;
  patchedContent: string;
  appliedCount: number;
  hunkResults: HunkApplyResult[];
}

/**
 * Parses <foundry_patch> contents into one or more SEARCH/REPLACE hunks:
 * <<<<<<< SEARCH
 * old code
 * =======
 * new code
 * >>>>>>> REPLACE
 */
export function parseSearchReplaceHunks(rawBlock: string): PatchHunk[] {
  const hunks: PatchHunk[] = [];
  const regex =
    /<<<<<<<\s*SEARCH\r?\n([\s\S]*?)\r?\n=======\r?\n([\s\S]*?)\r?\n>>>>>>>\s*REPLACE/g;

  let m: RegExpExecArray | null;
  while ((m = regex.exec(rawBlock)) !== null) {
    hunks.push({
      search: m[1],
      replace: m[2],
    });
  }

  // Fallback for shorter <<<< SEARCH / ==== / >>>> REPLACE markers
  if (hunks.length === 0) {
    const shortRegex =
      /<<<<\s*SEARCH\r?\n([\s\S]*?)\r?\n====\r?\n([\s\S]*?)\r?\n>>>>\s*REPLACE/g;
    while ((m = shortRegex.exec(rawBlock)) !== null) {
      hunks.push({
        search: m[1],
        replace: m[2],
      });
    }
  }

  return hunks;
}

function lineNumberAt(text: string, charIndex: number): number {
  return text.slice(0, charIndex).split('\n').length;
}

/**
 * Applies search/replace hunks to source content.
 * Uses exact substring matching first, then falls back to line-trimmed matching
 * to tolerate minor indentation differences from smaller local LLMs.
 */
export function applySurgicalPatch(
  originalContent: string,
  hunks: PatchHunk[]
): PatchApplyResult {
  let current = originalContent.replace(/\r\n/g, '\n');
  const hunkResults: HunkApplyResult[] = [];
  let appliedCount = 0;

  for (let idx = 0; idx < hunks.length; idx++) {
    const hunk = hunks[idx];
    const searchNorm = hunk.search.replace(/\r\n/g, '\n');
    const replaceNorm = hunk.replace.replace(/\r\n/g, '\n');

    if (!searchNorm && current === '') {
      current = replaceNorm;
      appliedCount++;
      hunkResults.push({ index: idx, applied: true, matchType: 'exact', lineStart: 1 });
      continue;
    }

    const exactIdx = current.indexOf(searchNorm);
    if (exactIdx !== -1) {
      const lineStart = lineNumberAt(current, exactIdx);
      current =
        current.slice(0, exactIdx) +
        replaceNorm +
        current.slice(exactIdx + searchNorm.length);
      appliedCount++;
      hunkResults.push({ index: idx, applied: true, matchType: 'exact', lineStart });
      continue;
    }

    // Fallback: line-by-line trimmed match (preserving surrounding lines)
    const srcLines = current.split('\n');
    const searchLines = searchNorm.split('\n');
    let matchedStart = -1;

    if (searchLines.length > 0) {
      for (let i = 0; i <= srcLines.length - searchLines.length; i++) {
        let allMatch = true;
        for (let j = 0; j < searchLines.length; j++) {
          if (srcLines[i + j].trim() !== searchLines[j].trim()) {
            allMatch = false;
            break;
          }
        }
        if (allMatch) {
          matchedStart = i;
          break;
        }
      }
    }

    if (matchedStart !== -1) {
      const replacementLines = replaceNorm.split('\n');
      const nextLines = [
        ...srcLines.slice(0, matchedStart),
        ...replacementLines,
        ...srcLines.slice(matchedStart + searchLines.length),
      ];
      current = nextLines.join('\n');
      appliedCount++;
      hunkResults.push({
        index: idx,
        applied: true,
        matchType: 'whitespace_tolerant',
        lineStart: matchedStart + 1,
      });
    } else {
      hunkResults.push({
        index: idx,
        applied: false,
        matchType: 'none',
        error: 'Search block did not match target file content',
      });
    }
  }

  return {
    success: hunks.length > 0 && appliedCount === hunks.length,
    patchedContent: current,
    appliedCount,
    hunkResults,
  };
}
