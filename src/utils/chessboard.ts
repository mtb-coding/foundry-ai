import type {
  ChessAnnotationColor,
  ChessboardArrow,
  ChessboardHighlight,
  ChessboardOrientation,
  ChessboardPlySnapshot,
  ChessboardRenderData,
  ChessboardTheme,
} from '../types/harness';
import { type ChessPieceCode, serializeChessPieceSvg } from './chessPiecesSvg';

export const STANDARD_STARTING_FEN =
  'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

export const CHESSBOARD_THEME_ORDER: readonly ChessboardTheme[] = [
  'classic',
  'walnut',
  'slate',
  'emerald',
];

export const CHESSBOARD_THEMES: Record<
  ChessboardTheme,
  {
    label: string;
    light: string;
    dark: string;
    lastMoveLight: string;
    lastMoveDark: string;
    coordOnLight: string;
    coordOnDark: string;
  }
> = {
  classic: {
    label: 'Classic',
    light: '#f0d9b5',
    dark: '#b58863',
    lastMoveLight: '#f6ea7c',
    lastMoveDark: '#c5b84b',
    coordOnLight: '#8c6544',
    coordOnDark: '#f5e6cf',
  },
  walnut: {
    label: 'Walnut',
    light: '#ebdcc4',
    dark: '#8d6748',
    lastMoveLight: '#e6d37a',
    lastMoveDark: '#b29b45',
    coordOnLight: '#6e4e34',
    coordOnDark: '#f2e6d5',
  },
  slate: {
    label: 'Slate',
    light: '#dee3e6',
    dark: '#8ca2ad',
    lastMoveLight: '#bdd8e6',
    lastMoveDark: '#6b9ab0',
    coordOnLight: '#5a6f7a',
    coordOnDark: '#eef3f5',
  },
  emerald: {
    label: 'Emerald',
    light: '#eeeed2',
    dark: '#769656',
    lastMoveLight: '#f6f67e',
    lastMoveDark: '#baca44',
    coordOnLight: '#5c783f',
    coordOnDark: '#f4f5df',
  },
};

export const CHESS_ANNOTATION_COLORS: Record<
  ChessAnnotationColor,
  { arrow: string; highlight: string }
> = {
  amber: { arrow: 'rgba(245, 158, 11, 0.88)', highlight: 'rgba(245, 158, 11, 0.42)' },
  green: { arrow: 'rgba(34, 197, 94, 0.88)', highlight: 'rgba(34, 197, 94, 0.40)' },
  red: { arrow: 'rgba(239, 68, 68, 0.88)', highlight: 'rgba(239, 68, 68, 0.42)' },
  blue: { arrow: 'rgba(59, 130, 246, 0.88)', highlight: 'rgba(59, 130, 246, 0.40)' },
};

const FILES = 'abcdefgh';
const PIECE_VALUES: Record<string, number> = {
  p: 1,
  n: 3,
  b: 3,
  r: 5,
  q: 9,
  k: 0,
};
const MAX_PLIES = 400;
const MAX_ARROWS = 20;
const MAX_HIGHLIGHTS = 64;

export type ChessColor = 'w' | 'b';

export interface ParsedChessState {
  /** 8x8 matrix indexed [row][col], where row 0 = rank 8 and col 0 = file a. */
  board: Array<Array<ChessPieceCode | null>>;
  turn: ChessColor;
  castling: { K: boolean; Q: boolean; k: boolean; q: boolean };
  enPassant: string | null;
  halfmove: number;
  fullmove: number;
}

export interface LegalChessMove {
  fromRow: number;
  fromCol: number;
  toRow: number;
  toCol: number;
  from: string;
  to: string;
  piece: ChessPieceCode;
  captured: ChessPieceCode | null;
  promotion?: 'Q' | 'R' | 'B' | 'N' | 'q' | 'r' | 'b' | 'n';
  isEnPassant?: boolean;
  isCastleKingside?: boolean;
  isCastleQueenside?: boolean;
  uci: string;
}

function isWhitePiece(p: ChessPieceCode | null): boolean {
  return p !== null && p === p.toUpperCase();
}

function pieceColor(p: ChessPieceCode): ChessColor {
  return p === p.toUpperCase() ? 'w' : 'b';
}

function enemyColor(c: ChessColor): ChessColor {
  return c === 'w' ? 'b' : 'w';
}

export function squareToCoords(sq: string): { row: number; col: number } | null {
  const clean = sq.trim().toLowerCase();
  if (!/^[a-h][1-8]$/.test(clean)) return null;
  const col = FILES.indexOf(clean[0]);
  const rank = Number.parseInt(clean[1], 10);
  return { row: 8 - rank, col };
}

export function coordsToSquare(row: number, col: number): string {
  return `${FILES[col]}${8 - row}`;
}

function cloneBoard(
  board: Array<Array<ChessPieceCode | null>>
): Array<Array<ChessPieceCode | null>> {
  return board.map((r) => r.slice());
}

function isValidPieceChar(ch: string): ch is ChessPieceCode {
  return /^[PNBRQKpnbrqk]$/.test(ch);
}

/**
 * Parses a full 6-field FEN or tolerant 1–5 field FEN into board state.
 */
