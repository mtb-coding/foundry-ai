import test from 'node:test';
import assert from 'node:assert/strict';
import {
  fetchPublicUrlAsMarkdown,
  fetchPublicWebImage,
  htmlToCleanMarkdown,
  interleaveSearchResults,
  isBlockedIpAddress,
  isNewsLikeQuery,
  parseBingImageResults,
  parseDuckDuckGoHtmlResults,
  parseGoogleNewsRss,
  searchWebFree,
  searchWebImagesFree,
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
  assert.equal(isBlockedIpAddress('::127.0.0.1'), true);
  assert.equal(isBlockedIpAddress('::7f00:1'), true);
  assert.equal(isBlockedIpAddress('::ffff:0:169.254.169.254'), true);
  assert.equal(isBlockedIpAddress('64:ff9b::127.0.0.1'), true);
  assert.equal(isBlockedIpAddress('100::1'), true);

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

test('interleaveSearchResults balances across providers and deduplicates trailing slashes', () => {
  const { results, providers } = interleaveSearchResults(
    [
      {
        provider: 'mdn',
        results: [
          { title: 'MDN 1', url: 'https://developer.mozilla.org/en-US/docs/Web/API/', snippet: 'Doc 1' },
          { title: 'MDN 2', url: 'https://developer.mozilla.org/en-US/docs/Web/JS', snippet: 'Doc 2' },
        ],
      },
      {
        provider: 'stackoverflow',
        results: [
          { title: 'SO Dup', url: 'https://developer.mozilla.org/en-US/docs/Web/API#top', snippet: 'Dup' },
          { title: 'SO 1', url: 'https://stackoverflow.com/questions/123/test', snippet: 'Answer 1' },
        ],
      },
      {
        provider: 'wikipedia',
        results: [
          { title: 'Wiki 1', url: 'https://en.wikipedia.org/wiki/TypeScript', snippet: 'Encyclopedia' },
        ],
      },
    ],
    4
  );

  assert.deepEqual(providers, ['mdn', 'stackoverflow', 'wikipedia']);
  assert.equal(results.length, 4);
  assert.deepEqual(
    results.map((r) => r.title),
    ['MDN 1', 'SO 1', 'Wiki 1', 'MDN 2']
  );
});

test('searchWebFree bypasses DuckDuckGo 202 challenge and aggregates multi-provider JSON APIs', async () => {
  const requestedUrls: string[] = [];
  const mockFetch = (async (input: string | URL) => {
    const url = String(input);
    requestedUrls.push(url);
    if (url.includes('html.duckduckgo.com')) {
      return new Response('<html>Anomaly challenge</html>', { status: 202 });
    }
    if (url.includes('api.duckduckgo.com')) {
      return new Response(JSON.stringify({}), { status: 200 });
    }
    if (url.includes('developer.mozilla.org')) {
      return new Response(
        JSON.stringify({
          documents: [
            { title: 'useEffect', mdn_url: '/en-US/docs/React/useEffect', summary: 'Synchronize with external systems.' },
          ],
        }),
        { status: 200 }
      );
    }
    if (url.includes('api.stackexchange.com')) {
      return new Response(
        JSON.stringify({
          items: [
            {
              item_type: 'question',
              question_id: 555,
              title: 'How to clean up &amp; cancel fetch in useEffect?',
              excerpt: 'Return an <span class="highlight">AbortController</span> cleanup function inside useEffect.',
              tags: ['reactjs', 'use-effect'],
              score: 42,
              answer_count: 3,
              is_answered: true,
            },
          ],
        }),
        { status: 200 }
      );
    }
    if (url.includes('wikipedia.org')) {
      return new Response(
        JSON.stringify({
          query: {
            search: [
              {
                title: 'React (software)',
                snippet: 'React provides <span class="searchmatch">useEffect</span> for side effects.',
              },
            ],
          },
        }),
        { status: 200 }
      );
    }
    if (url.includes('hn.algolia.com')) {
      return new Response(
        JSON.stringify({
          hits: [
            {
              objectID: '999',
              title: 'Deep Dive into React Effects',
              url: 'https://overreacted.io/a-complete-guide-to-useeffect/',
              points: 350,
              num_comments: 95,
            },
          ],
        }),
        { status: 200 }
      );
    }
    return new Response('', { status: 404 });
  }) as typeof fetch;

  const res = await searchWebFree('react useeffect cleanup', 4, mockFetch);
  assert.equal(res.ok, true);
  assert.equal(res.results.length, 4);
  assert.equal(res.provider, 'stackoverflow+wikipedia+hackernews+mdn');
  // Skips lite.duckduckgo.com immediately when html.duckduckgo.com returns 202
  assert.equal(requestedUrls.some((u) => u.includes('lite.duckduckgo.com')), false);
  assert.equal(res.results[0].title, 'How to clean up & cancel fetch in useEffect?');
  assert.equal(res.results[0].url, 'https://stackoverflow.com/questions/555');
  assert.match(res.results[0].snippet, /Return an AbortController cleanup function inside useEffect\./);
  assert.equal(res.results[1].url, 'https://en.wikipedia.org/wiki/React_(software)');
  assert.equal(res.results[1].snippet, 'React provides useEffect for side effects.');
  assert.equal(res.results[2].url, 'https://overreacted.io/a-complete-guide-to-useeffect/');
  assert.equal(res.results[3].url, 'https://developer.mozilla.org/en-US/docs/React/useEffect');
});

test('searchWebFree returns ok:true with empty results when online with no matches, and ok:false only when offline', async () => {
  const onlineEmptyFetch = (async (input: string | URL) => {
    const url = String(input);
    if (url.includes('html.duckduckgo.com')) {
      return new Response('', { status: 202 });
    }
    return new Response(JSON.stringify({}), { status: 200 });
  }) as typeof fetch;

  const emptyRes = await searchWebFree('zzzzqqqqxxxx9999nonexistent', 5, onlineEmptyFetch);
  assert.equal(emptyRes.ok, true);
  assert.deepEqual(emptyRes.results, []);

  const offlineFetch = (async () => {
    throw new Error('ENOTFOUND');
  }) as typeof fetch;

  const offlineRes = await searchWebFree('typescript', 5, offlineFetch);
  assert.equal(offlineRes.ok, false);
  assert.match(offlineRes.error || '', /unreachable|unavailable/i);
});

test('searchWebFree filters irrelevant stopword-only MDN results on non-web queries', async () => {
  const mockFetch = (async (input: string | URL) => {
    const url = String(input);
    if (url.includes('html.duckduckgo.com')) {
      return new Response('', { status: 202 });
    }
    if (url.includes('developer.mozilla.org')) {
      return new Response(
        JSON.stringify({
          documents: [
            { title: 'in', mdn_url: '/en-US/docs/Web/JavaScript/Reference/Operators/in', summary: 'The in operator returns true if property is in object.' },
          ],
        }),
        { status: 200 }
      );
    }
    if (url.includes('wikipedia.org')) {
      return new Response(
        JSON.stringify({
          query: { search: [{ title: 'Tokyo', snippet: 'Tokyo has a humid subtropical climate.' }] },
        }),
        { status: 200 }
      );
    }
    return new Response(JSON.stringify({}), { status: 200 });
  }) as typeof fetch;

  const res = await searchWebFree('weather in tokyo', 5, mockFetch);
  assert.equal(res.ok, true);
  assert.equal(res.results.some((r) => r.url.includes('developer.mozilla.org')), false);
  assert.equal(res.results[0]?.title, 'Tokyo');
});

test('isNewsLikeQuery and parseGoogleNewsRss prioritize newest dated headlines', () => {
  assert.equal(isNewsLikeQuery('latest world news'), true);
  assert.equal(isNewsLikeQuery('what happened today in Iran'), true);
  assert.equal(isNewsLikeQuery('react useeffect cleanup'), false);

  const rss = `<?xml version="1.0" encoding="UTF-8"?>
  <rss version="2.0"><channel>
    <item>
      <title>Older Update - Wire Service</title>
      <link>https://news.google.com/rss/articles/older1</link>
      <pubDate>Thu, 03 Dec 2026 08:00:00 GMT</pubDate>
      <source url="https://wire.example">Wire Service</source>
    </item>
    <item>
      <title>Breaking &amp; Newest Story - Reuters</title>
      <link>https://news.google.com/rss/articles/newer2</link>
      <pubDate>Sat, 05 Dec 2026 22:00:00 GMT</pubDate>
      <source url="https://reuters.example">Reuters</source>
    </item>
    <item>
      <title>Bad Scheme</title>
      <link>javascript:alert(1)</link>
      <pubDate>Sat, 05 Dec 2026 23:00:00 GMT</pubDate>
    </item>
  </channel></rss>`;

  const parsed = parseGoogleNewsRss(rss, 5);
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].title, 'Breaking & Newest Story - Reuters');
  assert.match(parsed[0].snippet, /Published: Sat, 05 Dec 2026 22:00:00 GMT/);
  assert.match(parsed[0].snippet, /Source: Reuters/);
  assert.equal(parsed[1].title, 'Older Update - Wire Service');
});

