import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildDeepResearchTimeline,
  extractDomain,
  extractLatestStepTag,
  extractReasoningSummary,
  extractStepTags,
  parseFetchUrlOutput,
  parseWebSearchOutput,
  stripStepTags,
} from './deepResearchTimeline';
import { parseAssistantResponse } from './harnessParser';
import type { AgentRound, AgentToolStep } from '../types/harness';

test('extractDomain strips protocol and www cleanly', () => {
  assert.equal(extractDomain('https://www.duckdb.org/docs/sql/introduction'), 'duckdb.org');
  assert.equal(extractDomain('https://en.wiktionary.org/wiki/hi'), 'en.wiktionary.org');
  assert.equal(extractDomain('http://localhost:3000/api'), 'localhost');
});

test('parseWebSearchOutput parses live agentRunner markdown output and numbered parenthetical lists', () => {
  const liveOut = `Web search results for "sqlite vs duckdb" (tavily):

1. **DuckDB vs SQLite: Analytical Performance**
   URL: https://duckdb.org/why_duckdb
   Columnar vectorized execution engine optimized for OLAP queries.

2. **Appropriate Uses For SQLite**
   URL: https://www.sqlite.org/whentouse.html
   Embedded transactional database designed for low-latency OLTP workloads.

Use fetch_url(url) to read a full page.`;

  const parsed = parseWebSearchOutput(liveOut);
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].title, 'DuckDB vs SQLite: Analytical Performance');
  assert.equal(parsed[0].domain, 'duckdb.org');
  assert.match(parsed[0].snippet || '', /vectorized/);
  assert.equal(parsed[1].domain, 'sqlite.org');

  const altOut = `Found 2 results:
1. Official Docs (https://docs.example.org/overview)
2. [Benchmarks](https://benchmarks.example.org/report) — 2026 numbers`;
  const parsedAlt = parseWebSearchOutput(altOut);
  assert.equal(parsedAlt.length, 2);
  assert.equal(parsedAlt[0].title, 'Official Docs');
  assert.equal(parsedAlt[1].domain, 'benchmarks.example.org');
});

test('parseFetchUrlOutput extracts title, domain, and concise finding excerpt', () => {
  const out = `Fetched: https://www.sqlite.org/whentouse.html (Appropriate Uses For SQLite) [truncated]

# Appropriate Uses For SQLite

SQLite is an in-process library that implements a self-contained, serverless, transactional SQL database engine. It excels at low-latency concurrent reads and single-writer durability.`;

  const parsed = parseFetchUrlOutput(out);
  assert.equal(parsed.url, 'https://www.sqlite.org/whentouse.html');
  assert.equal(parsed.domain, 'sqlite.org');
  assert.equal(parsed.title, 'Appropriate Uses For SQLite');
  assert.match(parsed.excerpt, /in-process library/);
});

test('extractReasoningSummary pulls milestone heading and concise bullets', () => {
  const summary = extractReasoningSummary(`**Clarifying benchmark methodology**
- DuckDB uses columnar vectorized execution for scans and aggregations.
- SQLite uses row-oriented B-trees tuned for point lookups and ACID writes.`);
  assert.equal(summary.heading, 'Clarifying benchmark methodology');
  assert.equal(summary.bullets.length, 2);
  assert.match(summary.bullets[0], /DuckDB uses columnar/);
});

test('extractStepTags and stripStepTags handle complete, markdown-wrapped, and streaming partial <step> tags', () => {
  assert.deepEqual(
    extractStepTags('<step>**Auditing Postgres WAL locks:**</step>\nChecking write amplification.'),
    ['Auditing Postgres WAL locks']
  );
  assert.equal(
    extractLatestStepTag('<step>First</step>\n<step>Comparing DuckDB scan throughput</step>'),
    'Comparing DuckDB scan throughput'
  );
  assert.equal(
    extractLatestStepTag('<step>Benchmarking NVMe cold starts', { allowPartial: true }),
    'Benchmarking NVMe cold starts'
  );
  assert.equal(
    stripStepTags('<step>Scoping query</step>\n\nActual findings here.'),
    'Actual findings here.'
  );
  assert.equal(
    stripStepTags('Intro line.\n<step>In progress', { stripIncomplete: true }),
    'Intro line.'
  );
  assert.equal(
    stripStepTags('Intro line.\n<ste', { stripIncomplete: true }),
    'Intro line.'
  );
});

