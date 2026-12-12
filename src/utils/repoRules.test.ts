import test from 'node:test';
import assert from 'node:assert/strict';
import type { WorkspaceFile } from '../types/harness';
import { collectRepoRules, formatRepoRulesBlock } from './repoRules';

function makeFile(path: string, content: string): WorkspaceFile {
  return {
    path,
    content,
    language: 'markdown',
    updatedAt: Date.now(),
    createdBy: 'user',
  };
}

test('collectRepoRules discovers instruction files in priority order and merges disk + workspace overrides', () => {
  const disk = [
    { path: 'CLAUDE.md', content: 'Old claude rules' },
    { path: 'AGENTS.md', content: 'Always run npm test before finishing.' },
  ];
  const ws: Record<string, WorkspaceFile> = {
    'CLAUDE.md': makeFile('CLAUDE.md', 'Updated in-memory Claude rules'),
    'FOUNDRY.md': makeFile('FOUNDRY.md', 'Use Tailwind v4 and node:test.'),
    'README.md': makeFile('README.md', 'Not a rule file'),
  };

  const rules = collectRepoRules(ws, disk);
  assert.deepEqual(
    rules.map((r) => r.path),
    ['FOUNDRY.md', 'AGENTS.md', 'CLAUDE.md']
  );
  assert.equal(rules[2].content, 'Updated in-memory Claude rules');

  const block = formatRepoRulesBlock(rules);
  assert.match(block, /<repo_instructions>/);
  assert.match(block, /path="FOUNDRY\.md"/);
  assert.match(block, /Always run npm test/);
});

test('collectRepoRules caps oversized instruction files cleanly and returns empty block when none exist', () => {
  const huge = 'Rule line.\n'.repeat(1000);
  const rules = collectRepoRules({ 'AGENTS.md': makeFile('AGENTS.md', huge) });
  assert.equal(rules.length, 1);
  assert.equal(rules[0].truncated, true);
  assert.ok(rules[0].content.length <= 3600);
  assert.equal(formatRepoRulesBlock([]), '');
});