test('searchWebFree routes news queries to Google News RSS and recency-filtered DuckDuckGo', async () => {
  const seenUrls: string[] = [];
  const mockFetch = (async (input: string | URL) => {
    const url = String(input);
    seenUrls.push(url);
    if (url.includes('news.google.com/rss')) {
      return new Response(
        `<rss><channel><item><title>World Summit Opens - AP</title><link>https://news.google.com/rss/articles/abc</link><pubDate>Sat, 05 Dec 2026 19:00:00 GMT</pubDate><source>AP</source></item></channel></rss>`,
        { status: 200 }
      );
    }
    if (url.includes('html.duckduckgo.com')) {
      return new Response(
        `<div class="result"><a class="result__a" href="https://example.com/news-story">Fresh Report</a><a class="result__snippet">Today summary.</a></div>`,
        { status: 200 }
      );
    }
    return new Response('', { status: 404 });
  }) as typeof fetch;

  const res = await searchWebFree('latest world news', 5, mockFetch);
  assert.equal(res.ok, true);
  assert.equal(seenUrls.some((u) => u.includes('news.google.com/rss/headlines/section/topic/WORLD')), true);
  assert.equal(seenUrls.some((u) => u.includes('html.duckduckgo.com') && u.includes('df=w')), true);
  assert.match(res.provider || '', /google-news/);
  assert.equal(res.results[0].title, 'World Summit Opens - AP');
  assert.match(res.results[0].snippet, /Sat, 05 Dec 2026/);
});

