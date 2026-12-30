import test from 'node:test';
import assert from 'node:assert/strict';
import {
  STUDIO_THEME_PRESETS,
  STORAGE_THEME_PRESET_KEY,
  resolveStudioThemePreset,
  resolveThemePreference,
  resolveEffectiveTheme,
  getStudioThemePreset,
  getTimeOfDayGreeting,
  getModelFamilyMeta,
} from './studioTheme';

test('STUDIO_THEME_PRESETS exposes all 4 presets including classic monochrome', () => {
  const ids = STUDIO_THEME_PRESETS.map((preset) => preset.id);
  assert.deepEqual(ids, ['warm', 'nordic', 'forest', 'classic']);
  assert.equal(STORAGE_THEME_PRESET_KEY, 'foundry_theme_preset_v1');

  for (const preset of STUDIO_THEME_PRESETS) {
    assert.ok(preset.name.length > 0);
    assert.ok(preset.tagline.length > 0);
    assert.equal(preset.darkSwatches.length, 3);
    assert.equal(preset.lightSwatches.length, 3);
  }
});

test('resolveStudioThemePreset validates known ids and defaults unknown values to warm', () => {
  assert.equal(resolveStudioThemePreset('warm'), 'warm');
  assert.equal(resolveStudioThemePreset('nordic'), 'nordic');
  assert.equal(resolveStudioThemePreset('forest'), 'forest');
  assert.equal(resolveStudioThemePreset('classic'), 'classic');
  assert.equal(resolveStudioThemePreset('unknown'), 'warm');
  assert.equal(resolveStudioThemePreset(''), 'warm');
  assert.equal(resolveStudioThemePreset(null), 'warm');
  assert.equal(resolveStudioThemePreset(undefined), 'warm');
});

test('getStudioThemePreset returns matching preset metadata', () => {
  assert.equal(getStudioThemePreset('classic').name, 'Classic Monochrome');
  assert.equal(getStudioThemePreset('forest').name, 'Botanical Ink');
  assert.equal(getStudioThemePreset('nordic').name, 'Nordic Slate');
  assert.equal(getStudioThemePreset('warm').name, 'Warm Studio');
});

test('getTimeOfDayGreeting adapts cleanly across all 4 day windows', () => {
  assert.equal(getTimeOfDayGreeting(new Date(2026, 0, 1, 8, 30)).salutation, 'Good morning');
  assert.equal(getTimeOfDayGreeting(new Date(2026, 0, 1, 14, 0)).salutation, 'Good afternoon');
  assert.equal(getTimeOfDayGreeting(new Date(2026, 0, 1, 19, 15)).salutation, 'Good evening');
  assert.equal(getTimeOfDayGreeting(new Date(2026, 0, 1, 23, 45)).salutation, 'Working late');
  assert.equal(getTimeOfDayGreeting(new Date(2026, 0, 1, 2, 10)).salutation, 'Working late');
});

test('getModelFamilyMeta resolves well-known model families and clean fallbacks', () => {
  assert.equal(getModelFamilyMeta('gemma4-12b').monogram, 'Gm');
  assert.equal(getModelFamilyMeta('Qwen/Qwen2.5-Coder-32B').monogram, 'Qw');
  assert.equal(getModelFamilyMeta('meta-llama/Llama-3.3-70B').monogram, 'Ll');
  assert.equal(getModelFamilyMeta('ornith-1.5-9b').monogram, 'Or');
  assert.equal(getModelFamilyMeta('deepseek-r1:14b').monogram, 'Ds');
  assert.equal(getModelFamilyMeta('claude-3.7-sonnet').monogram, 'Cl');
  assert.equal(getModelFamilyMeta('gemini-2.5-pro').monogram, 'Ge');
  assert.equal(getModelFamilyMeta('mistral-small-24b').monogram, 'Mi');
  assert.equal(getModelFamilyMeta('gpt-4.1').monogram, 'Gp');
  assert.equal(getModelFamilyMeta('phi-4-mini').monogram, 'Ph');
  assert.equal(getModelFamilyMeta('grok-3').monogram, 'Gk');

  // Namespaced custom local model fallback
  assert.equal(getModelFamilyMeta('local/solaris-7b:q4').monogram, 'So');
  assert.equal(getModelFamilyMeta('').monogram, 'AI');
  assert.equal(getModelFamilyMeta(null).monogram, 'AI');
});

test('resolveThemePreference and resolveEffectiveTheme handle system, dark, light, and unknown values', () => {
  assert.equal(resolveThemePreference('system'), 'system');
  assert.equal(resolveThemePreference('dark'), 'dark');
  assert.equal(resolveThemePreference('light'), 'light');
  assert.equal(resolveThemePreference('unknown'), 'dark');
  assert.equal(resolveThemePreference(null), 'dark');
  assert.equal(resolveThemePreference(undefined), 'dark');

  assert.equal(resolveEffectiveTheme('system', true), 'dark');
  assert.equal(resolveEffectiveTheme('system', false), 'light');
  assert.equal(resolveEffectiveTheme('dark', false), 'dark');
  assert.equal(resolveEffectiveTheme('light', true), 'light');
});