export function parseFen(
  rawFen: string
): { ok: true; state: ParsedChessState } | { ok: false; error: string } {
  const trimmed = (rawFen || '').trim().replace(/\s+/g, ' ');
  if (!trimmed) {
    return { ok: false, error: 'FEN string is empty.' };
  }
  const fields = trimmed.split(' ');
  if (fields.length > 6) {
    return { ok: false, error: `Invalid FEN: expected 1-6 space-separated fields, got ${fields.length}.` };
  }

  const placement = fields[0];
  const rankStrings = placement.split('/');
  if (rankStrings.length !== 8) {
    return {
      ok: false,
      error: `Invalid FEN placement: expected 8 ranks separated by "/", got ${rankStrings.length}.`,
    };
  }

  const board: Array<Array<ChessPieceCode | null>> = [];
  for (let r = 0; r < 8; r++) {
    const rankStr = rankStrings[r];
    const row: Array<ChessPieceCode | null> = [];
    for (let i = 0; i < rankStr.length; i++) {
      const ch = rankStr[i];
      if (ch >= '1' && ch <= '8') {
        const count = Number.parseInt(ch, 10);
        for (let k = 0; k < count; k++) row.push(null);
      } else if (isValidPieceChar(ch)) {
        row.push(ch);
      } else {
        return {
          ok: false,
          error: `Invalid FEN character "${ch}" on rank ${8 - r}.`,
        };
      }
    }
    if (row.length !== 8) {
      return {
        ok: false,
        error: `Invalid FEN rank ${8 - r} ("${rankStr}"): expected 8 squares, got ${row.length}.`,
      };
    }
    board.push(row);
  }

  let turn: ChessColor = 'w';
  if (fields.length >= 2) {
    const t = fields[1].toLowerCase();
    if (t !== 'w' && t !== 'b') {
      return { ok: false, error: `Invalid FEN side to move "${fields[1]}": expected "w" or "b".` };
    }
    turn = t;
  }

  const castling = { K: false, Q: false, k: false, q: false };
  if (fields.length >= 3) {
    const c = fields[2];
    if (c !== '-') {
      if (!/^[KQkq]+$/.test(c)) {
        return {
          ok: false,
          error: `Invalid FEN castling field "${c}": expected "-" or subset of "KQkq".`,
        };
      }
      if (c.includes('K')) castling.K = true;
      if (c.includes('Q')) castling.Q = true;
      if (c.includes('k')) castling.k = true;
      if (c.includes('q')) castling.q = true;
    }
  } else {
    // Infer sensible castling rights only when king & rook sit on home squares.
    if (board[7][4] === 'K' && board[7][7] === 'R') castling.K = true;
    if (board[7][4] === 'K' && board[7][0] === 'R') castling.Q = true;
    if (board[0][4] === 'k' && board[0][7] === 'r') castling.k = true;
    if (board[0][4] === 'k' && board[0][0] === 'r') castling.q = true;
  }

  let enPassant: string | null = null;
  if (fields.length >= 4) {
    const ep = fields[3];
    if (ep !== '-') {
      if (!/^[a-h][36]$/.test(ep)) {
        return {
          ok: false,
          error: `Invalid FEN en passant square "${ep}": expected "-" or a square on rank 3 or 6.`,
        };
      }
      enPassant = ep;
    }
  }

  let halfmove = 0;
  if (fields.length >= 5) {
    const hm = Number.parseInt(fields[4], 10);
    if (!Number.isFinite(hm) || hm < 0) {
      return { ok: false, error: `Invalid FEN halfmove clock "${fields[4]}".` };
    }
    halfmove = hm;
  }

  let fullmove = 1;
  if (fields.length >= 6) {
    const fm = Number.parseInt(fields[5], 10);
    if (!Number.isFinite(fm) || fm < 1) {
      return { ok: false, error: `Invalid FEN fullmove number "${fields[5]}".` };
    }
    fullmove = fm;
  }

  return { ok: true, state: { board, turn, castling, enPassant, halfmove, fullmove } };
}

export function serializeFen(state: ParsedChessState): string {
  const rankStrings: string[] = [];
  for (let r = 0; r < 8; r++) {
    let empty = 0;
    let rank = '';
    for (let c = 0; c < 8; c++) {
      const p = state.board[r][c];
      if (!p) {
        empty += 1;
      } else {
        if (empty > 0) {
          rank += String(empty);
          empty = 0;
        }
        rank += p;
      }
    }
    if (empty > 0) rank += String(empty);
    rankStrings.push(rank);
  }
  let castling = '';
  if (state.castling.K) castling += 'K';
  if (state.castling.Q) castling += 'Q';
  if (state.castling.k) castling += 'k';
  if (state.castling.q) castling += 'q';
  return `${rankStrings.join('/')} ${state.turn} ${castling || '-'} ${state.enPassant || '-'} ${state.halfmove} ${state.fullmove}`;
}

export function computeMaterialBalance(board: Array<Array<ChessPieceCode | null>>): number {
  let balance = 0;
  for (let r = 0; r < 8; r++) {
    for (let c = 0; c < 8; c++) {
      const p = board[r][c];
      if (!p) continue;
      const val = PIECE_VALUES[p.toLowerCase()] || 0;
      balance += isWhitePiece(p) ? val : -val;
    }
  }
  return balance;
}

export function findKingSquare(
  board: Array<Array<ChessPieceCode | null>>,
  color: ChessColor
): { row: number; col: number } | null {
  const target: ChessPieceCode = color === 'w' ? 'K' : 'k';
  for (let r = 0; r < 8; r++) {
    for (let c = 0; c < 8; c++) {
      if (board[r][c] === target) return { row: r, col: c };
    }
  }
  return null;
}

const KNIGHT_DELTAS = [
  [-2, -1],
  [-2, 1],
  [-1, -2],
  [-1, 2],
  [1, -2],
  [1, 2],
  [2, -1],
  [2, 1],
] as const;

const BISHOP_DIRS = [
  [-1, -1],
  [-1, 1],
  [1, -1],
  [1, 1],
] as const;

const ROOK_DIRS = [
  [-1, 0],
  [1, 0],
  [0, -1],
  [0, 1],
] as const;

function inBounds(r: number, c: number): boolean {
  return r >= 0 && r < 8 && c >= 0 && c < 8;
}

