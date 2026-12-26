import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildZipBytes,
  computeCrc32,
  decodeBase64ToBytes,
  extensionForArtifact,
  sanitizeZipEntryName,
} from './zipExport';
import {
  buildDefaultComfyImg2ImgWorkflow,
  collectLibraryImages,
  findLatestSessionImage,
  injectComfyWorkflowPlaceholders,
  parseImageSlashCommand,
} from './imageGen';
import {
  collectLibraryArtifacts,
  renameArtifactInVersions,
  togglePinnedArtifactId,
} from './artifactVersions';
import {
  extractCodePreviewLines,
  extractDocumentPreview,
  extractReactPreview,
} from './artifactThumbnail';
import type { ChatMessage, StudioSession, UploadedAttachment } from '../types/harness';

function makePngAttachment(overrides: Partial<UploadedAttachment> = {}): UploadedAttachment {
  const onePxPngBase64 =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=';
  return {
    id: 'img-1',
    name: 'aurora.png',
    mimeType: 'image/png',
    size: 68,
    kind: 'image',
    base64: onePxPngBase64,
    dataUrl: `data:image/png;base64,${onePxPngBase64}`,
    ...overrides,
  };
}

function makeSession(overrides: Partial<StudioSession> = {}): StudioSession {
  return {
    id: 'sess-1',
    title: 'Design Session',
    model: 'gemma4',
    updatedAt: 2000,
    messages: [],
    files: {},
    artifactVersions: {},
    ...overrides,
  };
}

test('computeCrc32 matches standard IEEE 802.3 test vector', () => {
  const bytes = new TextEncoder().encode('123456789');
  assert.equal(computeCrc32(bytes), 0xcbf43926);
});

test('sanitizeZipEntryName blocks traversal, absolute paths, and resolves collisions', () => {
  const used = new Set<string>();
  const safe1 = sanitizeZipEntryName('../../etc/passwd', 'txt', used);
  assert.ok(!safe1.includes('..'));
  assert.ok(!safe1.startsWith('/'));
  assert.ok(!safe1.includes('/'));

  const safe2 = sanitizeZipEntryName('../../etc/passwd', 'txt', used);
  assert.notEqual(safe2, safe1);
  assert.ok(safe2.includes('-2.'));

  const safe3 = sanitizeZipEntryName('My:Bad*File?.tsx', 'txt', used);
  assert.ok(!/[:*?]/.test(safe3));
  assert.ok(safe3.endsWith('.tsx'));
});

test('buildZipBytes emits valid PKZIP signatures and preserves payloads', () => {
  const pngBytes = decodeBase64ToBytes(makePngAttachment().base64!);
  const zip = buildZipBytes([
    { name: 'hello.txt', data: 'Hello Foundry!' },
    { name: 'pixel.png', data: pngBytes },
  ]);
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  assert.equal(view.getUint32(0, true), 0x04034b50);
  assert.equal(view.getUint32(zip.length - 22, true), 0x06054b50);
  assert.equal(view.getUint16(zip.length - 22 + 8, true), 2);
  assert.equal(view.getUint16(zip.length - 22 + 10, true), 2);
});

test('extensionForArtifact maps artifact types and code languages accurately', () => {
  assert.equal(extensionForArtifact('react'), 'tsx');
  assert.equal(extensionForArtifact('svg'), 'svg');
  assert.equal(extensionForArtifact('latex'), 'tex');
  assert.equal(extensionForArtifact('mermaid'), 'mmd');
  assert.equal(extensionForArtifact('code', 'python'), 'py');
  assert.equal(extensionForArtifact('code', 'typescript'), 'ts');
});

test('parseImageSlashCommand parses --edit, --ref, --strength, and --ar flags cleanly', () => {
  const edited = parseImageSlashCommand('/image --edit --strength 0.55 --ar 16:9 make it sunset');
  assert.ok(edited);
  assert.equal(edited.editLatest, true);
  assert.equal(edited.strength, 0.55);
  assert.equal(edited.aspectRatio, '16:9');
  assert.equal(edited.prompt, 'make it sunset');

  const byRef = parseImageSlashCommand('/image --ref hero.png --denoise 0.8 add golden fog');
  assert.ok(byRef);
  assert.equal(byRef.refTarget, 'hero.png');
  assert.equal(byRef.strength, 0.8);
  assert.equal(byRef.prompt, 'add golden fog');

  const invalidStrength = parseImageSlashCommand('/image --strength 4.5 surreal landscape');
  assert.ok(invalidStrength);
  assert.equal(invalidStrength.strength, undefined);
});

