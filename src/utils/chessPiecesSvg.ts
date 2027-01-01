export type ChessPieceCode =
  | 'K'
  | 'Q'
  | 'R'
  | 'B'
  | 'N'
  | 'P'
  | 'k'
  | 'q'
  | 'r'
  | 'b'
  | 'n'
  | 'p';

export interface ChessSvgBaseAttrs {
  fill?: string;
  stroke?: string;
  strokeWidth?: number;
  strokeLinecap?: 'butt' | 'round' | 'square';
  strokeLinejoin?: 'miter' | 'round' | 'bevel';
  fillRule?: 'nonzero' | 'evenodd';
}

export type ChessSvgPrimitive =
  | ({ tag: 'path'; d: string } & ChessSvgBaseAttrs)
  | ({ tag: 'circle'; cx: number; cy: number; r: number } & ChessSvgBaseAttrs)
  | ({
      tag: 'rect';
      x: number;
      y: number;
      width: number;
      height: number;
      rx?: number;
    } & ChessSvgBaseAttrs);

const W_FILL = '#ffffff';
const W_STROKE = '#18181b';
const B_FILL = '#1c1f26';
const B_STROKE = '#111318';
const B_DETAIL = '#e4e4e7';

/**
 * Staunton-inspired vector piece geometry on a 45x45 coordinate grid.
 * Shared identically by interactive React JSX rendering and standalone SVG export.
 */