test('buildDeepResearchTimeline prioritizes AI-generated <step> tags for rounds and final synthesis without leaking tags into bullets', () => {
  const steps: AgentToolStep[] = [
    {
      id: 's1',
      name: 'web_search',
      arguments: { query: 'sqlite wal vs duckdb' },
      status: 'completed',
      durationMs: 300,
      output: `1. **DuckDB Architecture**
   URL: https://duckdb.org/docs/architecture
   Vectorized engine.`,
    },
    {
      id: 's2',
      name: 'fetch_url',
      arguments: { url: 'https://duckdb.org/docs/architecture' },
      status: 'completed',
      durationMs: 250,
      output: `Fetched: https://duckdb.org/docs/architecture (DuckDB Architecture)

DuckDB executes vectorized columnar queries directly in-process.`,
    },
  ];

  const rounds: AgentRound[] = [
    {
      text: '<step>Mapping SQLite WAL vs DuckDB locks</step>',
      thinking: '- Checking single-writer WAL vs columnar batching.',
      stepIds: ['s1'],
    },
    {
      text: '<step>Verifying DuckDB vectorized docs</step>',
      thinking: '- Reading primary documentation directly.',
      stepIds: ['s2'],
    },
  ];

  const model = buildDeepResearchTimeline({
    rounds,
    steps,
    liveContent: '<step>Synthesizing local analytics trade-offs</step>\n\n## Executive Summary\nBoth engines shine in different lanes.',
    isStreaming: false,
    hasFinalContent: true,
  });

  assert.deepEqual(
    model.phases.map((p) => p.title),
    [
      'Mapping SQLite WAL vs DuckDB locks',
      'Verifying DuckDB vectorized docs',
      'Synthesizing local analytics trade-offs',
    ]
  );

  const reasoningBullets = model.events
    .filter((e) => e.kind === 'reasoning')
    .flatMap((e) => e.bullets)
    .join('\n');
  assert.equal(reasoningBullets.includes('<step>'), false);
  assert.equal(reasoningBullets.includes('</step>'), false);
});

test('parseAssistantResponse strips <step> tags from prose while preserving code blocks', () => {
  const finalParsed = parseAssistantResponse(
    `<step>Synthesizing final verdict</step>\n\n## Executive Summary\nSQLite excels at OLTP.\n\n\`\`\`xml\n<step>kept inside code</step>\n\`\`\``,
    { isFinal: true }
  );
  const prose = finalParsed.segments
    .filter((s) => s.kind === 'text')
    .map((s) => s.text)
    .join('\n');
  assert.match(prose, /Executive Summary/);
  assert.doesNotMatch(prose, /Synthesizing final verdict/);
  assert.match(prose, /<step>kept inside code<\/step>/);

  const streamingParsed = parseAssistantResponse(
    `<step>Checking benchmarks`,
    { isFinal: false }
  );
  assert.equal(streamingParsed.segments.length, 0);
});