test('searchWebImagesFree aggregates Wikipedia, Wikimedia Commons, and Openverse raster images', async () => {
  const mockFetch = (async (input: string | URL) => {
    const url = String(input);
    if (url.includes('en.wikipedia.org/w/api.php')) {
      return new Response(
        JSON.stringify({
          query: {
            pages: {
              '1': {
                index: 1,
                title: 'Saturn',
                fullurl: 'https://en.wikipedia.org/wiki/Saturn',
                thumbnail: {
                  source: 'https://upload.wikimedia.org/wikipedia/commons/thumb/saturn.jpg',
                  width: 800,
                  height: 450,
                },
              },
            },
          },
        }),
        { status: 200 }
      );
    }
    if (url.includes('commons.wikimedia.org/w/api.php')) {
      return new Response(
        JSON.stringify({
          query: {
            pages: {
              '2': {
                index: 1,
                title: 'File:Saturn_Rings_Closeup.jpg',
                imageinfo: [
                  {
                    url: 'https://upload.wikimedia.org/wikipedia/commons/Saturn_Rings_Closeup.jpg',
                    thumburl: 'https://upload.wikimedia.org/wikipedia/commons/thumb/Saturn_Rings_Closeup.jpg',
                    descriptionurl: 'https://commons.wikimedia.org/wiki/File:Saturn_Rings_Closeup.jpg',
                    width: 1024,
                    height: 768,
                    mime: 'image/jpeg',
                    extmetadata: {
                      Artist: { value: 'NASA' },
                      LicenseShortName: { value: 'Public domain' },
                    },
                  },
                ],
              },
              '3': {
                index: 2,
                title: 'File:Vector_Icon.svg',
                imageinfo: [
                  {
                    url: 'https://upload.wikimedia.org/wikipedia/commons/Vector_Icon.svg',
                    width: 600,
                    height: 600,
                    mime: 'image/svg+xml',
                  },
                ],
              },
            },
          },
        }),
        { status: 200 }
      );
    }
    if (url.includes('api.openverse.org/v1/images')) {
      return new Response(
        JSON.stringify({
          results: [
            {
              title: 'Night Sky Over Desert',
              url: 'https://images.example.org/night-sky.webp',
              thumbnail: 'https://images.example.org/night-sky-thumb.webp',
              foreign_landing_url: 'https://example.org/photos/night-sky',
              width: 1200,
              height: 800,
              creator: 'Jane Doe',
              license: 'cc0',
              source: 'flickr',
            },
          ],
        }),
        { status: 200 }
      );
    }
    return new Response('', { status: 404 });
  }) as typeof fetch;

  const res = await searchWebImagesFree('saturn rings', 6, mockFetch);
  assert.equal(res.ok, true);
  assert.equal(res.images.length, 3);
  assert.equal(res.provider, 'wikipedia-images+wikimedia-commons+openverse');
  assert.equal(res.images.some((img) => img.imageUrl.endsWith('.svg')), false);
  assert.equal(res.images[0].title, 'Saturn');
  assert.equal(res.images[1].title, 'Saturn Rings Closeup');
  assert.equal(res.images[2].title, 'Night Sky Over Desert');
});

