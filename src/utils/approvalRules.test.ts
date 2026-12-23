import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateApprovalRules,
  extractApprovalTarget,
  matchesApprovalPattern,
  removeApprovalRule,
  suggestBrowserPattern,
  suggestCommandPattern,
  suggestPathPattern,
  upsertApprovalRule,
} from './approvalRules';
import type { ToolApprovalRule } from '../types/harness';

test('suggestCommandPattern extracts safe CLI subcommand prefixes and strips shell chains', () => {
  assert.equal(suggestCommandPattern('npm test -- --watch'), 'npm test*');
  assert.equal(suggestCommandPattern('git status -s'), 'git status*');
  assert.equal(suggestCommandPattern('ls -la src/'), 'ls*');
  assert.equal(suggestCommandPattern('git status && rm -rf /'), 'git status*');
  assert.equal(suggestCommandPattern('npm --version'), 'npm*');
  assert.equal(suggestCommandPattern('npm&del x'), 'npm*');
});

test('suggestPathPattern and suggestBrowserPattern generate sensible defaults', () => {
  assert.equal(suggestPathPattern('src/utils/foo.ts', 'patch'), 'src/utils/*');
  assert.equal(suggestPathPattern('README.md', 'patch'), 'README.md');
  assert.equal(suggestPathPattern('src/utils/foo.ts', 'delete'), 'src/utils/foo.ts');
  assert.equal(suggestBrowserPattern('http://localhost:3000/settings?tab=1'), 'http://localhost:3000/*');
});

test('extractApprovalTarget handles command, terminal, browser, patch, delete, and MCP tools', () => {
  assert.deepEqual(extractApprovalTarget('run_command', { command: 'npm run build' }), {
    tool: 'command',
    target: 'npm run build',
    suggestedPattern: 'npm run*',
    label: 'npm run build',
  });
  assert.equal(extractApprovalTarget('terminal', { action: 'start', command: 'vite' })?.tool, 'command');
  assert.equal(extractApprovalTarget('terminal', { action: 'read', id: 't1' }), null);
  assert.equal(extractApprovalTarget('inspect_browser', { url: 'http://localhost:3000' })?.tool, 'browser');
  assert.equal(extractApprovalTarget('patch_file', { path: 'src/App.tsx' })?.tool, 'patch');
  assert.equal(extractApprovalTarget('delete_file', { path: 'tmp/old.txt' })?.tool, 'delete');
  assert.equal(extractApprovalTarget('mcp__github__list_issues', {})?.tool, 'mcp');
});

test('matchesApprovalPattern blocks shell chaining bypasses on command allow rules while allowing deny rules to match', () => {
  assert.equal(matchesApprovalPattern('git status*', 'git status', 'command', 'allow'), true);
  assert.equal(matchesApprovalPattern('git status*', 'git status -s', 'command', 'allow'), true);
  assert.equal(matchesApprovalPattern('git status*', 'git status2', 'command', 'allow'), false);
  // Security guard: chained command must NEVER be auto-allowed by simple prefix rule
  assert.equal(matchesApprovalPattern('git status*', 'git status && rm -rf /', 'command', 'allow'), false);
  assert.equal(matchesApprovalPattern('git status*', 'git status; whoami', 'command', 'allow'), false);
  assert.equal(matchesApprovalPattern('git status*', 'git status | cat', 'command', 'allow'), false);
  assert.equal(matchesApprovalPattern('git status*', 'git status $(id)', 'command', 'allow'), false);
  assert.equal(matchesApprovalPattern('git status*', 'git status & del x', 'command', 'allow'), false);
  assert.equal(matchesApprovalPattern('git status*', 'git status&del x', 'command', 'allow'), false);
  assert.equal(matchesApprovalPattern('git status*', 'git status\r\ndel x', 'command', 'allow'), false);
  assert.equal(matchesApprovalPattern('git status*', 'git status 2>&1', 'command', 'allow'), true);
  // Deny rules MUST still match compound commands
  assert.equal(matchesApprovalPattern('*rm -rf*', 'git status\nrm -rf /', 'command', 'deny'), true);
  assert.equal(matchesApprovalPattern('*rm -rf*', 'git status && rm -rf /', 'command', 'deny'), true);
});

test('evaluateApprovalRules enforces deny-over-allow precedence across session and persistent scopes', () => {
  const rules: ToolApprovalRule[] = [
    { id: 'r1', tool: 'command', pattern: 'git *', action: 'allow', scope: 'session', createdAt: 1 },
    { id: 'r2', tool: 'command', pattern: 'git push*', action: 'deny', scope: 'persistent', createdAt: 2 },
    { id: 'r3', tool: 'delete', pattern: 'src/*', action: 'deny', scope: 'persistent', createdAt: 3 },
  ];

  const statusRes = evaluateApprovalRules(rules, 'command', 'git status');
  assert.equal(statusRes.decision, 'allow');
  assert.equal(statusRes.matchedRule?.id, 'r1');

  const pushRes = evaluateApprovalRules(rules, 'command', 'git push origin main');
  assert.equal(pushRes.decision, 'deny');
  assert.equal(pushRes.matchedRule?.id, 'r2');

  const unknownRes = evaluateApprovalRules(rules, 'command', 'curl https://example.com');
  assert.equal(unknownRes.decision, 'ask');

  const deleteRes = evaluateApprovalRules(rules, 'delete', 'src/App.tsx');
  assert.equal(deleteRes.decision, 'deny');
});

test('upsertApprovalRule deduplicates by tool/pattern/scope and removeApprovalRule deletes cleanly', () => {
  let rules: ToolApprovalRule[] = [];
  rules = upsertApprovalRule(rules, {
    tool: 'command',
    pattern: 'npm test*',
    action: 'allow',
    scope: 'persistent',
  });
  assert.equal(rules.length, 1);

  // Upserting same pattern + scope flips action without creating a duplicate
  rules = upsertApprovalRule(rules, {
    tool: 'command',
    pattern: 'NPM TEST*',
    action: 'deny',
    scope: 'persistent',
  });
  assert.equal(rules.length, 1);
  assert.equal(rules[0].action, 'deny');

  rules = removeApprovalRule(rules, rules[0].id);
  assert.equal(rules.length, 0);
});
