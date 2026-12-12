import test from 'node:test';
import assert from 'node:assert/strict';
import { parseAnsiSegments, sanitizeShellOutputForModel, stripAnsi } from './ansiFormat';

test('stripAnsi removes SGR colors, OSC titles, bracketed paste, and CR', () => {
  const raw = '\x1b]0;shell\x07\x1b[?2004h\x1b[32mPASS\x1b[0m ok\r\n';
  assert.equal(stripAnsi(raw), 'PASS ok\n');
});

test('sanitizeShellOutputForModel strips ANSI, resolves CR progress redraws, and collapses excess blank lines', () => {
  const raw = '\x1b[36mDownloading 10%\rDownloading 60%\r\x1b[32mDone!\x1b[0m   \n\n\n\n\x1b[31m1 error\x1b[0m\r\n';
  assert.equal(sanitizeShellOutputForModel(raw), 'Done!\n\n1 error');
});

test('parseAnsiSegments preserves SGR foreground colors and bold/reset transitions', () => {
  const raw = '\x1b[1;32m✓\x1b[0m test \x1b[31mFAIL\x1b[0m';
  const segs = parseAnsiSegments(raw);
  assert.equal(segs.length, 3);
  assert.deepEqual(segs[0], { text: '✓', colorClass: 'text-emerald-400', bold: true, dim: false });
  assert.deepEqual(segs[1], { text: ' test ', colorClass: undefined, bold: false, dim: false });
  assert.deepEqual(segs[2], { text: 'FAIL', colorClass: 'text-red-400', bold: false, dim: false });
});
