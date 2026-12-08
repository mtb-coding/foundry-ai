import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildFallbackFollowUps,
  buildFollowUpPrompt,
  parseFollowUpSuggestions,
} from './followUps';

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
});
