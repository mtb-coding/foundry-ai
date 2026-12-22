import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import type { Request, Response, NextFunction } from 'express';
import {
  createVoiceRouter,
  sanitizeSttLanguageParam,
  type FetchWithBoundedTimeout,
} from './serverVoiceRoutes';

const TEST_TOKEN = 'foundry-test-secret-token';

const realFetchWithTimeout: FetchWithBoundedTimeout = async (url, init, timeoutMs, externalSignal) => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onExternalAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) controller.abort();
    else externalSignal.addEventListener('abort', onExternalAbort, { once: true });
  }
  try {
    const upstream = await fetch(url, { ...init, signal: controller.signal });
    return {
      upstream,
      clear: () => {
        clearTimeout(timer);
        if (externalSignal) externalSignal.removeEventListener('abort', onExternalAbort);
      },
      abort: () => controller.abort(),
    };
  } catch (err) {
    clearTimeout(timer);
    if (externalSignal) externalSignal.removeEventListener('abort', onExternalAbort);
    throw err;
  }
};

function makeRequireToken(expectedToken = TEST_TOKEN) {
  return (req: Request, res: Response, next: NextFunction) => {
    const provided = req.header('x-foundry-token');
    if (!provided || provided !== expectedToken) {
      res.status(401).json({ ok: false, error: 'Unauthorized: missing or invalid Foundry token.' });
      return;
    }
    next();
  };
}

async function startTestApp(opts?: {
  env?: NodeJS.ProcessEnv;
  fetchImpl?: FetchWithBoundedTimeout;
  maxTtsResponseBytes?: number;
  maxSttAudioBytes?: number;
}) {
  const app = express();
  app.use(express.json({ limit: '5mb' }));
  app.use(
    createVoiceRouter({
      requireFoundryToken: makeRequireToken(),
      fetchWithBoundedTimeout: opts?.fetchImpl ?? realFetchWithTimeout,
      env: opts?.env ?? {},
      maxTtsResponseBytes: opts?.maxTtsResponseBytes,
      maxSttAudioBytes: opts?.maxSttAudioBytes,
    })
  );
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const { port } = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

async function startMockUpstream(
  handler: (req: http.IncomingMessage, res: http.ServerResponse, rawBody: Buffer) => void
) {
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => handler(req, res, Buffer.concat(chunks)));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const { port } = server.address() as AddressInfo;
  return {
    origin: `http://127.0.0.1:${port}`,
    v1Base: `http://127.0.0.1:${port}/v1`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

test('sanitizeSttLanguageParam normalizes valid codes and rejects auto or malformed inputs', () => {
  assert.equal(sanitizeSttLanguageParam('auto'), null);
  assert.equal(sanitizeSttLanguageParam('AUTO'), null);
  assert.equal(sanitizeSttLanguageParam(''), null);
  assert.equal(sanitizeSttLanguageParam(undefined), null);
  assert.equal(sanitizeSttLanguageParam('en'), 'en');
  assert.equal(sanitizeSttLanguageParam('es-ES'), 'es');
  assert.equal(sanitizeSttLanguageParam('pt_BR'), 'pt');
  assert.equal(sanitizeSttLanguageParam('zh-Hans'), 'zh');
  assert.equal(sanitizeSttLanguageParam('en; rm -rf /'), null);
  assert.equal(sanitizeSttLanguageParam('../etc/passwd'), null);
  assert.equal(sanitizeSttLanguageParam('123'), null);
});

test('/api/voice/* endpoints require valid x-foundry-token and reject unauthorized callers', async () => {
  const app = await startTestApp();
  try {
    const healthRes = await fetch(`${app.baseUrl}/api/voice/health?url=http://127.0.0.1:11434/v1`);
    assert.equal(healthRes.status, 401);

    const ttsRes = await fetch(`${app.baseUrl}/api/voice/tts`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-voice-url': 'http://127.0.0.1:8880/v1',
        'x-foundry-token': 'wrong-token',
      },
      body: JSON.stringify({ input: 'hello' }),
    });
    assert.equal(ttsRes.status, 401);

    const sttRes = await fetch(`${app.baseUrl}/api/voice/stt`, {
      method: 'POST',
      headers: {
        'Content-Type': 'audio/webm',
        'x-voice-stt-url': 'http://127.0.0.1:8000/v1',
      },
      body: Buffer.from('abc'),
    });
    assert.equal(sttRes.status, 401);
  } finally {
    await app.close();
  }
});

