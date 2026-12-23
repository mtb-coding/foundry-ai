import test from 'node:test';
import assert from 'node:assert/strict';
import {
  extractIndexedSources,
  extractLinksAndCitationsPreservingCode,
  resolveBareNumericCitations,
} from './inlineCitations';

test('extractIndexedSources preserves numbered Sources order before appending extra sources', () => {
  const md = `## Executive Summary
Vectorized scans are faster [1], while B-trees lead lookups [2].

### Sources
1. [DuckDB Architecture](https://duckdb.org/why_duckdb)
2. [SQLite Appropriate Uses](https://www.sqlite.org/whentouse.html)`;

  const sources = extractIndexedSources(md, [
    {
      url: 'https://benchmarks.systems-lab.org/report',
      title: 'Benchmarks',
      domain: 'benchmarks.systems-lab.org',
      kind: 'web',
    },
  ]);

  assert.equal(sources.length, 3);
  assert.equal(sources[0].url, 'https://duckdb.org/why_duckdb');
  assert.equal(sources[1].url, 'https://www.sqlite.org/whentouse.html');
  assert.equal(sources[2].domain, 'benchmarks.systems-lab.org');
});

test('extractLinksAndCitationsPreservingCode converts parenthesized and numeric citation links while preserving natural links and URLs with underscores', () => {
  const segs = extractLinksAndCitationsPreservingCode(
    'Scans run 40x faster ([2026 Benchmarks](https://benchmarks.systems-lab.org/run_1_a), [VLDB Paper](https://vldb.org/vol_18_p1.pdf)). See [DuckDB docs](https://duckdb.org/why_duckdb) and [[1]](https://sqlite.org/whentouse.html). Use `arr[1]` in code.'
  );

  const citations = segs.filter((s) => s.kind === 'citation');
  const links = segs.filter((s) => s.kind === 'link');
  const codes = segs.filter((s) => s.kind === 'code');

  assert.equal(citations.length, 3);
  assert.equal(citations[0].domain, 'benchmarks.systems-lab.org');
  assert.equal(citations[0].displayLabel, '2026 Benchmarks');
  assert.equal(citations[0].variant, 'inline');
  assert.equal(citations[1].domain, 'vldb.org');
  assert.equal(citations[1].displayLabel, 'VLDB Paper');
  assert.equal(citations[1].variant, 'inline');
  assert.equal(citations[2].domain, 'sqlite.org');
  assert.equal(citations[2].variant, 'chip');
  assert.equal(citations[2].index, 1);

  assert.equal(links.length, 1);
  assert.equal(links[0].label, 'DuckDB docs');
  assert.equal(codes.length, 1);
  assert.equal(codes[0].text, 'arr[1]');

  // Parenthesized titled citations keep clean parentheses around [icon] Title
  const joinedText = segs
    .filter((s): s is { kind: 'text'; text: string } => s.kind === 'text')
    .map((s) => s.text)
    .join('');
  assert.match(joinedText, /\(/);
  assert.match(joinedText, /\)/);
  assert.doesNotMatch(joinedText, /\(\s*\)/);
});

test('extractLinksAndCitationsPreservingCode strips outer parens for numeric-only citation groups and supports middot separators', () => {
  const segs = extractLinksAndCitationsPreservingCode(
    'Verified ([[1]](https://a.example.com/1) · [[2]](https://b.example.com/2)).',
    [
      { url: 'https://a.example.com/1', title: 'Source A', domain: 'a.example.com', kind: 'web' },
      { url: 'https://b.example.com/2', title: 'Source B', domain: 'b.example.com', kind: 'web' },
    ]
  );
  const citations = segs.filter((s) => s.kind === 'citation');
  assert.equal(citations.length, 2);
  assert.equal(citations[0].displayLabel, 'Source A');
  assert.equal(citations[0].variant, 'chip');
  assert.equal(citations[1].displayLabel, 'Source B');
  assert.equal(citations[1].gapLeft, true);
});

