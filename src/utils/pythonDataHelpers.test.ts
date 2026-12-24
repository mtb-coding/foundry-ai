import test from 'node:test';
import assert from 'node:assert/strict';
import type { ChatMessage, UploadedAttachment } from '../types/harness';
import {
  buildPythonInstallCommand,
  collectPythonStagedFiles,
  parsePythonStepOutput,
  parseTabularPreview,
} from './pythonDataHelpers';

test('collectPythonStagedFiles auto-stages conversation CSV/JSON attachments (newest wins) and explicit workspace input_files', () => {
  const olderCsv: UploadedAttachment = {
    id: 'att-1',
    name: 'sales.csv',
    size: 20,
    mimeType: 'text/csv',
    kind: 'text',
    textContent: 'month,rev\nJan,100\n',
  };
  const newerCsv: UploadedAttachment = {
    id: 'att-2',
    name: 'sales.csv',
    size: 26,
    mimeType: 'text/csv',
    kind: 'text',
    textContent: 'month,rev\nJan,250\nFeb,310\n',
  };
  const jsonAtt: UploadedAttachment = {
    id: 'att-3',
    name: '../metrics.json',
    size: 16,
    mimeType: 'application/json',
    kind: 'text',
    textContent: '[{"k":"a","v":1}]',
  };
  const imageAtt: UploadedAttachment = {
    id: 'att-4',
    name: 'photo.png',
    size: 100,
    mimeType: 'image/png',
    kind: 'image',
    dataUrl: 'data:image/png;base64,AAA',
  };
  const svgAtt: UploadedAttachment = {
    id: 'att-5',
    name: 'chart.svg',
    size: 40,
    mimeType: 'image/svg+xml',
    kind: 'text',
    textContent: '<svg></svg>',
  };

  const messages: ChatMessage[] = [
    { id: 'm1', role: 'user', content: 'Old upload', createdAt: 1, attachments: [olderCsv, imageAtt] },
    { id: 'm2', role: 'assistant', content: 'Chart', createdAt: 2, attachments: [svgAtt] },
    { id: 'm3', role: 'user', content: 'Updated data', createdAt: 3, attachments: [newerCsv, jsonAtt] },
  ];

  const staged = collectPythonStagedFiles({
    messages,
    workspaceFiles: {
      'data/rates.tsv': {
        path: 'data/rates.tsv',
        content: 'currency\trate\nEUR\t0.92\n',
        language: 'text',
        updatedAt: 1,
        createdBy: 'user',
      },
    },
    requestedWorkspacePaths: ['data/rates.tsv', '../escape.env'],
  });

  assert.equal(staged.files['sales.csv'], newerCsv.textContent);
  assert.equal(staged.files['metrics.json'], jsonAtt.textContent);
  assert.equal(staged.files['data/rates.tsv'], 'currency\trate\nEUR\t0.92\n');
  assert.equal('photo.png' in staged.files, false);
  assert.equal('chart.svg' in staged.files, false);
  assert.equal('../escape.env' in staged.files, false);
  assert.deepEqual(staged.stagedNames.sort(), ['data/rates.tsv', 'metrics.json', 'sales.csv']);
});