test('fetchPublicWebImage proxies valid raster images and blocks private IPs, SVG MIME, and HTML payloads', async () => {
  const publicLookup = async () => [{ address: '93.184.216.34' }];
  const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);

  const okRes = await fetchPublicWebImage('https://images.example.org/photo.png', {
    lookupFn: publicLookup,
    fetchFn: (async () =>
      new Response(pngBytes, {
        status: 200,
        headers: { 'content-type': 'image/png' },
      })) as typeof fetch,
  });
  assert.equal(okRes.ok, true);
  assert.equal(okRes.contentType, 'image/png');
  assert.equal(okRes.buffer?.byteLength, pngBytes.byteLength);

  const svgRes = await fetchPublicWebImage('https://images.example.org/evil.svg', {
    lookupFn: publicLookup,
    fetchFn: (async () =>
      new Response('<svg onload="alert(1)"></svg>', {
        status: 200,
        headers: { 'content-type': 'image/svg+xml' },
      })) as typeof fetch,
  });
  assert.equal(svgRes.ok, false);
  assert.equal(svgRes.status, 415);

  const disguisedHtml = await fetchPublicWebImage('https://images.example.org/fake.png', {
    lookupFn: publicLookup,
    fetchFn: (async () =>
      new Response('<!DOCTYPE html><html><body>Not an image</body></html>', {
        status: 200,
        headers: { 'content-type': 'image/png' },
      })) as typeof fetch,
  });
  assert.equal(disguisedHtml.ok, false);
  assert.equal(disguisedHtml.status, 415);

  const ssrfBlocked = await fetchPublicWebImage('http://127.0.0.1:11434/secret.png', {
    lookupFn: publicLookup,
    fetchFn: (async () => new Response(pngBytes, { status: 200, headers: { 'content-type': 'image/png' } })) as typeof fetch,
  });
  assert.equal(ssrfBlocked.ok, false);
  assert.equal(ssrfBlocked.status, 400);
});

test('parseBingImageResults and searchWebImagesFree prioritize Bing Images and skip Openverse when limit is met', async () => {
  const bingHtml = `
    <a class="iusc" m="{&quot;murl&quot;:&quot;https://cdn.example.org/puppy1.jpg&quot;,&quot;turl&quot;:&quot;https://ts2.mm.bing.net/th?id=1&quot;,&quot;purl&quot;:&quot;https://www.pets.example.org/p1&quot;,&quot;t&quot;:&quot;Golden Puppy 1&quot;}"></a>
    <a class="iusc" m="{&quot;murl&quot;:&quot;https://cdn.example.org/puppy2.webp&quot;,&quot;turl&quot;:&quot;https://ts2.mm.bing.net/th?id=2&quot;,&quot;purl&quot;:&quot;https://pets.example.org/p2&quot;,&quot;t&quot;:&quot;Golden Puppy 2&quot;}"></a>
    <a class="iusc" m="{&quot;murl&quot;:&quot;https://cdn.example.org/vector.svg&quot;,&quot;t&quot;:&quot;Ignored SVG&quot;}"></a>
  `;
  const parsed = parseBingImageResults(bingHtml, 5);
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].title, 'Golden Puppy 1');
  assert.equal(parsed[0].provider, 'bing-images');
  assert.equal(parsed[0].attribution, 'Bing Images · pets.example.org');

  let openverseCalled = false;
  const mockFetch = (async (input: string | URL) => {
    const url = String(input);
    if (url.includes('bing.com/images/async')) {
      return new Response(bingHtml, { status: 200, headers: { 'content-type': 'text/html' } });
    }
    if (url.includes('api.openverse.org')) {
      openverseCalled = true;
      return new Response('{}', { status: 200 });
    }
    return new Response('{}', { status: 200 });
  }) as typeof fetch;

  const res = await searchWebImagesFree('golden retriever puppy', 2, mockFetch);
  assert.equal(res.ok, true);
  assert.equal(res.provider, 'bing-images');
  assert.equal(res.images.length, 2);
  assert.equal(openverseCalled, false);
});