test('resolveBareNumericCitations turns [1], [1, 2], and [1][2] into icon+title chips while ignoring array indices like arr[1] and matrix[0][1]', () => {
  const sources = [
    { url: 'https://duckdb.org/why_duckdb', title: 'Why DuckDB', domain: 'duckdb.org', kind: 'web' as const },
    { url: 'https://sqlite.org/whentouse.html', title: 'When to Use SQLite', domain: 'sqlite.org', kind: 'web' as const },
  ];

  const resolved = resolveBareNumericCitations(
    'OLAP favors columnar engines [1, 2], and transactional reads [1][2] beat matrix[0][1] or unknown [99].',
    sources
  );

  const citations = resolved.filter((r) => r.kind === 'citation');
  assert.equal(citations.length, 4);
  assert.equal(citations[0].domain, 'duckdb.org');
  assert.equal(citations[0].displayLabel, 'Why DuckDB');
  assert.equal(citations[0].gapLeft, undefined);
  assert.equal(citations[1].domain, 'sqlite.org');
  assert.equal(citations[1].displayLabel, 'When to Use SQLite');
  assert.equal(citations[1].gapLeft, true);
  assert.equal(citations[2].domain, 'duckdb.org');
  assert.equal(citations[2].gapLeft, undefined);
  assert.equal(citations[3].domain, 'sqlite.org');
  assert.equal(citations[3].gapLeft, true);

  const plainText = resolved
    .filter((r): r is { kind: 'text'; text: string } => r.kind === 'text')
    .map((r) => r.text)
    .join('');
  assert.match(plainText, /matrix\[0\]\[1\]/);
  assert.match(plainText, /\[99\]/);
});

test('extractIndexedSources indexes bold **Sources** sections containing bare URLs with preceding line titles', () => {
  const md = `Summary with citation [1] and [2].

**Sources**
- Al Jazeera — *Russia pounds Ukraine's Kyiv, Zaporizhzhia ahead of Christmas ceasefire* — https://www.aljazeera.com/news/2026/12/23/russia-pounds-ukraines-kyiv-zaporizhzhia-ahead-of-christmas-cea
- Ballotpedia — *Election results, 2026: U.S. Senate* — https://ballotpedia.org/Election_results,_2026:_U.S._Senate`;

  const sources = extractIndexedSources(md);
  assert.equal(sources.length, 2);
  assert.equal(sources[0].domain, 'aljazeera.com');
  assert.match(sources[0].title, /Al Jazeera/);
  assert.equal(
    sources[1].url,
    'https://ballotpedia.org/Election_results,_2026:_U.S._Senate'
  );
  assert.match(sources[1].title, /Ballotpedia/);
});

test('extractLinksAndCitationsPreservingCode turns bare URLs and autolinks into compact chips while preserving inline code and natural links', () => {
  const sourceLine =
    "Al Jazeera — *Russia pounds Ukraine's Kyiv* — https://www.aljazeera.com/news/2026/12/23/russia-pounds-ukraines-kyiv-zaporizhzhia-ahead-of-christmas-cea";
  const sourceSegs = extractLinksAndCitationsPreservingCode(sourceLine, [
    {
      url: 'https://www.aljazeera.com/news/2026/12/23/russia-pounds-ukraines-kyiv-zaporizhzhia-ahead-of-christmas-cea',
      title: "Al Jazeera — Russia pounds Ukraine's Kyiv",
      domain: 'aljazeera.com',
      kind: 'web',
    },
  ]);
  const sourceCits = sourceSegs.filter((s) => s.kind === 'citation');
  assert.equal(sourceCits.length, 1);
  assert.equal(sourceCits[0].variant, 'chip');
  assert.equal(sourceCits[0].displayLabel, 'aljazeera.com');
  assert.equal(
    sourceCits[0].url,
    'https://www.aljazeera.com/news/2026/12/23/russia-pounds-ukraines-kyiv-zaporizhzhia-ahead-of-christmas-cea'
  );

  const proseSegs = extractLinksAndCitationsPreservingCode(
    'See https://github.com/mtb-coding/foundry-ai, (https://www.reuters.com/world/europe/long-slug-2026-12-23), and `https://example.com/raw`.'
  );
  const proseCits = proseSegs.filter((s) => s.kind === 'citation');
  const proseCodes = proseSegs.filter((s) => s.kind === 'code');
  assert.equal(proseCits.length, 2);
  assert.equal(proseCits[0].displayLabel, 'github.com/mtb-coding/foundry-ai');
  assert.equal(proseCits[1].displayLabel, 'reuters.com');
  assert.equal(proseCodes.length, 1);
  assert.equal(proseCodes[0].text, 'https://example.com/raw');

  // Redundant outer parens around bare URL should be stripped
  const joinedText = proseSegs
    .filter((s): s is { kind: 'text'; text: string } => s.kind === 'text')
    .map((s) => s.text)
    .join('');
  assert.doesNotMatch(joinedText, /\(\s*\)/);
});