export function isSquareAttacked(
  board: Array<Array<ChessPieceCode | null>>,
  targetRow: number,
  targetCol: number,
  byColor: ChessColor
): boolean {
  // Pawns
  const pawnDir = byColor === 'w' ? 1 : -1;
  const pawnChar: ChessPieceCode = byColor === 'w' ? 'P' : 'p';
  for (const dc of [-1, 1]) {
    const pr = targetRow + pawnDir;
    const pc = targetCol + dc;
    if (inBounds(pr, pc) && board[pr][pc] === pawnChar) return true;
  }

  // Knights
  const knightChar: ChessPieceCode = byColor === 'w' ? 'N' : 'n';
  for (const [dr, dc] of KNIGHT_DELTAS) {
    const nr = targetRow + dr;
    const nc = targetCol + dc;
    if (inBounds(nr, nc) && board[nr][nc] === knightChar) return true;
  }

  // Kings
  const kingChar: ChessPieceCode = byColor === 'w' ? 'K' : 'k';
  for (let dr = -1; dr <= 1; dr++) {
    for (let dc = -1; dc <= 1; dc++) {
      if (dr === 0 && dc === 0) continue;
      const kr = targetRow + dr;
      const kc = targetCol + dc;
      if (inBounds(kr, kc) && board[kr][kc] === kingChar) return true;
    }
  }

  // Diagonals (bishops / queens)
  const bishopChar: ChessPieceCode = byColor === 'w' ? 'B' : 'b';
  const queenChar: ChessPieceCode = byColor === 'w' ? 'Q' : 'q';
  for (const [dr, dc] of BISHOP_DIRS) {
    let r = targetRow + dr;
    let c = targetCol + dc;
    while (inBounds(r, c)) {
      const p = board[r][c];
      if (p) {
        if (p === bishopChar || p === queenChar) return true;
        break;
      }
      r += dr;
      c += dc;
    }
  }

  // Files & ranks (rooks / queens)
  const rookChar: ChessPieceCode = byColor === 'w' ? 'R' : 'r';
  for (const [dr, dc] of ROOK_DIRS) {
    let r = targetRow + dr;
    let c = targetCol + dc;
    while (inBounds(r, c)) {
      const p = board[r][c];
      if (p) {
        if (p === rookChar || p === queenChar) return true;
        break;
      }
      r += dr;
      c += dc;
    }
  }

  return false;
}

export function isKingInCheck(
  board: Array<Array<ChessPieceCode | null>>,
  color: ChessColor
): boolean {
  const king = findKingSquare(board, color);
  if (!king) return false;
  return isSquareAttacked(board, king.row, king.col, enemyColor(color));
}

function getInCheckSquare(state: ParsedChessState): string | undefined {
  if (!isKingInCheck(state.board, state.turn)) return undefined;
  const king = findKingSquare(state.board, state.turn);
  return king ? coordsToSquare(king.row, king.col) : undefined;
}

function applyMoveUnchecked(state: ParsedChessState, move: LegalChessMove): ParsedChessState {
  const board = cloneBoard(state.board);
  const castling = { ...state.castling };

  board[move.fromRow][move.fromCol] = null;

  if (move.isEnPassant) {
    board[move.fromRow][move.toCol] = null;
  }

  if (move.isCastleKingside) {
    const r = move.fromRow;
    board[r][5] = board[r][7];
    board[r][7] = null;
  } else if (move.isCastleQueenside) {
    const r = move.fromRow;
    board[r][3] = board[r][0];
    board[r][0] = null;
  }

  board[move.toRow][move.toCol] = move.promotion || move.piece;

  // Update castling rights
  if (move.piece === 'K') {
    castling.K = false;
    castling.Q = false;
  } else if (move.piece === 'k') {
    castling.k = false;
    castling.q = false;
  }
  if (move.from === 'h1' || move.to === 'h1') castling.K = false;
  if (move.from === 'a1' || move.to === 'a1') castling.Q = false;
  if (move.from === 'h8' || move.to === 'h8') castling.k = false;
  if (move.from === 'a8' || move.to === 'a8') castling.q = false;

  // Update en passant square
  let enPassant: string | null = null;
  const lower = move.piece.toLowerCase();
  if (lower === 'p' && Math.abs(move.toRow - move.fromRow) === 2) {
    const midRow = (move.fromRow + move.toRow) / 2;
    enPassant = coordsToSquare(midRow, move.fromCol);
  }

  const halfmove = lower === 'p' || move.captured !== null ? 0 : state.halfmove + 1;
  const fullmove = state.turn === 'b' ? state.fullmove + 1 : state.fullmove;

  return {
    board,
    turn: enemyColor(state.turn),
    castling,
    enPassant,
    halfmove,
    fullmove,
  };
}

function makeMoveObj(
  fromRow: number,
  fromCol: number,
  toRow: number,
  toCol: number,
  piece: ChessPieceCode,
  captured: ChessPieceCode | null,
  extra?: Partial<Pick<LegalChessMove, 'promotion' | 'isEnPassant' | 'isCastleKingside' | 'isCastleQueenside'>>
): LegalChessMove {
  const from = coordsToSquare(fromRow, fromCol);
  const to = coordsToSquare(toRow, toCol);
  const promoSuffix = extra?.promotion ? extra.promotion.toLowerCase() : '';
  return {
    fromRow,
    fromCol,
    toRow,
    toCol,
    from,
    to,
    piece,
    captured,
    ...extra,
    uci: `${from}${to}${promoSuffix}`,
  };
}

