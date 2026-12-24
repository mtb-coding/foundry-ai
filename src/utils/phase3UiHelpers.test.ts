import test from 'node:test';
import assert from 'node:assert/strict';
import { getEmptyStateContent } from './emptyStateContent';
import { filterSettingsSections, SETTINGS_SECTIONS } from './settingsSearch';

test('getEmptyStateContent renders calm 4-card Everyday Mode launcher when workspace tools are off', () => {
  const everyday = getEmptyStateContent({
    agentMode: true,
    planMode: false,
    deepResearchMode: false,
    workspaceToolsEnabled: false,
  });

  assert.equal(everyday.eyebrow, 'Everyday Mode · Local');
  assert.equal(everyday.headline, 'How can I help today?');
  assert.equal(everyday.gridCols, 2);
  assert.equal(everyday.cards.length, 4);
  assert.ok(everyday.cards.some((c) => /python|chart/i.test(`${c.title} ${c.prompt}`)));
  assert.ok(everyday.cards.some((c) => /csv|dataset/i.test(`${c.title} ${c.subtitle}`)));
});

test('getEmptyStateContent switches cleanly to Developer, Plan, and Deep Research starters', () => {
  const dev = getEmptyStateContent({
    agentMode: true,
    planMode: false,
    deepResearchMode: false,
    workspaceToolsEnabled: true,
  });
  assert.equal(dev.headline, 'What are we building today?');
  assert.equal(dev.gridCols, 3);
  assert.equal(dev.cards.length, 3);

  const plan = getEmptyStateContent({
    agentMode: true,
    planMode: true,
    deepResearchMode: false,
    workspaceToolsEnabled: false,
  });
  assert.equal(plan.headline, 'What shall we design first?');

  const research = getEmptyStateContent({
    agentMode: true,
    planMode: false,
    deepResearchMode: true,
    workspaceToolsEnabled: false,
  });
  assert.equal(research.headline, 'What should we investigate?');
});

test('filterSettingsSections groups Everyday vs Advanced and filters multi-token queries accurately', () => {
  const all = filterSettingsSections('');
  assert.equal(all.isFiltered, false);
  assert.equal(all.totalMatches, SETTINGS_SECTIONS.length);
  assert.ok(all.everyday.length >= 3);
  assert.ok(all.advanced.length >= 4);

  const pythonMatch = filterSettingsSections('python pip');
  assert.equal(pythonMatch.isFiltered, true);
  assert.equal(pythonMatch.totalMatches, 1);
  assert.equal(pythonMatch.advanced[0]?.id, 'settings-sec-agent');

  const promptMatch = filterSettingsSections('system prompt');
  assert.equal(promptMatch.totalMatches, 1);
  assert.equal(promptMatch.advanced[0]?.id, 'settings-sec-inference');

  const voiceMatch = filterSettingsSections('microphone');
  assert.equal(voiceMatch.everyday.some((s) => s.id === 'settings-sec-voice'), true);

  const empty = filterSettingsSections('nonexistent-xyz-setting');
  assert.equal(empty.totalMatches, 0);
  assert.equal(empty.everyday.length, 0);
  assert.equal(empty.advanced.length, 0);
});