export const CHESS_PIECE_SHAPES: Record<ChessPieceCode, readonly ChessSvgPrimitive[]> = {
  // White Pawn
  P: [
    {
      tag: 'path',
      d: 'm 22.5,9 c -2.21,0 -4,1.79 -4,4 0,0.89 0.29,1.71 0.78,2.38 C 17.33,16.5 16,18.59 16,21 c 0,2.03 0.94,3.84 2.41,5.03 -3,1.06 -7.41,5.55 -7.41,13.47 h 23 c 0,-7.92 -4.41,-12.41 -7.41,-13.47 1.47,-1.19 2.41,-3 2.41,-5.03 0,-2.41 -1.33,-4.5 -3.28,-5.62 C 26.21,14.71 26.5,13.89 26.5,13 c 0,-2.21 -1.79,-4 -4,-4 z',
      fill: W_FILL,
      stroke: W_STROKE,
      strokeWidth: 1.5,
      strokeLinecap: 'round',
      strokeLinejoin: 'round',
    },
  ],
  // Black Pawn
  p: [
    {
      tag: 'path',
      d: 'm 22.5,9 c -2.21,0 -4,1.79 -4,4 0,0.89 0.29,1.71 0.78,2.38 C 17.33,16.5 16,18.59 16,21 c 0,2.03 0.94,3.84 2.41,5.03 -3,1.06 -7.41,5.55 -7.41,13.47 h 23 c 0,-7.92 -4.41,-12.41 -7.41,-13.47 1.47,-1.19 2.41,-3 2.41,-5.03 0,-2.41 -1.33,-4.5 -3.28,-5.62 C 26.21,14.71 26.5,13.89 26.5,13 c 0,-2.21 -1.79,-4 -4,-4 z',
      fill: B_FILL,
      stroke: B_STROKE,
      strokeWidth: 1.5,
      strokeLinecap: 'round',
      strokeLinejoin: 'round',
    },
    {
      tag: 'path',
      d: 'M 14.5,35.5 H 30.5',
      fill: 'none',
      stroke: B_DETAIL,
      strokeWidth: 1.15,
      strokeLinecap: 'round',
    },
  ],
  // White Rook
  R: [
    {
      tag: 'path',
      d: 'M 9,39 L 36,39 L 36,36 L 9,36 L 9,39 z',
      fill: W_FILL,
      stroke: W_STROKE,
      strokeWidth: 1.5,
      strokeLinejoin: 'round',
    },
    {
      tag: 'path',
      d: 'M 12,36 L 12,32 L 33,32 L 33,36 L 12,36 z',
      fill: W_FILL,
      stroke: W_STROKE,
      strokeWidth: 1.5,
      strokeLinejoin: 'round',
    },
    {
      tag: 'path',
      d: 'M 11,14 L 11,9 L 15,9 L 15,11 L 20,11 L 20,9 L 25,9 L 25,11 L 30,11 L 30,9 L 34,9 L 34,14',
      fill: W_FILL,
      stroke: W_STROKE,
      strokeWidth: 1.5,
      strokeLinecap: 'round',
      strokeLinejoin: 'round',
    },
    {
      tag: 'path',
      d: 'M 34,14 L 31,17 L 14,17 L 11,14',
      fill: W_FILL,
      stroke: W_STROKE,
      strokeWidth: 1.5,
      strokeLinecap: 'round',
      strokeLinejoin: 'round',
    },
    {
      tag: 'path',
      d: 'M 31,17 L 31,29.5 L 14,29.5 L 14,17',
      fill: W_FILL,
      stroke: W_STROKE,
      strokeWidth: 1.5,
      strokeLinejoin: 'round',
    },
    {
      tag: 'path',
      d: 'M 31,29.5 L 32.5,32 L 12.5,32 L 14,29.5',
      fill: W_FILL,
      stroke: W_STROKE,
      strokeWidth: 1.5,
      strokeLinecap: 'round',
      strokeLinejoin: 'round',
    },
    {
      tag: 'path',
      d: 'M 11,14 L 34,14',
      fill: 'none',
      stroke: W_STROKE,
      strokeWidth: 1.25,
      strokeLinecap: 'round',
    },
  ],
  // Black Rook
  r: [
    {
      tag: 'path',
      d: 'M 9,39 L 36,39 L 36,36 L 9,36 L 9,39 z',
      fill: B_FILL,
      stroke: B_STROKE,
      strokeWidth: 1.5,
      strokeLinejoin: 'round',
    },
    {
      tag: 'path',
      d: 'M 12.5,32 L 14,29.5 L 31,29.5 L 32.5,32 L 12.5,32 z',
      fill: B_FILL,
      stroke: B_STROKE,
      strokeWidth: 1.5,
      strokeLinejoin: 'round',
    },
    {
      tag: 'path',
      d: 'M 12,36 L 12,32 L 33,32 L 33,36 L 12,36 z',
      fill: B_FILL,
      stroke: B_STROKE,
      strokeWidth: 1.5,
      strokeLinejoin: 'round',
    },
    {
      tag: 'path',
      d: 'M 14,29.5 L 14,16.5 L 31,16.5 L 31,29.5 L 14,29.5 z',
      fill: B_FILL,
      stroke: B_STROKE,
      strokeWidth: 1.5,
      strokeLinejoin: 'round',
    },
    {
      tag: 'path',
      d: 'M 14,16.5 L 11,14 L 34,14 L 31,16.5 L 14,16.5 z',
      fill: B_FILL,
      stroke: B_STROKE,
      strokeWidth: 1.5,
      strokeLinejoin: 'round',
    },
    {
      tag: 'path',
      d: 'M 11,14 L 11,9 L 15,9 L 15,11 L 20,11 L 20,9 L 25,9 L 25,11 L 30,11 L 30,9 L 34,9 L 34,14 L 11,14 z',
      fill: B_FILL,
      stroke: B_STROKE,
      strokeWidth: 1.5,
      strokeLinejoin: 'round',
    },
    {
      tag: 'path',
      d: 'M 12,35.5 L 33,35.5 M 13,31.5 L 32,31.5 M 14,29.5 L 31,29.5 M 14,16.5 L 31,16.5 M 11,14 L 34,14',
      fill: 'none',
      stroke: B_DETAIL,
      strokeWidth: 1.15,
      strokeLinecap: 'round',
    },
  ],
  // White Knight
  N: [
    {
      tag: 'path',
      d: 'M 22,10 C 32.5,11 38.5,18 38,39 L 15,39 C 15,30 25,32.5 23,18',
      fill: W_FILL,
      stroke: W_STROKE,
      strokeWidth: 1.5,
      strokeLinecap: 'round',
      strokeLinejoin: 'round',
    },
    {
      tag: 'path',
      d: 'M 24,18 C 24.38,20.91 18.45,25.37 16,27 C 13,29 13.18,31.34 11,31 C 9.958,30.06 12.41,27.96 11,28 C 10,28 11.19,29.23 10,30 C 9,30 5.997,31 6,26 C 6,24 12,14 12,14 C 12,14 13.89,12.1 14,10.5 C 13.27,9.506 13.5,8.5 13.5,7.5 C 14.5,6.5 16.5,10 16.5,10 L 18.5,10 C 18.5,10 19.28,8.008 21,7 C 22,7 22,10 22,10',
      fill: W_FILL,
      stroke: W_STROKE,
      strokeWidth: 1.5,
      strokeLinecap: 'round',
      strokeLinejoin: 'round',
    },
    {
      tag: 'circle',
      cx: 9.2,
      cy: 25.5,
      r: 0.9,
      fill: W_STROKE,
    },
    {
      tag: 'path',
      d: 'M 15.1,15.4 C 14.4,16.1 14.1,17 14.5,17.2 C 15.1,17.4 16,16.6 16.4,15.8 C 16.7,15.1 16.1,14.8 15.1,15.4 z',
      fill: W_STROKE,
    },
  ],
  // Black Knight
  n: [
    {
      tag: 'path',
      d: 'M 22,10 C 32.5,11 38.5,18 38,39 L 15,39 C 15,30 25,32.5 23,18',
      fill: B_FILL,
      stroke: B_STROKE,
      strokeWidth: 1.5,
      strokeLinecap: 'round',
      strokeLinejoin: 'round',
    },
    {
      tag: 'path',
      d: 'M 24,18 C 24.38,20.91 18.45,25.37 16,27 C 13,29 13.18,31.34 11,31 C 9.958,30.06 12.41,27.96 11,28 C 10,28 11.19,29.23 10,30 C 9,30 5.997,31 6,26 C 6,24 12,14 12,14 C 12,14 13.89,12.1 14,10.5 C 13.27,9.506 13.5,8.5 13.5,7.5 C 14.5,6.5 16.5,10 16.5,10 L 18.5,10 C 18.5,10 19.28,8.008 21,7 C 22,7 22,10 22,10',
      fill: B_FILL,
      stroke: B_STROKE,
      strokeWidth: 1.5,
      strokeLinecap: 'round',
      strokeLinejoin: 'round',
    },
    {
      tag: 'circle',
      cx: 9.2,
      cy: 25.5,
      r: 0.9,
      fill: B_DETAIL,
    },
    {
      tag: 'path',
      d: 'M 15.1,15.4 C 14.4,16.1 14.1,17 14.5,17.2 C 15.1,17.4 16,16.6 16.4,15.8 C 16.7,15.1 16.1,14.8 15.1,15.4 z',
      fill: B_DETAIL,
    },
    {
      tag: 'path',
      d: 'M 24.55,10.4 L 24.1,11.85 L 24.6,12 C 27.75,13 30.25,14.49 32.5,18.75 C 34.75,23.01 35.75,29.06 35.25,39 L 36.25,39 C 36.75,29.06 35.5,22.5 33.25,18.25 C 31,14 28.25,12.1 24.55,10.4 z',
      fill: B_DETAIL,
    },
  ],
  // White Bishop
  B: [
    {
      tag: 'path',
      d: 'M 9,36 C 12.39,35.03 19.11,36.43 22.5,34 C 25.89,36.43 32.61,35.03 36,36 C 36,36 37.65,36.54 39,38 C 38.32,38.97 37.35,38.99 36,38.5 C 32.61,37.53 25.89,38.96 22.5,37.5 C 19.11,38.96 12.39,37.53 9,38.5 C 7.65,38.99 6.68,38.97 6,38 C 7.35,36.06 9,36 9,36 z',
      fill: W_FILL,
      stroke: W_STROKE,
      strokeWidth: 1.5,
      strokeLinecap: 'round',
      strokeLinejoin: 'round',
    },
    {
      tag: 'path',
      d: 'M 15,32 C 17.5,34.5 27.5,34.5 30,32 C 30.5,30.5 30,30 30,30 C 30,27.5 27.5,26 27.5,26 C 33,24.5 33.5,14.5 22.5,10.5 C 11.5,14.5 12,24.5 17.5,26 C 17.5,26 15,27.5 15,30 C 15,30 14.5,30.5 15,32 z',
      fill: W_FILL,
      stroke: W_STROKE,
      strokeWidth: 1.5,
      strokeLinecap: 'round',
      strokeLinejoin: 'round',
    },
    {
      tag: 'circle',
      cx: 22.5,
      cy: 8,
      r: 2.5,
      fill: W_FILL,
      stroke: W_STROKE,
      strokeWidth: 1.5,
    },
    {
      tag: 'path',
      d: 'M 17.5,26 L 27.5,26 M 15,30 L 30,30 M 22.5,15.5 L 22.5,20.5 M 20,18 L 25,18',
      fill: 'none',
      stroke: W_STROKE,
      strokeWidth: 1.5,
      strokeLinecap: 'round',
    },
  ],
  // Black Bishop
  b: [
    {
      tag: 'path',
      d: 'M 9,36 C 12.39,35.03 19.11,36.43 22.5,34 C 25.89,36.43 32.61,35.03 36,36 C 36,36 37.65,36.54 39,38 C 38.32,38.97 37.35,38.99 36,38.5 C 32.61,37.53 25.89,38.96 22.5,37.5 C 19.11,38.96 12.39,37.53 9,38.5 C 7.65,38.99 6.68,38.97 6,38 C 7.35,36.06 9,36 9,36 z',
      fill: B_FILL,
      stroke: B_STROKE,
      strokeWidth: 1.5,
      strokeLinecap: 'round',
      strokeLinejoin: 'round',
    },
    {
      tag: 'path',
      d: 'M 15,32 C 17.5,34.5 27.5,34.5 30,32 C 30.5,30.5 30,30 30,30 C 30,27.5 27.5,26 27.5,26 C 33,24.5 33.5,14.5 22.5,10.5 C 11.5,14.5 12,24.5 17.5,26 C 17.5,26 15,27.5 15,30 C 15,30 14.5,30.5 15,32 z',
      fill: B_FILL,
      stroke: B_STROKE,
      strokeWidth: 1.5,
      strokeLinecap: 'round',
      strokeLinejoin: 'round',
    },
    {
      tag: 'circle',
      cx: 22.5,
      cy: 8,
      r: 2.5,
      fill: B_FILL,
      stroke: B_STROKE,
      strokeWidth: 1.5,
    },
    {
      tag: 'path',
      d: 'M 17.5,26 L 27.5,26 M 15,30 L 30,30 M 22.5,15.5 L 22.5,20.5 M 20,18 L 25,18',
      fill: 'none',
      stroke: B_DETAIL,
      strokeWidth: 1.3,
      strokeLinecap: 'round',
    },
  ],
  // White Queen
  Q: [
    {
      tag: 'path',
      d: 'M 9,26 C 17.5,24.5 30,24.5 36,26 L 38.5,13.5 L 31,25 L 30.7,10.9 L 25.5,24.5 L 22.5,10 L 19.5,24.5 L 14.3,10.9 L 14,25 L 6.5,13.5 L 9,26 z',
      fill: W_FILL,
      stroke: W_STROKE,
      strokeWidth: 1.5,
      strokeLinecap: 'round',
      strokeLinejoin: 'round',
    },
    {
      tag: 'path',
      d: 'M 9,26 C 9,28 10.5,28 11.5,30 C 12.5,31.5 12.5,31 12,33.5 C 10.5,34.5 10.5,36 10.5,36 C 9,37.5 11,38.5 11,38.5 C 17.5,39.5 27.5,39.5 34,38.5 C 34,38.5 35.5,37.5 34,36 C 34,36 34.5,34.5 33,33.5 C 32.5,31 32.5,31.5 33.5,30 C 34.5,28 36,28 36,26 C 27.5,24.5 17.5,24.5 9,26 z',
      fill: W_FILL,
      stroke: W_STROKE,
      strokeWidth: 1.5,
      strokeLinecap: 'round',
      strokeLinejoin: 'round',
    },
    {
      tag: 'path',
      d: 'M 11.5,30 C 15,29 30,29 33.5,30 M 12,33.5 C 18,32.5 27,32.5 33,33.5',
      fill: 'none',
      stroke: W_STROKE,
      strokeWidth: 1.35,
      strokeLinecap: 'round',
    },
    { tag: 'circle', cx: 6, cy: 12, r: 2, fill: W_FILL, stroke: W_STROKE, strokeWidth: 1.5 },
    { tag: 'circle', cx: 14, cy: 9, r: 2, fill: W_FILL, stroke: W_STROKE, strokeWidth: 1.5 },
    { tag: 'circle', cx: 22.5, cy: 8, r: 2, fill: W_FILL, stroke: W_STROKE, strokeWidth: 1.5 },
    { tag: 'circle', cx: 31, cy: 9, r: 2, fill: W_FILL, stroke: W_STROKE, strokeWidth: 1.5 },
    { tag: 'circle', cx: 39, cy: 12, r: 2, fill: W_FILL, stroke: W_STROKE, strokeWidth: 1.5 },
  ],
  // Black Queen
  q: [
    {
      tag: 'path',
      d: 'M 9,26 C 17.5,24.5 30,24.5 36,26 L 38.5,13.5 L 31,25 L 30.7,10.9 L 25.5,24.5 L 22.5,10 L 19.5,24.5 L 14.3,10.9 L 14,25 L 6.5,13.5 L 9,26 z',
      fill: B_FILL,
      stroke: B_STROKE,
      strokeWidth: 1.5,
      strokeLinecap: 'round',
      strokeLinejoin: 'round',
    },
    {
      tag: 'path',
      d: 'M 9,26 C 9,28 10.5,28 11.5,30 C 12.5,31.5 12.5,31 12,33.5 C 10.5,34.5 10.5,36 10.5,36 C 9,37.5 11,38.5 11,38.5 C 17.5,39.5 27.5,39.5 34,38.5 C 34,38.5 35.5,37.5 34,36 C 34,36 34.5,34.5 33,33.5 C 32.5,31 32.5,31.5 33.5,30 C 34.5,28 36,28 36,26 C 27.5,24.5 17.5,24.5 9,26 z',
      fill: B_FILL,
      stroke: B_STROKE,
      strokeWidth: 1.5,
      strokeLinecap: 'round',
      strokeLinejoin: 'round',
    },
    {
      tag: 'path',
      d: 'M 11,38.5 A 35,35 1 0 0 34,38.5 M 11,29 A 35,35 1 0 1 34,29 M 12.5,31.5 L 32.5,31.5 M 11.5,34.5 A 35,35 1 0 0 33.5,34.5',
      fill: 'none',
      stroke: B_DETAIL,
      strokeWidth: 1.2,
      strokeLinecap: 'round',
    },
    { tag: 'circle', cx: 6, cy: 12, r: 2, fill: B_FILL, stroke: B_STROKE, strokeWidth: 1.5 },
    { tag: 'circle', cx: 14, cy: 9, r: 2, fill: B_FILL, stroke: B_STROKE, strokeWidth: 1.5 },
    { tag: 'circle', cx: 22.5, cy: 8, r: 2, fill: B_FILL, stroke: B_STROKE, strokeWidth: 1.5 },
    { tag: 'circle', cx: 31, cy: 9, r: 2, fill: B_FILL, stroke: B_STROKE, strokeWidth: 1.5 },
    { tag: 'circle', cx: 39, cy: 12, r: 2, fill: B_FILL, stroke: B_STROKE, strokeWidth: 1.5 },
  ],
  // White King
  K: [
    {
      tag: 'path',
      d: 'M 22.5,11.63 L 22.5,6 M 20,8 L 25,8',
      fill: 'none',
      stroke: W_STROKE,
      strokeWidth: 1.65,
      strokeLinecap: 'round',
    },
    {
      tag: 'path',
      d: 'M 22.5,25 C 22.5,25 27,17.5 25.5,14.5 C 25.5,14.5 24.5,12 22.5,12 C 20.5,12 19.5,14.5 19.5,14.5 C 18,17.5 22.5,25 22.5,25',
      fill: W_FILL,
      stroke: W_STROKE,
      strokeWidth: 1.5,
      strokeLinecap: 'round',
      strokeLinejoin: 'round',
    },
    {
      tag: 'path',
      d: 'M 11.5,37 C 17,40.5 27,40.5 32.5,37 L 32.5,30 C 32.5,30 41.5,25.5 38.5,19.5 C 34.5,13 25,16 22.5,23.5 L 22.5,27 L 22.5,23.5 C 19,16 9.5,13 6.5,19.5 C 3.5,25.5 11.5,29.5 11.5,29.5 L 11.5,37 z',
      fill: W_FILL,
      stroke: W_STROKE,
      strokeWidth: 1.5,
      strokeLinecap: 'round',
      strokeLinejoin: 'round',
    },
    {
      tag: 'path',
      d: 'M 11.5,30 C 17,27 27,27 32.5,30 M 11.5,33.5 C 17,30.5 27,30.5 32.5,33.5 M 11.5,37 C 17,34 27,34 32.5,37',
      fill: 'none',
      stroke: W_STROKE,
      strokeWidth: 1.35,
      strokeLinecap: 'round',
    },
  ],
  // Black King
  k: [
    {
      tag: 'path',
      d: 'M 22.5,11.63 L 22.5,6 M 20,8 L 25,8',
      fill: 'none',
      stroke: B_STROKE,
      strokeWidth: 2,
      strokeLinecap: 'round',
    },
    {
      tag: 'path',
      d: 'M 22.5,25 C 22.5,25 27,17.5 25.5,14.5 C 25.5,14.5 24.5,12 22.5,12 C 20.5,12 19.5,14.5 19.5,14.5 C 18,17.5 22.5,25 22.5,25',
      fill: B_FILL,
      stroke: B_STROKE,
      strokeWidth: 1.5,
      strokeLinecap: 'round',
      strokeLinejoin: 'round',
    },
    {
      tag: 'path',
      d: 'M 11.5,37 C 17,40.5 27,40.5 32.5,37 L 32.5,30 C 32.5,30 41.5,25.5 38.5,19.5 C 34.5,13 25,16 22.5,23.5 L 22.5,27 L 22.5,23.5 C 19,16 9.5,13 6.5,19.5 C 3.5,25.5 11.5,29.5 11.5,29.5 L 11.5,37 z',
      fill: B_FILL,
      stroke: B_STROKE,
      strokeWidth: 1.5,
      strokeLinecap: 'round',
      strokeLinejoin: 'round',
    },
    {
      tag: 'path',
      d: 'M 11.5,30 C 17,27 27,27 32.5,30 M 11.5,33.5 C 17,30.5 27,30.5 32.5,33.5 M 11.5,37 C 17,34 27,34 32.5,37',
      fill: 'none',
      stroke: B_DETAIL,
      strokeWidth: 1.2,
      strokeLinecap: 'round',
    },
    {
      tag: 'path',
      d: 'M 32,29.5 C 32,29.5 40.5,25.5 38.03,19.85 C 34.15,14 25,18 22.5,24.5 L 22.51,26.6 L 22.5,24.5 C 20,18 9.906,14 6.997,19.85 C 4.5,25.5 11.85,28.85 11.85,28.85',
      fill: 'none',
      stroke: B_DETAIL,
      strokeWidth: 1.15,
      strokeLinecap: 'round',
    },
  ],
};

