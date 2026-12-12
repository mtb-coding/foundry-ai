import test from 'node:test';
import assert from 'node:assert/strict';
import {
  EXTERNAL_MEMORY_EXPORT_PROMPT,
  MEMORY_EXTRACTION_SYSTEM_PROMPT,
  areSentencesRelated,
  parseImportedMemories,
  parseModelMemoryExtractionResponse,
  splitIntoAtomicFacts,
  splitIntoSentences,
} from './memoryImport.ts';
import type { MemoryEntry } from '../types/harness.ts';

test('EXTERNAL_MEMORY_EXPORT_PROMPT is natural without rigid formatting instructions while model prompt handles atomic splitting', () => {
  assert.doesNotMatch(EXTERNAL_MEMORY_EXPORT_PROMPT, /\*\*Short/);
  assert.match(EXTERNAL_MEMORY_EXPORT_PROMPT, /everything you remember about me/i);
  assert.match(MEMORY_EXTRACTION_SYSTEM_PROMPT, /atomic, single-topic memory units/i);
  assert.match(MEMORY_EXTRACTION_SYSTEM_PROMPT, /JSON array/i);
});

test('parseModelMemoryExtractionResponse extracts atomic memories from JSON wrapped in prose or think blocks', () => {
  const modelReply = `<think>Separating topics cleanly.</think>
Here are the extracted memories:
\`\`\`json
[
  {"title": "Frontend Stack", "content": "Uses TypeScript, React 19, and Tailwind CSS."},
  {"title": "Response Style", "content": "Prefers concise, direct technical answers."}
]
\`\`\``;
  const items = parseModelMemoryExtractionResponse(modelReply);
  assert.equal(items.length, 2);
  assert.equal(items[0].title, 'Frontend Stack');
  assert.equal(items[1].title, 'Response Style');
});

test('splitIntoSentences protects tech names, abbreviations, and versions', () => {
  const text =
    'Uses Node.js and Next.js v15.2 for web apps, e.g. dashboards. Lives in Seattle. Prefers concise answers!';
  const sentences = splitIntoSentences(text);
  assert.equal(sentences.length, 3);
  assert.equal(sentences[0], 'Uses Node.js and Next.js v15.2 for web apps, e.g. dashboards.');
  assert.equal(sentences[1], 'Lives in Seattle.');
  assert.equal(sentences[2], 'Prefers concise answers!');
});

test('splitIntoAtomicFacts splits unrelated topics into focused memory units while keeping related sentences together', () => {
  const multiTopicParagraph =
    'Lives in Seattle and works in Pacific Time. Uses TypeScript, React 19, and Tailwind CSS for frontend apps. Prefers concise technical explanations with zero fluff. Runs local models on an RTX 4090 with Ollama.';

  const units = splitIntoAtomicFacts('Profile', multiTopicParagraph, { hasExplicitTitle: true });
  assert.equal(units.length, 4);
  assert.ok(units.every((u) => u.wasAutoSplit));
  assert.match(units[0].content, /Seattle/);
  assert.match(units[1].content, /TypeScript/);
  assert.match(units[2].content, /concise/);
  assert.match(units[3].content, /RTX 4090/);

  // Related sentences stay grouped together
  const cohesive =
    'Prefers TypeScript strict mode for all projects. Always avoids using any in TypeScript types.';
  const cohesiveUnits = splitIntoAtomicFacts('TypeScript Style', cohesive, {
    hasExplicitTitle: true,
  });
  assert.equal(cohesiveUnits.length, 1);
  assert.equal(cohesiveUnits[0].title, 'TypeScript Style');
  assert.equal(cohesiveUnits[0].wasAutoSplit, false);
});

test('areSentencesRelated keeps continuation pronouns attached to previous sentence', () => {
  assert.equal(
    areSentencesRelated(
      'Currently building a local AI workspace called Foundry.',
      'It runs Ollama locally and supports React artifacts.'
    ),
    true
  );
  assert.equal(
    areSentencesRelated(
      'Lives in Seattle in Pacific Time.',
      'Prefers concise Markdown tables over long paragraphs.'
    ),
    false
  );
});

test('parseImportedMemories parses bold bullets, auto-splits dense dumps, and respects splitUnrelated=false', () => {
  const denseDump = `- **About Me**: Based in Seattle (PST). Codes daily in TypeScript and Rust. Prefers brief, direct answers without fluff.
- **Database**: Uses SQLite with FTS5 for local search.`;

  const splitResult = parseImportedMemories(denseDump, [], { splitUnrelated: true });
  assert.equal(splitResult.length, 4);
  assert.equal(splitResult.filter((m) => m.wasAutoSplit).length, 3);
  assert.equal(splitResult[3].title, 'Database');
  assert.equal(splitResult[3].wasAutoSplit, false);

  const unsplitResult = parseImportedMemories(denseDump, [], { splitUnrelated: false });
  assert.equal(unsplitResult.length, 2);
  assert.equal(unsplitResult[0].title, 'About Me');
});

test('parseImportedMemories parses markdown sections and JSON arrays', () => {
  const md = `## Editor Setup
- Uses Neovim with lazy.nvim and Gruvbox dark theme
- Runs local models on Ollama`;
  const parsedMd = parseImportedMemories(md);
  assert.equal(parsedMd.length, 2);
  assert.match(parsedMd[0].title, /^Editor Setup:/);

  const json = JSON.stringify([
    { title: 'Timezone', content: 'Lives in Pacific Time (America/Los_Angeles).' },
    { fact: 'Prefers pnpm over npm for monorepos.' },
  ]);
  const parsedJson = parseImportedMemories(json);
  assert.equal(parsedJson.length, 2);
  assert.equal(parsedJson[0].title, 'Timezone');
  assert.match(parsedJson[1].content, /pnpm over npm/);
});

test('parseImportedMemories flags duplicates against existing memories and deduplicates paste', () => {
  const existing: MemoryEntry[] = [
    {
      id: 'm1',
      title: 'Primary Stack',
      content: 'TypeScript, React 19, and Tailwind CSS.',
      scope: 'global',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      source: 'user',
    },
  ];
  const raw = `
- **Primary Stack**: TypeScript, React 19, and Tailwind CSS.
- **Unique Pref**: Prefers dark obsidian UI themes.
- **Duplicate Paste Line**: Prefers dark obsidian UI themes.`;

  const items = parseImportedMemories(raw, existing);
  assert.equal(items.length, 2);
  assert.equal(items[0].isDuplicate, true);
  assert.equal(items[0].selected, false);
  assert.equal(items[1].isDuplicate, false);
  assert.equal(items[1].selected, true);
});
