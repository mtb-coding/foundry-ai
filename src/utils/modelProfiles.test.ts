import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BUILT_IN_PROFILES,
  deleteCustomProfile,
  getAllProfiles,
  loadCustomProfiles,
  resolveActiveProfile,
  saveCustomProfiles,
  upsertCustomProfile,
} from './modelProfiles';

test('built-in profiles include standard, latex researcher, frontend builder, and reviewer', () => {
  const ids = BUILT_IN_PROFILES.map((p) => p.id);
  assert.ok(ids.includes('standard'));
  assert.ok(ids.includes('latex_researcher'));
  assert.ok(ids.includes('frontend_builder'));
  assert.ok(ids.includes('code_reviewer'));
});

test('upsert, persist, resolve, and delete custom profiles cleanly', () => {
  const store = new Map<string, string>();
  const mockStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => {
      store.set(k, v);
    },
  };

  const { profiles: afterAdd, saved } = upsertCustomProfile([], {
    name: 'Grant Writer',
    description: 'NSF & NIH style proposals in LaTeX',
    instructions: 'Format budgets cleanly using booktabs.',
    defaultModel: 'qwen2.5-coder:32b',
    temperature: 0.3,
    agentMode: false,
    thinkEnabled: true,
  });

  assert.ok(saved);
  assert.equal(afterAdd.length, 1);
  saveCustomProfiles(afterAdd, mockStorage);

  const loaded = loadCustomProfiles(mockStorage);
  assert.equal(loaded.length, 1);
  assert.equal(loaded[0].name, 'Grant Writer');
  assert.equal(loaded[0].defaultModel, 'qwen2.5-coder:32b');

  const resolved = resolveActiveProfile(loaded[0].id, loaded);
  assert.equal(resolved.name, 'Grant Writer');

  const all = getAllProfiles(loaded);
  assert.equal(all.length, BUILT_IN_PROFILES.length + 1);

  const afterDelete = deleteCustomProfile(loaded, loaded[0].id);
  assert.equal(afterDelete.length, 0);
  assert.equal(resolveActiveProfile(loaded[0].id, afterDelete).id, 'standard');
});