export function getLegalMoves(state: ParsedChessState): LegalChessMove[] {
  const { board, turn, castling, enPassant } = state;
  const epCoords = enPassant ? squareToCoords(enPassant) : null;
  const pseudo: LegalChessMove[] = [];
  const promoLetters: Array<'Q' | 'R' | 'B' | 'N'> = ['Q', 'R', 'B', 'N'];

  for (let r = 0; r < 8; r++) {
    for (let c = 0; c < 8; c++) {
      const piece = board[r][c];
      if (!piece || pieceColor(piece) !== turn) continue;
      const lower = piece.toLowerCase();

      if (lower === 'p') {
        const dir = turn === 'w' ? -1 : 1;
        const startRow = turn === 'w' ? 6 : 1;
        const promoRow = turn === 'w' ? 0 : 7;

        const oneR = r + dir;
        if (inBounds(oneR, c) && board[oneR][c] === null) {
          if (oneR === promoRow) {
            for (const pl of promoLetters) {
              const promotion = (turn === 'w' ? pl : pl.toLowerCase()) as LegalChessMove['promotion'];
              pseudo.push(makeMoveObj(r, c, oneR, c, piece, null, { promotion }));
            }
          } else {
            pseudo.push(makeMoveObj(r, c, oneR, c, piece, null));
            const twoR = r + dir * 2;
            if (r === startRow && board[twoR][c] === null) {
              pseudo.push(makeMoveObj(r, c, twoR, c, piece, null));
            }
          }
        }

        for (const dc of [-1, 1]) {
          const capC = c + dc;
          if (!inBounds(oneR, capC)) continue;
          const target = board[oneR][capC];
          if (target && pieceColor(target) !== turn) {
            if (oneR === promoRow) {
              for (const pl of promoLetters) {
                const promotion = (turn === 'w' ? pl : pl.toLowerCase()) as LegalChessMove['promotion'];
                pseudo.push(makeMoveObj(r, c, oneR, capC, piece, target, { promotion }));
              }
            } else {
              pseudo.push(makeMoveObj(r, c, oneR, capC, piece, target));
            }
          } else if (
            epCoords &&
            epCoords.row === oneR &&
            epCoords.col === capC &&
            board[r][capC] === (turn === 'w' ? 'p' : 'P')
          ) {
            pseudo.push(
              makeMoveObj(r, c, oneR, capC, piece, board[r][capC], { isEnPassant: true })
            );
          }
        }
      } else if (lower === 'n') {
        for (const [dr, dc] of KNIGHT_DELTAS) {
          const nr = r + dr;
          const nc = c + dc;
          if (!inBounds(nr, nc)) continue;
          const target = board[nr][nc];
          if (!target || pieceColor(target) !== turn) {
            pseudo.push(makeMoveObj(r, c, nr, nc, piece, target));
          }
        }
      } else if (lower === 'b' || lower === 'r' || lower === 'q') {
        const dirs =
          lower === 'b' ? BISHOP_DIRS : lower === 'r' ? ROOK_DIRS : [...BISHOP_DIRS, ...ROOK_DIRS];
        for (const [dr, dc] of dirs) {
          let nr = r + dr;
          let nc = c + dc;
          while (inBounds(nr, nc)) {
            const target = board[nr][nc];
            if (!target) {
              pseudo.push(makeMoveObj(r, c, nr, nc, piece, null));
            } else {
              if (pieceColor(target) !== turn) {
                pseudo.push(makeMoveObj(r, c, nr, nc, piece, target));
              }
              break;
            }
            nr += dr;
            nc += dc;
          }
        }
      } else if (lower === 'k') {
        for (let dr = -1; dr <= 1; dr++) {
          for (let dc = -1; dc <= 1; dc++) {
            if (dr === 0 && dc === 0) continue;
            const nr = r + dr;
            const nc = c + dc;
            if (!inBounds(nr, nc)) continue;
            const target = board[nr][nc];
            if (!target || pieceColor(target) !== turn) {
              pseudo.push(makeMoveObj(r, c, nr, nc, piece, target));
            }
          }
        }

        // Castling
        const homeRow = turn === 'w' ? 7 : 0;
        const opp = enemyColor(turn);
        if (r === homeRow && c === 4 && !isSquareAttacked(board, homeRow, 4, opp)) {
          const canK = turn === 'w' ? castling.K : castling.k;
          const canQ = turn === 'w' ? castling.Q : castling.q;
          const rookChar: ChessPieceCode = turn === 'w' ? 'R' : 'r';
          if (
            canK &&
            board[homeRow][7] === rookChar &&
            board[homeRow][5] === null &&
            board[homeRow][6] === null &&
            !isSquareAttacked(board, homeRow, 5, opp) &&
            !isSquareAttacked(board, homeRow, 6, opp)
          ) {
            pseudo.push(
              makeMoveObj(homeRow, 4, homeRow, 6, piece, null, { isCastleKingside: true })
            );
          }
          if (
            canQ &&
            board[homeRow][0] === rookChar &&
            board[homeRow][1] === null &&
            board[homeRow][2] === null &&
            board[homeRow][3] === null &&
            !isSquareAttacked(board, homeRow, 3, opp) &&
            !isSquareAttacked(board, homeRow, 2, opp)
          ) {
            pseudo.push(
              makeMoveObj(homeRow, 4, homeRow, 2, piece, null, { isCastleQueenside: true })
            );
          }
        }
      }
    }
  }

  return pseudo.filter((move) => {
    const next = applyMoveUnchecked(state, move);
    return !isKingInCheck(next.board, turn);
  });
}

export function detectPositionStatus(state: ParsedChessState): {
  statusLabel: string;
  inCheckSquare?: string;
  isCheckmate: boolean;
  isStalemate: boolean;
} {
  const sideLabel = state.turn === 'w' ? 'White' : 'Black';
  const winnerLabel = state.turn === 'w' ? 'Black' : 'White';
  const hasKing = findKingSquare(state.board, state.turn) !== null;
  if (!hasKing) {
    return { statusLabel: `${sideLabel} to move`, isCheckmate: false, isStalemate: false };
  }
  const inCheckSquare = getInCheckSquare(state);
  const legal = getLegalMoves(state);
  if (legal.length === 0) {
    if (inCheckSquare) {
      return {
        statusLabel: `Checkmate · ${winnerLabel} wins`,
        inCheckSquare,
        isCheckmate: true,
        isStalemate: false,
      };
    }
    return {
      statusLabel: 'Stalemate · Draw',
      isCheckmate: false,
      isStalemate: true,
    };
  }
  if (inCheckSquare) {
    return {
      statusLabel: `${sideLabel} to move · Check`,
      inCheckSquare,
      isCheckmate: false,
      isStalemate: false,
    };
  }
  return {
    statusLabel: `${sideLabel} to move`,
    isCheckmate: false,
    isStalemate: false,
  };
}

