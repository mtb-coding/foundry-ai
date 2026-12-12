import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildRepoSymbolMap,
  extractFileSymbols,
  findSymbolDefinition,
  findSymbolReferences,
  parseTscDiagnosticsOutput,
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
