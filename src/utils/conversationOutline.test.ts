import test from 'node:test';
import assert from 'node:assert/strict';
import type { ChatMessage } from '../types/harness';
import {
  STORAGE_OUTLINE_PINNED_KEY,
  buildConversationOutline,
  findActiveOutlineMessageId,
} from './conversationOutline';

test('STORAGE_OUTLINE_PINNED_KEY uses stable versioned localStorage key', () => {
  assert.equal(STORAGE_OUTLINE_PINNED_KEY, 'foundry_outline_pinned_v1');
});

test('buildConversationOutline groups user turns with assistant artifacts, tool steps, images, and errors', () => {
  const messages: ChatMessage[] = [
    {
      id: 'u1',
      role: 'user',
      content: '  Build a   dashboard\nwith charts  ',
      createdAt: 100,
    },
    {
      id: 'a1',
      role: 'assistant',
      content: 'Here you go <artifact id="dash" type="react" title="Dash">code</artifact>',
      createdAt: 110,
      agentSteps: [
        { id: 's1', name: 'read_file', arguments: { path: 'a.ts' }, status: 'completed' },
        { id: 's2', name: 'write_file', arguments: { path: 'b.ts' }, status: 'completed' },
      ],
    },
    {
      id: 'u2',
      role: 'user',
      content: '',
      createdAt: 200,
      attachments: [
        { id: 'att1', name: 'spec.pdf', mimeType: 'application/pdf', size: 1200, kind: 'file' },
      ],
    },
    {
      id: 'a2',
      role: 'assistant',
      content: 'Generated artwork.',
      createdAt: 210,
      attachments: [
        {
          id: 'img1',
          name: 'sunset.png',
          mimeType: 'image/png',
          size: 2048,
          kind: 'image',
        },
      ],
      interruption: {
        kind: 'network_error',
        title: 'Stopped',
        reason: 'Connection lost',
        detail: 'Stream dropped',
      },
    },
    {
      id: 'u3',
      role: 'user',
      content: 'A'.repeat(120),
      createdAt: 300,
    },
  ];

  const outline = buildConversationOutline(messages);
  assert.equal(outline.length, 3);

  assert.equal(outline[0].index, 1);
  assert.equal(outline[0].userMessageId, 'u1');
  assert.equal(outline[0].assistantMessageId, 'a1');
  assert.equal(outline[0].promptPreview, 'Build a dashboard with charts');
  assert.equal(outline[0].artifactCount, 1);
  assert.equal(outline[0].toolStepCount, 2);
  assert.equal(outline[0].imageCount, 0);
  assert.equal(outline[0].hasError, false);

  assert.equal(outline[1].index, 2);
  assert.equal(outline[1].promptPreview, 'Attached: spec.pdf');
  assert.equal(outline[1].imageCount, 1);
  assert.equal(outline[1].hasError, true);

  assert.equal(outline[2].index, 3);
  assert.equal(outline[2].assistantMessageId, null);
  assert.ok(outline[2].promptPreview.endsWith('…'));
  assert.ok(outline[2].promptPreview.length <= 84);
});

test('findActiveOutlineMessageId tracks active turn against scroll offset and viewport anchor', () => {
  assert.equal(findActiveOutlineMessageId([], 0, 800), null);

  const offsets = [
    { id: 'u1', top: 0 },
    { id: 'u2', top: 600 },
    { id: 'u3', top: 1400 },
  ];

  assert.equal(findActiveOutlineMessageId(offsets, 0, 800), 'u1');
  // anchor = 450 + min(180, 224) = 630 >= 600
  assert.equal(findActiveOutlineMessageId(offsets, 450, 800), 'u2');
  assert.equal(findActiveOutlineMessageId(offsets, 1300, 800), 'u3');
});
