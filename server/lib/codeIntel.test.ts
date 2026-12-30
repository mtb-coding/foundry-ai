import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  buildRepoSymbolMap,
  extractFileSymbols,
  findSymbolDefinition,
  findSymbolReferences,
  parseTscDiagnosticsOutput,
  runTscNoEmit,
  runWorkspaceDiagnostics,
} from './codeIntel';

const SAMPLE_FILES: Record<string, string> = {
  'src/math.ts': [
    'export interface Vector2 { x: number; y: number }',
    'export function addVectors(a: Vector2, b: Vector2): Vector2 {',
    '  return { x: a.x + b.x, y: a.y + b.y };',
    '}',
    'export class Calculator {',
    '  multiply(a: number, b: number): number {',
    '    return a * b;',
    '  }',
    '}',
  ].join('\n'),
  'src/App.tsx': [
    'import { addVectors, Calculator } from "./math";',
    'export const App = () => {',
    '  const sum = addVectors({ x: 1, y: 2 }, { x: 3, y: 4 });',
    '  const calc = new Calculator();',
    '  return <div>{sum.x + calc.multiply(2, 3)}</div>;',
    '};',
  ].join('\n'),
  'scripts/helper.py': [
    'class DataLoader:',
    '    def load(self, path):',
    '        return path',
    '',
    'def compute_score(items):',
    '    return len(items)',
  ].join('\n'),
};

test('extractFileSymbols extracts TS/TSX/Python symbols with exported flags and line numbers', () => {
  const tsSyms = extractFileSymbols('src/math.ts', SAMPLE_FILES['src/math.ts']);
  assert.ok(tsSyms.some((s) => s.name === 'Vector2' && s.kind === 'interface' && s.exported));
  assert.ok(tsSyms.some((s) => s.name === 'addVectors' && s.kind === 'function' && s.line === 2));
  assert.ok(tsSyms.some((s) => s.name === 'Calculator' && s.kind === 'class'));
  assert.ok(tsSyms.some((s) => s.name === 'multiply' && s.kind === 'method'));

  const pySyms = extractFileSymbols('scripts/helper.py', SAMPLE_FILES['scripts/helper.py']);
  assert.ok(pySyms.some((s) => s.name === 'DataLoader' && s.kind === 'class'));
  assert.ok(pySyms.some((s) => s.name === 'compute_score' && s.kind === 'function' && s.exported));
});

test('buildRepoSymbolMap, findSymbolDefinition, and findSymbolReferences navigate cross-file symbols', () => {
  const map = buildRepoSymbolMap(SAMPLE_FILES);
  assert.equal(map.fileCount, 3);
  assert.ok(map.symbolCount >= 6);
  assert.ok(map.text.includes('addVectors'));

  const defs = findSymbolDefinition(SAMPLE_FILES, 'addVectors');
  assert.equal(defs.length, 1);
  assert.equal(defs[0].path, 'src/math.ts');
  assert.equal(defs[0].line, 2);

  const refs = findSymbolReferences(SAMPLE_FILES, 'addVectors');
  assert.ok(refs.some((r) => r.path === 'src/math.ts' && r.isDefinition));
  assert.ok(refs.some((r) => r.path === 'src/App.tsx' && !r.isDefinition));
});

test('parseTscDiagnosticsOutput parses standard tsc error lines cleanly', () => {
  const parsed = parseTscDiagnosticsOutput(
    [
      'src/math.ts(4,10): error TS2322: Type \'string\' is not assignable to type \'number\'.',
      '/tmp/proj/src/App.tsx(8,5): warning TS6133: \'unused\' is declared but never read.',
    ].join('\n'),
    '/tmp/proj'
  );
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].path, 'src/math.ts');
  assert.equal(parsed[0].code, 'TS2322');
  assert.equal(parsed[1].path, 'src/App.tsx');
  assert.equal(parsed[1].severity, 'warning');
});

test('runWorkspaceDiagnostics catches syntax and TypeScript type errors in virtual workspaces', async () => {
  const brokenFiles = {
    'index.ts': 'export const count: number = "not-a-number";\n',
    'broken.json': '{ "bad": }',
  };
  const result = await runWorkspaceDiagnostics(brokenFiles, { runTsc: true });
  assert.equal(result.ok, false);
  assert.ok(result.errorCount >= 2);
  assert.ok(result.diagnostics.some((d) => d.path === 'broken.json' && d.source === 'json'));
  assert.ok(result.diagnostics.some((d) => d.path === 'index.ts' && d.source === 'tsc'));
});

