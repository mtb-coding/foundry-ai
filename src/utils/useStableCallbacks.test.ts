import test from 'node:test';
import assert from 'node:assert/strict';
import { createStableCallbacks } from './useStableCallbacks';

test('stable callbacks keep their identity and call the latest version', () => {
  let latest = { greet: (name: string) => `hello ${name}` };
  const stable = createStableCallbacks(['greet'], () => latest);
  const { greet } = stable;
  assert.equal(greet('Ada'), 'hello Ada');

  latest = { greet: (name: string) => `goodbye ${name}` };
  assert.equal(stable.greet, greet);
  assert.equal(greet('Ada'), 'goodbye Ada');
});

test('a stable callback does nothing once its source is gone', () => {
  let latest: { speak?: () => string } = { speak: () => 'hi' };
  const { speak } = createStableCallbacks(['speak'], () => latest);
  latest = {};
  assert.equal(speak?.(), undefined);
});
