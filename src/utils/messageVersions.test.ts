import test from 'node:test';
import assert from 'node:assert/strict';
import type { ChatMessage } from '../types/harness';
import {
  createVersionBranch,
  getVersionInfoByGroup,
  switchMessageVersion,
} from './messageVersions';

function msg(id: string, role: 'user' | 'assistant', content: string): ChatMessage {
  return { id, role, content, createdAt: 1 };
}

test('createVersionBranch preserves original tail and creates 2/2 switcher on regenerate', () => {
  const initial: ChatMessage[] = [
    msg('u1', 'user', 'Explain quicksort'),
    msg('a1', 'assistant', 'Draft 1'),
    msg('u2', 'user', 'Give Python code'),
    msg('a2', 'assistant', 'def qs(): ...'),
  ];

  const branched = createVersionBranch({
    messages: initial,
    startIndex: 1,
    newTail: [msg('a1-v2', 'assistant', 'Draft 2')],
    groupIdSeed: 'vg-a1',
  });

  assert.equal(branched.groupId, 'vg-a1');
  assert.equal(branched.messages.length, 2);
  assert.equal(branched.messages[1].id, 'a1-v2');
  assert.equal(branched.messages[1].versionGroupId, 'vg-a1');

  const info = getVersionInfoByGroup(branched.versionGroups)[branched.messages[1].versionGroupId!];
  assert.deepEqual(info, { groupId: 'vg-a1', index: 1, total: 2 });

  // Switch back to version 1/2 — downstream follow-up turns u2 & a2 must be restored losslessly
  const back = switchMessageVersion({
    messages: branched.messages,
    versionGroups: branched.versionGroups,
    groupId: 'vg-a1',
    targetIndex: 0,
  });

  assert.equal(back.changed, true);
  assert.deepEqual(
    back.messages.map((m) => m.id),
    ['u1', 'a1', 'u2', 'a2']
  );
  assert.deepEqual(getVersionInfoByGroup(back.versionGroups)[back.messages[1].versionGroupId!], {
    groupId: 'vg-a1',
    index: 0,
    total: 2,
  });
});

test('createVersionBranch supports multiple regenerations and preserves edits added on branches', () => {
  const initial: ChatMessage[] = [
    msg('u1', 'user', 'Original prompt'),
    msg('a1', 'assistant', 'Original reply'),
  ];

  // Edit u1 -> v2
  const v2 = createVersionBranch({
    messages: initial,
    startIndex: 0,
    newTail: [msg('u1-v2', 'user', 'Edited prompt v2'), msg('a1-v2', 'assistant', 'Reply v2')],
    groupIdSeed: 'vg-u1',
  });

  // Add a follow-up on branch v2 before creating v3
  const withFollowUp = [...v2.messages, msg('u2-on-v2', 'user', 'Follow-up on v2')];

  // Edit u1 again -> v3
  const v3 = createVersionBranch({
    messages: withFollowUp,
    versionGroups: v2.versionGroups,
    startIndex: 0,
    newTail: [msg('u1-v3', 'user', 'Edited prompt v3'), msg('a1-v3', 'assistant', 'Reply v3')],
  });

  assert.equal(v3.groupId, 'vg-u1');
  assert.deepEqual(getVersionInfoByGroup(v3.versionGroups)[v3.messages[0].versionGroupId!], {
    groupId: 'vg-u1',
    index: 2,
    total: 3,
  });

  // Switch to v2 -> should restore u2-on-v2
  const toV2 = switchMessageVersion({
    messages: v3.messages,
    versionGroups: v3.versionGroups,
    groupId: 'vg-u1',
    targetIndex: 1,
  });
  assert.deepEqual(
    toV2.messages.map((m) => m.id),
    ['u1-v2', 'a1-v2', 'u2-on-v2']
  );

  // Switch back to v3 -> still intact
  const toV3 = switchMessageVersion({
    messages: toV2.messages,
    versionGroups: toV2.versionGroups,
    groupId: 'vg-u1',
    targetIndex: 2,
  });
  assert.deepEqual(
    toV3.messages.map((m) => m.id),
    ['u1-v3', 'a1-v3']
  );
});

test('switchMessageVersion ignores invalid or same-index requests', () => {
  const messages = [msg('u1', 'user', 'Hi')];
  const res = switchMessageVersion({
    messages,
    versionGroups: {},
    groupId: 'missing',
    targetIndex: 0,
  });
  assert.equal(res.changed, false);
  assert.equal(res.messages, messages);
  assert.deepEqual(getVersionInfoByGroup({}), {});
});