test('/api/voice/* routes enforce SSRF protection on unsafe voice server URLs', async () => {
  const app = await startTestApp();
  const unsafeUrls = [
    '',
    'http://169.254.169.254/latest/meta-data',
    'file:///etc/passwd',
    'http://0.0.0.0:8000/v1',
    'http://user:secret@127.0.0.1:8000/v1',
    'ftp://127.0.0.1:8000/v1',
  ];
  try {
    for (const badUrl of unsafeUrls) {
      const healthRes = await fetch(`${app.baseUrl}/api/voice/health`, {
        headers: {
          'x-foundry-token': TEST_TOKEN,
          ...(badUrl ? { 'x-voice-url': badUrl } : {}),
        },
      });
      assert.equal(healthRes.status, 400, `Expected 400 on /health for "${badUrl}"`);

      const ttsRes = await fetch(`${app.baseUrl}/api/voice/tts`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-foundry-token': TEST_TOKEN,
          ...(badUrl ? { 'x-voice-url': badUrl } : {}),
        },
        body: JSON.stringify({ input: 'hello' }),
      });
      assert.equal(ttsRes.status, 400, `Expected 400 on /tts for "${badUrl}"`);

      const sttRes = await fetch(`${app.baseUrl}/api/voice/stt`, {
        method: 'POST',
        headers: {
          'Content-Type': 'audio/webm',
          'x-foundry-token': TEST_TOKEN,
          ...(badUrl ? { 'x-voice-stt-url': badUrl } : {}),
        },
        body: Buffer.from('audio-bytes'),
      });
      assert.equal(sttRes.status, 400, `Expected 400 on /stt for "${badUrl}"`);
    }
  } finally {
    await app.close();
  }
});

test('LOCAL_VOICE_API_KEY is forwarded to loopback and allowlisted hosts only, never arbitrary remote hosts', async () => {
  const seenAuthByUrl = new Map<string, string | null>();
  const spyFetch: FetchWithBoundedTimeout = async (url, init) => {
    const hdrs = new Headers(init.headers);
    seenAuthByUrl.set(url, hdrs.get('authorization'));
    return {
      upstream: new Response(JSON.stringify({ data: [{ id: 'kokoro' }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
      clear: () => {},
      abort: () => {},
    };
  };

  // Without allowlist: loopback gets Bearer key, remote host does NOT
  const appDefault = await startTestApp({
    env: { LOCAL_VOICE_API_KEY: 'super-secret-voice-key' },
    fetchImpl: spyFetch,
  });
  try {
    await fetch(`${appDefault.baseUrl}/api/voice/health`, {
      headers: { 'x-foundry-token': TEST_TOKEN, 'x-voice-url': 'http://127.0.0.1:8880/v1' },
    });
    assert.equal(
      seenAuthByUrl.get('http://127.0.0.1:8880/v1/models'),
      'Bearer super-secret-voice-key'
    );

    await fetch(`${appDefault.baseUrl}/api/voice/health`, {
      headers: { 'x-foundry-token': TEST_TOKEN, 'x-voice-url': 'https://untrusted.example.com/v1' },
    });
    assert.equal(seenAuthByUrl.get('https://untrusted.example.com/v1/models'), null);
  } finally {
    await appDefault.close();
  }

  // With LOCAL_VOICE_ALLOWED_HOSTS allowlisting trusted.lan: key IS forwarded
  seenAuthByUrl.clear();
  const appAllowlisted = await startTestApp({
    env: {
      LOCAL_VOICE_API_KEY: 'super-secret-voice-key',
      LOCAL_VOICE_ALLOWED_HOSTS: 'trusted.lan',
    },
    fetchImpl: spyFetch,
  });
  try {
    await fetch(`${appAllowlisted.baseUrl}/api/voice/health`, {
      headers: { 'x-foundry-token': TEST_TOKEN, 'x-voice-url': 'http://trusted.lan:8880/v1' },
    });
    assert.equal(
      seenAuthByUrl.get('http://trusted.lan:8880/v1/models'),
      'Bearer super-secret-voice-key'
    );
  } finally {
    await appAllowlisted.close();
  }
});

test('/api/voice/health discovers OpenAI models/voices and falls back to Ollama /api/tags with warning when no voice models exist', async () => {
  let mode: 'openai' | 'ollama_no_voice' = 'openai';
  const upstream = await startMockUpstream((req, res) => {
    if (mode === 'openai') {
      if (req.url === '/v1/models') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: 'kokoro' }, { id: 'whisper-1' }] }));
        return;
      }
      if (req.url === '/v1/audio/voices') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ voices: ['af_heart', { id: 'bm_george' }] }));
        return;
      }
    } else {
      if (req.url === '/api/tags') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ models: [{ name: 'llama3.3:8b' }] }));
        return;
      }
    }
    res.writeHead(404);
    res.end('not found');
  });

  const app = await startTestApp();
  try {
    const res1 = await fetch(`${app.baseUrl}/api/voice/health`, {
      headers: { 'x-foundry-token': TEST_TOKEN, 'x-voice-url': upstream.v1Base },
    });
    assert.equal(res1.status, 200);
    const json1 = (await res1.json()) as {
      ok: boolean;
      models: string[];
      voices: string[];
      hasVoiceModels: boolean;
      warning?: string;
    };
    assert.equal(json1.ok, true);
    assert.deepEqual(json1.models, ['kokoro', 'whisper-1']);
    assert.deepEqual(json1.voices, ['af_heart', 'bm_george']);
    assert.equal(json1.hasVoiceModels, true);
    assert.equal(json1.warning, undefined);

    mode = 'ollama_no_voice';
    const res2 = await fetch(`${app.baseUrl}/api/voice/health`, {
      headers: { 'x-foundry-token': TEST_TOKEN, 'x-voice-url': upstream.v1Base },
    });
    assert.equal(res2.status, 200);
    const json2 = (await res2.json()) as {
      ok: boolean;
      models: string[];
      hasVoiceModels: boolean;
      warning?: string;
    };
    assert.equal(json2.ok, true);
    assert.deepEqual(json2.models, ['llama3.3:8b']);
    assert.equal(json2.hasVoiceModels, false);
    assert.ok(json2.warning && json2.warning.includes('lfm3-audio'));
  } finally {
    await app.close();
    await upstream.close();
  }
});