test('ComfyUI img2img workflow and placeholder injection wire reference image and denoise', () => {
  const wf = buildDefaultComfyImg2ImgWorkflow({
    prompt: 'watercolor castle',
    negativePrompt: 'blurry',
    model: 'flux.safetensors',
    width: 1024,
    height: 1024,
    referenceImageFilename: 'ref-1.png',
    denoise: 0.62,
    steps: 24,
    seed: 12345,
  });
  const loadNode = wf['10'] as { class_type: string; inputs: Record<string, unknown> };
  const samplerNode = wf['3'] as { class_type: string; inputs: Record<string, unknown> };
  assert.equal(loadNode.class_type, 'LoadImage');
  assert.equal(loadNode.inputs.image, 'ref-1.png');
  assert.equal(samplerNode.inputs.denoise, 0.62);

  const customTemplate = JSON.stringify({
    load: { image: '__FOUNDRY_REF_IMAGE__' },
    sampler: { denoise: '__FOUNDRY_DENOISE__', steps: '__FOUNDRY_STEPS__' },
  });
  const injected = injectComfyWorkflowPlaceholders(customTemplate, {
    prompt: 'test',
    negativePrompt: '',
    model: 'flux.safetensors',
    width: 1024,
    height: 1024,
    steps: 20,
    seed: 42,
    referenceImageFilename: 'input.png',
    denoise: 0.5,
  });
  assert.equal(injected.ok, true);
  if (injected.ok) {
    const workflow = injected.workflow as {
      load: { image: string };
      sampler: { denoise: number; steps: number };
    };
    assert.equal(workflow.load.image, 'input.png');
    assert.equal(workflow.sampler.denoise, 0.5);
    assert.equal(workflow.sampler.steps, 20);
  }
});

test('collectLibraryImages and findLatestSessionImage return newest-first and match hints', () => {
  const olderUpload = makePngAttachment({ id: 'u1', name: 'sketch.png', source: 'user' });
  const newerGen = makePngAttachment({
    id: 'g1',
    name: 'cyber-city.png',
    source: 'model',
    caption: 'Neon skyline',
  });
  const textFile: UploadedAttachment = {
    id: 't1',
    name: 'notes.txt',
    mimeType: 'text/plain',
    size: 12,
    kind: 'text',
    textContent: 'hello',
  };
  const messages: ChatMessage[] = [
    { id: 'm1', role: 'user', content: 'Edit this', createdAt: 100, attachments: [olderUpload, textFile] },
    { id: 'm2', role: 'assistant', content: 'Done', createdAt: 200, attachments: [newerGen] },
  ];

  const items = collectLibraryImages([makeSession({ messages })]);
  assert.equal(items.length, 2);
  assert.equal(items[0].attachmentId, 'g1');
  assert.equal(items[0].origin, 'generated');
  assert.equal(items[1].attachmentId, 'u1');
  assert.equal(items[1].origin, 'uploaded');

  assert.equal(findLatestSessionImage(messages)?.name, 'cyber-city.png');
  assert.equal(findLatestSessionImage(messages, 'last')?.name, 'cyber-city.png');
  assert.equal(findLatestSessionImage(messages, 'sketch')?.name, 'sketch.png');
});

