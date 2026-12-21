import test from 'node:test';
import assert from 'node:assert/strict';
import { splitSpeechIntoChunks, stripMarkdownForSpeech } from './speechSynthesis';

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

test('stripMarkdownForSpeech preserves snake_case identifiers and strips c++/metadata code fences', () => {
  const input = `Check my_var_name, __init__, and \`_private_flag_\` while keeping _italic words_ and __bold phrase__ clean.

\`\`\`c++ title="main.cpp"
int main() { return 0; }
\`\`\`

Done.`;
  const spoken = stripMarkdownForSpeech(input);
  assert.ok(spoken.includes('my_var_name'));
  assert.ok(spoken.includes('__init__'));
  assert.ok(spoken.includes('_private_flag_'));
  assert.ok(spoken.includes('italic words'));
  assert.ok(spoken.includes('bold phrase'));
  assert.equal(spoken.includes('_italic'), false);
  assert.equal(spoken.includes('__bold'), false);
  assert.equal(spoken.includes('int main'), false);
  assert.ok(spoken.includes('Code block omitted.'));
});

test('splitSpeechIntoChunks splits CJK sentences and long spaceless text within maxChunkChars', () => {
  const cjk =
    '这是第一句关于语音架构的中文说明。这是第二句关于低延迟播放的说明！这是第三句关于自适应静音检测的说明？这是第四句用于验证最终分块长度的句子。这是第五句确保总长度超过八十个字符并按句子边界切分。';
  const chunks = splitSpeechIntoChunks(cjk, 80);
  assert.ok(chunks.length >= 2);
  for (const chunk of chunks) {
    assert.ok(chunk.length <= 80, `CJK chunk exceeded 80 chars: ${chunk.length}`);
  }
  assert.equal(chunks.join(''), cjk);

  const spacelessLong = '汉'.repeat(185);
  const sliced = splitSpeechIntoChunks(spacelessLong, 80);
  assert.equal(sliced.length, 3);
  assert.equal(sliced.join(''), spacelessLong);
  for (const chunk of sliced) {
    assert.ok(chunk.length <= 80);
  }
});
