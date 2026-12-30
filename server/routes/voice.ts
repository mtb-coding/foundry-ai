import express from 'express';
import type { Request, Response, NextFunction, Router } from 'express';
import {
  isVoiceApiKeyAllowedForTarget,
  normalizeSafeVoiceBase,
} from '../lib/localSecurity';

export const ALLOWED_TTS_FORMATS = new Set(['mp3', 'wav', 'opus', 'ogg', 'flac', 'aac']);

export const ALLOWED_STT_MIMES: Record<string, string> = {
  'audio/webm': 'webm',
  'audio/ogg': 'ogg',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'audio/mp4': 'm4a',
  'audio/m4a': 'm4a',
  'audio/mpeg': 'mp3',
  'audio/mp3': 'mp3',
  'audio/flac': 'flac',
};

export const DEFAULT_MAX_TTS_RESPONSE_BYTES = 25 * 1024 * 1024;
export const DEFAULT_MAX_STT_AUDIO_BYTES = 15 * 1024 * 1024;

const VOICE_MODEL_HINT_RE =
  /(?:^|[:/_-])(lfm[\d.]*-?audio|phonon|kokoro|orpheus|piper|bark|parler|chatterbox|f5-?tts|xtts|cosyvoice|whisper|tts|speech|voice|audio)(?:$|[:/_-])/i;

const SAFE_STT_LANGUAGE_RE = /^[a-z]{2,3}(?:-[a-zA-Z0-9]{2,8})?$/;

/**
 * Sanitizes an optional STT language hint (BCP-47 / ISO-639-1) before
 * forwarding to a local Whisper/Ollama transcription endpoint.
 * Returns null for 'auto', empty, or malformed values.
 */
export function sanitizeSttLanguageParam(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.trim().replace(/_/g, '-');
  if (!cleaned || cleaned.toLowerCase() === 'auto') return null;
  if (!SAFE_STT_LANGUAGE_RE.test(cleaned)) return null;
  // Whisper/OpenAI /audio/transcriptions expects ISO-639-1 primary subtag (e.g. 'en', 'es', 'zh').
  return cleaned.split('-')[0].toLowerCase();
}

export type FetchWithBoundedTimeout = (
  url: string,
  init: RequestInit,
  timeoutMs: number,
  externalSignal?: AbortSignal
) => Promise<{ upstream: globalThis.Response; clear: () => void; abort: () => void }>;

export interface VoiceRouterOptions {
  requireFoundryToken: (req: Request, res: Response, next: NextFunction) => void;
  fetchWithBoundedTimeout: FetchWithBoundedTimeout;
  env?: NodeJS.ProcessEnv;
  maxTtsResponseBytes?: number;
  maxSttAudioBytes?: number;
}

