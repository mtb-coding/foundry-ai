import test from 'node:test';
import assert from 'node:assert/strict';
import type { ChatMessage, StudioSession } from '../types/harness';
import {
  formatConversationAsMarkdown,
  formatConversationAsPlainText,
  generateConversationPdfBytes,
  getConversationExportFilename,
  markdownToPlainText,
  resolveExportableConversation,
} from './conversationExport';
import { createVersionBranch, switchMessageVersion } from './messageVersions';

function msg(
  id: string,
  role: ChatMessage['role'],
  content: string,
  extras: Partial<ChatMessage> = {}
): ChatMessage {
  return {
    id,
    role,
    content,
    createdAt: Date.UTC(2026, 11, 30, 18, 0, 0),
    ...extras,
  };
}

function makeSession(overrides: Partial<StudioSession> = {}): StudioSession {
  return {
    id: 'sess-export-1',
    title: 'Rate Limiter Design',
    updatedAt: Date.UTC(2026, 11, 30, 18, 10, 0),
    model: 'qwen2.5-coder:32b',
    messages: [],
    files: {},
    artifactVersions: {},
    ...overrides,
  };
}

const FIXED_EXPORT_DATE = new Date(Date.UTC(2026, 11, 30, 20, 0, 0));

test('exports only the currently open regeneration branch (< 2 / 3 >) plus its follow-ups across md, txt, and pdf', async () => {
  const initial: ChatMessage[] = [
    msg('u1', 'user', 'Explain token buckets cleanly.'),
    msg('a1-v1', 'assistant', 'UNIQUE_BRANCH_ONE_REPLY', { model: 'qwen2.5-coder:32b' }),
    msg('u2-v1', 'user', 'Follow-up belonging only to branch 1.'),
    msg('a2-v1', 'assistant', 'UNIQUE_BRANCH_ONE_FOLLOWUP'),
  ];

  const v2 = createVersionBranch({
    messages: initial,
    startIndex: 1,
    newTail: [msg('a1-v2', 'assistant', 'UNIQUE_BRANCH_TWO_REPLY', { model: 'qwen2.5-coder:32b' })],
    groupIdSeed: 'vg-a1',
  });
  const v2WithFollowUp = {
    ...v2,
    messages: [
      ...v2.messages,
      msg('u2-v2', 'user', 'UNIQUE_BRANCH_TWO_USER_FOLLOWUP'),
      msg('a2-v2', 'assistant', 'UNIQUE_BRANCH_TWO_ASSISTANT_FOLLOWUP'),
    ],
  };

  const v3 = createVersionBranch({
    messages: v2WithFollowUp.messages,
    versionGroups: v2WithFollowUp.versionGroups,
    startIndex: 1,
    newTail: [msg('a1-v3', 'assistant', 'UNIQUE_BRANCH_THREE_REPLY', { model: 'llama3.3:70b' })],
  });

  // Switch back to branch 2 (< 2 / 3 >) and append a brand-new live turn that is only in session.messages
  const onBranch2 = switchMessageVersion({
    messages: v3.messages,
    versionGroups: v3.versionGroups,
    groupId: 'vg-a1',
    targetIndex: 1,
  });
  assert.equal(onBranch2.changed, true);

  const sessionBranch2 = makeSession({
    messages: [
      ...onBranch2.messages,
      msg('u3-v2', 'user', 'LIVE_FOLLOWUP_APPENDED_AFTER_SWITCH'),
      msg('a3-v2', 'assistant', 'LIVE_ANSWER_APPENDED_AFTER_SWITCH'),
    ],
    versionGroups: onBranch2.versionGroups,
  });

  const resolved2 = resolveExportableConversation(sessionBranch2, { exportedAt: FIXED_EXPORT_DATE });
  assert.equal(resolved2.hasBranchedTurns, true);
  assert.equal(resolved2.turnCount, 3);
  assert.equal(resolved2.messageCount, 6);
  assert.deepEqual(resolved2.messages[1].branchInfo, { version: 2, total: 3 });

  const md2 = formatConversationAsMarkdown(sessionBranch2, { exportedAt: FIXED_EXPORT_DATE });
  assert.match(md2, /\*\(branch 2 of 3\)\*/);
  assert.match(md2, /Active branch exported/);
  assert.match(md2, /UNIQUE_BRANCH_TWO_REPLY/);
  assert.match(md2, /UNIQUE_BRANCH_TWO_USER_FOLLOWUP/);
  assert.match(md2, /UNIQUE_BRANCH_TWO_ASSISTANT_FOLLOWUP/);
  assert.match(md2, /LIVE_FOLLOWUP_APPENDED_AFTER_SWITCH/);
  assert.match(md2, /LIVE_ANSWER_APPENDED_AFTER_SWITCH/);
  assert.doesNotMatch(md2, /UNIQUE_BRANCH_ONE_/);
  assert.doesNotMatch(md2, /UNIQUE_BRANCH_THREE_/);

  const txt2 = formatConversationAsPlainText(sessionBranch2, { exportedAt: FIXED_EXPORT_DATE });
  assert.match(txt2, /Branch 2 of 3/);
  assert.match(txt2, /UNIQUE_BRANCH_TWO_REPLY/);
  assert.match(txt2, /LIVE_ANSWER_APPENDED_AFTER_SWITCH/);
  assert.doesNotMatch(txt2, /UNIQUE_BRANCH_ONE_/);
  assert.doesNotMatch(txt2, /UNIQUE_BRANCH_THREE_/);

  const pdf2 = await generateConversationPdfBytes(sessionBranch2, { exportedAt: FIXED_EXPORT_DATE });
  const pdf2Raw = Buffer.from(pdf2).toString('latin1');
  assert.equal(pdf2Raw.startsWith('%PDF-'), true);
  assert.equal(pdf2Raw.includes('UNIQUE_BRANCH_TWO_REPLY'), true);
  assert.equal(pdf2Raw.includes('LIVE_ANSWER_APPENDED_AFTER_SWITCH'), true);
  assert.equal(pdf2Raw.includes('UNIQUE_BRANCH_ONE_'), false);
  assert.equal(pdf2Raw.includes('UNIQUE_BRANCH_THREE_'), false);

  // Switch to branch 3 (< 3 / 3 >) and verify only branch 3 exports
  const onBranch3 = switchMessageVersion({
    messages: sessionBranch2.messages,
    versionGroups: sessionBranch2.versionGroups,
    groupId: 'vg-a1',
    targetIndex: 2,
  });
  const sessionBranch3 = makeSession({
    messages: onBranch3.messages,
    versionGroups: onBranch3.versionGroups,
  });
  const md3 = formatConversationAsMarkdown(sessionBranch3, { exportedAt: FIXED_EXPORT_DATE });
  assert.match(md3, /\*\(branch 3 of 3\)\*/);
  assert.match(md3, /UNIQUE_BRANCH_THREE_REPLY/);
  assert.match(md3, /llama3\.3:70b/);
  assert.doesNotMatch(md3, /UNIQUE_BRANCH_ONE_/);
  assert.doesNotMatch(md3, /UNIQUE_BRANCH_TWO_/);
  assert.doesNotMatch(md3, /LIVE_FOLLOWUP_APPENDED_AFTER_SWITCH/);

  // Switch to branch 1 (< 1 / 3 >) and verify only branch 1 exports
  const onBranch1 = switchMessageVersion({
    messages: sessionBranch3.messages,
    versionGroups: sessionBranch3.versionGroups,
    groupId: 'vg-a1',
    targetIndex: 0,
  });
  const sessionBranch1 = makeSession({
    messages: onBranch1.messages,
    versionGroups: onBranch1.versionGroups,
  });
  const md1 = formatConversationAsMarkdown(sessionBranch1, { exportedAt: FIXED_EXPORT_DATE });
  assert.match(md1, /\*\(branch 1 of 3\)\*/);
  assert.match(md1, /UNIQUE_BRANCH_ONE_REPLY/);
  assert.match(md1, /UNIQUE_BRANCH_ONE_FOLLOWUP/);
  assert.doesNotMatch(md1, /UNIQUE_BRANCH_TWO_/);
  assert.doesNotMatch(md1, /UNIQUE_BRANCH_THREE_/);
});

