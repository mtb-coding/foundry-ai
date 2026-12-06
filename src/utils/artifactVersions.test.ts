import test from 'node:test';
import assert from 'node:assert/strict';
import type { ArtifactVersion } from '../types/harness';
import {
  createEditedVersion,
  createRestoredVersion,
  summarizeVersionDiff,
} from './artifactVersions';

function makeVersion(version: number, content: string): ArtifactVersion {
  return {
    version,
    timestamp: 1000 * version,
    messageId: `msg-${version}`,
    source: 'model',
    artifact: {
      id: 'doc-1',
      title: 'Design Spec',
      type: 'latex',
      language: 'latex',
      content,
      isStreaming: false,
    },
  };
}

test('summarizeVersionDiff counts added, removed, and unchanged lines', () => {
  const summary = summarizeVersionDiff('a\nb\nc', 'a\nb2\nc\nd');
  assert.equal(summary.added, 2);
  assert.equal(summary.removed, 1);
  assert.equal(summary.unchanged, 2);
});

test('createRestoredVersion appends a new revision preserving history non-destructively', () => {
  const history = [makeVersion(1, 'v1 body'), makeVersion(2, 'v2 body')];
  const updated = createRestoredVersion(history, 0, 5000);
  assert.equal(updated.length, 3);
  assert.equal(updated[2].version, 3);
  assert.equal(updated[2].source, 'restore');
  assert.equal(updated[2].label, 'Restored from v1');
  assert.equal(updated[2].artifact.content, 'v1 body');
  assert.equal(updated[1].artifact.content, 'v2 body');
});

test('createEditedVersion appends a manual edit revision and skips no-op edits', () => {
  const history = [makeVersion(1, 'initial text')];
  const noop = createEditedVersion(history, 0, 'initial text', 2000);
  assert.equal(noop.length, 1);

  const edited = createEditedVersion(history, 0, 'updated text', 3000);
  assert.equal(edited.length, 2);
  assert.equal(edited[1].version, 2);
  assert.equal(edited[1].source, 'edit');
  assert.equal(edited[1].label, 'Manual edit');
  assert.equal(edited[1].artifact.content, 'updated text');
});
