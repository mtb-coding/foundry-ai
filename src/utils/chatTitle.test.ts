import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildChatTitlePrompt,
  buildFallbackChatTitle,
  sanitizeGeneratedChatTitle,
  shouldAutoTitleSession,
} from './chatTitle';
import type { StudioSession } from '../types/harness';

function makeSession(overrides: Partial<StudioSession> = {}): StudioSession {
  return {
    id: 'sess-1',
    title: 'New Session',
    updatedAt: 1,
    model: 'qwen2.5-coder:7b',
    messages: [],
    files: {},
    artifactVersions: {},
    ...overrides,
  };
}

test('sanitizeGeneratedChatTitle strips think blocks, quotes, markdown, prefixes, and trailing punctuation', () => {
  assert.equal(
    sanitizeGeneratedChatTitle('<think>reasoning here</think>\n"Title: **Pomodoro Focus Timer**."'),
    'Pomodoro Focus Timer'
  );
  assert.equal(sanitizeGeneratedChatTitle('# Sprint Kanban Dashboard!'), 'Sprint Kanban Dashboard');
  assert.equal(sanitizeGeneratedChatTitle('Chat title: `React Audio Synth`'), 'React Audio Synth');
  assert.equal(sanitizeGeneratedChatTitle('New Session'), '');
  assert.equal(sanitizeGeneratedChatTitle('   '), '');
});

test('sanitizeGeneratedChatTitle clamps overly verbose responses to concise titles', () => {
  const longTitle =
    'Building a Comprehensive Multi File Full Stack Inventory Dashboard Application With Analytics';
  const cleaned = sanitizeGeneratedChatTitle(longTitle);
  assert.ok(cleaned.length <= 48);
  assert.ok(cleaned.split(' ').length <= 7);
});

test('buildChatTitlePrompt strips bulky artifact code while preserving artifact title signal', () => {
  const prompt = buildChatTitlePrompt(
    'Build a Pomodoro timer in React',
    'Sure!\n<artifact id="pomo" type="react" title="Pomodoro Timer App">const huge = 1;</artifact>'
  );
  assert.match(prompt, /User: Build a Pomodoro timer in React/);
  assert.match(prompt, /\[Artifact: Pomodoro Timer App\]/);
  assert.doesNotMatch(prompt, /const huge = 1/);
});

test('buildFallbackChatTitle derives clean titles from artifacts or conversational user prompts', () => {
  assert.equal(
    buildFallbackChatTitle(
      'Hey can you please build me a kanban board',
      '<artifact id="k1" type="react" title="Sprint Kanban Board">code</artifact>'
    ),
    'Sprint Kanban Board'
  );
  assert.equal(
    buildFallbackChatTitle('Can you please help me debug a PostgreSQL connection timeout?'),
    'Debug a PostgreSQL Connection Timeout'
  );
});

test('shouldAutoTitleSession only triggers once after first completed exchange and respects manual renames', () => {
  const firstDone = makeSession({
    messages: [
      { id: 'u1', role: 'user', content: 'Build a timer', createdAt: 1 },
      { id: 'a1', role: 'assistant', content: 'Here is your timer.', createdAt: 2 },
    ],
  });
  assert.equal(shouldAutoTitleSession(firstDone), true);
  assert.equal(shouldAutoTitleSession({ ...firstDone, autoTitled: true }), false);
  assert.equal(shouldAutoTitleSession({ ...firstDone, manuallyRenamed: true }), false);
  assert.equal(shouldAutoTitleSession({ ...firstDone, parentSessionId: 'sess-0' }), false);

  const secondTurn = makeSession({
    messages: [
      ...firstDone.messages,
      { id: 'u2', role: 'user', content: 'Add dark mode', createdAt: 3 },
      { id: 'a2', role: 'assistant', content: 'Done!', createdAt: 4 },
    ],
  });
  assert.equal(shouldAutoTitleSession(secondTurn), false);
});
