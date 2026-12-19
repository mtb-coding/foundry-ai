import test from 'node:test';
import assert from 'node:assert/strict';
import { stripMarkdownForSpeech } from './speechSynthesis';

test('stripMarkdownForSpeech removes markdown syntax, code blocks, think tags, and citations cleanly', () => {
  const input = `<think>Internal chain of thought</think>

## Summary of Changes

I updated **\`src/App.tsx\`** and linked [the docs](https://example.com/docs) [1, 2].

- Fixed *scroll latching* during streaming
- Added a **TTS button**

\`\`\`ts
const x = 1;
\`\`\`

Everything is verified.`;

  const spoken = stripMarkdownForSpeech(input);
  assert.equal(spoken.includes('<think>'), false);
  assert.equal(spoken.includes('Internal chain of thought'), false);
  assert.equal(spoken.includes('```'), false);
  assert.equal(spoken.includes('const x = 1'), false);
  assert.equal(spoken.includes('https://example.com/docs'), false);
  assert.equal(spoken.includes('[1, 2]'), false);
  assert.equal(spoken.includes('**'), false);
  assert.ok(spoken.includes('Summary of Changes'));
  assert.ok(spoken.includes('src/App.tsx'));
  assert.ok(spoken.includes('the docs'));
  assert.ok(spoken.includes('Code block omitted.'));
  assert.ok(spoken.includes('Everything is verified.'));
});

test('stripMarkdownForSpeech handles empty or whitespace-only input', () => {
  assert.equal(stripMarkdownForSpeech(''), '');
  assert.equal(stripMarkdownForSpeech('   \n\n  '), '');
});

test('stripMarkdownForSpeech strips <step> narration and internal foundry tags', () => {
  const input = `<step>Searching workspace files</step>
<foundry_memory action="save">remember this</foundry_memory>
Here is the spoken answer for the user.`;
  const spoken = stripMarkdownForSpeech(input);
  assert.equal(spoken.includes('Searching workspace'), false);
  assert.equal(spoken.includes('remember this'), false);
  assert.equal(spoken, 'Here is the spoken answer for the user.');
});
