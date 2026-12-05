import test from 'node:test';
import assert from 'node:assert/strict';
import {
  fetchPublicUrlAsMarkdown,
  htmlToCleanMarkdown,
  isBlockedIpAddress,
  parseDuckDuckGoHtmlResults,
  searchWebFree,
  validatePublicFetchUrl,
} from './webTools';

test('isBlockedIpAddress blocks loopback, RFC1918, metadata, ULA, and IPv4-mapped private IPs', () => {
  assert.equal(isBlockedIpAddress('127.0.0.1'), true);
  assert.equal(isBlockedIpAddress('10.0.0.5'), true);
  assert.equal(isBlockedIpAddress('172.16.10.2'), true);
  assert.equal(isBlockedIpAddress('192.168.1.10'), true);
  assert.equal(isBlockedIpAddress('169.254.169.254'), true);
  assert.equal(isBlockedIpAddress('100.64.0.1'), true);
  assert.equal(isBlockedIpAddress('0.0.0.0'), true);
  assert.equal(isBlockedIpAddress('::1'), true);
  assert.equal(isBlockedIpAddress('fc00::1'), true);
  assert.equal(isBlockedIpAddress('fe80::1'), true);
  assert.equal(isBlockedIpAddress('::ffff:127.0.0.1'), true);
  assert.equal(isBlockedIpAddress('::ffff:7f00:1'), true);

  assert.equal(isBlockedIpAddress('93.184.216.34'), false);
  assert.equal(isBlockedIpAddress('1.1.1.1'), false);
  assert.equal(isBlockedIpAddress('2606:2800:220:1:248:1893:25c8:1946'), false);
});

test('validatePublicFetchUrl blocks local, private DNS, non-http, and credentialed URLs', async () => {
  const publicLookup = async () => [{ address: '93.184.216.34' }];
  const privateLookup = async () => [{ address: '10.0.0.42' }];

  const blockedCases = [
    'http://localhost:11434/api/tags',
    'http://127.0.0.1:3000/api/workspace/exec',
    'http://169.254.169.254/latest/meta-data/',
    'http://metadata.google.internal/computeMetadata/v1/',
    'file:///etc/passwd',
    'https://user:pass@example.com/docs',
    'http://[::1]:8080/',
  ];
  for (const url of blockedCases) {
    const res = await validatePublicFetchUrl(url, publicLookup);
    assert.equal(res.ok, false, `Expected ${url} to be blocked`);
  }

  const dnsRebind = await validatePublicFetchUrl('https://internal.example.com', privateLookup);
  assert.equal(dnsRebind.ok, false);

  const okRes = await validatePublicFetchUrl('https://example.com/docs/intro', publicLookup);
  assert.equal(okRes.ok, true);
});

test('htmlToCleanMarkdown extracts title, strips scripts/nav, preserves code blocks, and sanitizes links', () => {
  const html = `<!doctype html>
  <html>
    <head><title>Foundry Docs &amp; API</title></head>
    <body>
      <nav><a href="/home">Home</a></nav>
      <main>
        <h1>Getting Started</h1>
        <p>Read the <a href="/guide/install">install guide</a> or ignore <a href="javascript:alert(1)">bad link</a>.</p>
        <p>${'Documentation paragraph filler text for main extraction. '.repeat(6)}</p>
        <pre><code class="language-ts">const x = 1 &lt; 2;</code></pre>
        <ul><li>First item</li><li>Second item</li></ul>
      </main>
      <script>window.evil = true;</script>
    </body>
  </html>`;

  const { title, markdown } = htmlToCleanMarkdown(html, 'https://docs.example.com/start');
  assert.equal(title, 'Foundry Docs & API');
  assert.match(markdown, /# Getting Started/);
  assert.match(markdown, /\[install guide\]\(https:\/\/docs\.example\.com\/guide\/install\)/);
  assert.doesNotMatch(markdown, /javascript:/i);
  assert.doesNotMatch(markdown, /window\.evil/);
  assert.match(markdown, /```ts\nconst x = 1 < 2;\n```/);
  assert.match(markdown, /- First item/);
});

test('parseDuckDuckGoHtmlResults decodes uddg links, handles Lite attribute ordering, and skips javascript', () => {
  const standardHtml = `
    <div class="result">
      <a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Freact.dev%2Freference">React <b>Docs</b></a>
      <a class="result__snippet">Official React API reference.</a>
    </div>
    <div class="result">
      <a class="result__a" href="javascript:void(0)">Bad Link</a>
      <a class="result__snippet">Should be skipped.</a>
    </div>
  `;
  const parsed = parseDuckDuckGoHtmlResults(standardHtml, 5);
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].title, 'React Docs');
  assert.equal(parsed[0].url, 'https://react.dev/reference');
  assert.equal(parsed[0].snippet, 'Official React API reference.');

  const liteHtml = `
    <table>
      <tr><td><a rel="nofollow" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fvite.dev%2Fguide%2F" class='result-link'>Vite Guide</a></td></tr>
      <tr><td class="result-snippet">Next generation frontend tooling.</td></tr>
    </table>
  `;
  const liteParsed = parseDuckDuckGoHtmlResults(liteHtml, 5);
  assert.equal(liteParsed.length, 1);
  assert.equal(liteParsed[0].title, 'Vite Guide');
  assert.equal(liteParsed[0].url, 'https://vite.dev/guide/');
  assert.equal(liteParsed[0].snippet, 'Next generation frontend tooling.');
});

