import test from 'node:test';
import assert from 'node:assert/strict';
import type { AgentToolStep } from '../types/harness';
import { extractSourcesFromTurn } from './messageSources';

test('extractSourcesFromTurn aggregates web_search, fetch_url, search_images, and markdown links', () => {
  const steps: AgentToolStep[] = [
    {
      id: 's1',
      name: 'web_search',
      arguments: { query: 'vite proxy' },
      status: 'completed',
      output: [
        '1. Vite Server Options — https://vite.dev/config/server-options.html',
        'Configure dev server proxy rules and host bindings.',
        '2. MDN Fetch API — https://developer.mozilla.org/en-US/docs/Web/API/Fetch_API/',
      ].join('\n'),
    },
    {
      id: 's2',
      name: 'fetch_url',
      arguments: { url: 'https://react.dev/reference/react/useEffect' },
      status: 'completed',
      output: '# useEffect – React\nSynchronize a component with an external system.',
    },
    {
      id: 's3',
      name: 'search_images',
      arguments: { query: 'mountain' },
      status: 'completed',
      output: '![Alps](https://images.unsplash.com/photo-1 "Alpine Peak")',
    },
  ];

  const assistantText =
    'See [Vite Docs](https://vite.dev/config/server-options.html/) and [TypeScript Handbook](https://www.typescriptlang.org/docs/).';

  const sources = extractSourcesFromTurn(assistantText, steps);
  const urls = sources.map((s) => s.url);

  assert.equal(sources.length, 5);
  // Trailing-slash duplicate of vite.dev should be deduplicated
  assert.equal(urls.filter((u) => u.includes('vite.dev')).length, 1);
  assert.ok(urls.includes('https://react.dev/reference/react/useEffect'));
  assert.ok(urls.includes('https://www.typescriptlang.org/docs/'));

  const reactSrc = sources.find((s) => s.url.includes('react.dev'));
  assert.equal(reactSrc?.title, 'useEffect – React');
  assert.equal(reactSrc?.domain, 'react.dev');

  const viteSrc = sources.find((s) => s.url.includes('vite.dev'));
  assert.equal(viteSrc?.snippet, 'Configure dev server proxy rules and host bindings.');
});

test('extractSourcesFromTurn rejects unsafe and private URLs', () => {
  const assistantText = [
    '[Bad JS](javascript:alert(1))',
    '[Localhost](http://127.0.0.1:8080/secret)',
    '[Private Net](http://192.168.1.5/admin)',
    '[Good Link](https://example.org/guide)',
  ].join('\n');

  const sources = extractSourcesFromTurn(assistantText, [
    {
      id: 's-bad',
      name: 'fetch_url',
      arguments: { url: 'http://localhost:3000/api/secret' },
      status: 'completed',
      output: '# Secret',
    },
  ]);

  assert.equal(sources.length, 1);
  assert.equal(sources[0].url, 'https://example.org/guide');
});
