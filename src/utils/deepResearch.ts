export const DEEP_RESEARCH_MIN_STEPS = 10;
export const DEEP_RESEARCH_MAX_STEPS = 14;
export const AGENT_STEPS_UNLIMITED = 0;

/**
 * Returns true when the configured maxAgentSteps represents optional endless / unlimited
 * agentic execution (`0`), allowing the agent loop to run until the model completes cleanly
 * or the user clicks Stop.
 */
export function isUnlimitedAgentSteps(maxAgentSteps?: number): boolean {
  return maxAgentSteps === AGENT_STEPS_UNLIMITED;
}

/**
 * Computes an expanded agent step budget for Deep Research runs so multi-hop
 * query decomposition, parallel source fetching, verification, and synthesis complete cleanly.
 * When `baseMaxSteps === 0` (endless), returns `Infinity` so Deep Research stays unbounded.
 */
export function resolveDeepResearchMaxSteps(baseMaxSteps: number): number {
  if (isUnlimitedAgentSteps(baseMaxSteps)) return Number.POSITIVE_INFINITY;
  const safeBase = Number.isFinite(baseMaxSteps) ? Math.max(1, Math.round(baseMaxSteps)) : 6;
  return Math.min(DEEP_RESEARCH_MAX_STEPS, Math.max(safeBase, DEEP_RESEARCH_MIN_STEPS));
}

/**
 * Resolves the effective loop step limit for `runLiveOllamaAgentLoop`, honoring optional
 * endless mode (`maxAgentSteps === 0`), finite step caps (up to 20), Deep Research boost,
 * and auto-verify retry headroom.
 */
export function resolveEffectiveAgentMaxSteps(params: {
  maxAgentSteps?: number;
  deepResearchMode?: boolean;
  autoVerifyActive?: boolean;
  autoVerifyMaxRetries?: number;
}): { maxSteps: number; isUnlimited: boolean } {
  const {
    maxAgentSteps,
    deepResearchMode = false,
    autoVerifyActive = false,
    autoVerifyMaxRetries = 2,
  } = params;

  if (isUnlimitedAgentSteps(maxAgentSteps)) {
    return { maxSteps: Number.POSITIVE_INFINITY, isUnlimited: true };
  }

  const rawBase = Math.max(
    1,
    Math.min(20, Number.isFinite(maxAgentSteps) ? Math.round(maxAgentSteps as number) : 6)
  );
  const baseMaxSteps = deepResearchMode ? resolveDeepResearchMaxSteps(rawBase) : rawBase;
  const safeRetries = Math.max(1, Math.min(3, Number(autoVerifyMaxRetries || 2)));
  const maxSteps = autoVerifyActive
    ? Math.min(Math.max(14, rawBase + safeRetries), baseMaxSteps + safeRetries)
    : baseMaxSteps;
  return { maxSteps, isUnlimited: false };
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
1. Narrate Each Phase with <step> Tags: Before each inspection round and before writing your final synthesis, emit a short, specific milestone title wrapped in <step>...</step> tags (3-7 words matching what you are actually doing, e.g., <step>Auditing local auth middleware</step>, <step>Cross-checking saved architecture memories</step>, <step>Synthesizing workspace findings</step>). Avoid generic labels.
2. Thoroughly inspect all available workspace files, artifacts, and persistent memories yourself in a focused multi-turn loop (do NOT spawn sub-agents).
3. Clearly note that live web search is disabled (and that enabling Web Search in Settings unlocks live multi-source web verification).
4. Present your synthesis directly in chat (do NOT call write_file or create .md files unless the user explicitly asked to save a file). Write a cohesive, prose-first report with clear section headings, substantive paragraphs citing the files/memories you examined, and any open gaps.
</deep_research_mode>`;
  }

  return `<deep_research_mode>
Deep Research Mode is ACTIVE. Conduct thorough, multi-step research and reasoning directly in a single-agent multi-turn loop before writing your final report (do NOT spawn sub-agents — handle all searches and page reads yourself to keep compute efficient):
1. Decompose & Name Each Step with <step> Tags: Break the question into 2-3 research angles scaled to the complexity of the task. At the start of every research round—and right before your final report—emit a concise, specific step title wrapped in <step>...</step> tags (3-7 words describing what you are actually investigating in that round, e.g., <step>Mapping SQLite WAL vs DuckDB locks</step>, <step>Verifying 2026 NVMe scan benchmarks</step>, <step>Synthesizing local analytics trade-offs</step>), followed by 1-2 brief reasoning bullets explaining what you learned and what you are checking next. Avoid vague labels like "Step 1" or "Researching". Call get_current_time first if recency or dates matter.
2. Focused Search Rounds: Issue 1-3 targeted web_search calls per round covering distinct angles. For recent developments, pass topic="news" and recency ("day"/"week"/"month").
3. Read Primary Sources: Use fetch_url on the most authoritative, primary sources (official docs, papers, primary announcements, benchmarks) rather than relying only on short search snippets.
4. Verify & Cross-Check: Corroborate key facts, dates, and numbers across at least 2 independent sources; note conflicting evidence or uncertainty honestly.
5. Output Directly in Chat (No .md Files): Present the complete report directly in your chat response. Do NOT call write_file, write_artifact, create .md files in the workspace, or wrap the report in an <artifact> block unless the user explicitly asks you to save a file or create an artifact.
6. Write a Full Prose-First Report (Not a Bullet List): Synthesize the primary sources you read into a thorough, publication-grade report with clear section headings:
   - **Executive Summary**: Direct answer and main conclusions up front in clear prose.
   - **Thematic Analysis Sections**: Substantive, cohesive narrative paragraphs integrating concrete evidence, mechanisms, numbers, and nuances from the sources you fetched—with inline Markdown citations like [Source Title](exact_url) (never invent URLs). Do NOT write the report as a wall of bullet points; use prose paragraphs as the default, tables for structured comparisons, and reserve bullets only for short enumerations or the final Sources list.
   - **Trade-offs, Caveats & Synthesis**: Practical guidance, conflicting findings, or open limitations in full prose.
   - **Sources**: Concise bulleted list of verified Markdown links like [Publication — Article Title](exact_url).
</deep_research_mode>`;
}