test('parseTabularPreview parses RFC-4180 CSV, TSV, and record-array JSON with numeric alignment and caps', () => {
  const csv = [
    'Region,"Quarter, FY",Revenue,Margin',
    'North,"Q1, 2026",$12,450,18.5%',
    'South,"Q1 ""Adjusted""",$9,820,21.0%',
    'West,"Q1, 2026",$15,100,24.2%',
  ].join('\n');

  const csvTable = parseTabularPreview('summary.csv', 'text/csv', csv);
  assert.ok(csvTable);
  assert.equal(csvTable.format, 'csv');
  assert.deepEqual(csvTable.headers, ['Region', 'Quarter, FY', 'Revenue', 'Margin']);
  assert.equal(csvTable.totalRows, 3);
  assert.equal(csvTable.rows[1][1], 'Q1 "Adjusted"');
  assert.deepEqual(csvTable.numericColumns, [false, false, true, true]);

  const tsvTable = parseTabularPreview('data.tsv', 'text/tab-separated-values', 'id\tscore\n1\t98.4\n2\t87.1\n');
  assert.ok(tsvTable);
  assert.equal(tsvTable.format, 'tsv');
  assert.deepEqual(tsvTable.numericColumns, [true, true]);

  const jsonTable = parseTabularPreview(
    'report.json',
    'application/json',
    JSON.stringify({
      generated: '2026-12-24',
      records: [
        { category: 'Cloud', cost: 420.5 },
        { category: 'Storage', cost: 85.0 },
      ],
    })
  );
  assert.ok(jsonTable);
  assert.equal(jsonTable.format, 'json');
  assert.deepEqual(jsonTable.headers, ['category', 'cost']);
  assert.deepEqual(jsonTable.numericColumns, [false, true]);
  assert.equal(jsonTable.rows[0][0], 'Cloud');
  assert.equal(jsonTable.rows[0][1], '420.5');

  // Row truncation cap
  const manyRows = ['x,y', ...Array.from({ length: 12 }, (_, i) => `${i},${i * 2}`)].join('\n');
  const capped = parseTabularPreview('big.csv', 'text/csv', manyRows, { maxRows: 5 });
  assert.ok(capped);
  assert.equal(capped.rows.length, 5);
  assert.equal(capped.totalRows, 12);
  assert.equal(capped.truncatedRows, true);

  // Plain prose / single-line text returns null
  assert.equal(parseTabularPreview('notes.txt', 'text/plain', 'hello world'), null);
  assert.equal(parseTabularPreview('only-header.csv', 'text/csv', 'a,b,c\n'), null);
});

test('parsePythonStepOutput separates stdout, stderr, staged files, attached files, timeout, and policy blocks', () => {
  const okOut = parsePythonStepOutput(
    [
      'Exit code: 0 (142ms) · Python 3.12.4',
      'Staged input files: sales.csv',
      'STDOUT:\nTotal: $42,100\n\nRows: 18',
      'Attached inline in chat: chart_1.png (24.1 KB)',
    ].join('\n\n')
  );
  assert.equal(okOut.metaLine, 'Exit code: 0 (142ms) · Python 3.12.4');
  assert.equal(okOut.stagedFilesLine, 'sales.csv');
  assert.equal(okOut.stdout, 'Total: $42,100\n\nRows: 18');
  assert.equal(okOut.stderr, '');
  assert.equal(okOut.attachedLine, 'chart_1.png (24.1 KB)');
  assert.equal(okOut.isTimedOut, false);
  assert.equal(okOut.isBlocked, false);

  const timeoutOut = parsePythonStepOutput(
    'Exit code: 124 (15002ms)\n\nSTDERR:\nExecution timed out after 15s.'
  );
  assert.equal(timeoutOut.isTimedOut, true);
  assert.equal(timeoutOut.isBlocked, false);

  const blockedOut = parsePythonStepOutput(
    'Exit code: 1 (2ms)\n\nSTDERR:\nModule "subprocess" is not permitted in automatic Python scratchpad mode.'
  );
  assert.equal(blockedOut.isBlocked, true);
  assert.equal(blockedOut.isTimedOut, false);
});

test('buildPythonInstallCommand computes only missing recommended packages', () => {
  const none = buildPythonInstallCommand([]);
  assert.equal(none.command, 'pip install numpy matplotlib pandas scipy sympy');
  assert.equal(none.missing.length, 5);

  const partial = buildPythonInstallCommand(['numpy', 'matplotlib']);
  assert.equal(partial.command, 'pip install pandas scipy sympy');
  assert.deepEqual(partial.missing, ['pandas', 'scipy', 'sympy']);

  const complete = buildPythonInstallCommand(['numpy', 'matplotlib', 'pandas', 'scipy', 'sympy', 'seaborn']);
  assert.equal(complete.command, null);
  assert.deepEqual(complete.missing, []);
});
