import test from 'node:test';
import assert from 'node:assert/strict';
import { repairCommonMermaidSyntax } from './mermaidRenderer';

test('repairCommonMermaidSyntax quotes flowchart labels containing math parentheses and colons', () => {
  const broken = `flowchart TD
  A[Start] --> B{Check condition: e^-e <= x <= e^(1/e)}
  B --> C[Yes, max limit: e^-e <= x <= e^(1/e)]
  C --> D[Solve]
  D --> E[x = y^(1/y)]
  E --> F[Conclusion: No real x exists]`;

  const repaired = repairCommonMermaidSyntax(broken);
  assert.ok(repaired);
  assert.match(repaired, /B\{"Check condition: e\^-e <= x <= e\^\(1\/e\)"\}/);
  assert.match(repaired, /C\["Yes, max limit: e\^-e <= x <= e\^\(1\/e\)"\]/);
  assert.match(repaired, /E\["x = y\^\(1\/y\)"\]/);
  assert.match(repaired, /F\["Conclusion: No real x exists"\]/);
  // Simple safe labels remain untouched
  assert.match(repaired, /A\[Start\]/);
  assert.match(repaired, /D\[Solve\]/);
});

test('repairCommonMermaidSyntax leaves already-quoted labels, special shapes, and non-flowcharts unchanged', () => {
  const alreadySafe = `flowchart LR
  A["x = y^(1/y)"] --> B[(Database)]
  B --> C[[Subroutine]]
  C --> D{{Hexagon}}`;
  assert.equal(repairCommonMermaidSyntax(alreadySafe), null);

  const sequence = `sequenceDiagram
  Alice->>Bob: Compute x^(1/y)`;
  assert.equal(repairCommonMermaidSyntax(sequence), null);
});
