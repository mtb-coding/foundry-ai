import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Crown,
  Download,
  Palette,
  Repeat,
  SkipBack,
  SkipForward,
} from 'lucide-react';
import type {
  ChessAnnotationColor,
  ChessboardOrientation,
  ChessboardRenderData,
  ChessboardTheme,
} from '../types/harness';
import { CHESS_PIECE_SHAPES, type ChessSvgPrimitive } from '../utils/chessPiecesSvg';
import {
  CHESS_ANNOTATION_COLORS,
  CHESSBOARD_THEME_ORDER,
  CHESSBOARD_THEMES,
  STANDARD_STARTING_FEN,
  computeArrowGeometry,
  computeMaterialBalance,
  coordsToSquare,
  detectPositionStatus,
  parseFen,
  renderChessboardSvg,
} from '../utils/chessboard';

const FILES = 'abcdefgh';
const BOARD_SIZE = 480;
const SQ_SIZE = BOARD_SIZE / 8;
const PIECE_SCALE = SQ_SIZE / 45;

export interface ChessboardCardProps {
  data: ChessboardRenderData;
  compact?: boolean;
}

function renderSvgPrimitive(p: ChessSvgPrimitive, key: number) {
  if (p.tag === 'path') {
    return (
      <path
        key={key}
        d={p.d}
        fill={p.fill}
        stroke={p.stroke}
        strokeWidth={p.strokeWidth}
        strokeLinecap={p.strokeLinecap}
        strokeLinejoin={p.strokeLinejoin}
        fillRule={p.fillRule}
      />
    );
  }
  if (p.tag === 'circle') {
    return (
      <circle
        key={key}
        cx={p.cx}
        cy={p.cy}
        r={p.r}
        fill={p.fill}
        stroke={p.stroke}
        strokeWidth={p.strokeWidth}
      />
    );
  }
  return (
    <rect
      key={key}
      x={p.x}
      y={p.y}
      width={p.width}
      height={p.height}
      rx={p.rx}
      fill={p.fill}
      stroke={p.stroke}
      strokeWidth={p.strokeWidth}
    />
  );
}

function slugifyTitle(title?: string): string {
  const base = (title || 'chessboard')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return base || 'chessboard';
}