test('/api/voice/tts validates input length, streams valid audio, and enforces maxTtsResponseBytes cap', async () => {
  let upstreamMode: 'ok' | 'declared_huge' | 'streamed_huge' = 'ok';
  let lastUpstreamBody = '';
  const upstream = await startMockUpstream((req, res, rawBody) => {
    assert.equal(req.url, '/v1/audio/speech');
    lastUpstreamBody = rawBody.toString('utf8');
    if (upstreamMode === 'declared_huge') {
      res.writeHead(200, { 'Content-Type': 'audio/mpeg', 'Content-Length': '50000' });
      res.end(Buffer.alloc(100));
      return;
    }
    if (upstreamMode === 'streamed_huge') {
      res.writeHead(200, { 'Content-Type': 'audio/mpeg' });
      res.end(Buffer.alloc(2048, 0x41));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'audio/mpeg' });
    res.end(Buffer.from('FAKE_MP3_BYTES_12345'));
  });

  const app = await startTestApp({ maxTtsResponseBytes: 1024 });
  try {
    // Empty input rejected
    const emptyRes = await fetch(`${app.baseUrl}/api/voice/tts`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-foundry-token': TEST_TOKEN,
        'x-voice-url': upstream.v1Base,
      },
      body: JSON.stringify({ input: '   ' }),
    });
    assert.equal(emptyRes.status, 400);

    // >4096 chars rejected
    const hugeTextRes = await fetch(`${app.baseUrl}/api/voice/tts`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-foundry-token': TEST_TOKEN,
        'x-voice-url': upstream.v1Base,
      },
      body: JSON.stringify({ input: 'a'.repeat(4097) }),
    });
    assert.equal(hugeTextRes.status, 400);

    // Valid audio streamed with clamped speed and no-store cache control
    const okRes = await fetch(`${app.baseUrl}/api/voice/tts`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-foundry-token': TEST_TOKEN,
        'x-voice-url': upstream.v1Base,
      },
      body: JSON.stringify({
        input: 'Hello neural voice.',
        model: 'kokoro',
        voice: 'af_heart',
        response_format: 'mp3',
        speed: 9.0,
      }),
    });
    assert.equal(okRes.status, 200);
    assert.equal(okRes.headers.get('content-type'), 'audio/mpeg');
    assert.equal(okRes.headers.get('cache-control'), 'no-store');
    assert.equal(await okRes.text(), 'FAKE_MP3_BYTES_12345');
    const parsedUpstream = JSON.parse(lastUpstreamBody) as { speed: number; input: string };
    assert.equal(parsedUpstream.speed, 2.0);
    assert.equal(parsedUpstream.input, 'Hello neural voice.');

    // Declared Content-Length exceeding cap returns 502
    upstreamMode = 'declared_huge';
    const declaredCapRes = await fetch(`${app.baseUrl}/api/voice/tts`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-foundry-token': TEST_TOKEN,
        'x-voice-url': upstream.v1Base,
      },
      body: JSON.stringify({ input: 'Cap check.' }),
    });
    assert.equal(declaredCapRes.status, 502);

    // Streamed payload exceeding cap (without Content-Length) returns 502 or aborts
    upstreamMode = 'streamed_huge';
    let streamedRejected = false;
    try {
      const streamedCapRes = await fetch(`${app.baseUrl}/api/voice/tts`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-foundry-token': TEST_TOKEN,
          'x-voice-url': upstream.v1Base,
        },
        body: JSON.stringify({ input: 'Stream cap check.' }),
      });
      streamedRejected = streamedCapRes.status === 502;
      if (!streamedRejected) {
        // Trigger body read in case socket was destroyed mid-stream
        await streamedCapRes.arrayBuffer();
      }
    } catch {
      streamedRejected = true;
    }
    assert.equal(streamedRejected, true);
  } finally {
    await app.close();
    await upstream.close();
  }
});

