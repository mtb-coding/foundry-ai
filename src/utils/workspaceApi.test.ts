import test from 'node:test';
import assert from 'node:assert/strict';
import { execWorkspaceCommand } from './workspaceApi';

/** Replaces fetch, records the endpoints called, and restores fetch afterwards. */
async function withFetch<T>(
  respond: (url: string) => Response | Promise<Response>,
  run: (urls: string[]) => Promise<T>
): Promise<T> {
  const original = globalThis.fetch;
  const urls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    urls.push(String(input));
    return respond(String(input));
  }) as typeof fetch;
  try {
    return await run(urls);
  } finally {
    globalThis.fetch = original;
  }
}

const runStreaming = () => execWorkspaceCommand('npm publish', {}, '/repo', { onChunk: () => {} });

const streamOf = (lines: object[], failAtEnd = false) =>
  new Response(
    new ReadableStream({
      start(controller) {
        for (const line of lines) {
          controller.enqueue(new TextEncoder().encode(`${JSON.stringify(line)}\n`));
        }
        if (failAtEnd) setTimeout(() => controller.error(new TypeError('network error')), 5);
        else controller.close();
      },
    })
  );

test('a dropped connection never runs the command a second time', async () => {
  await withFetch(
    () => streamOf([{ type: 'stdout', chunk: 'publishing' }], true),
    async (urls) => {
      const res = await runStreaming();
      assert.deepEqual(urls, ['/api/workspace/exec/stream']);
      assert.equal(res.exitCode, 1);
      assert.equal(res.stdout, 'publishing');
      assert.match(res.stderr, /network error.*may have run/s);
    }
  );
  await withFetch(
    () => Promise.reject(new TypeError('Failed to fetch')),
    async (urls) => {
      const res = await runStreaming();
      assert.deepEqual(urls, ['/api/workspace/exec/stream']);
      assert.equal(res.exitCode, 1);
      assert.match(res.stderr, /may have run/);
    }
  );
});

test('a stream that ends without an exit event is not reported as success', async () => {
  await withFetch(
    () => streamOf([{ type: 'stdout', chunk: 'half' }]),
    async () => {
      const res = await runStreaming();
      assert.equal(res.exitCode, 1);
      assert.match(res.stderr, /closed before the command finished/);
    }
  );
  await withFetch(
    () => streamOf([{ type: 'stdout', chunk: 'ok' }, { type: 'exit', exitCode: 0, stdout: 'ok', stderr: '' }]),
    async () => assert.equal((await runStreaming()).exitCode, 0)
  );
});

test('a refused command reports the server error, and only a missing endpoint falls back', async () => {
  await withFetch(
    () => Response.json({ exitCode: 1, stdout: '', stderr: 'blocked directory' }, { status: 403 }),
    async (urls) => {
      assert.equal((await runStreaming()).stderr, 'blocked directory');
      assert.equal(urls.length, 1);
    }
  );
  await withFetch(
    (url) =>
      url.endsWith('/stream')
        ? new Response('Not found', { status: 404 })
        : Response.json({ exitCode: 0, stdout: 'done', stderr: '' }),
    async (urls) => {
      assert.equal((await runStreaming()).stdout, 'done');
      assert.deepEqual(urls, ['/api/workspace/exec/stream', '/api/workspace/exec']);
    }
  );
});
