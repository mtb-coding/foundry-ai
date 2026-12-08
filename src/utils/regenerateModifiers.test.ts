import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyDemoRegenerateModifier,
  buildRegenerateModifierInstruction,
  REGENERATE_MODIFIERS,
} from './regenerateModifiers';

test('REGENERATE_MODIFIERS exposes shorter, more_detailed, and simpler options', () => {
  const ids = REGENERATE_MODIFIERS.map((m) => m.id);
  assert.deepEqual(ids, ['shorter', 'more_detailed', 'simpler']);
});

test('buildRegenerateModifierInstruction wraps selected modifier in a clear directive block', () => {
  assert.equal(buildRegenerateModifierInstruction(undefined), '');
  const shorter = buildRegenerateModifierInstruction('shorter');
  assert.match(shorter, /<response_style_override mode="shorter">/);
  assert.match(shorter, /shorter/i);

  const simpler = buildRegenerateModifierInstruction('simpler');
  assert.match(simpler, /<response_style_override mode="simpler">/);
  assert.match(simpler, /plain language/i);
});

test('applyDemoRegenerateModifier produces distinct transformations for each modifier', () => {
  const sample = 'First paragraph with key answer.\n\nSecond paragraph with extra details.';
  assert.equal(applyDemoRegenerateModifier(sample, undefined), sample);

  const shorter = applyDemoRegenerateModifier(sample, 'shorter');
  assert.match(shorter, /First paragraph/);
  assert.doesNotMatch(shorter, /Second paragraph/);

  const detailed = applyDemoRegenerateModifier(sample, 'more_detailed');
  assert.match(detailed, /Additional Detail/);

  const simpler = applyDemoRegenerateModifier(sample, 'simpler');
  assert.match(simpler, /plain-language version/i);
});
