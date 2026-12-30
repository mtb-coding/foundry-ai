import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { SETTINGS_SECTIONS, filterSettingsSections } from './settingsSearch';

test('SettingsModal renders main sections in the exact same order as the sidebar', () => {
  const modalPath = path.resolve(process.cwd(), 'src/components/SettingsModal.tsx');
  const source = fs.readFileSync(modalPath, 'utf8');

  const domOrder: string[] = [];
  const tokenRegex = /id="(settings-sec-[a-z]+)"|<ImageGenSettingsSection\b/g;
  let match: RegExpExecArray | null;
  while ((match = tokenRegex.exec(source)) !== null) {
    domOrder.push(match[1] ?? 'settings-sec-imagegen');
  }

  const sidebarOrder = SETTINGS_SECTIONS.map((section) => section.id);
  assert.deepEqual(domOrder, sidebarOrder);
});

test('filterSettingsSections preserves Everyday and Advanced grouping', () => {
  const all = filterSettingsSections('');
  assert.equal(all.isFiltered, false);
  assert.deepEqual(
    all.everyday.map((s) => s.id),
    [
      'settings-sec-provider',
      'settings-sec-voice',
      'settings-sec-imagegen',
      'settings-sec-memory',
      'settings-sec-profiles',
      'settings-sec-appearance',
    ]
  );
  assert.deepEqual(
    all.advanced.map((s) => s.id),
    [
      'settings-sec-agent',
      'settings-sec-inference',
      'settings-sec-routing',
      'settings-sec-rag',
      'settings-sec-workspace',
    ]
  );

  const img = filterSettingsSections('comfyui');
  assert.equal(img.isFiltered, true);
  assert.equal(img.totalMatches, 1);
  assert.equal(img.everyday[0]?.id, 'settings-sec-imagegen');

  const themeSearch = filterSettingsSections('theme');
  assert.equal(themeSearch.isFiltered, true);
  assert.equal(themeSearch.totalMatches, 1);
  assert.equal(themeSearch.everyday[0]?.id, 'settings-sec-appearance');
});
