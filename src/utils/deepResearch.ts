export const DEEP_RESEARCH_MIN_STEPS = 10;
export const DEEP_RESEARCH_MAX_STEPS = 14;

/**
 * Computes an expanded agent step budget for Deep Research runs so multi-hop
 * query decomposition, parallel source fetching, verification, and synthesis complete cleanly.
 */
export function resolveDeepResearchMaxSteps(baseMaxSteps: number): number {
  const safeBase = Number.isFinite(baseMaxSteps) ? Math.max(1, Math.round(baseMaxSteps)) : 6;
  return Math.min(DEEP_RESEARCH_MAX_STEPS, Math.max(safeBase, DEEP_RESEARCH_MIN_STEPS));
}

/**
 * Builds the ephemeral `<deep_research_mode>` turn directive attached to the latest user
 * message in `buildHarnessTurnContext` (keeping `messages[0]` static for KV-cache reuse).
 */
export function buildDeepResearchDirective(options: {
  webToolsEnabled: boolean;
  subAgentsEnabled?: boolean;
}): string {
  const { webToolsEnabled } = options;

  if (!webToolsEnabled) {
    return `<deep_research_mode>
Deep Research Mode is ACTIVE, but live Web Search tools are currently disabled in Settings.
1. Thoroughly inspect all available workspace files, artifacts, and persistent memories yourself in a focused multi-turn loop (do NOT spawn sub-agents).
2. Clearly note that live web search is disabled (and that enabling Web Search in Settings unlocks live multi-source web verification).
3. Produce a structured, well-organized synthesis with concrete citations to the files/memories you examined and highlight any open gaps.
</deep_research_mode>`;
  }

  return `<deep_research_mode>
Deep Research Mode is ACTIVE. Conduct thorough, multi-step research and reasoning directly in a single-agent multi-turn loop before writing your final report (do NOT spawn sub-agents — handle all searches and page reads yourself to keep compute efficient):
1. Decompose & Narrate Milestones: Break the question into 2-3 research angles scaled to the complexity of the task. Before each tool round, state a short bold milestone heading (e.g., **Assessing user intent**, **Comparing primary benchmarks**, **Cross-checking recent updates**) and 1-2 brief reasoning bullets explaining what you learned and what you are checking next. Call get_current_time first if recency or dates matter.
2. Focused Search Rounds: Issue 1-3 targeted web_search calls per round covering distinct angles. For recent developments, pass topic="news" and recency ("day"/"week"/"month").
3. Read Primary Sources: Use fetch_url on the most authoritative, primary sources (official docs, papers, primary announcements, benchmarks) rather than relying only on short search snippets.
4. Verify & Cross-Check: Corroborate key facts, dates, and numbers across at least 2 independent sources; note conflicting evidence or uncertainty honestly.
5. Synthesize Cited Report: Deliver a clear, well-structured report with:
   - Executive Summary (direct answer up front)
   - Key Findings organized by theme (with inline Markdown citations like [Source Title](exact_url) — never invent URLs)
   - Comparison table or timeline where helpful
   - Sources list with verified URLs
   Wrap lengthy standalone reports in an <artifact type="document" ...> or <artifact type="markdown" ...> block if the user asked for a report/brief, otherwise present cleanly in chat.
</deep_research_mode>`;
}
