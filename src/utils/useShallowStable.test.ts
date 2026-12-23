import test from 'node:test';
import assert from 'node:assert/strict';
import { isShallowEqual } from './useShallowStable';

test('copies with the same entries are equal, and any changed entry is not', () => {
  const file = { content: 'a' };
  assert.equal(isShallowEqual({ 'a.ts': file }, { 'a.ts': file }), true);
  assert.equal(isShallowEqual({ 'a.ts': file }, { 'a.ts': { content: 'a' } }), false);
  assert.equal(isShallowEqual({ 'a.ts': file }, {}), false);
  assert.equal(isShallowEqual({ 'a.ts': undefined }, { 'b.ts': undefined }), false);
});