test('a workspace whose packages are not installed reports only its own type errors', async () => {
  const files = {
    'src/App.tsx': [
      "import React, { useState } from 'react';",
      "import { Plus } from 'lucide-react';",
      "import './app.css';",
      'export class Boundary extends React.Component<{ title: string }> {',
      '  render() { return <b>{this.props.title}</b>; }',
      '}',
      'export default function App({ children }: { children: React.ReactNode }) {',
      '  const [items, setItems] = useState<string[]>([]);',
      '  return <div onClick={() => setItems((prev) => [...prev, import.meta.env.MODE])}>{items.map((i) => <p>{i}</p>)}<Plus />{children}</div>;',
      '}',
    ].join('\n'),
    'src/App.test.tsx': "describe('app', () => { it('works', () => { expect(1).toBe(1); }); });",
    'server.ts': "import fs from 'fs';\nlet timer: NodeJS.Timeout;\nprocess.on('exit', (code) => console.log(code, __dirname, fs));",
    'src/app.css': 'p { color: red }',
  };
  const clean = await runWorkspaceDiagnostics(files);
  assert.deepEqual(clean.diagnostics, []);

  const broken = await runWorkspaceDiagnostics({
    ...files,
    'src/broken.tsx': "import { useState } from 'react';\nexport const n: number = 'x';\nexport const B = () => <p>{useState(missing)}</p>;",
  });
  assert.deepEqual(broken.diagnostics.map((d) => `${d.path}:${d.line} ${d.code}`), [
    'src/broken.tsx:2 TS2322',
    'src/broken.tsx:3 TS2304',
  ]);
});

test('implicit any is still reported when no package is missing', async () => {
  const result = await runWorkspaceDiagnostics({ 'a.ts': 'export const f = (x) => x;' });
  assert.deepEqual(result.diagnostics.map((d) => d.code), ['TS7006']);
});

test('a TypeScript check that cannot run or finish is not reported as clean', async () => {
  const result = await runWorkspaceDiagnostics({
    'a.ts': 'export {};',
    'tsconfig.json': '{ "extends": "./missing.json" }',
  });
  assert.equal(result.warningCount, 1);
  assert.match(result.diagnostics[0].message, /did not finish: error TS5083/);

  const stopped = await runTscNoEmit(process.cwd(), { timeoutMs: 1 });
  assert.match(stopped.failure ?? '', /stopped after/);
});

function writeProject(files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'foundry-project-'));
  for (const [file, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), content);
  }
  return dir;
}

const VITE_PROJECT = {
  'tsconfig.json': '{ "files": [], "references": [{ "path": "./tsconfig.app.json" }, { "path": "./tsconfig.node.json" }] }',
  'tsconfig.app.json': `{
    "compilerOptions": {
      "tsBuildInfoFile": "./node_modules/.tmp/tsconfig.app.tsbuildinfo",
      "incremental": true, "types": ["vite/client"], "skipLibCheck": true,
      /* Bundler mode */
      "module": "ESNext", "moduleResolution": "bundler", "noEmit": true, "jsx": "react-jsx", "strict": true,
    },
    "include": ["src"]
  }`,
  'tsconfig.node.json': '{ "compilerOptions": { "noEmit": true, "strict": true }, "include": ["vite.config.ts"] }',
  'src/App.tsx': "import { useState } from 'react';\nexport const n: number = 'x';\nexport const App = () => <p>{useState(n)}</p>;",
  'vite.config.ts': "export const port: string = 5173;",
};

test('a Vite project, whose tsconfig only lists references, is checked', async () => {
  const result = await runWorkspaceDiagnostics(VITE_PROJECT);
  assert.deepEqual(result.diagnostics.map((d) => `${d.path}:${d.line} ${d.code}`), [
    'src/App.tsx:2 TS2322',
    'vite.config.ts:1 TS2322',
  ]);
});

test('checking a linked folder reads all its projects and writes nothing into it', async () => {
  const composite = (references = '') =>
    `{ "compilerOptions": { "composite": true, "strict": true, "outDir": "dist" }, "include": ["*.ts"]${references} }`;
  const dir = writeProject({
    'tsconfig.json': '{ "files": [], "references": [{ "path": "./packages" }] }',
    'packages/tsconfig.json': '{ "files": [], "references": [{ "path": "./core" }, { "path": "./web" }, { "path": ".." }] }',
    'packages/core/tsconfig.json': composite(),
    'packages/core/index.ts': "export const c: number = 'x';",
    'packages/web/tsconfig.json': composite(', "references": [{ "path": "../core" }]'),
    'packages/web/index.ts': "import { c } from '../core/index';\nexport const s: string = 1;\nconsole.log(c);",
  });
  const list = () => fs.readdirSync(dir, { recursive: true }).map(String).sort();
  try {
    const before = list();
    const result = await runTscNoEmit(dir);
    assert.deepEqual(result.diagnostics.map((d) => `${d.path}:${d.line} ${d.code}`), [
      'packages/core/index.ts:1 TS2322',
      'packages/web/index.ts:2 TS2322',
    ]);
    assert.match(result.failure ?? '', /not built/);
    assert.deepEqual(list(), before);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a reference to a project that does not exist is reported', async () => {
  const result = await runWorkspaceDiagnostics({
    'tsconfig.json': '{ "files": [], "references": [{ "path": "./missing" }] }',
    'a.ts': 'export {};',
  });
  assert.match(result.diagnostics[0]?.message ?? '', /did not finish: error TS5058/);
});
