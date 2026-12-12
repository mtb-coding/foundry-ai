import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildDeepResearchDirective,
  DEEP_RESEARCH_MAX_STEPS,
  DEEP_RESEARCH_MIN_STEPS,
  resolveDeepResearchMaxSteps,
} from './deepResearch';

test('resolveDeepResearchMaxSteps boosts low step limits and respects upper cap', () => {
  assert.equal(resolveDeepResearchMaxSteps(4), DEEP_RESEARCH_MIN_STEPS);
  assert.equal(resolveDeepResearchMaxSteps(6), DEEP_RESEARCH_MIN_STEPS);
  assert.equal(resolveDeepResearchMaxSteps(12), 12);
  assert.equal(resolveDeepResearchMaxSteps(20), DEEP_RESEARCH_MAX_STEPS);
});

test('buildDeepResearchDirective guides parallel multi-source search, primary page reads, and inline citations', () => {
  const full = buildDeepResearchDirective({ webToolsEnabled: true, subAgentsEnabled: true });
  assert.match(full, /<deep_research_mode>/);
  assert.match(full, /spawn_subagents/);
  assert.match(full, /web_search/);
  assert.match(full, /fetch_url/);
  assert.match(full, /get_current_time/);
  assert.match(full, /\[Source Title\]\(exact_url\)/);

  const noSubAgents = buildDeepResearchDirective({ webToolsEnabled: true, subAgentsEnabled: false });
  assert.doesNotMatch(noSubAgents, /spawn_subagents/);
  assert.match(noSubAgents, /2-4 focused web_search calls/);

  const noWeb = buildDeepResearchDirective({ webToolsEnabled: false, subAgentsEnabled: true });
  assert.match(noWeb, /live Web Search tools are currently disabled/i);
});