function formatCanonicalSan(
  move: LegalChessMove,
  allLegalMoves: readonly LegalChessMove[],
  nextState: ParsedChessState
): string {
  let san = '';
  if (move.isCastleKingside) {
    san = 'O-O';
  } else if (move.isCastleQueenside) {
    san = 'O-O-O';
  } else {
    const lower = move.piece.toLowerCase();
    const isCapture = move.captured !== null;
    if (lower === 'p') {
      if (isCapture) san += `${FILES[move.fromCol]}x`;
      san += move.to;
      if (move.promotion) san += `=${move.promotion.toUpperCase()}`;
    } else {
      san += lower.toUpperCase();
      const peers = allLegalMoves.filter(
        (m) =>
          m.piece === move.piece &&
          m.to === move.to &&
          (m.fromRow !== move.fromRow || m.fromCol !== move.fromCol)
      );
      if (peers.length > 0) {
        const sameFile = peers.some((m) => m.fromCol === move.fromCol);
        const sameRank = peers.some((m) => m.fromRow === move.fromRow);
        if (!sameFile) san += FILES[move.fromCol];
        else if (!sameRank) san += String(8 - move.fromRow);
        else san += move.from;
      }
      if (isCapture) san += 'x';
      san += move.to;
    }
  }

  const nextStatus = detectPositionStatus(nextState);
  if (nextStatus.isCheckmate) san += '#';
  else if (nextStatus.inCheckSquare) san += '+';
  return san;
}

/**
 * Strips PGN headers, comments, nested variations, NAGs, move numbers, and results,
 * returning ordered move tokens.
 */
export function tokenizeMoveSequence(input: string | readonly string[]): string[] {
  const raw = Array.isArray(input) ? input.join(' ') : String(input || '');
  // Remove PGN header tag lines
  let cleaned = raw.replace(/^\s*\[[^\]]*\]\s*$/gm, ' ');
  // Remove { ... } comments and ; line comments
  cleaned = cleaned.replace(/\{[^}]*\}/g, ' ').replace(/;[^\n]*/g, ' ');
  // Remove nested ( ... ) variations
  let out = '';
  let depth = 0;
  for (let i = 0; i < cleaned.length; i++) {
    const ch = cleaned[i];
    if (ch === '(') {
      depth += 1;
      continue;
    }
    if (ch === ')') {
      depth = Math.max(0, depth - 1);
      continue;
    }
    if (depth === 0) out += ch;
  }
  const tokens: string[] = [];
  for (const part of out.split(/[\s,]+/)) {
    let tok = part.trim();
    if (!tok) continue;
    // Strip leading move number prefix (e.g. "1.e4" or "12...Nf6")
    tok = tok.replace(/^\d+\.+(?=[A-Za-z0O])/, '');
    if (!tok || /^\d+\.*$/.test(tok)) continue;
    if (/^\$\d+$/.test(tok)) continue;
    if (/^(?:1-0|0-1|1\/2-1\/2|\*)$/.test(tok)) continue;
    tokens.push(tok);
  }
  return tokens;
}