test('edited user prompt with nested regeneration never leaks inactive nested branch', () => {
  const initial: ChatMessage[] = [
    msg('u1', 'user', 'ORIG_PROMPT'),
    msg('a1', 'assistant', 'ORIG_REPLY_V1'),
  ];
  // Nested regeneration inside original prompt branch
  const nested = createVersionBranch({
    messages: initial,
    startIndex: 1,
    newTail: [msg('a1-regen', 'assistant', 'NESTED_REGEN_REPLY_V2')],
    groupIdSeed: 'vg-nested',
  });
  // Now edit u1 -> creates outer branch 2 / 2
  const edited = createVersionBranch({
    messages: nested.messages,
    versionGroups: nested.versionGroups,
    startIndex: 0,
    newTail: [msg('u1-edit', 'user', 'EDITED_PROMPT_V2'), msg('a1-edit', 'assistant', 'EDITED_REPLY_V2')],
    groupIdSeed: 'vg-outer',
  });

  const mdEdited = formatConversationAsMarkdown(
    makeSession({ messages: edited.messages, versionGroups: edited.versionGroups }),
    { exportedAt: FIXED_EXPORT_DATE }
  );
  assert.match(mdEdited, /EDITED_PROMPT_V2/);
  assert.match(mdEdited, /EDITED_REPLY_V2/);
  assert.match(mdEdited, /\*\(branch 2 of 2\)\*/);
  assert.doesNotMatch(mdEdited, /ORIG_PROMPT/);
  assert.doesNotMatch(mdEdited, /ORIG_REPLY_V1/);
  assert.doesNotMatch(mdEdited, /NESTED_REGEN_REPLY_V2/);

  // Switch back to outer branch 1 -> shows nested active branch (2/2) only, never ORIG_REPLY_V1 or EDITED_*
  const backOuter = switchMessageVersion({
    messages: edited.messages,
    versionGroups: edited.versionGroups,
    groupId: 'vg-outer',
    targetIndex: 0,
  });
  const mdBack = formatConversationAsMarkdown(
    makeSession({ messages: backOuter.messages, versionGroups: backOuter.versionGroups }),
    { exportedAt: FIXED_EXPORT_DATE }
  );
  assert.match(mdBack, /ORIG_PROMPT/);
  assert.match(mdBack, /NESTED_REGEN_REPLY_V2/);
  assert.doesNotMatch(mdBack, /ORIG_REPLY_V1/);
  assert.doesNotMatch(mdBack, /EDITED_PROMPT_V2/);
  assert.doesNotMatch(mdBack, /EDITED_REPLY_V2/);
});

