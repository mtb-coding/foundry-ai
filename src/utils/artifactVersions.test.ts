import test from 'node:test';
import assert from 'node:assert/strict';
import type { ArtifactVersion } from '../types/harness';
import {
  createEditedVersion,
  createPatchedVersion,
  createRestoredVersion,
  extractArtifactDescription,
  formatArtifactsForSystemPrompt,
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

test('extractArtifactDescription produces concise summaries across latex, react, mermaid, and svg artifacts', () => {
  const latexDesc = extractArtifactDescription({
    id: 'paper',
    title: 'Paper',
    type: 'latex',
    language: 'latex',
    isStreaming: false,
    content: '\\documentclass{article}\n\\begin{document}\n\\section{Introduction}\n\\section{Benchmarks}\n\\end{document}',
  });
  assert.match(latexDesc, /Sections: Introduction, Benchmarks/);

  const reactDesc = extractArtifactDescription({
    id: 'kanban',
    title: 'Kanban',
    type: 'react',
    language: 'tsx',
    isStreaming: false,
    content: 'export default function KanbanBoard() { return <h1>Sprint Board</h1>; }',
  });
  assert.match(reactDesc, /Sprint Board/);
  assert.match(reactDesc, /KanbanBoard/);

  const mermaidDesc = extractArtifactDescription({
    id: 'arch',
    title: 'Architecture',
    type: 'mermaid',
    language: 'mermaid',
    isStreaming: false,
    content: 'flowchart TD\nA[Client App] --> B[Proxy API]\nB --> C[Local Ollama]',
  });
  assert.match(mermaidDesc, /Mermaid flowchart/);
  assert.match(mermaidDesc, /Client App/);

  const svgDesc = extractArtifactDescription({
    id: 'house',
    title: 'House',
    type: 'svg',
    language: 'svg',
    isStreaming: false,
    content: '<svg viewBox="0 0 200 200"><title>Red Roof Cottage</title><rect /></svg>',
  });
  assert.match(svgDesc, /Red Roof Cottage/);
});

test('formatArtifactsForSystemPrompt lists latest versions sorted by recency and caps overflow', () => {
  assert.equal(formatArtifactsForSystemPrompt({}), '');

  const map: Record<string, ArtifactVersion[]> = {
    'doc-1': [
      makeVersion(1, '\\section{Draft}'),
      makeVersion(2, '\\section{Overview}\n\\section{Results}'),
    ],
    'ui-1': [
      {
        version: 1,
        timestamp: 5000,
        messageId: 'msg-ui',
        source: 'model',
        artifact: {
          id: 'ui-1',
          title: 'Audio Sequencer',
          type: 'react',
          language: 'tsx',
          content: '/** 16-step Web Audio drum matrix with BPM control. */\nexport default function App() { return null; }',
          isStreaming: false,
        },
      },
    ],
  };

  const formatted = formatArtifactsForSystemPrompt(map);
  assert.match(formatted, /<session_artifacts>/);
  assert.match(formatted, /"Audio Sequencer" \(id: ui-1, type: react, v1, 2 lines\): 16-step Web Audio drum matrix/);
  assert.match(formatted, /"Design Spec" \(id: doc-1, type: latex, v2, 2 lines\): Sections: Overview, Results/);
  assert.ok(formatted.indexOf('Audio Sequencer') < formatted.indexOf('Design Spec'));

  const capped = formatArtifactsForSystemPrompt(map, 1);
  assert.match(capped, /Audio Sequencer/);
  assert.doesNotMatch(capped, /Design Spec/);
  assert.match(capped, /\.\.\.and 1 older artifact/);
  assert.match(formatted, /patch_artifact/);
});

test('createPatchedVersion appends a surgical patch revision preserving metadata and version number', () => {
  const history = [makeVersion(1, 'line one\nline two')];
  const patched = createPatchedVersion(history, 'line one\nline two patched', {
    messageId: 'msg-patch-1',
    label: 'Surgical patch · line 2',
    now: 9000,
  });

  assert.equal(patched.length, 2);
  assert.equal(patched[1].version, 2);
  assert.equal(patched[1].source, 'model');
  assert.equal(patched[1].label, 'Surgical patch · line 2');
  assert.equal(patched[1].artifact.id, 'doc-1');
  assert.equal(patched[1].artifact.title, 'Design Spec');
  assert.equal(patched[1].artifact.content, 'line one\nline two patched');
  assert.equal(patched[0].artifact.content, 'line one\nline two');
});