function escapeAttr(val: string | number): string {
  return String(val).replace(/&/g, '&amp;').replace(/"/g, '&quot;');
}

function serializeAttrs(attrs: ChessSvgBaseAttrs): string {
  const parts: string[] = [];
  if (attrs.fill !== undefined) parts.push(`fill="${escapeAttr(attrs.fill)}"`);
  if (attrs.stroke !== undefined) parts.push(`stroke="${escapeAttr(attrs.stroke)}"`);
  if (attrs.strokeWidth !== undefined) parts.push(`stroke-width="${escapeAttr(attrs.strokeWidth)}"`);
  if (attrs.strokeLinecap !== undefined) parts.push(`stroke-linecap="${escapeAttr(attrs.strokeLinecap)}"`);
  if (attrs.strokeLinejoin !== undefined) parts.push(`stroke-linejoin="${escapeAttr(attrs.strokeLinejoin)}"`);
  if (attrs.fillRule !== undefined) parts.push(`fill-rule="${escapeAttr(attrs.fillRule)}"`);
  return parts.join(' ');
}

/**
 * Serializes a chess piece's primitives into SVG markup elements (for standalone SVG export).
 */
export function serializeChessPieceSvg(piece: ChessPieceCode): string {
  const primitives = CHESS_PIECE_SHAPES[piece] || [];
  return primitives
    .map((p) => {
      const common = serializeAttrs(p);
      if (p.tag === 'path') {
        return `<path d="${escapeAttr(p.d)}"${common ? ` ${common}` : ''}/>`;
      }
      if (p.tag === 'circle') {
        return `<circle cx="${p.cx}" cy="${p.cy}" r="${p.r}"${common ? ` ${common}` : ''}/>`;
      }
      const rx = p.rx !== undefined ? ` rx="${p.rx}"` : '';
      return `<rect x="${p.x}" y="${p.y}" width="${p.width}" height="${p.height}"${rx}${common ? ` ${common}` : ''}/>`;
    })
    .join('');
}
