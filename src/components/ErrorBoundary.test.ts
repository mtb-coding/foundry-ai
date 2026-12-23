import test from 'node:test';
import assert from 'node:assert/strict';
import { ErrorBoundary, isMissingChunkError } from './ErrorBoundary';

const props = (resetKey: unknown) => ({ name: 'Panel', resetKey, children: null });

test('a boundary keeps its error until the reset key changes', () => {
  const error = new Error('boom');
  assert.equal(ErrorBoundary.getDerivedStateFromError(error).error, error);
  assert.equal(ErrorBoundary.getDerivedStateFromError('boom').error?.message, 'boom');
  assert.equal(ErrorBoundary.getDerivedStateFromProps(props(1), { error, resetKey: 1 }), null);
  assert.deepEqual(ErrorBoundary.getDerivedStateFromProps(props(2), { error, resetKey: 1 }), {
    error: null,
    resetKey: 2,
  });
});

test('missing lazy-loaded files are recognised in each browser', () => {
  for (const message of [
    'Failed to fetch dynamically imported module: http://x/a.js',
    'error loading dynamically imported module: http://x/a.js',
    'Importing a module script failed.',
  ]) {
    assert.equal(isMissingChunkError(new Error(message)), true, message);
  }
  assert.equal(isMissingChunkError(new Error('x is undefined')), false);
});
