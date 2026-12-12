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

test('buildDeepResearchDirective guides single-agent multi-turn search, primary page reads, and inline citations without sub-agents', () => {
  const full = buildDeepResearchDirective({ webToolsEnabled: true, subAgentsEnabled: true });
  assert.match(full, /<deep_research_mode>/);
  assert.match(full, /do NOT spawn sub-agents/i);
  assert.match(full, /web_search/);
  assert.match(full, /fetch_url/);
  assert.match(full, /get_current_time/);
  assert.match(full, /\[Source Title\]\(exact_url\)/);

  const noSubAgents = buildDeepResearchDirective({ webToolsEnabled: true, subAgentsEnabled: false });
  assert.match(noSubAgents, /1-3 targeted web_search calls/);

  const noWeb = buildDeepResearchDirective({ webToolsEnabled: false, subAgentsEnabled: true });
  assert.match(noWeb, /live Web Search tools are currently disabled/i);
  assert.match(noWeb, /do NOT spawn sub-agents/i);
});
