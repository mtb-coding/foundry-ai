import test from 'node:test';
import assert from 'node:assert/strict';
import {
  extractInvokedSkills,
  findSkillByTarget,
  formatSkillsForSystemPrompt,
  getDefaultSkills,
  normalizeSkillSlug,
  parseSkillMarkdown,
  serializeSkillMarkdown,
  upsertSkillEntry,
} from './skillStore';

test('normalizeSkillSlug produces clean kebab-case slugs', () => {
  assert.equal(normalizeSkillSlug('React & Tailwind UI!!'), 'react-tailwind-ui');
  assert.equal(normalizeSkillSlug('   '), 'custom-skill');
});

test('parseSkillMarkdown and serializeSkillMarkdown round-trip YAML frontmatter and body', () => {
  const raw = `---
name: "API Design Guide"
slug: api-design
description: >-
  REST API contract design with strict input validation
  and pagination defaults.
always_active: true
---

# API Design Guide

1. Return consistent JSON error objects.
2. Validate all request payloads.`;

  const parsed = parseSkillMarkdown(raw);
  assert.equal(parsed.name, 'API Design Guide');
  assert.equal(parsed.slug, 'api-design');
  assert.equal(
    parsed.description,
    'REST API contract design with strict input validation and pagination defaults.'
  );
  assert.equal(parsed.alwaysActive, true);
  assert.match(parsed.instructions, /consistent JSON error objects/);

  const serialized = serializeSkillMarkdown(parsed);
  const reparsed = parseSkillMarkdown(serialized);
  assert.equal(reparsed.slug, 'api-design');
  assert.equal(reparsed.name, 'API Design Guide');
  assert.equal(reparsed.alwaysActive, true);
});

test('parseSkillMarkdown gracefully handles plain Markdown without frontmatter', () => {
  const parsed = parseSkillMarkdown('# Perf Audit\n\nCheck bundle sizes and re-renders.', 'perf.md');
  assert.equal(parsed.name, 'Perf Audit');
  assert.equal(parsed.slug, 'perf-audit');
  assert.match(parsed.description, /Check bundle sizes/);
});

test('extractInvokedSkills matches /slug tokens only for enabled skills', () => {
  const skills = getDefaultSkills();
  const disabled = skills.map((s) => (s.slug === 'code-review' ? { ...s, enabled: false } : s));

  const invoked = extractInvokedSkills(
    'Please use /frontend-craft and /code-review to polish /test-driven-fix.',
    disabled
  );
  assert.deepEqual(
    invoked.map((s) => s.slug),
    ['frontend-craft', 'test-driven-fix']
  );
});

test('formatSkillsForSystemPrompt injects alwaysActive and invoked skills in full while cataloging others', () => {
  const skills = getDefaultSkills();
  const { skills: withCustom, saved } = upsertSkillEntry(skills, {
    name: 'Strict TypeScript',
    slug: 'strict-ts',
    description: 'Enforce strict TS typing everywhere.',
    instructions: 'Never use any; prefer unknown and type guards.',
    alwaysActive: true,
  });

  const target = findSkillByTarget(withCustom, 'frontend-craft')!;
  const formatted = formatSkillsForSystemPrompt(withCustom, {
    agentMode: true,
    invokedSkillIds: [target.id],
  });

  assert.match(formatted, /<active_skills>/);
  assert.match(formatted, /slug="strict-ts"/);
  assert.match(formatted, /Never use any/);
  assert.match(formatted, /slug="frontend-craft"/);
  assert.match(formatted, /<available_skills>/);
  assert.match(formatted, /read_skill\(name="<slug>"\)/);
  assert.match(formatted, /- test-driven-fix \(Test-Driven Bug Fix\):/);
  assert.equal(saved.slug, 'strict-ts');
});