export function createVoiceRouter(options: VoiceRouterOptions): Router {
  const {
    requireFoundryToken,
    fetchWithBoundedTimeout,
    env = process.env,
    maxTtsResponseBytes = DEFAULT_MAX_TTS_RESPONSE_BYTES,
    maxSttAudioBytes = DEFAULT_MAX_STT_AUDIO_BYTES,
  } = options;

  const router = express.Router();

  const buildVoiceAuthHeaders = (
    targetBaseUrl: string,
    extra: Record<string, string> = {}
  ): Record<string, string> => {
    const headers: Record<string, string> = { ...extra };
    const voiceApiKey = (env.LOCAL_VOICE_API_KEY || '').trim();
    if (voiceApiKey && isVoiceApiKeyAllowedForTarget(targetBaseUrl, env)) {
      headers.Authorization = `Bearer ${voiceApiKey}`;
    }
    return headers;
  };

  router.get('/api/voice/health', requireFoundryToken, async (req, res) => {
    const rawUrl = req.header('x-voice-url') || (req.query.url as string | undefined);
    const base = normalizeSafeVoiceBase(rawUrl);
    if (!base) {
      res.status(400).json({ ok: false, error: 'Missing or invalid local voice server URL.' });
      return;
    }

    const headers = buildVoiceAuthHeaders(base);

    const discoveredModels: string[] = [];
    const discoveredVoices: string[] = [];
    let anyReachable = false;
    let voiceEndpointReachable = false;
    let ollamaTagsFallbackUsed = false;
    let lastError = '';

    const probeJson = async (url: string, isVoiceSpecific = false) => {
      let clearTimer: (() => void) | null = null;
      try {
        const { upstream, clear } = await fetchWithBoundedTimeout(
          url,
          { method: 'GET', headers, redirect: 'error' },
          4_500
        );
        clearTimer = clear;
        if (!upstream.ok) {
          lastError = `HTTP ${upstream.status}`;
          return null;
        }
        anyReachable = true;
        if (isVoiceSpecific) voiceEndpointReachable = true;
        return await upstream.json().catch(() => null);
      } catch (err) {
        lastError = err instanceof Error ? err.message : 'Connection refused';
        return null;
      } finally {
        clearTimer?.();
      }
    };

    const [modelsPayload, voicesPayload] = await Promise.all([
      probeJson(`${base}/models`),
      probeJson(`${base}/audio/voices`, true),
    ]);

    if (modelsPayload && Array.isArray((modelsPayload as { data?: unknown[] }).data)) {
      for (const item of (modelsPayload as { data: Array<{ id?: unknown }> }).data) {
        if (typeof item?.id === 'string' && item.id.trim()) {
          discoveredModels.push(item.id.trim());
        }
      }
    }

    if (discoveredModels.length === 0) {
      const origin = new URL(base).origin;
      const tagsPayload = await probeJson(`${origin}/api/tags`);
      if (tagsPayload && Array.isArray((tagsPayload as { models?: unknown[] }).models)) {
        ollamaTagsFallbackUsed = true;
        for (const item of (tagsPayload as { models: Array<{ name?: unknown; model?: unknown }> }).models) {
          const name =
            typeof item?.name === 'string'
              ? item.name.trim()
              : typeof item?.model === 'string'
              ? item.model.trim()
              : '';
          if (name) discoveredModels.push(name);
        }
      }
    }

    if (voicesPayload) {
      const rawVoices = Array.isArray(voicesPayload)
        ? voicesPayload
        : Array.isArray((voicesPayload as { voices?: unknown[] }).voices)
        ? (voicesPayload as { voices: unknown[] }).voices
        : Array.isArray((voicesPayload as { data?: unknown[] }).data)
        ? (voicesPayload as { data: unknown[] }).data
        : [];
      for (const v of rawVoices) {
        if (typeof v === 'string' && v.trim()) {
          discoveredVoices.push(v.trim());
        } else if (v && typeof v === 'object') {
          const id = (v as { id?: unknown; name?: unknown }).id ?? (v as { name?: unknown }).name;
          if (typeof id === 'string' && id.trim()) {
            discoveredVoices.push(id.trim());
          }
        }
      }
    }

    if (!anyReachable) {
      res.status(502).json({
        ok: false,
        models: [],
        voices: [],
        error: `Could not connect to local voice server (${lastError || 'unreachable'}).`,
      });
      return;
    }

    const uniqueModels = Array.from(new Set(discoveredModels)).slice(0, 100);
    const uniqueVoices = Array.from(new Set(discoveredVoices)).slice(0, 200);
    const hasVoiceModels =
      voiceEndpointReachable ||
      uniqueVoices.length > 0 ||
      uniqueModels.some((m) => VOICE_MODEL_HINT_RE.test(m));

    const warning =
      !hasVoiceModels && (ollamaTagsFallbackUsed || uniqueModels.length > 0)
        ? 'Server is reachable, but no audio/voice models or voices were detected. Pull a voice model (e.g. lfm3-audio or phonon) or point to a local TTS/STT server.'
        : undefined;

    res.json({
      ok: true,
      models: uniqueModels,
      voices: uniqueVoices,
      hasVoiceModels,
      ...(warning ? { warning } : {}),
    });
  });

  router.post('/api/voice/tts', requireFoundryToken, async (req, res) => {
    const base = normalizeSafeVoiceBase(req.header('x-voice-url'));
    if (!base) {
      res.status(400).json({ error: 'Missing or invalid local TTS server URL.' });
      return;
    }

    const inputText = typeof req.body?.input === 'string' ? req.body.input.trim() : '';
    if (!inputText) {
      res.status(400).json({ error: 'Missing text input for speech synthesis.' });
      return;
    }
    if (inputText.length > 4096) {
      res.status(400).json({ error: 'TTS chunk exceeds maximum length of 4096 characters.' });
      return;
    }

    const model =
      typeof req.body?.model === 'string' && req.body.model.trim()
        ? req.body.model.trim().slice(0, 128)
        : 'kokoro';
    const voice =
      typeof req.body?.voice === 'string' && req.body.voice.trim()
        ? req.body.voice.trim().slice(0, 128)
        : 'af_heart';
    const rawFormat =
      typeof req.body?.response_format === 'string'
        ? req.body.response_format.trim().toLowerCase()
        : 'mp3';
    const responseFormat = ALLOWED_TTS_FORMATS.has(rawFormat) ? rawFormat : 'mp3';
    const rawSpeed = Number(req.body?.speed);
    const speed = Number.isFinite(rawSpeed) ? Math.max(0.5, Math.min(2.0, rawSpeed)) : 1.0;

    const headers = buildVoiceAuthHeaders(base, { 'Content-Type': 'application/json' });

    const clientDisconnect = new AbortController();
    const onClientClose = () => {
      if (!res.writableEnded) clientDisconnect.abort();
    };
    res.on('close', onClientClose);

    let clearTimer: (() => void) | null = null;
    try {
      const { upstream, clear, abort } = await fetchWithBoundedTimeout(
        `${base}/audio/speech`,
        {
          method: 'POST',
          headers,
          body: JSON.stringify({
            model,
            input: inputText,
            voice,
            response_format: responseFormat,
            speed,
          }),
          redirect: 'error',
        },
        45_000,
        clientDisconnect.signal
      );
      clearTimer = clear;

      if (!upstream.ok) {
        const errText = await upstream.text().catch(() => `HTTP ${upstream.status}`);
        res.status(upstream.status || 502).json({
          error: errText.trim().slice(0, 400) || `Local TTS server returned HTTP ${upstream.status}`,
        });
        return;
      }

      const declaredLength = Number(upstream.headers.get('content-length'));
      if (Number.isFinite(declaredLength) && declaredLength > maxTtsResponseBytes) {
        abort();
        res.status(502).json({ error: 'Local TTS audio response exceeded 25 MB safety cap.' });
        return;
      }

      const rawContentType = (upstream.headers.get('content-type') || '').toLowerCase();
      const safeContentType =
        rawContentType.startsWith('audio/') || rawContentType === 'application/octet-stream'
          ? rawContentType.split(';')[0]
          : responseFormat === 'wav'
          ? 'audio/wav'
          : responseFormat === 'ogg' || responseFormat === 'opus'
          ? 'audio/ogg'
          : 'audio/mpeg';

      if (!upstream.body) {
        const arrayBuf = await upstream.arrayBuffer();
        if (arrayBuf.byteLength === 0) {
          res.status(502).json({ error: 'Local TTS server returned empty audio.' });
          return;
        }
        if (arrayBuf.byteLength > maxTtsResponseBytes) {
          res.status(502).json({ error: 'Local TTS audio response exceeded 25 MB safety cap.' });
          return;
        }
        res.setHeader('Content-Type', safeContentType);
        res.setHeader('Cache-Control', 'no-store');
        res.send(Buffer.from(arrayBuf));
        return;
      }

      const reader = upstream.body.getReader();
      let totalBytes = 0;
      let startedStreaming = false;
      try {
        while (true) {
          if (clientDisconnect.signal.aborted || res.destroyed) {
            await reader.cancel().catch(() => {});
            abort();
            return;
          }
          const { done, value } = await reader.read();
          if (done) break;
          if (!value || value.byteLength === 0) continue;

          totalBytes += value.byteLength;
          if (totalBytes > maxTtsResponseBytes) {
            await reader.cancel().catch(() => {});
            abort();
            if (!startedStreaming && !res.headersSent) {
              res.status(502).json({ error: 'Local TTS audio response exceeded 25 MB safety cap.' });
            } else if (!res.destroyed) {
              res.destroy();
            }
            return;
          }

          if (!startedStreaming) {
            startedStreaming = true;
            res.status(200);
            res.setHeader('Content-Type', safeContentType);
            res.setHeader('Cache-Control', 'no-store');
          }

          const canContinue = res.write(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
          if (!canContinue && !res.destroyed) {
            await new Promise<void>((resolve) => {
              const onDone = () => {
                res.off('drain', onDone);
                res.off('close', onDone);
                resolve();
              };
              res.once('drain', onDone);
              res.once('close', onDone);
            });
          }
        }
      } finally {
        reader.releaseLock();
      }

      if (!startedStreaming) {
        if (!res.headersSent) {
          res.status(502).json({ error: 'Local TTS server returned empty audio.' });
        }
        return;
      }

      if (!res.writableEnded && !res.destroyed) {
        res.end();
      }
    } catch (err) {
      if (clientDisconnect.signal.aborted) return;
      if (!res.headersSent) {
        res.status(502).json({
          error: err instanceof Error ? err.message : 'Failed to reach local TTS server.',
        });
      } else if (!res.destroyed) {
        res.destroy();
      }
    } finally {
      res.off('close', onClientClose);
      clearTimer?.();
    }
  });

  const sttRawBinaryParser = express.raw({
    type: ['audio/*', 'application/octet-stream'],
    limit: '16mb',
  });

  router.post('/api/voice/stt', requireFoundryToken, sttRawBinaryParser, async (req, res) => {
    const base = normalizeSafeVoiceBase(req.header('x-voice-stt-url'));
    if (!base) {
      res.status(400).json({ ok: false, error: 'Missing or invalid local STT server URL.' });
      return;
    }

    let audioBuffer: Buffer;
    let rawMimeInput: string;
    let rawModelInput: unknown;
    let rawLanguageInput: unknown;

    if (Buffer.isBuffer(req.body)) {
      audioBuffer = req.body;
      rawMimeInput =
        req.header('x-voice-stt-mime') || req.header('content-type') || 'audio/webm';
      rawModelInput = req.header('x-voice-stt-model');
      rawLanguageInput = req.header('x-voice-stt-language');
    } else {
      const audioBase64 =
        typeof req.body?.audioBase64 === 'string' ? req.body.audioBase64.trim() : '';
      if (!audioBase64) {
        res.status(400).json({ ok: false, error: 'Missing recorded audio payload.' });
        return;
      }
      try {
        audioBuffer = Buffer.from(audioBase64, 'base64');
      } catch {
        res.status(400).json({ ok: false, error: 'Invalid base64 audio payload.' });
        return;
      }
      rawMimeInput = typeof req.body?.mimeType === 'string' ? req.body.mimeType : 'audio/webm';
      rawModelInput = req.body?.model;
      rawLanguageInput = req.body?.language ?? req.header('x-voice-stt-language');
    }

    if (audioBuffer.byteLength === 0 || audioBuffer.byteLength > maxSttAudioBytes) {
      res.status(400).json({
        ok: false,
        error: 'Audio recording is empty or exceeds the 15 MB limit.',
      });
      return;
    }

    const rawMime = rawMimeInput.split(';')[0].trim().toLowerCase();
    const ext = ALLOWED_STT_MIMES[rawMime] || 'webm';
    const safeMime = ALLOWED_STT_MIMES[rawMime] ? rawMime : 'audio/webm';
    const model =
      typeof rawModelInput === 'string' && rawModelInput.trim()
        ? rawModelInput.trim().slice(0, 128)
        : 'whisper-1';
    const safeLanguage = sanitizeSttLanguageParam(rawLanguageInput);

    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(audioBuffer)], { type: safeMime }), `speech.${ext}`);
    form.append('model', model);
    form.append('response_format', 'json');
    if (safeLanguage) {
      form.append('language', safeLanguage);
    }

    const headers = buildVoiceAuthHeaders(base);
    const clientDisconnect = new AbortController();
    const onClientClose = () => {
      if (!res.writableEnded) clientDisconnect.abort();
    };
    res.on('close', onClientClose);

    let clearTimer: (() => void) | null = null;
    try {
      const { upstream, clear } = await fetchWithBoundedTimeout(
        `${base}/audio/transcriptions`,
        {
          method: 'POST',
          headers,
          body: form,
          redirect: 'error',
        },
        45_000,
        clientDisconnect.signal
      );
      clearTimer = clear;

      const textBody = await upstream.text().catch(() => '');
      if (!upstream.ok) {
        res.status(upstream.status || 502).json({
          ok: false,
          error:
            textBody.trim().slice(0, 400) || `Local STT server returned HTTP ${upstream.status}`,
        });
        return;
      }

      let transcript = '';
      try {
        const parsed = JSON.parse(textBody) as { text?: unknown };
        transcript = typeof parsed?.text === 'string' ? parsed.text.trim() : '';
      } catch {
        transcript = textBody.trim();
      }

      res.json({ ok: true, text: transcript });
    } catch (err) {
      if (clientDisconnect.signal.aborted) return;
      if (!res.headersSent) {
        res.status(502).json({
          ok: false,
          error: err instanceof Error ? err.message : 'Failed to reach local STT server.',
        });
      }
    } finally {
      res.off('close', onClientClose);
      clearTimer?.();
    }
  });

  return router;
}