test('strips internal XML tags, omits base64 attachments, filters system/empty turns, and includes plans/sources/summary', () => {
  const session = makeSession({
    parentSessionId: 'parent-sess-0',
    compactedSummary: 'Earlier decisions: use Redis-free in-memory buckets.',
    compactedMessageCount: 6,
    messages: [
      msg('sys1', 'system', 'SYSTEM_PROMPT_SHOULD_NOT_EXPORT'),
      msg('u1', 'user', 'Check `my_var_name` and the attached spec.', {
        quotes: [
          {
            id: 'q-1',
            messageId: 'a-prev',
            text: 'Quoted excerpt from prior reply',
          },
        ],
        attachments: [
          {
            id: 'att-1',
            name: 'architecture.pdf',
            size: 1024,
            mimeType: 'application/pdf',
            kind: 'file',
            documentType: 'pdf',
            pageCount: 12,
            base64: 'JVBERi0xLjQBASE64SECRET',
          },
          {
            id: 'att-2',
            name: 'diagram.png',
            size: 2048,
            mimeType: 'image/png',
            kind: 'image',
            dataUrl: 'data:image/png;base64,AAAASECRETIMAGE',
          },
        ],
      }),
      msg(
        'a1',
        'assistant',
        [
          '<think>Hidden chain of thought</think>',
          '<step>Searching docs</step>',
          'Here is the clean summary with **bold text**.',
          '<foundry_file path="src/limiter.ts">export const x = 1;</foundry_file>',
          '<foundry_patch path="src/app.ts"><<<<<<< SEARCH\na\n=======\nb\n>>>>>>> REPLACE</foundry_patch>',
          '<artifact id="art-1" title="Rate Monitor" type="html"><div>hi</div></artifact>',
          '<foundry_plan id="plan-1" title="Rollout Plan">Original plan body</foundry_plan>',
          '<foundry_memory scope="session" title="Note">Internal memory op</foundry_memory>',
        ].join('\n\n'),
        {
          deepResearchMode: true,
          planStates: {
            'plan-1': { content: 'Updated approved plan body', status: 'approved' },
          },
          sources: [
            {
              url: 'https://example.com/rate_limit_guide',
              title: 'Rate Limit Guide',
              domain: 'example.com',
              kind: 'web',
            },
          ],
        }
      ),
      msg('a-empty', 'assistant', ''),
    ],
  });

  const md = formatConversationAsMarkdown(session, { exportedAt: FIXED_EXPORT_DATE });
  assert.match(md, /Forked conversation/);
  assert.match(md, /Earlier Context Summary \(6 earlier messages\)/);
  assert.match(md, /Redis-free in-memory buckets/);
  assert.match(md, /> Quoted excerpt from prior reply/);
  assert.match(md, /`architecture\.pdf` \(PDF, 12 pages\)/);
  assert.match(md, /`diagram\.png` \(image\)/);
  assert.match(md, /Here is the clean summary with \*\*bold text\*\*\./);
  assert.match(md, /### Plan: Rollout Plan \(approved\)/);
  assert.match(md, /Updated approved plan body/);
  assert.match(md, /Rate Monitor \(html\)/);
  assert.match(md, /`src\/limiter\.ts` \(updated\)/);
  assert.match(md, /`src\/app\.ts` \(patched\)/);
  assert.match(md, /\[Rate Limit Guide\]\(https:\/\/example\.com\/rate_limit_guide\)/);

  // Never leak raw XML tags, system prompts, hidden thinking, or base64 data
  assert.doesNotMatch(md, /SYSTEM_PROMPT_SHOULD_NOT_EXPORT/);
  assert.doesNotMatch(md, /Hidden chain of thought/);
  assert.doesNotMatch(md, /<foundry_file|<foundry_patch|<artifact|<foundry_plan|<foundry_memory|<think|<step/);
  assert.doesNotMatch(md, /JVBERi0xLjQBASE64SECRET/);
  assert.doesNotMatch(md, /AAAASECRETIMAGE/);
  assert.doesNotMatch(md, /Original plan body/);

  // Explicit opt-in includeThinking works cleanly
  const mdWithThinking = formatConversationAsMarkdown(session, {
    exportedAt: FIXED_EXPORT_DATE,
    includeThinking: true,
  });
  assert.match(mdWithThinking, /Hidden chain of thought/);
  assert.match(mdWithThinking, /<summary>Thinking<\/summary>/);
});

test('markdownToPlainText strips formatting while preserving identifiers, URLs, tables, and code blocks', () => {
  const md = [
    '# Heading One',
    '',
    'Use **bold**, *italic*, ~~old~~, and `my_code_fn(a_b)` with my_var_name.',
    'Read [Docs](https://example.com/a_b_c) and ![Arch Diagram](https://example.com/img.png).',
    '',
    '> Quoted _note_ here',
    '',
    '| Key | Value |',
    '| --- | --- |',
    '| max_rate | **100** |',
    '',
    '```typescript',
    'const my_bucket_size = 10;',
    '  return my_bucket_size * 2;',
    '```',
  ].join('\n');

  const plain = markdownToPlainText(md);
  assert.match(plain, /^Heading One$/m);
  assert.match(plain, /Use bold, italic, old, and my_code_fn\(a_b\) with my_var_name\./);
  assert.match(plain, /Read Docs \(https:\/\/example\.com\/a_b_c\) and \[Image: Arch Diagram\]\./);
  assert.match(plain, /^  \| Quoted note here$/m);
  assert.match(plain, /Key \| Value/);
  assert.match(plain, /max_rate \| 100/);
  assert.match(plain, /\[Code: typescript\]\nconst my_bucket_size = 10;\n  return my_bucket_size \* 2;\n\[End code\]/);
});

test('generateConversationPdfBytes produces a valid multi-page PDF with rich markdown content', async () => {
  const filler = Array.from({ length: 18 }, (_, i) => `- Checklist item ${i + 1} with details`).join('\n');
  const session = makeSession({
    messages: [
      msg('u1', 'user', 'Generate a complete multi-section guide.'),
      msg(
        'a1',
        'assistant',
        [
          '# Guide Overview',
          '',
          'This guide includes a quote, table, and code snippet.',
          '',
          '> Remember to bound queue sizes cleanly.',
          '',
          '| Mode | Limit |',
          '| --- | --- |',
          '| Burst | 20 req |',
          '| Sustained | 5 req/s |',
          '',
          '```python',
          'def refill_tokens(current_tokens, elapsed_s):',
          '    return min(20, current_tokens + elapsed_s * 5)',
          '```',
          '',
          filler,
          '',
          '---',
          '',
          'End of first response.',
        ].join('\n'),
        { model: 'qwen2.5-coder:32b' }
      ),
      msg('u2', 'user', 'Any follow-up tips?'),
      msg('a2', 'assistant', 'Monitor drop counts and tune `burst_capacity`.', {
        model: 'qwen2.5-coder:32b',
      }),
    ],
  });

  const pdf = await generateConversationPdfBytes(session, {
    exportedAt: FIXED_EXPORT_DATE,
    pageSize: 'a4',
  });
  assert.ok(pdf.byteLength > 1500, 'PDF binary should be non-trivial');
  const raw = Buffer.from(pdf).toString('latin1');
  assert.equal(raw.startsWith('%PDF-'), true);
  assert.equal(raw.includes('Page 2 of 2'), true, 'Expected multi-page PDF footer');
  assert.equal(getConversationExportFilename('Rate Limiter Design!', 'md'), 'rate-limiter-design.md');
  assert.equal(getConversationExportFilename('Rate Limiter Design!', 'txt'), 'rate-limiter-design.txt');
  assert.equal(getConversationExportFilename('Rate Limiter Design!', 'pdf'), 'rate-limiter-design.pdf');
});
