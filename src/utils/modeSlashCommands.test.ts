import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MODE_SLASH_COMMANDS,
  WORKSPACE_TIER_SLASH_COMMANDS,
  matchModeSlashCommands,
  matchWorkspaceTierSlashCommands,
  parseLeadingModeSlashCommand,
  parseLeadingWorkspaceTierSlashCommand,
  rankSlashSuggestions,
  resolveActiveExecutionMode,
  stripTrailingSlashToken,
} from './modeSlashCommands';

test('matchModeSlashCommands returns all 4 modes on empty query and matches commands & aliases', () => {
  assert.deepEqual(
    matchModeSlashCommands('').map((c) => c.command),
    ['agent', 'plan', 'research', 'chat']
  );
  assert.deepEqual(
    matchModeSlashCommands('res').map((c) => c.command),
    ['research']
  );
  assert.deepEqual(
    matchModeSlashCommands('deepsearch').map((c) => c.command),
    ['research']
  );
  assert.deepEqual(
    matchModeSlashCommands('pl').map((c) => c.command),
    ['plan']
  );
  assert.deepEqual(
    matchModeSlashCommands('direct').map((c) => c.command),
    ['chat']
  );
});

test('parseLeadingModeSlashCommand parses standalone switches and one-shot mode prompts', () => {
  assert.deepEqual(parseLeadingModeSlashCommand('/research'), {
    mode: 'research',
    command: 'research',
    remainder: '',
  });
  assert.deepEqual(parseLeadingModeSlashCommand('/deep-research Compare SQLite vs DuckDB'), {
    mode: 'research',
    command: 'deep-research',
    remainder: 'Compare SQLite vs DuckDB',
  });
  assert.deepEqual(parseLeadingModeSlashCommand('  /plan   Refactor auth middleware  '), {
    mode: 'plan',
    command: 'plan',
    remainder: 'Refactor auth middleware',
  });
  assert.deepEqual(parseLeadingModeSlashCommand('/agent Fix tests'), {
    mode: 'agent',
    command: 'agent',
    remainder: 'Fix tests',
  });
  assert.deepEqual(parseLeadingModeSlashCommand('/chat Explain closures'), {
    mode: 'chat',
    command: 'chat',
    remainder: 'Explain closures',
  });
});

test('parseLeadingModeSlashCommand ignores unknown slash commands so /skills pass through', () => {
  assert.equal(parseLeadingModeSlashCommand('/react-review check App.tsx'), null);
  assert.equal(parseLeadingModeSlashCommand('Please explain /plan in prose'), null);
  assert.equal(parseLeadingModeSlashCommand(''), null);
});

test('stripTrailingSlashToken removes trailing slash query while preserving earlier text', () => {
  assert.equal(stripTrailingSlashToken('/res'), '');
  assert.equal(stripTrailingSlashToken('/'), '');
  assert.equal(stripTrailingSlashToken('Compare SQLite /res'), 'Compare SQLite ');
});

test('resolveActiveExecutionMode prioritizes research > plan > agent > chat', () => {
  assert.equal(
    resolveActiveExecutionMode({ agentMode: true, planMode: false, deepResearchMode: true }),
    'research'
  );
  assert.equal(
    resolveActiveExecutionMode({ agentMode: true, planMode: true, deepResearchMode: false }),
    'plan'
  );
  assert.equal(
    resolveActiveExecutionMode({ agentMode: true, planMode: false, deepResearchMode: false }),
    'agent'
  );
  assert.equal(
    resolveActiveExecutionMode({ agentMode: false, planMode: false, deepResearchMode: false }),
    'chat'
  );
});

