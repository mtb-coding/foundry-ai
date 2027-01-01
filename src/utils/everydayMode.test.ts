import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveSessionWorkspaceToolsEnabled } from './everydayMode';
import { buildHarnessSystemPrompt } from './harnessParser';
import { filterActiveAgentTools } from './agentRunner';
import { computeContextBudget } from './contextBudget';
import { BUILT_IN_SKILLS } from './skillStore';

test('resolveSessionWorkspaceToolsEnabled uses Lean Everyday Mode for fresh general chats and unlocks on workspace activity', () => {
  assert.equal(
    resolveSessionWorkspaceToolsEnabled({
      autoLeanEverydayMode: true,
      systemPreset: 'standard',
      sessionFiles: {},
    }),
    false
  );

  assert.equal(
    resolveSessionWorkspaceToolsEnabled({
      autoLeanEverydayMode: true,
      systemPreset: 'custom',
      sessionFiles: {},
    }),
    false
  );

  assert.equal(
    resolveSessionWorkspaceToolsEnabled({
      autoLeanEverydayMode: false,
      systemPreset: 'standard',
      sessionFiles: {},
    }),
    true
  );

  assert.equal(
    resolveSessionWorkspaceToolsEnabled({
      autoLeanEverydayMode: true,
      diskRoot: 'D:/projects/app',
    }),
    true
  );

  assert.equal(
    resolveSessionWorkspaceToolsEnabled({
      autoLeanEverydayMode: true,
      sessionFiles: { 'src/index.ts': { path: 'src/index.ts', content: '' } },
    }),
    true
  );

  assert.equal(
    resolveSessionWorkspaceToolsEnabled({
      autoLeanEverydayMode: true,
      projectFiles: { 'notes.md': { path: 'notes.md', content: '' } },
    }),
    true
  );

  assert.equal(
    resolveSessionWorkspaceToolsEnabled({
      autoLeanEverydayMode: true,
      workspaceToolsForced: true,
    }),
    true
  );

  assert.equal(
    resolveSessionWorkspaceToolsEnabled({
      autoLeanEverydayMode: true,
      planMode: true,
    }),
    true
  );

  for (const preset of ['vibe_coder', 'architect', 'reviewer'] as const) {
    assert.equal(
      resolveSessionWorkspaceToolsEnabled({
        autoLeanEverydayMode: true,
        systemPreset: preset,
      }),
      true,
      `expected coding preset ${preset} to enable workspace tools`
    );
  }

  // Explicit /everyday override forces lean mode even with linked folder, files, or global toggle off
  assert.equal(
    resolveSessionWorkspaceToolsEnabled({
      autoLeanEverydayMode: false,
      diskRoot: 'D:/projects/app',
      sessionFiles: { 'src/index.ts': { path: 'src/index.ts', content: '' } },
      workspaceToolsForced: true,
      workspaceToolsOverride: 'everyday',
    }),
    false
  );

  // Explicit /developer override enables full workspace tools in an empty general chat
  assert.equal(
    resolveSessionWorkspaceToolsEnabled({
      autoLeanEverydayMode: true,
      systemPreset: 'standard',
      sessionFiles: {},
      workspaceToolsOverride: 'developer',
    }),
    true
  );
});

test('Lean Everyday Mode keeps everyday and artifact tools while dropping workspace/shell tools and cutting startup tokens sharply', () => {
  const everydayTools = filterActiveAgentTools({
    workspaceToolsEnabled: false,
    allowSubAgents: false,
    allowAskUser: true,
    pythonToolEnabled: true,
    webToolsEnabled: true,
    memoryEnabled: true,
    compactContextEnabled: true,
    routinesEnabled: true,
    hasEnabledSkills: true,
    skillsWriteEnabled: true,
  });
  const everydayNames = everydayTools.map((t) => t.function.name);

  // Everyday + artifact tools remain available
  for (const keep of [
    'get_current_time',
    'attach_file',
    'load_tool',
    'run_python',
    'read_artifact',
    'write_artifact',
    'patch_artifact',
    'web_search',
    'fetch_url',
    'ask_user',
    'memory_write',
  ]) {
    assert.equal(everydayNames.includes(keep), true, `expected ${keep} in everyday tools`);
  }

  // Workspace file & shell tools (and deferred specialty tools) are excluded by default
  for (const hide of [
    'list_files',
    'find_files',
    'read_file',
    'search_code',
    'code_intel',
    'write_file',
    'patch_file',
    'delete_file',
    'run_command',
    'terminal',
    'inspect_browser',
    'spawn_subagents',
    'render_chessboard',
  ]) {
    assert.equal(everydayNames.includes(hide), false, `expected ${hide} omitted in everyday mode`);
  }

  const everydayPrompt = buildHarnessSystemPrompt('standard', '', {}, true, {
    workspaceToolsEnabled: false,
    subAgentsEnabled: false,
    askUserEnabled: true,
    pythonToolEnabled: true,
    pythonPackages: ['numpy', 'matplotlib'],
    webToolsEnabled: true,
    memoryEnabled: true,
    skills: BUILT_IN_SKILLS,
  });

  assert.match(everydayPrompt, /\brun_python\b/);
  assert.match(everydayPrompt, /\bwrite_artifact\b/);
  assert.match(everydayPrompt, /\(stdlib; libs: numpy, matplotlib\)/);
  assert.doesNotMatch(everydayPrompt, /<foundry_file path=/);
  assert.doesNotMatch(everydayPrompt, /\bcode_intel\b/);
  assert.doesNotMatch(everydayPrompt, /\brun_command\b/);
  assert.doesNotMatch(everydayPrompt, /\bdelete_file\b/);

  const fullTools = filterActiveAgentTools({
    workspaceToolsEnabled: true,
    allowSubAgents: true,
    allowAskUser: true,
    pythonToolEnabled: true,
    webToolsEnabled: true,
    memoryEnabled: true,
    compactContextEnabled: true,
    routinesEnabled: true,
    hasEnabledSkills: true,
    skillsWriteEnabled: true,
  });
  const fullPrompt = buildHarnessSystemPrompt('standard', '', {}, true, {
    workspaceToolsEnabled: true,
    subAgentsEnabled: true,
    askUserEnabled: true,
    pythonToolEnabled: true,
    pythonPackages: ['numpy', 'matplotlib'],
    webToolsEnabled: true,
    memoryEnabled: true,
    skills: BUILT_IN_SKILLS,
  });

  const everydayBudget = computeContextBudget({
    systemPrompt: everydayPrompt,
    tools: everydayTools,
    messages: [],
    numCtx: 32768,
  });
  const fullBudget = computeContextBudget({
    systemPrompt: fullPrompt,
    tools: fullTools,
    messages: [],
    numCtx: 32768,
  });

  const savedTokens = fullBudget.totalUsed - everydayBudget.totalUsed;
  assert.ok(
    savedTokens >= 1200,
    `Expected Lean Everyday Mode to save >= 1200 startup tokens, saved ${savedTokens} (everyday=${everydayBudget.totalUsed}, full=${fullBudget.totalUsed})`
  );
  assert.ok(
    everydayBudget.totalUsed < 3200,
    `Expected everyday startup budget < 3200 tokens, got ${everydayBudget.totalUsed}`
  );
});