test('fetchPublicUrlAsMarkdown blocks redirect to private IP, rejects binary content, and converts HTML', async () => {
  const lookupFn = async () => [{ address: '93.184.216.34' }];

  const redirectToLocal = await fetchPublicUrlAsMarkdown('https://example.com/start', {
    lookupFn,
    fetchFn: (async () =>
      new Response(null, {
        status: 302,
        headers: { location: 'http://127.0.0.1:11434/api/tags' },
      })) as typeof fetch,
  });
  assert.equal(redirectToLocal.ok, false);
  assert.match(redirectToLocal.error || '', /loopback|private|not allowed/i);

  const binaryRes = await fetchPublicUrlAsMarkdown('https://example.com/file.pdf', {
    lookupFn,
    fetchFn: (async () =>
      new Response('fake-pdf', {
        status: 200,
        headers: { 'content-type': 'application/pdf' },
      })) as typeof fetch,
  });
  assert.equal(binaryRes.ok, false);
  assert.match(binaryRes.error || '', /Unsupported binary content type/i);

  const htmlRes = await fetchPublicUrlAsMarkdown('https://example.com/docs', {
    lookupFn,
    maxChars: 500,
    fetchFn: (async () =>
      new Response(
        `<html><head><title>API Guide</title></head><body><h1>API</h1><p>${'Hello world. '.repeat(80)}</p></body></html>`,
        {
          status: 200,
          headers: { 'content-type': 'text/html; charset=utf-8' },
        }
      )) as typeof fetch,
  });
  assert.equal(htmlRes.ok, true);
  assert.equal(htmlRes.title, 'API Guide');
  assert.equal(htmlRes.truncated, true);
  assert.match(htmlRes.markdown || '', /# API/);
  assert.match(htmlRes.markdown || '', /\[truncated at 500 chars\]/);
});

test('searchWebFree falls back from DuckDuckGo HTML to Wikipedia OpenSearch when HTML fails', async () => {
  const mockFetch = (async (input: string | URL) => {
    const url = String(input);
    if (url.includes('duckduckgo.com')) {
      return new Response('<html>No results</html>', { status: 200 });
    }
    if (url.includes('wikipedia.org')) {
      return new Response(
        JSON.stringify([
          'typescript',
          ['TypeScript'],
          ['Typed superset of JavaScript'],
          ['https://en.wikipedia.org/wiki/TypeScript'],
        ]),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }
    return new Response('', { status: 404 });
  }) as typeof fetch;

  const res = await searchWebFree('typescript', 3, mockFetch);
  assert.equal(res.ok, true);
  assert.equal(res.provider, 'duckduckgo-wiki-fallback');
  assert.equal(res.results.length, 1);
  assert.equal(res.results[0].url, 'https://en.wikipedia.org/wiki/TypeScript');
});
