import test from 'node:test';
import assert from 'node:assert/strict';
import {
  extractHostname,
  isSafeHttpUrl,
  parseMarkdownImagesAndLinks,
  parseStandaloneMarkdownImages,
} from './markdownImages';

test('isSafeHttpUrl allows public http/https URLs and blocks unsafe schemes and local/private hosts', () => {
  assert.equal(isSafeHttpUrl('https://upload.wikimedia.org/wikipedia/commons/c/c7/Saturn_during_Equinox.jpg'), true);
  assert.equal(isSafeHttpUrl('http://example.com/photo.png'), true);

  assert.equal(isSafeHttpUrl('javascript:alert(1)'), false);
  assert.equal(isSafeHttpUrl('data:image/png;base64,iVBORw0KGgo='), false);
  assert.equal(isSafeHttpUrl('file:///etc/passwd'), false);
  assert.equal(isSafeHttpUrl('http://localhost:3000/img.png'), false);
  assert.equal(isSafeHttpUrl('http://127.0.0.1:8080/img.png'), false);
  assert.equal(isSafeHttpUrl('http://[::1]/img.png'), false);
  assert.equal(isSafeHttpUrl('http://192.168.1.5/img.png'), false);
  assert.equal(isSafeHttpUrl('http://10.0.0.1/img.png'), false);
  assert.equal(isSafeHttpUrl('http://172.16.0.4/img.png'), false);
  assert.equal(isSafeHttpUrl('http://169.254.169.254/latest/meta-data'), false);
  assert.equal(isSafeHttpUrl('https://user:pass@example.com/img.png'), false);
  assert.equal(isSafeHttpUrl('not a url'), false);
});

test('extractHostname returns clean hostname without www prefix', () => {
  assert.equal(extractHostname('https://www.nasa.gov/images/saturn.jpg'), 'nasa.gov');
  assert.equal(extractHostname('https://upload.wikimedia.org/img.png'), 'upload.wikimedia.org');
  assert.equal(extractHostname('invalid-url'), '');
});

test('parseMarkdownImagesAndLinks handles Wikipedia parentheses, titles, linked images, links, and rejects unsafe URLs', () => {
  const tokens = parseMarkdownImagesAndLinks(
    'See ![Saturn (planet)](https://upload.wikimedia.org/wikipedia/commons/Saturn_(planet).jpg "Equinox view") and [NASA](https://www.nasa.gov/saturn).'
  );
  assert.deepEqual(tokens, [
    { kind: 'text', text: 'See ' },
    {
      kind: 'image',
      image: {
        alt: 'Saturn (planet)',
        url: 'https://upload.wikimedia.org/wikipedia/commons/Saturn_(planet).jpg',
        title: 'Equinox view',
      },
    },
    { kind: 'text', text: ' and ' },
    { kind: 'link', label: 'NASA', url: 'https://www.nasa.gov/saturn' },
    { kind: 'text', text: '.' },
  ]);

  const linkedImg = parseMarkdownImagesAndLinks(
    '[![Hubble Deep Field](https://cdn.example.org/hubble.webp)](https://esahubble.org/images/hdf/)'
  );
  assert.deepEqual(linkedImg, [
    {
      kind: 'image',
      image: {
        alt: 'Hubble Deep Field',
        url: 'https://cdn.example.org/hubble.webp',
        title: undefined,
        linkUrl: 'https://esahubble.org/images/hdf/',
      },
    },
  ]);

  const unsafeTokens = parseMarkdownImagesAndLinks(
    'Bad ![xss](javascript:alert(1)) and ![local](http://127.0.0.1/a.png) and [click](javascript:void(0))'
  );
  assert.equal(unsafeTokens.some((t) => t.kind === 'image' || t.kind === 'link'), false);
});

test('parseStandaloneMarkdownImages detects single and multi-image lines and rejects mixed prose lines', () => {
  const single = parseStandaloneMarkdownImages(
    '![Ring System](https://upload.wikimedia.org/wikipedia/commons/c/c7/Saturn_during_Equinox.jpg)'
  );
  assert.equal(single?.length, 1);
  assert.equal(single?.[0].alt, 'Ring System');

  const multi = parseStandaloneMarkdownImages(
    '![Img 1](https://cdn.example.org/one.jpg) ![Img 2](https://cdn.example.org/two.png)'
  );
  assert.equal(multi?.length, 2);
  assert.equal(multi?.[1].url, 'https://cdn.example.org/two.png');

  const mixed = parseStandaloneMarkdownImages(
    'Here is ![Img 1](https://cdn.example.org/one.jpg) inline'
  );
  assert.equal(mixed, null);

  const unsafeOnly = parseStandaloneMarkdownImages('![Local](http://localhost:3000/secret.png)');
  assert.equal(unsafeOnly, null);
});

test('parseMarkdownImagesAndLinks parses bare URLs and angle-bracket autolinks with balanced parens and trims trailing punctuation', () => {
  const tokens = parseMarkdownImagesAndLinks(
    'See https://en.wikipedia.org/wiki/Saturn_(planet), <https://docs.python.org/3/>, and https://ballotpedia.org/Election_results,_2026:_U.S._Senate.'
  );
  assert.deepEqual(tokens, [
    { kind: 'text', text: 'See ' },
    {
      kind: 'link',
      label: 'https://en.wikipedia.org/wiki/Saturn_(planet)',
      url: 'https://en.wikipedia.org/wiki/Saturn_(planet)',
      isAutolink: true,
    },
    { kind: 'text', text: ', ' },
    {
      kind: 'link',
      label: 'https://docs.python.org/3/',
      url: 'https://docs.python.org/3/',
      isAutolink: true,
    },
    { kind: 'text', text: ', and ' },
    {
      kind: 'link',
      label: 'https://ballotpedia.org/Election_results,_2026:_U.S._Senate',
      url: 'https://ballotpedia.org/Election_results,_2026:_U.S._Senate',
      isAutolink: true,
    },
    { kind: 'text', text: '.' },
  ]);

  const wrapped = parseMarkdownImagesAndLinks('(https://en.wikipedia.org/wiki/Saturn_(planet)).');
  assert.deepEqual(wrapped, [
    { kind: 'text', text: '(' },
    {
      kind: 'link',
      label: 'https://en.wikipedia.org/wiki/Saturn_(planet)',
      url: 'https://en.wikipedia.org/wiki/Saturn_(planet)',
      isAutolink: true,
    },
    { kind: 'text', text: ').' },
  ]);

  const unsafeBare = parseMarkdownImagesAndLinks(
    'Ignore http://localhost:3000/secret and http://127.0.0.1/test and <http://192.168.1.1/admin> and http://intranet/page'
  );
  assert.equal(unsafeBare.some((t) => t.kind === 'link' || t.kind === 'image'), false);
});