function matchMoveToken(
  token: string,
  legalMoves: readonly LegalChessMove[]
): { move?: LegalChessMove; error?: string } {
  const raw = token.trim().replace(/[+#!?]+$/g, '');
  if (!raw) return { error: `Empty move token "${token}".` };

  // Castling (letter O or digit 0)
  const castleNorm = raw.replace(/0/g, 'O').toUpperCase();
  if (castleNorm === 'O-O' || castleNorm === 'OO') {
    const found = legalMoves.find((m) => m.isCastleKingside);
    return found ? { move: found } : { error: `Illegal castling move "${token}".` };
  }
  if (castleNorm === 'O-O-O' || castleNorm === 'OOO') {
    const found = legalMoves.find((m) => m.isCastleQueenside);
    return found ? { move: found } : { error: `Illegal castling move "${token}".` };
  }

  // UCI (e.g. e2e4, e7e8q)
  const uciMatch = raw.match(/^([a-h][1-8])([a-h][1-8])([qrbnQRBN])?$/);
  if (uciMatch) {
    const from = uciMatch[1].toLowerCase();
    const to = uciMatch[2].toLowerCase();
    const promo = uciMatch[3]?.toLowerCase();
    const found = legalMoves.find(
      (m) =>
        m.from === from &&
        m.to === to &&
        (!promo ? !m.promotion : m.promotion?.toLowerCase() === promo)
    );
    if (found) return { move: found };
  }

  // SAN (e.g. e4, exd5, Nbd2, R1e2, Qh4e1, e8=Q, dxe8Q)
  const sanMatch = raw.match(
    /^([PNBRQK])?([a-h])?([1-8])?x?([a-h][1-8])(?:=?([QRBNqrbn]))?$/
  );
  if (!sanMatch) {
    return { error: `Could not parse move "${token}". Use standard SAN (e.g. "Nf3", "O-O") or UCI (e.g. "g1f3").` };
  }
  const pieceLetter = (sanMatch[1] || 'P').toLowerCase();
  const disambigFile = sanMatch[2];
  const disambigRank = sanMatch[3];
  const dest = sanMatch[4].toLowerCase();
  const promo = sanMatch[5]?.toLowerCase();

  const matches = legalMoves.filter((m) => {
    if (m.piece.toLowerCase() !== pieceLetter) return false;
    if (m.to !== dest) return false;
    if (disambigFile && FILES[m.fromCol] !== disambigFile) return false;
    if (disambigRank && String(8 - m.fromRow) !== disambigRank) return false;
    if (promo && m.promotion?.toLowerCase() !== promo) return false;
    if (!promo && m.promotion) return false;
    return true;
  });

  if (matches.length === 1) return { move: matches[0] };
  if (matches.length > 1) {
    return {
      error: `Ambiguous move "${token}" (${matches.map((m) => m.uci).join(', ')}). Disambiguate with source file or rank.`,
    };
  }
  return { error: `Illegal move "${token}" in this position.` };
}

function formatPgnFromHistory(
  initialState: ParsedChessState,
  history: readonly ChessboardPlySnapshot[]
): string | undefined {
  if (history.length <= 1) return undefined;
  const parts: string[] = [];
  let moveNum = initialState.fullmove;
  let turn = initialState.turn;

  for (let i = 1; i < history.length; i++) {
    const san = history[i].san;
    if (!san) continue;
    if (turn === 'w') {
      parts.push(`${moveNum}. ${san}`);
      turn = 'b';
    } else {
      if (i === 1) {
        parts.push(`${moveNum}... ${san}`);
      } else {
        parts.push(san);
      }
      turn = 'w';
      moveNum += 1;
    }
  }
  return parts.join(' ').trim() || undefined;
}

export interface AppliedMovesResult {
  initialFen: string;
  finalState: ParsedChessState;
  finalFen: string;
  history: ChessboardPlySnapshot[];
  lastMove?: { from: string; to: string };
  pgn?: string;
}

export function applyChessMoves(
  initialState: ParsedChessState,
  movesInput: string | readonly string[]
): { ok: true; result: AppliedMovesResult } | { ok: false; error: string } {
  const tokens = tokenizeMoveSequence(movesInput);
  if (tokens.length > MAX_PLIES) {
    return {
      ok: false,
      error: `Move list exceeds maximum length (${MAX_PLIES} half-moves).`,
    };
  }

  const initialFen = serializeFen(initialState);
  const initialStatus = detectPositionStatus(initialState);
  const history: ChessboardPlySnapshot[] = [
    {
      ply: 0,
      fen: initialFen,
      ...(initialStatus.inCheckSquare ? { inCheckSquare: initialStatus.inCheckSquare } : {}),
    },
  ];

  let state = initialState;
  let lastMove: { from: string; to: string } | undefined;

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    const legal = getLegalMoves(state);
    const matched = matchMoveToken(tok, legal);
    if (!matched.move) {
      return {
        ok: false,
        error: `Invalid move "${tok}" at ply ${i + 1}: ${matched.error || 'not legal'}`,
      };
    }
    const move = matched.move;
    const nextState = applyMoveUnchecked(state, move);
    const san = formatCanonicalSan(move, legal, nextState);
    const nextFen = serializeFen(nextState);
    const nextCheck = getInCheckSquare(nextState);
    history.push({
      ply: i + 1,
      fen: nextFen,
      san,
      uci: move.uci,
      from: move.from,
      to: move.to,
      ...(nextCheck ? { inCheckSquare: nextCheck } : {}),
    });
    lastMove = { from: move.from, to: move.to };
    state = nextState;
  }

  return {
    ok: true,
    result: {
      initialFen,
      finalState: state,
      finalFen: serializeFen(state),
      history,
      lastMove,
      pgn: formatPgnFromHistory(initialState, history),
    },
  };
}

function normalizeAnnotationColor(raw: unknown): ChessAnnotationColor {
  const s = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (s === 'green' || s === 'red' || s === 'blue' || s === 'amber') return s;
  return 'amber';
}

export function parseLastMove(raw: unknown): { from: string; to: string } | undefined {
  if (!raw) return undefined;
  if (typeof raw === 'string') {
    const m = raw.trim().toLowerCase().match(/^([a-h][1-8])\s*(?:->|-)?\s*([a-h][1-8])[qrbn]?$/);
    if (!m) return undefined;
    return { from: m[1], to: m[2] };
  }
  if (typeof raw === 'object' && !Array.isArray(raw)) {
    const rec = raw as Record<string, unknown>;
    const from = typeof rec.from === 'string' ? rec.from.trim().toLowerCase() : '';
    const to = typeof rec.to === 'string' ? rec.to.trim().toLowerCase() : '';
    if (squareToCoords(from) && squareToCoords(to)) return { from, to };
  }
  return undefined;
}

export function parseArrows(raw: unknown): ChessboardArrow[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const out: ChessboardArrow[] = [];
  for (const item of raw) {
    if (out.length >= MAX_ARROWS) break;
    if (typeof item === 'string') {
      const m = item
        .trim()
        .toLowerCase()
        .match(/^([a-h][1-8])\s*(?:->|-)?\s*([a-h][1-8])(?::([a-z]+))?$/);
      if (m && m[1] !== m[2]) {
        out.push({ from: m[1], to: m[2], color: normalizeAnnotationColor(m[3]) });
      }
      continue;
    }
    if (item && typeof item === 'object' && !Array.isArray(item)) {
      const rec = item as Record<string, unknown>;
      const from = typeof rec.from === 'string' ? rec.from.trim().toLowerCase() : '';
      const to = typeof rec.to === 'string' ? rec.to.trim().toLowerCase() : '';
      if (squareToCoords(from) && squareToCoords(to) && from !== to) {
        out.push({ from, to, color: normalizeAnnotationColor(rec.color) });
      }
    }
  }
  return out.length > 0 ? out : undefined;
}

export function parseHighlights(raw: unknown): ChessboardHighlight[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const out: ChessboardHighlight[] = [];
  for (const item of raw) {
    if (out.length >= MAX_HIGHLIGHTS) break;
    if (typeof item === 'string') {
      const m = item.trim().toLowerCase().match(/^([a-h][1-8])(?::([a-z]+))?$/);
      if (m) {
        out.push({ square: m[1], color: normalizeAnnotationColor(m[2]) });
      }
      continue;
    }
    if (item && typeof item === 'object' && !Array.isArray(item)) {
      const rec = item as Record<string, unknown>;
      const sq = typeof rec.square === 'string' ? rec.square.trim().toLowerCase() : '';
      if (squareToCoords(sq)) {
        out.push({ square: sq, color: normalizeAnnotationColor(rec.color) });
      }
    }
  }
  return out.length > 0 ? out : undefined;
}

function normalizeTheme(raw: unknown): ChessboardTheme | undefined {
  const s = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (s === 'classic' || s === 'walnut' || s === 'slate' || s === 'emerald') return s;
  return undefined;
}

function normalizeOrientation(raw: unknown): ChessboardOrientation {
  return typeof raw === 'string' && raw.trim().toLowerCase() === 'black' ? 'black' : 'white';
}

/**
 * Validates `render_chessboard` tool arguments, replays any move/PGN sequence,
 * and produces structured render data + a concise model-facing summary.
 */
export function buildChessboardFromToolArgs(
  args: Record<string, unknown>
): { ok: true; data: ChessboardRenderData; toolSummary: string } | { ok: false; error: string } {
  const rawFen = typeof args.fen === 'string' && args.fen.trim() ? args.fen.trim() : STANDARD_STARTING_FEN;
  const parsedFen = parseFen(rawFen);
  if (!parsedFen.ok) {
    return { ok: false, error: parsedFen.error };
  }

  const rawMoves = args.moves ?? args.pgn;
  let finalState = parsedFen.state;
  let initialFen = serializeFen(parsedFen.state);
  let finalFen = initialFen;
  let history: ChessboardPlySnapshot[] | undefined;
  let pgn: string | undefined;
  let inferredLastMove: { from: string; to: string } | undefined;

  const hasMoves =
    (typeof rawMoves === 'string' && rawMoves.trim().length > 0) ||
    (Array.isArray(rawMoves) && rawMoves.length > 0);

  if (hasMoves) {
    const applied = applyChessMoves(parsedFen.state, rawMoves as string | readonly string[]);
    if (!applied.ok) {
      return { ok: false, error: applied.error };
    }
    initialFen = applied.result.initialFen;
    finalState = applied.result.finalState;
    finalFen = applied.result.finalFen;
    history = applied.result.history.length > 1 ? applied.result.history : undefined;
    pgn = applied.result.pgn;
    inferredLastMove = applied.result.lastMove;
  }

  const explicitLastMove = parseLastMove(args.last_move ?? args.lastMove);
  const lastMove = explicitLastMove || inferredLastMove;
  const arrows = parseArrows(args.arrows);
  const highlights = parseHighlights(args.highlights);
  const orientation = normalizeOrientation(args.orientation);
  const theme = normalizeTheme(args.theme);
  const title = typeof args.title === 'string' && args.title.trim() ? args.title.trim().slice(0, 120) : undefined;
  const caption =
    typeof args.caption === 'string' && args.caption.trim() ? args.caption.trim().slice(0, 400) : undefined;
  const status = detectPositionStatus(finalState);
  const materialBalance = computeMaterialBalance(finalState.board);

  const data: ChessboardRenderData = {
    fen: finalFen,
    initialFen,
    orientation,
    ...(title ? { title } : {}),
    ...(caption ? { caption } : {}),
    ...(theme ? { theme } : {}),
    ...(lastMove ? { lastMove } : {}),
    ...(arrows ? { arrows } : {}),
    ...(highlights ? { highlights } : {}),
    ...(history ? { history } : {}),
    ...(pgn ? { pgn } : {}),
    statusLabel: status.statusLabel,
    ...(status.inCheckSquare ? { inCheckSquare: status.inCheckSquare } : {}),
    materialBalance,
  };

  const plyCount = history ? history.length - 1 : 0;
  const summaryParts = [
    `Rendered interactive chessboard${title ? ` "${title}"` : ''} directly in chat.`,
    `FEN: ${finalFen}`,
    `Status: ${status.statusLabel}`,
  ];
  if (plyCount > 0) summaryParts.push(`Moves replayed: ${plyCount} plies`);
  if (pgn) summaryParts.push(`PGN: ${pgn}`);

  return {
    ok: true,
    data,
    toolSummary: summaryParts.join('\n'),
  };
}

function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function squareToSvgOrigin(
  square: string,
  orientation: ChessboardOrientation,
  squareSize = 60
): { x: number; y: number } | null {
  const coords = squareToCoords(square);
  if (!coords) return null;
  const displayCol = orientation === 'white' ? coords.col : 7 - coords.col;
  const displayRow = orientation === 'white' ? coords.row : 7 - coords.row;
  return { x: displayCol * squareSize, y: displayRow * squareSize };
}

export function computeArrowGeometry(
  from: string,
  to: string,
  orientation: ChessboardOrientation,
  squareSize = 60
): { lineX1: number; lineY1: number; lineX2: number; lineY2: number; headPoints: string } | null {
  const start = squareToSvgOrigin(from, orientation, squareSize);
  const end = squareToSvgOrigin(to, orientation, squareSize);
  if (!start || !end) return null;
  const x1 = start.x + squareSize / 2;
  const y1 = start.y + squareSize / 2;
  const x2 = end.x + squareSize / 2;
  const y2 = end.y + squareSize / 2;
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len = Math.hypot(dx, dy);
  if (len < 1) return null;

  const ux = dx / len;
  const uy = dy / len;
  const px = -uy;
  const py = ux;

  const headLen = Math.min(squareSize * 0.32, len * 0.48);
  const headWidth = squareSize * 0.27;
  const tipX = x2 - ux * (squareSize * 0.08);
  const tipY = y2 - uy * (squareSize * 0.08);
  const baseX = tipX - ux * headLen;
  const baseY = tipY - uy * headLen;
  const startOffset = squareSize * 0.14;

  const p1 = `${tipX.toFixed(1)},${tipY.toFixed(1)}`;
  const p2 = `${(baseX + px * (headWidth / 2)).toFixed(1)},${(baseY + py * (headWidth / 2)).toFixed(1)}`;
  const p3 = `${(baseX - px * (headWidth / 2)).toFixed(1)},${(baseY - py * (headWidth / 2)).toFixed(1)}`;

  return {
    lineX1: x1 + ux * startOffset,
    lineY1: y1 + uy * startOffset,
    lineX2: baseX,
    lineY2: baseY,
    headPoints: `${p1} ${p2} ${p3}`,
  };
}

/**
 * Generates a standalone 480x480 SVG image of the chessboard suitable for download/export.
 */
export function renderChessboardSvg(
  data: ChessboardRenderData,
  overrides?: {
    fen?: string;
    orientation?: ChessboardOrientation;
    theme?: ChessboardTheme;
    lastMove?: { from: string; to: string };
    inCheckSquare?: string;
    showAnnotations?: boolean;
  }
): string {
  const size = 480;
  const sq = size / 8;
  const fen = overrides?.fen || data.fen;
  const orientation = overrides?.orientation || data.orientation || 'white';
  const themeKey = overrides?.theme || data.theme || 'classic';
  const theme = CHESSBOARD_THEMES[themeKey] || CHESSBOARD_THEMES.classic;
  const lastMove = overrides && 'lastMove' in overrides ? overrides.lastMove : data.lastMove;
  const inCheckSquare =
    overrides && 'inCheckSquare' in overrides ? overrides.inCheckSquare : data.inCheckSquare;
  const showAnnotations = overrides?.showAnnotations !== false;

  const parsed = parseFen(fen);
  const matrix = parsed.ok
    ? parsed.state.board
    : (parseFen(STANDARD_STARTING_FEN) as { ok: true; state: ParsedChessState }).state.board;

  const highlightMap = new Map<string, ChessAnnotationColor>();
  if (showAnnotations && data.highlights) {
    for (const h of data.highlights) {
      highlightMap.set(h.square.toLowerCase(), h.color || 'amber');
    }
  }

  const parts: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" width="${size}" height="${size}" role="img" aria-label="${escapeXml(data.title || 'Chessboard')}">`,
    `<defs><radialGradient id="cb-check" cx="50%" cy="50%" r="50%"><stop offset="0%" stop-color="rgba(239,68,68,0.95)"/><stop offset="65%" stop-color="rgba(220,38,38,0.55)"/><stop offset="100%" stop-color="rgba(220,38,38,0)"/></radialGradient></defs>`,
  ];

  // Squares, highlights, check halo, and coordinates
  for (let dr = 0; dr < 8; dr++) {
    for (let dc = 0; dc < 8; dc++) {
      const boardRow = orientation === 'white' ? dr : 7 - dr;
      const boardCol = orientation === 'white' ? dc : 7 - dc;
      const squareName = coordsToSquare(boardRow, boardCol);
      const isLight = (boardRow + boardCol) % 2 === 0;
      const isLast =
        Boolean(lastMove && (lastMove.from === squareName || lastMove.to === squareName));
      const fill = isLast
        ? isLight
          ? theme.lastMoveLight
          : theme.lastMoveDark
        : isLight
        ? theme.light
        : theme.dark;
      const x = dc * sq;
      const y = dr * sq;

      parts.push(`<rect x="${x}" y="${y}" width="${sq}" height="${sq}" fill="${fill}"/>`);

      const hl = highlightMap.get(squareName);
      if (hl) {
        parts.push(
          `<rect x="${x}" y="${y}" width="${sq}" height="${sq}" fill="${CHESS_ANNOTATION_COLORS[hl].highlight}"/>`
        );
      }

      if (inCheckSquare === squareName) {
        parts.push(`<rect x="${x}" y="${y}" width="${sq}" height="${sq}" fill="url(#cb-check)"/>`);
      }

      if (dc === 0) {
        const rankLabel = String(8 - boardRow);
        const labelColor = isLight ? theme.coordOnLight : theme.coordOnDark;
        parts.push(
          `<text x="${x + 4}" y="${y + 13}" font-family="ui-sans-serif, system-ui, sans-serif" font-size="10.5" font-weight="700" fill="${labelColor}">${rankLabel}</text>`
        );
      }
      if (dr === 7) {
        const fileLabel = FILES[boardCol];
        const labelColor = isLight ? theme.coordOnLight : theme.coordOnDark;
        parts.push(
          `<text x="${x + sq - 4}" y="${y + sq - 5}" text-anchor="end" font-family="ui-sans-serif, system-ui, sans-serif" font-size="10.5" font-weight="700" fill="${labelColor}">${fileLabel}</text>`
        );
      }
    }
  }

  // Pieces
  const pieceScale = (sq / 45).toFixed(4);
  for (let dr = 0; dr < 8; dr++) {
    for (let dc = 0; dc < 8; dc++) {
      const boardRow = orientation === 'white' ? dr : 7 - dr;
      const boardCol = orientation === 'white' ? dc : 7 - dc;
      const piece = matrix[boardRow][boardCol];
      if (!piece) continue;
      const x = dc * sq;
      const y = dr * sq;
      parts.push(
        `<g transform="translate(${x},${y}) scale(${pieceScale})">${serializeChessPieceSvg(piece)}</g>`
      );
    }
  }

  // Arrows
  if (showAnnotations && data.arrows && data.arrows.length > 0) {
    for (const arrow of data.arrows) {
      const geom = computeArrowGeometry(arrow.from, arrow.to, orientation, sq);
      if (!geom) continue;
      const color = CHESS_ANNOTATION_COLORS[arrow.color || 'amber'].arrow;
      parts.push(
        `<line x1="${geom.lineX1.toFixed(1)}" y1="${geom.lineY1.toFixed(1)}" x2="${geom.lineX2.toFixed(1)}" y2="${geom.lineY2.toFixed(1)}" stroke="${color}" stroke-width="${(sq * 0.145).toFixed(1)}" stroke-linecap="round"/>`,
        `<polygon points="${geom.headPoints}" fill="${color}"/>`
      );
    }
  }

  parts.push('</svg>');
  return parts.join('');
}

/**
 * Renders a crisp labeled 8x8 ASCII chessboard for plaintext/Markdown/PDF conversation export.
 */
export function renderChessboardAscii(
  fen: string,
  orientation: ChessboardOrientation = 'white'
): string {
  const parsed = parseFen(fen);
  const matrix = parsed.ok
    ? parsed.state.board
    : (parseFen(STANDARD_STARTING_FEN) as { ok: true; state: ParsedChessState }).state.board;

  const lines: string[] = [];
  for (let dr = 0; dr < 8; dr++) {
    const boardRow = orientation === 'white' ? dr : 7 - dr;
    const rankNum = 8 - boardRow;
    const cells: string[] = [];
    for (let dc = 0; dc < 8; dc++) {
      const boardCol = orientation === 'white' ? dc : 7 - dc;
      cells.push(matrix[boardRow][boardCol] || '.');
    }
    lines.push(`${rankNum}  ${cells.join(' ')}`);
  }
  const files = orientation === 'white' ? 'a b c d e f g h' : 'h g f e d c b a';
  lines.push('');
  lines.push(`   ${files}`);
  return lines.join('\n');
}