test('/api/voice/stt enforces size cap and forwards binary/base64 multipart FormData with sanitized language', async () => {
  const capturedMultipartBodies: string[] = [];
  const upstream = await startMockUpstream((req, res, rawBody) => {
    assert.equal(req.url, '/v1/audio/transcriptions');
    assert.ok((req.headers['content-type'] || '').startsWith('multipart/form-data'));
    capturedMultipartBodies.push(rawBody.toString('utf8'));
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ text: '  Transcribed phrase  ' }));
  });

  const app = await startTestApp({ maxSttAudioBytes: 512 });
  try {
    // Empty binary payload rejected
    const emptyRes = await fetch(`${app.baseUrl}/api/voice/stt`, {
      method: 'POST',
      headers: {
        'Content-Type': 'audio/webm',
        'x-foundry-token': TEST_TOKEN,
        'x-voice-stt-url': upstream.v1Base,
      },
      body: Buffer.alloc(0),
    });
    assert.equal(emptyRes.status, 400);

    // Oversized binary payload rejected
    const hugeRes = await fetch(`${app.baseUrl}/api/voice/stt`, {
      method: 'POST',
      headers: {
        'Content-Type': 'audio/webm',
        'x-foundry-token': TEST_TOKEN,
        'x-voice-stt-url': upstream.v1Base,
      },
      body: Buffer.alloc(600, 0x01),
    });
    assert.equal(hugeRes.status, 400);

    // Valid binary audio with language header es-ES -> forwards language="es" and speech.wav
    const binRes = await fetch(`${app.baseUrl}/api/voice/stt`, {
      method: 'POST',
      headers: {
        'Content-Type': 'audio/wav',
        'x-foundry-token': TEST_TOKEN,
        'x-voice-stt-url': upstream.v1Base,
        'x-voice-stt-model': 'whisper-large-v3',
        'x-voice-stt-language': 'es-ES',
      },
      body: Buffer.from('RIFF_FAKE_WAV'),
    });
    assert.equal(binRes.status, 200);
    const binJson = (await binRes.json()) as { ok: boolean; text: string };
    assert.deepEqual(binJson, { ok: true, text: 'Transcribed phrase' });
    const mp1 = capturedMultipartBodies[0];
    assert.ok(mp1.includes('filename="speech.wav"'));
    assert.ok(mp1.includes('whisper-large-v3'));
    assert.ok(mp1.includes('name="language"\r\n\r\nes\r\n'));

    // Base64 JSON fallback with malicious/auto language -> omits language field entirely
    const jsonRes = await fetch(`${app.baseUrl}/api/voice/stt`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-foundry-token': TEST_TOKEN,
        'x-voice-stt-url': upstream.v1Base,
      },
      body: JSON.stringify({
        audioBase64: Buffer.from('WEBM_DATA').toString('base64'),
        mimeType: 'audio/webm;codecs=opus',
        model: 'whisper-1',
        language: 'en; rm -rf /',
      }),
    });
    assert.equal(jsonRes.status, 200);
    const mp2 = capturedMultipartBodies[1];
    assert.ok(mp2.includes('filename="speech.webm"'));
    assert.equal(mp2.includes('name="language"'), false);
  } finally {
    await app.close();
    await upstream.close();
  }
});
