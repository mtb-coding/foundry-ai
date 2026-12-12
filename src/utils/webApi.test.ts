import test from 'node:test';
import assert from 'node:assert/strict';
import { clearProxiedWebImageCache, fetchProxiedWebImage } from './webApi';

test('fetchProxiedWebImage does not abort a shared in-flight request when the first caller cancels', async () => {
  clearProxiedWebImageCache();
  const originalFetch = globalThis.fetch;
  const originalCreateObjectURL = URL.createObjectURL;
  const originalRevokeObjectURL = URL.revokeObjectURL;

  let resolveFetch!: (res: Response) => void;
  let fetchCalls = 0;
  let sharedSignalAborted = false;

  globalThis.fetch = ((_input: RequestInfo | URL, init?: RequestInit) => {
    fetchCalls += 1;
    init?.signal?.addEventListener('abort', () => {
      sharedSignalAborted = true;
    });
    return new Promise<Response>((resolve) => {
      resolveFetch = resolve;
    });
  }) as typeof fetch;

  URL.createObjectURL = () => 'blob:mock-image-1';
  URL.revokeObjectURL = () => {};

  try {
    const controllerA = new AbortController();
    const controllerB = new AbortController();

    const reqA = fetchProxiedWebImage('https://example.com/shared.png', controllerA.signal);
    const reqB = fetchProxiedWebImage('https://example.com/shared.png', controllerB.signal);

    // Caller A unmounts and aborts while Caller B is still waiting
    controllerA.abort();
    const resA = await reqA;
    assert.equal(resA.ok, false);
    assert.equal(sharedSignalAborted, false);
    assert.equal(fetchCalls, 1);

    // Resolve the shared network request cleanly
    resolveFetch(
      new Response(new Uint8Array([0x89, 0x50, 0x4e, 0x47]), {
        status: 200,
        headers: { 'content-type': 'image/png' },
      })
    );

    const resB = await reqB;
    assert.equal(resB.ok, true);
    if (resB.ok) {
      assert.equal(resB.blobUrl, 'blob:mock-image-1');
    }
  } finally {
    clearProxiedWebImageCache();
    globalThis.fetch = originalFetch;
    URL.createObjectURL = originalCreateObjectURL;
    URL.revokeObjectURL = originalRevokeObjectURL;
  }
});