test('artifact pin toggle, inline rename, and pinned-first sorting work cleanly', () => {
  const pinned1 = togglePinnedArtifactId(undefined, 'art-a');
  assert.deepEqual(pinned1, ['art-a']);
  const pinned2 = togglePinnedArtifactId(pinned1, 'art-b');
  assert.deepEqual(pinned2, ['art-a', 'art-b']);
  const unpinned = togglePinnedArtifactId(pinned2, 'art-a');
  assert.deepEqual(unpinned, ['art-b']);

  const sess = makeSession({
    pinnedArtifactIds: ['art-old'],
    artifactVersions: {
      'art-old': [
        {
          version: 1,
          timestamp: 1000,
          messageId: 'm1',
          artifact: {
            id: 'art-old',
            title: 'Old Chart',
            type: 'svg',
            language: 'svg',
            content: '<svg></svg>',
            isStreaming: false,
          },
        },
      ],
      'art-new': [
        {
          version: 1,
          timestamp: 5000,
          messageId: 'm2',
          artifact: {
            id: 'art-new',
            title: 'New App',
            type: 'react',
            language: 'tsx',
            content: 'export default function App(){return null}',
            isStreaming: false,
          },
        },
      ],
    },
  });

  const renamed = renameArtifactInVersions(sess.artifactVersions['art-old'], 'Aurora SVG');
  assert.equal(renamed[0].artifact.title, 'Aurora SVG');
  assert.equal(sess.artifactVersions['art-old'][0].artifact.title, 'Old Chart');

  const collected = collectLibraryArtifacts([sess]);
  assert.equal(collected.length, 2);
  assert.equal(collected[0].id, 'art-old');
  assert.equal(collected[0].pinned, true);
  assert.equal(collected[1].id, 'art-new');
  assert.equal(collected[1].pinned, false);
});

test('extractDocumentPreview strips markdown and LaTeX syntax into readable document previews', () => {
  const md = extractDocumentPreview(
    '# Q4 Launch Brief\n\n## Core Milestones\n- Ship unified Library gallery\n- Verify **dark** and _light_ themes\n',
    'markdown',
    'Fallback'
  );
  assert.equal(md.heading, 'Q4 Launch Brief');
  assert.equal(md.subheading, 'Core Milestones');
  assert.equal(md.isAcademic, false);
  assert.equal(md.lines[0], '• Ship unified Library gallery');
  assert.equal(md.lines[1], '• Verify dark and light themes');

  const tex = extractDocumentPreview(
    '\\documentclass{article}\n\\title{Attention Scaling Laws}\n\\author{A. Researcher \\& B. Coauthor}\n\\begin{document}\n\\maketitle\n\\section{Introduction}\nWe analyze \\textbf{compute-optimal} scaling curves (99\\% accuracy).\n\\end{document}',
    'latex',
    'Fallback Paper'
  );
  assert.equal(tex.heading, 'Attention Scaling Laws');
  assert.equal(tex.subheading, 'A. Researcher & B. Coauthor');
  assert.equal(tex.isAcademic, true);
  assert.ok(tex.lines.some((l) => l.includes('compute-optimal scaling curves (99% accuracy)')));
});

test('extractCodePreviewLines skips leading blank lines and classifies comments and keywords', () => {
  const lines = extractCodePreviewLines(
    '\n\n# Compute prime sieve\ndef sieve(n: int) -> list[int]:\n    flags = [True] * (n + 1)\n    return flags\n',
    6
  );
  assert.equal(lines.length, 4);
  assert.equal(lines[0].lineNumber, 3);
  assert.equal(lines[0].kind, 'comment');
  assert.equal(lines[1].kind, 'keyword');
  assert.equal(lines[2].kind, 'plain');
  assert.equal(lines[3].kind, 'keyword');
});

test('extractReactPreview extracts headline, detects UI primitives, and produces deterministic palette index', () => {
  const src = `
    import { BarChart, ResponsiveContainer } from 'recharts';
    export default function App() {
      return (
        <div>
          <h1>Revenue Telemetry</h1>
          <ResponsiveContainer><BarChart /></ResponsiveContainer>
          <button>Export</button>
        </div>
      );
    }
  `;
  const p1 = extractReactPreview(src, 'art-rev-1', 'Fallback App');
  const p2 = extractReactPreview(src, 'art-rev-1', 'Fallback App');
  assert.equal(p1.headline, 'Revenue Telemetry');
  assert.equal(p1.hasChart, true);
  assert.equal(p1.hasForm, true);
  assert.equal(p1.hasTable, false);
  assert.deepEqual(p1.badges, ['Charts', 'Interactive']);
  assert.equal(p1.paletteIndex, p2.paletteIndex);
  assert.ok(p1.paletteIndex >= 0 && p1.paletteIndex < 5);
});
