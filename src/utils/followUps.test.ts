import test from 'node:test';
import assert from 'node:assert/strict';
import {
  FOLLOW_UPS_INLINE_PROMPT,
  FOLLOW_UPS_SYSTEM_PROMPT,
  buildFallbackFollowUps,
  buildFollowUpPrompt,
  normalizeFollowUpList,
  parseFollowUpSuggestions,
  repairJsonLatexBackslashes,
} from './followUps';

test('follow-up prompts explicitly request context-relevant prompts without coding bias', () => {
  assert.match(FOLLOW_UPS_SYSTEM_PROMPT, /context-relevant next prompts/i);
  assert.match(FOLLOW_UPS_INLINE_PROMPT, /context-relevant next prompts/i);
  assert.match(FOLLOW_UPS_INLINE_PROMPT, /unless the conversation itself is about code/i);
});

test('parseFollowUpSuggestions handles JSON arrays, thinking blocks, and deduplication', () => {
  const raw = `<think>Let me brainstorm three follow-ups.</think>
["Add dark mode toggle to header", "Add dark mode toggle to header", "Write unit tests for parser", "Export results as CSV"]`;
  const parsed = parseFollowUpSuggestions(raw, 3);
  assert.deepEqual(parsed, [
    'Add dark mode toggle to header',
    'Write unit tests for parser',
    'Export results as CSV',
  ]);
});

test('parseFollowUpSuggestions preserves LaTeX math, inline code, and Markdown emphasis', () => {
  // Valid escaped JSON with LaTeX and Markdown
  const escapedRaw = JSON.stringify([
    'Solve $\\int_0^1 x^2\\,dx$ step by step',
    '**Compare** `useMemo` vs *plain* derivation',
    'Show why $\\sum_{i=1}^n a_i$ converges for $r \\in [0, 1]$',
  ]);
  const parsedEscaped = parseFollowUpSuggestions(escapedRaw, 3);
  assert.deepEqual(parsedEscaped, [
    'Solve $\\int_0^1 x^2\\,dx$ step by step',
    '**Compare** `useMemo` vs *plain* derivation',
    'Show why $\\sum_{i=1}^n a_i$ converges for $r \\in [0, 1]$',
  ]);

  // Unescaped LaTeX backslashes inside JSON strings (\frac, \theta, \beta, \alpha, \( \))
  const unescapedRaw =
    '["Evaluate $\\frac{1}{2} + \\theta$ for $\\beta > 0$", "Derive \\(\\alpha_1 + \\sin x\\) directly", "Compare **Euler** and *Runge-Kutta*"]'
      .replace(/\\\\/g, '\\');
  const parsedUnescaped = parseFollowUpSuggestions(unescapedRaw, 3);
  assert.deepEqual(parsedUnescaped, [
    'Evaluate $\\frac{1}{2} + \\theta$ for $\\beta > 0$',
    'Derive \\(\\alpha_1 + \\sin x\\) directly',
    'Compare **Euler** and *Runge-Kutta*',
  ]);

  // normalizeFollowUpList preserves LaTeX and leading emphasis too
  const normalized = normalizeFollowUpList([
    '**Prove** $x_1^2 + x_2^2 = 1$',
    'Explain `Eigenvalues` for \\[A x = \\lambda x\\]',
  ]);
  assert.deepEqual(normalized, [
    '**Prove** $x_1^2 + x_2^2 = 1$',
    'Explain `Eigenvalues` for \\[A x = \\lambda x\\]',
  ]);

  assert.equal(
    repairJsonLatexBackslashes('["a \\\\ b"]'),
    '["a \\\\ b"]'
  );
});

test('parseFollowUpSuggestions falls back to numbered and bulleted lists', () => {
  const raw = `
1. "Compare memory usage across approaches"
2. Show a step-by-step benchmark script
- Explain failure modes under load
- Extra fourth suggestion
`;
  const parsed = parseFollowUpSuggestions(raw, 3);
  assert.deepEqual(parsed, [
    'Compare memory usage across approaches',
    'Show a step-by-step benchmark script',
    'Explain failure modes under load',
  ]);
});

test('buildFollowUpPrompt strips thinking and code blocks while preserving artifact title', () => {
  const prompt = buildFollowUpPrompt(
    'Build a Kanban board',
    '<think>plan</think>Here is your app <artifact type="react" title="Kanban Board">code</artifact> ```ts\nconst x=1;\n```'
  );
  assert.match(prompt, /User asked: Build a Kanban board/);
  assert.match(prompt, /\[Artifact: Kanban Board\]/);
  assert.doesNotMatch(prompt, /<think>/);
  assert.doesNotMatch(prompt, /const x=1/);
});

test('buildFallbackFollowUps adapts to artifact type and domain', () => {
  const reactSuggestions = buildFallbackFollowUps({
    userPrompt: 'Make a dashboard',
    assistantReply: 'Done',
    artifactType: 'react',
  });
  assert.equal(reactSuggestions.length, 3);
  assert.match(reactSuggestions[0], /keyboard shortcuts/i);

  const mermaidSuggestions = buildFallbackFollowUps({
    userPrompt: 'Draw a flowchart',
    assistantReply: 'Here is a mermaid diagram',
    artifactType: 'mermaid',
  });
  assert.match(mermaidSuggestions[0], /diagram/i);

  const codeSuggestions = buildFallbackFollowUps({
    userPrompt: 'Fix this Python function',
    assistantReply: 'Updated function',
    hasFiles: true,
  });
  assert.match(codeSuggestions[0], /unit tests/i);

  const generalSuggestions = buildFallbackFollowUps({
    userPrompt: 'Plan a 3-day food and temple itinerary for Kyoto',
    assistantReply: 'Day 1 starts in Higashiyama with Nishiki Market for lunch.',
    hasFiles: true,
  });
  assert.equal(generalSuggestions.length, 3);
  assert.doesNotMatch(generalSuggestions.join(' '), /unit tests|refactor|security/i);
});