test('rankSlashSuggestions caps output strictly to top 3 results and ranks modes + skills accurately', () => {
  const sampleSkills = [
    { id: '1', slug: 'frontend-craft', name: 'Frontend UI Craft', description: 'React & Tailwind polish', enabled: true },
    { id: '2', slug: 'test-driven-fix', name: 'Test-Driven Bug Fix', description: 'Isolate root cause & patch', enabled: true },
    { id: '3', slug: 'code-review', name: 'Code Review', description: 'Audit diffs for bugs', enabled: true },
    { id: '4', slug: 'disabled-skill', name: 'Disabled', description: 'Should not appear', enabled: false },
  ];

  // Empty query returns strictly the top 3 primary modes and counts the rest
  const empty = rankSlashSuggestions('', MODE_SLASH_COMMANDS, sampleSkills, 3);
  assert.equal(empty.items.length, 3);
  assert.equal(empty.totalMatches, 7);
  assert.equal(empty.remainingCount, 4);
  assert.deepEqual(
    empty.items.map((i) => (i.kind === 'skill' ? i.skill.slug : i.command.command)),
    ['agent', 'plan', 'research']
  );

  // Prefix query ranks exact/prefix matches first across modes & skills
  const cMatches = rankSlashSuggestions('c', MODE_SLASH_COMMANDS, sampleSkills, 3);
  assert.equal(cMatches.items.length, 3);
  assert.equal(cMatches.items[0].kind, 'mode');
  if (cMatches.items[0].kind === 'mode') {
    assert.equal(cMatches.items[0].command.command, 'chat');
  }
  assert.equal(cMatches.items[1].kind, 'skill');
  if (cMatches.items[1].kind === 'skill') {
    assert.equal(cMatches.items[1].skill.slug, 'code-review');
  }

  // Skill-specific prefix surfaces the matching skill directly at #1
  const frMatches = rankSlashSuggestions('fr', MODE_SLASH_COMMANDS, sampleSkills, 3);
  assert.equal(frMatches.items.length, 1);
  assert.equal(frMatches.items[0].kind, 'skill');
  if (frMatches.items[0].kind === 'skill') {
    assert.equal(frMatches.items[0].skill.slug, 'frontend-craft');
  }

  // Alias match surfaces /research at #1
  const drMatches = rankSlashSuggestions('dr', MODE_SLASH_COMMANDS, sampleSkills, 3);
  assert.equal(drMatches.items[0].kind, 'mode');
  if (drMatches.items[0].kind === 'mode') {
    assert.equal(drMatches.items[0].command.command, 'research');
  }

  // Disabled skills are excluded
  const disabledMatches = rankSlashSuggestions('disabled', MODE_SLASH_COMMANDS, sampleSkills, 3);
  assert.equal(disabledMatches.items.length, 0);
});

test('workspace tier slash commands match /everyday, /developer, and their aliases', () => {
  assert.deepEqual(
    matchWorkspaceTierSlashCommands('').map((c) => c.command),
    ['everyday', 'developer']
  );
  assert.deepEqual(
    matchWorkspaceTierSlashCommands('dev').map((c) => c.command),
    ['developer']
  );
  assert.deepEqual(
    matchWorkspaceTierSlashCommands('work').map((c) => c.command),
    ['developer']
  );
  assert.deepEqual(
    matchWorkspaceTierSlashCommands('lean').map((c) => c.command),
    ['everyday']
  );

  assert.deepEqual(parseLeadingWorkspaceTierSlashCommand('/everyday'), {
    tier: 'everyday',
    command: 'everyday',
    remainder: '',
  });
  assert.deepEqual(parseLeadingWorkspaceTierSlashCommand('/lean Plot sin(x)'), {
    tier: 'everyday',
    command: 'lean',
    remainder: 'Plot sin(x)',
  });
  assert.deepEqual(parseLeadingWorkspaceTierSlashCommand('  /dev   Fix the failing test  '), {
    tier: 'developer',
    command: 'dev',
    remainder: 'Fix the failing test',
  });
  assert.deepEqual(parseLeadingWorkspaceTierSlashCommand('/workspace'), {
    tier: 'developer',
    command: 'workspace',
    remainder: '',
  });
  assert.equal(parseLeadingWorkspaceTierSlashCommand('/plan Check files'), null);
  assert.equal(parseLeadingWorkspaceTierSlashCommand('/unknown-skill hi'), null);
});

test('rankSlashSuggestions surfaces /everyday and /developer alongside modes and skills', () => {
  const sampleSkills = [
    { id: '1', slug: 'frontend-craft', name: 'Frontend UI Craft', description: 'React & Tailwind polish', enabled: true },
  ];

  const all = rankSlashSuggestions('', MODE_SLASH_COMMANDS, sampleSkills, 6, WORKSPACE_TIER_SLASH_COMMANDS);
  assert.deepEqual(
    all.items.map((i) => (i.kind === 'skill' ? i.skill.slug : i.command.command)),
    ['agent', 'plan', 'research', 'chat', 'everyday', 'developer']
  );
  assert.equal(all.remainingCount, 1);

  const devMatches = rankSlashSuggestions('dev', MODE_SLASH_COMMANDS, sampleSkills, 6, WORKSPACE_TIER_SLASH_COMMANDS);
  assert.equal(devMatches.items[0]?.kind, 'tier');
  if (devMatches.items[0]?.kind === 'tier') {
    assert.equal(devMatches.items[0].command.command, 'developer');
  }

  const evMatches = rankSlashSuggestions('ev', MODE_SLASH_COMMANDS, sampleSkills, 6, WORKSPACE_TIER_SLASH_COMMANDS);
  assert.equal(evMatches.items[0]?.kind, 'tier');
  if (evMatches.items[0]?.kind === 'tier') {
    assert.equal(evMatches.items[0].command.command, 'everyday');
  }
});

