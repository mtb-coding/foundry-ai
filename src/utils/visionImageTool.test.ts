import test from 'node:test';
import assert from 'node:assert/strict';
import type { ChatMessage } from '../types/harness';
import {
  buildVisualObservationMessage,
  collectSessionImageAttachments,
  findSessionImageAttachment,
  formatSessionAttachmentsManifest,
} from './visionImageTool';

function makeMessages(): ChatMessage[] {
  return [
    {
      id: 'm1',
      role: 'user',
      content: 'Check this screenshot and log',
      createdAt: 1,
      attachments: [
        {
          id: 'att-txt',
          name: 'notes.txt',
          size: 120,
          mimeType: 'text/plain',
          kind: 'text',
          textContent: 'hello',
        },
        {
          id: 'att-img-1',
          name: 'ui-bug.png',
          size: 4096,
          mimeType: 'image/png',
          kind: 'image',
          base64: 'BASE64_ONE',
        },
      ],
    },
    {
      id: 'm2',
      role: 'assistant',
      content: 'Looking into it.',
      createdAt: 2,
    },
    {
      id: 'm3',
      role: 'user',
      content: 'Here is a newer screenshot with the same name plus a chart',
      createdAt: 3,
      attachments: [
        {
          id: 'att-img-2',
          name: 'ui-bug.png',
          size: 8192,
          mimeType: 'image/png',
          kind: 'image',
          base64: 'BASE64_TWO',
        },
        {
          id: 'att-img-3',
          name: 'diagrams/architecture-chart.jpg',
          size: 12288,
          mimeType: 'image/jpeg',
          kind: 'image',
          base64: 'BASE64_THREE',
        },
      ],
    },
  ];
}

test('collectSessionImageAttachments collects only image attachments chronologically', () => {
  const images = collectSessionImageAttachments(makeMessages());
  assert.equal(images.length, 3);
  assert.deepEqual(
    images.map((i) => ({ index: i.index, id: i.id, base64: i.base64 })),
    [
      { index: 1, id: 'att-img-1', base64: 'BASE64_ONE' },
      { index: 2, id: 'att-img-2', base64: 'BASE64_TWO' },
      { index: 3, id: 'att-img-3', base64: 'BASE64_THREE' },
    ]
  );
});

test('findSessionImageAttachment matches by index, id, exact name (latest wins), and basename', () => {
  const images = collectSessionImageAttachments(makeMessages());
  assert.equal(findSessionImageAttachment(images, 'attachment:1')?.id, 'att-img-1');
  assert.equal(findSessionImageAttachment(images, '#2')?.id, 'att-img-2');
  assert.equal(findSessionImageAttachment(images, '3')?.id, 'att-img-3');
  assert.equal(findSessionImageAttachment(images, 'att-img-1')?.id, 'att-img-1');
  assert.equal(findSessionImageAttachment(images, 'UI-BUG.PNG')?.id, 'att-img-2');
  assert.equal(findSessionImageAttachment(images, 'architecture-chart.jpg')?.id, 'att-img-3');
  assert.equal(findSessionImageAttachment(images, 'nonexistent.png'), null);
});

test('formatSessionAttachmentsManifest formats empty and populated lists cleanly', () => {
  assert.match(formatSessionAttachmentsManifest([]), /No user-uploaded images/);
  const manifest = formatSessionAttachmentsManifest(collectSessionImageAttachments(makeMessages()));
  assert.match(manifest, /attachment:1 — "ui-bug\.png"/);
  assert.match(manifest, /attachment:3 — "diagrams\/architecture-chart\.jpg"/);
});

test('buildVisualObservationMessage emits a user message with base64 images array', () => {
  assert.equal(buildVisualObservationMessage([]), null);
  const msg = buildVisualObservationMessage([
    {
      label: 'saturn.jpg',
      source: 'https://upload.wikimedia.org/saturn.jpg',
      base64: 'AAA',
      mimeType: 'image/jpeg',
      dimensions: '800x600',
    },
    {
      label: 'ui-bug.png',
      source: 'attachment:1',
      base64: 'BBB',
      mimeType: 'image/png',
    },
  ]);
  assert.ok(msg);
  assert.equal(msg.role, 'user');
  assert.deepEqual(msg.images, ['AAA', 'BBB']);
  assert.match(msg.content, /1\. saturn\.jpg \(800x600, image\/jpeg\)/);
  assert.match(msg.content, /2\. ui-bug\.png \(image\/png\)/);
});