test('buildDeepResearchTimeline builds multi-phase stepper, structured events, and deduplicated web pages', () => {
  const steps: AgentToolStep[] = [
    {
      id: 's1',
      name: 'web_search',
      arguments: { query: 'sqlite vs duckdb architecture' },
      status: 'completed',
      durationMs: 420,
      output: `Web search results for "sqlite vs duckdb architecture":

1. **Why DuckDB**
   URL: https://duckdb.org/why_duckdb
   In-process OLAP engine.

2. **When to Use SQLite**
   URL: https://sqlite.org/whentouse.html
   Embedded OLTP engine.`,
    },
    {
      id: 's2',
      name: 'fetch_url',
      arguments: { url: 'https://duckdb.org/why_duckdb' },
      status: 'completed',
      durationMs: 310,
      output: `Fetched: https://duckdb.org/why_duckdb (Why DuckDB)

DuckDB executes vectorized columnar queries directly over Parquet and Arrow without a separate server process.`,
    },
  ];

  const rounds: AgentRound[] = [
    {
      thinking: '**Framing architectural tradeoffs**\n- Compare storage layout and query execution.',
      text: '',
      stepIds: ['s1'],
    },
    {
      thinking: '**Verifying primary docs**\n- Inspecting DuckDB docs for Parquet/Arrow support.',
      text: '',
      stepIds: ['s2'],
    },
  ];

  const model = buildDeepResearchTimeline({
    rounds,
    steps,
    isStreaming: false,
    hasFinalContent: true,
  });

  assert.equal(model.phases.length, 3); // 2 research phases + Report synthesized
  assert.equal(model.phases[0].title, 'Framing architectural tradeoffs');
  assert.equal(model.phases[1].title, 'Verifying primary docs');
  assert.equal(model.phases[2].title, 'Report synthesized');
  assert.equal(model.uniquePages.length, 2); // duckdb.org deduplicated across search + fetch
  assert.equal(model.totalDurationMs, 730);
  assert.equal(model.events.filter((e) => e.kind === 'search').length, 1);
  assert.equal(model.events.filter((e) => e.kind === 'browse').length, 1);
  assert.equal(model.events.filter((e) => e.kind === 'reasoning').length, 2);
});

test('buildDeepResearchTimeline merges active liveThinking into in-progress steps without duplicating phases', () => {
  const steps: AgentToolStep[] = [
    {
      id: 'live-1',
      name: 'web_search',
      arguments: { query: 'how to boil eggs efficiently' },
      status: 'running',
    },
  ];
  const model = buildDeepResearchTimeline({
    rounds: [],
    steps,
    liveThinking: '**Assessing egg boiling methods**\n- Comparing cold-start vs boiling-water start.\n- Checking energy usage.',
    isThinkingNow: false,
    isStreaming: true,
    hasFinalContent: false,
  });

  assert.equal(model.phases.length, 1);
  assert.equal(model.phases[0].title, 'Assessing egg boiling methods');
  assert.equal(model.phases[0].status, 'active');
  assert.equal(model.events.filter((e) => e.kind === 'reasoning').length, 1);
  assert.equal(model.events.filter((e) => e.kind === 'search').length, 1);
});

test('unclosed single-line <step> tags recover the step title without swallowing report prose', () => {
  const unclosedReport = `<step>Synthesizing SQLite vs DuckDB findings\n\n## Executive Summary\nBoth engines complement each other cleanly.`;

  assert.deepEqual(extractStepTags(unclosedReport), [
    'Synthesizing SQLite vs DuckDB findings',
  ]);
  assert.equal(
    stripStepTags(unclosedReport, { stripIncomplete: true }),
    '## Executive Summary\nBoth engines complement each other cleanly.'
  );

  const parsedFinal = parseAssistantResponse(unclosedReport, { isFinal: true });
  const prose = parsedFinal.segments
    .filter((s) => s.kind === 'text')
    .map((s) => s.text)
    .join('\n');
  assert.match(prose, /Executive Summary/);
  assert.match(prose, /Both engines complement each other cleanly\./);
  assert.doesNotMatch(prose, /<step>/);

  const parsedStreaming = parseAssistantResponse(unclosedReport, { isFinal: false });
  const streamProse = parsedStreaming.segments
    .filter((s) => s.kind === 'text')
    .map((s) => s.text)
    .join('\n');
  assert.match(streamProse, /Executive Summary/);
  assert.doesNotMatch(streamProse, /<step>/);
});