export const ChessboardCard: React.FC<ChessboardCardProps> = ({ data, compact = false }) => {
  const gradId = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const checkGradientId = `cb-check-${gradId}`;
  const history = data.history && data.history.length > 1 ? data.history : null;
  const maxPly = history ? history.length - 1 : 0;

  const [plyIndex, setPlyIndex] = useState<number>(maxPly);
  const [orientation, setOrientation] = useState<ChessboardOrientation>(data.orientation || 'white');
  const [themeKey, setThemeKey] = useState<ChessboardTheme>(data.theme || 'classic');
  const [copiedKind, setCopiedKind] = useState<'fen' | 'pgn' | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const activeMoveRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    setPlyIndex(data.history && data.history.length > 1 ? data.history.length - 1 : 0);
    setOrientation(data.orientation || 'white');
    setThemeKey(data.theme || 'classic');
  }, [data.fen, data.orientation, data.theme, data.history?.length]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (activeMoveRef.current && typeof activeMoveRef.current.scrollIntoView === 'function') {
      activeMoveRef.current.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  }, [plyIndex]);

  const activeSnap = history ? history[Math.min(plyIndex, history.length - 1)] : null;
  const isFinalPly = !history || plyIndex === maxPly;
  const activeFen = activeSnap ? activeSnap.fen : data.fen;

  const parsedState = useMemo(() => {
    const res = parseFen(activeFen);
    if (res.ok) return res.state;
    const fallback = parseFen(STANDARD_STARTING_FEN);
    return (fallback as { ok: true; state: typeof res extends { ok: true; state: infer S } ? S : never }).state;
  }, [activeFen]);

  const initialMeta = useMemo(() => {
    const res = parseFen(data.initialFen || activeFen);
    return res.ok ? { turn: res.state.turn, fullmove: res.state.fullmove } : { turn: 'w' as const, fullmove: 1 };
  }, [data.initialFen, activeFen]);

  const statusInfo = useMemo(() => detectPositionStatus(parsedState), [parsedState]);
  const materialBalance = useMemo(() => computeMaterialBalance(parsedState.board), [parsedState.board]);

  const activeLastMove = activeSnap
    ? activeSnap.from && activeSnap.to
      ? { from: activeSnap.from, to: activeSnap.to }
      : undefined
    : data.lastMove;
  const activeInCheckSquare = activeSnap ? activeSnap.inCheckSquare : data.inCheckSquare ?? statusInfo.inCheckSquare;

  const theme = CHESSBOARD_THEMES[themeKey] || CHESSBOARD_THEMES.classic;

  const highlightMap = useMemo(() => {
    const map = new Map<string, ChessAnnotationColor>();
    if (isFinalPly && data.highlights) {
      for (const h of data.highlights) {
        map.set(h.square.toLowerCase(), h.color || 'amber');
      }
    }
    return map;
  }, [data.highlights, isFinalPly]);

  const moveRows = useMemo(() => {
    if (!history) return [];
    const rows: Array<{
      moveNumber: number;
      white?: { ply: number; san: string };
      black?: { ply: number; san: string };
    }> = [];
    let moveNum = initialMeta.fullmove;
    let turn: 'w' | 'b' = initialMeta.turn;
    for (let i = 1; i < history.length; i++) {
      const san = history[i].san;
      if (!san) continue;
      if (turn === 'w') {
        rows.push({ moveNumber: moveNum, white: { ply: i, san } });
        turn = 'b';
      } else {
        const last = rows[rows.length - 1];
        if (last && !last.black && last.moveNumber === moveNum) {
          last.black = { ply: i, san };
        } else {
          rows.push({ moveNumber: moveNum, black: { ply: i, san } });
        }
        turn = 'w';
        moveNum += 1;
      }
    }
    return rows;
  }, [history, initialMeta.fullmove, initialMeta.turn]);

  const flashCopied = (kind: 'fen' | 'pgn') => {
    setCopiedKind(kind);
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    copyTimerRef.current = setTimeout(() => setCopiedKind(null), 1600);
  };

  const handleCopy = async (kind: 'fen' | 'pgn') => {
    const text = kind === 'fen' ? activeFen : data.pgn || '';
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      flashCopied(kind);
    } catch {
      // Clipboard may be unavailable in restricted contexts.
    }
  };

  const handleDownloadSvg = () => {
    const svg = renderChessboardSvg(data, {
      fen: activeFen,
      orientation,
      theme: themeKey,
      lastMove: activeLastMove,
      inCheckSquare: activeInCheckSquare,
      showAnnotations: isFinalPly,
    });
    const blob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${slugifyTitle(data.title)}.svg`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const handleCycleTheme = () => {
    const idx = CHESSBOARD_THEME_ORDER.indexOf(themeKey);
    const next = CHESSBOARD_THEME_ORDER[(idx + 1) % CHESSBOARD_THEME_ORDER.length];
    setThemeKey(next);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (!history) return;
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      setPlyIndex((p) => Math.max(0, p - 1));
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      setPlyIndex((p) => Math.min(maxPly, p + 1));
    } else if (e.key === 'Home') {
      e.preventDefault();
      setPlyIndex(0);
    } else if (e.key === 'End') {
      e.preventDefault();
      setPlyIndex(maxPly);
    }
  };

  const isCheckmate = statusInfo.isCheckmate;
  const isCheck = Boolean(activeInCheckSquare) && !isCheckmate;
  const activeStatusLabel = activeSnap ? statusInfo.statusLabel : data.statusLabel || statusInfo.statusLabel;

  return (
    <div
      data-testid="chessboard-card"
      tabIndex={history ? 0 : undefined}
      onKeyDown={handleKeyDown}
      className="rounded-2xl border border-zinc-200/80 dark:border-white/[0.08] bg-[var(--surface-card)] overflow-hidden focus:outline-none focus:ring-2 focus:ring-[var(--accent-border)]"
    >
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 border-b border-zinc-200/70 dark:border-white/[0.06]">
        <div className="flex items-center gap-2 min-w-0">
          <Crown className="w-4 h-4 shrink-0" style={{ color: 'var(--accent-hex)' }} />
          <span className="text-xs font-semibold text-zinc-900 dark:text-zinc-100 truncate">
            {data.title || 'Chess Position'}
          </span>
          {activeStatusLabel && (
            <span
              data-testid="chessboard-status"
              className={`inline-flex items-center rounded-md px-1.5 py-0.5 text-[10.5px] font-medium whitespace-nowrap ${
                isCheckmate
                  ? 'bg-red-500/15 text-red-700 dark:text-red-300 border border-red-500/30'
                  : isCheck
                  ? 'bg-amber-500/15 text-amber-800 dark:text-amber-300 border border-amber-500/30'
                  : 'bg-zinc-200/70 dark:bg-white/[0.06] text-zinc-600 dark:text-zinc-300'
              }`}
            >
              {activeStatusLabel}
            </span>
          )}
          {materialBalance !== 0 && (
            <span
              data-testid="chessboard-material"
              title="Material balance (+ White ahead, - Black ahead)"
              className="inline-flex items-center rounded-md px-1.5 py-0.5 text-[10.5px] font-mono tabular-nums bg-zinc-100 dark:bg-white/[0.05] text-zinc-600 dark:text-zinc-300"
            >
              {materialBalance > 0 ? `+${materialBalance}` : materialBalance}
            </span>
          )}
        </div>

        {/* Toolbar */}
        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            data-testid="chessboard-flip-btn"
            onClick={() => setOrientation((o) => (o === 'white' ? 'black' : 'white'))}
            title={`Flip board (viewing from ${orientation})`}
            aria-label="Flip chessboard"
            className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium text-zinc-600 dark:text-zinc-300 hover:bg-zinc-200/70 dark:hover:bg-white/[0.08] transition-colors cursor-pointer"
          >
            <Repeat className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Flip</span>
          </button>
          <button
            type="button"
            data-testid="chessboard-theme-btn"
            onClick={handleCycleTheme}
            title={`Board theme: ${theme.label} (click to cycle)`}
            aria-label={`Cycle board theme (current: ${theme.label})`}
            className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium text-zinc-600 dark:text-zinc-300 hover:bg-zinc-200/70 dark:hover:bg-white/[0.08] transition-colors cursor-pointer"
          >
            <Palette className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">{theme.label}</span>
          </button>
          <button
            type="button"
            data-testid="chessboard-copy-fen-btn"
            onClick={() => void handleCopy('fen')}
            title="Copy active FEN"
            aria-label="Copy FEN"
            className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium text-zinc-600 dark:text-zinc-300 hover:bg-zinc-200/70 dark:hover:bg-white/[0.08] transition-colors cursor-pointer"
          >
            {copiedKind === 'fen' ? (
              <Check className="w-3.5 h-3.5 text-emerald-500" />
            ) : (
              <Copy className="w-3.5 h-3.5" />
            )}
            <span>FEN</span>
          </button>
          {data.pgn && (
            <button
              type="button"
              data-testid="chessboard-copy-pgn-btn"
              onClick={() => void handleCopy('pgn')}
              title="Copy PGN"
              aria-label="Copy PGN"
              className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium text-zinc-600 dark:text-zinc-300 hover:bg-zinc-200/70 dark:hover:bg-white/[0.08] transition-colors cursor-pointer"
            >
              {copiedKind === 'pgn' ? (
                <Check className="w-3.5 h-3.5 text-emerald-500" />
              ) : (
                <Copy className="w-3.5 h-3.5" />
              )}
              <span>PGN</span>
            </button>
          )}
          <button
            type="button"
            data-testid="chessboard-download-svg-btn"
            onClick={handleDownloadSvg}
            title="Download SVG"
            aria-label="Download chessboard SVG"
            className="inline-flex items-center gap-1 rounded-lg px-1.5 py-1 text-[11px] font-medium text-zinc-600 dark:text-zinc-300 hover:bg-zinc-200/70 dark:hover:bg-white/[0.08] transition-colors cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Board + optional move list */}
      <div className={`p-3.5 flex flex-col ${history && !compact ? 'sm:flex-row' : ''} gap-3.5 items-center sm:items-start`}>
        <div
          className={`w-full ${compact ? 'max-w-[300px]' : 'max-w-[380px]'} aspect-square rounded-xl overflow-hidden shadow-md ring-1 ring-black/15 dark:ring-white/10 shrink-0 select-none`}
        >
          <svg
            viewBox={`0 0 ${BOARD_SIZE} ${BOARD_SIZE}`}
            className="w-full h-full block"
            role="img"
            aria-label={data.title || 'Interactive chessboard'}
          >
            <defs>
              <radialGradient id={checkGradientId} cx="50%" cy="50%" r="50%">
                <stop offset="0%" stopColor="rgba(239,68,68,0.95)" />
                <stop offset="65%" stopColor="rgba(220,38,38,0.55)" />
                <stop offset="100%" stopColor="rgba(220,38,38,0)" />
              </radialGradient>
            </defs>

            {/* Squares & annotations */}
            {Array.from({ length: 64 }).map((_, idx) => {
              const dr = Math.floor(idx / 8);
              const dc = idx % 8;
              const boardRow = orientation === 'white' ? dr : 7 - dr;
              const boardCol = orientation === 'white' ? dc : 7 - dc;
              const squareName = coordsToSquare(boardRow, boardCol);
              const isLight = (boardRow + boardCol) % 2 === 0;
              const isLast = Boolean(
                activeLastMove &&
                  (activeLastMove.from === squareName || activeLastMove.to === squareName)
              );
              const fill = isLast
                ? isLight
                  ? theme.lastMoveLight
                  : theme.lastMoveDark
                : isLight
                ? theme.light
                : theme.dark;
              const hl = highlightMap.get(squareName);
              const labelColor = isLight ? theme.coordOnLight : theme.coordOnDark;
              const x = dc * SQ_SIZE;
              const y = dr * SQ_SIZE;

              return (
                <g key={squareName}>
                  <rect x={x} y={y} width={SQ_SIZE} height={SQ_SIZE} fill={fill} />
                  {hl && (
                    <rect
                      x={x}
                      y={y}
                      width={SQ_SIZE}
                      height={SQ_SIZE}
                      fill={CHESS_ANNOTATION_COLORS[hl].highlight}
                    />
                  )}
                  {activeInCheckSquare === squareName && (
                    <rect
                      x={x}
                      y={y}
                      width={SQ_SIZE}
                      height={SQ_SIZE}
                      fill={`url(#${checkGradientId})`}
                    />
                  )}
                  {dc === 0 && (
                    <text
                      x={x + 4}
                      y={y + 13}
                      fontFamily="ui-sans-serif, system-ui, sans-serif"
                      fontSize="10.5"
                      fontWeight="700"
                      fill={labelColor}
                    >
                      {8 - boardRow}
                    </text>
                  )}
                  {dr === 7 && (
                    <text
                      x={x + SQ_SIZE - 4}
                      y={y + SQ_SIZE - 5}
                      textAnchor="end"
                      fontFamily="ui-sans-serif, system-ui, sans-serif"
                      fontSize="10.5"
                      fontWeight="700"
                      fill={labelColor}
                    >
                      {FILES[boardCol]}
                    </text>
                  )}
                </g>
              );
            })}

            {/* Pieces */}
            {Array.from({ length: 64 }).map((_, idx) => {
              const dr = Math.floor(idx / 8);
              const dc = idx % 8;
              const boardRow = orientation === 'white' ? dr : 7 - dr;
              const boardCol = orientation === 'white' ? dc : 7 - dc;
              const piece = parsedState.board[boardRow][boardCol];
              if (!piece) return null;
              const x = dc * SQ_SIZE;
              const y = dr * SQ_SIZE;
              return (
                <g
                  key={`p-${boardRow}-${boardCol}`}
                  transform={`translate(${x},${y}) scale(${PIECE_SCALE})`}
                >
                  {CHESS_PIECE_SHAPES[piece].map((prim, pIdx) => renderSvgPrimitive(prim, pIdx))}
                </g>
              );
            })}

            {/* Arrows (shown on final position) */}
            {isFinalPly &&
              data.arrows &&
              data.arrows.map((arrow, idx) => {
                const geom = computeArrowGeometry(arrow.from, arrow.to, orientation, SQ_SIZE);
                if (!geom) return null;
                const color = CHESS_ANNOTATION_COLORS[arrow.color || 'amber'].arrow;
                return (
                  <g key={`arr-${idx}-${arrow.from}-${arrow.to}`} pointerEvents="none">
                    <line
                      x1={geom.lineX1}
                      y1={geom.lineY1}
                      x2={geom.lineX2}
                      y2={geom.lineY2}
                      stroke={color}
                      strokeWidth={SQ_SIZE * 0.145}
                      strokeLinecap="round"
                    />
                    <polygon points={geom.headPoints} fill={color} />
                  </g>
                );
              })}
          </svg>
        </div>

        {/* Move Playback Panel */}
        {history && (
          <div className="w-full sm:flex-1 min-w-0 flex flex-col gap-2 self-stretch justify-between">
            <div className="rounded-xl border border-zinc-200/70 dark:border-white/[0.06] bg-zinc-50/70 dark:bg-black/20 p-2 max-h-[290px] overflow-y-auto">
              <div className="space-y-0.5 text-xs font-mono tabular-nums">
                {moveRows.map((row) => (
                  <div
                    key={row.moveNumber}
                    className="grid grid-cols-[2.25rem_1fr_1fr] items-center gap-1"
                  >
                    <span className="text-[11px] text-zinc-400 dark:text-zinc-500 text-right pr-1">
                      {row.moveNumber}.
                    </span>
                    {row.white ? (
                      <button
                        type="button"
                        ref={plyIndex === row.white.ply ? activeMoveRef : undefined}
                        onClick={() => setPlyIndex(row.white!.ply)}
                        className={`text-left px-2 py-0.5 rounded-md transition-colors cursor-pointer ${
                          plyIndex === row.white.ply
                            ? 'bg-[var(--accent-soft)] text-zinc-950 dark:text-zinc-50 font-semibold ring-1 ring-[var(--accent-border)]/70'
                            : 'text-zinc-700 dark:text-zinc-200 hover:bg-zinc-200/60 dark:hover:bg-white/[0.06]'
                        }`}
                      >
                        {row.white.san}
                      </button>
                    ) : (
                      <span className="px-2 py-0.5 text-zinc-300 dark:text-zinc-600">…</span>
                    )}
                    {row.black ? (
                      <button
                        type="button"
                        ref={plyIndex === row.black.ply ? activeMoveRef : undefined}
                        onClick={() => setPlyIndex(row.black!.ply)}
                        className={`text-left px-2 py-0.5 rounded-md transition-colors cursor-pointer ${
                          plyIndex === row.black.ply
                            ? 'bg-[var(--accent-soft)] text-zinc-950 dark:text-zinc-50 font-semibold ring-1 ring-[var(--accent-border)]/70'
                            : 'text-zinc-700 dark:text-zinc-200 hover:bg-zinc-200/60 dark:hover:bg-white/[0.06]'
                        }`}
                      >
                        {row.black.san}
                      </button>
                    ) : (
                      <span />
                    )}
                  </div>
                ))}
              </div>
            </div>

            <div className="flex items-center justify-between gap-2">
              <div className="inline-flex items-center gap-1 rounded-xl border border-zinc-200/80 dark:border-white/[0.08] bg-white/70 dark:bg-white/[0.03] p-1">
                <button
                  type="button"
                  data-testid="chessboard-first-btn"
                  disabled={plyIndex === 0}
                  onClick={() => setPlyIndex(0)}
                  aria-label="First position"
                  title="Start (Home)"
                  className="p-1 rounded-lg text-zinc-600 dark:text-zinc-300 hover:bg-zinc-200/70 dark:hover:bg-white/[0.08] disabled:opacity-35 disabled:cursor-not-allowed cursor-pointer"
                >
                  <SkipBack className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  data-testid="chessboard-prev-btn"
                  disabled={plyIndex === 0}
                  onClick={() => setPlyIndex((p) => Math.max(0, p - 1))}
                  aria-label="Previous move"
                  title="Previous move (←)"
                  className="p-1 rounded-lg text-zinc-600 dark:text-zinc-300 hover:bg-zinc-200/70 dark:hover:bg-white/[0.08] disabled:opacity-35 disabled:cursor-not-allowed cursor-pointer"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  data-testid="chessboard-next-btn"
                  disabled={plyIndex === maxPly}
                  onClick={() => setPlyIndex((p) => Math.min(maxPly, p + 1))}
                  aria-label="Next move"
                  title="Next move (→)"
                  className="p-1 rounded-lg text-zinc-600 dark:text-zinc-300 hover:bg-zinc-200/70 dark:hover:bg-white/[0.08] disabled:opacity-35 disabled:cursor-not-allowed cursor-pointer"
                >
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  data-testid="chessboard-last-btn"
                  disabled={plyIndex === maxPly}
                  onClick={() => setPlyIndex(maxPly)}
                  aria-label="Last position"
                  title="End (End)"
                  className="p-1 rounded-lg text-zinc-600 dark:text-zinc-300 hover:bg-zinc-200/70 dark:hover:bg-white/[0.08] disabled:opacity-35 disabled:cursor-not-allowed cursor-pointer"
                >
                  <SkipForward className="w-3.5 h-3.5" />
                </button>
              </div>
              <span
                data-testid="chessboard-ply-counter"
                className="text-[11px] font-mono tabular-nums text-zinc-500 dark:text-zinc-400"
              >
                {plyIndex} / {maxPly}
              </span>
            </div>
          </div>
        )}
      </div>

      {data.caption && (
        <div className="px-3.5 py-2.5 border-t border-zinc-200/70 dark:border-white/[0.06] text-xs text-zinc-600 dark:text-zinc-300 leading-relaxed">
          {data.caption}
        </div>
      )}
    </div>
  );
};
