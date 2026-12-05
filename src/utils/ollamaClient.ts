import type { ChatMessage, GenerationStats, InferenceSettings, OllamaModelInfo, WorkspaceFile } from '../types/harness';
import { buildHarnessSystemPrompt } from './harnessParser';

export interface OllamaHealthResult {
  ok: boolean;
  endpoint: string;
  version: string | null;
  models: OllamaModelInfo[];
  error?: string;
}

interface RawOllamaTag {
  name: string;
  size?: number;
  modified_at?: string;
  details?: {
    parameter_size?: string;
    quantization_level?: string;
    family?: string;
  };
}

export function mapRawOllamaModel(raw: RawOllamaTag): OllamaModelInfo {
  const nameLower = raw.name.toLowerCase();
  return {
    name: raw.name,
    sizeBytes: raw.size || 0,
    parameterSize: raw.details?.parameter_size || 'Unknown',
    quantization: raw.details?.quantization_level || 'Default',
    family: raw.details?.family || 'llama',
    modifiedAt: raw.modified_at,
    isVision: /llava|vision|vl|gemma3|minicpm-v|moondream/.test(nameLower),
    isReasoning: /r1|qwq|thinking|reason|o1/.test(nameLower),
  };
}

export async function checkOllamaHealth(
  endpoint: string,
  transport: 'proxy' | 'direct'
): Promise<OllamaHealthResult> {
  const cleanEndpoint = endpoint.trim().replace(/\/+$/, '') || 'http://127.0.0.1:11434';

  if (transport === 'proxy') {
    try {
      const res = await fetch('/api/ollama/health', {
        headers: { 'x-ollama-url': cleanEndpoint },
      });
      const data = await res.json();
      return {
        ok: Boolean(data.ok),
        endpoint: data.endpoint || cleanEndpoint,
        version: data.version || null,
        models: Array.isArray(data.models) ? data.models.map(mapRawOllamaModel) : [],
        error: data.error,
      };
    } catch (err) {
      return {
        ok: false,
        endpoint: cleanEndpoint,
        version: null,
        models: [],
        error: err instanceof Error ? err.message : 'Proxy unreachable',
      };
    }
  }

  // Direct browser fetch
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3500);
  try {
    const [tagsRes, versionRes] = await Promise.all([
      fetch(`${cleanEndpoint}/api/tags`, { signal: controller.signal }),
      fetch(`${cleanEndpoint}/api/version`, { signal: controller.signal }).catch(() => null),
    ]);
    clearTimeout(timer);

    if (!tagsRes.ok) {
      return {
        ok: false,
        endpoint: cleanEndpoint,
        version: null,
        models: [],
        error: `HTTP ${tagsRes.status}`,
      };
    }
    const tagsData = await tagsRes.json();
    const versionData = versionRes && versionRes.ok ? await versionRes.json() : null;
    return {
      ok: true,
      endpoint: cleanEndpoint,
      version: versionData?.version || null,
      models: Array.isArray(tagsData.models) ? tagsData.models.map(mapRawOllamaModel) : [],
    };
  } catch (err) {
    clearTimeout(timer);
    return {
      ok: false,
      endpoint: cleanEndpoint,
      version: null,
      models: [],
      error:
        err instanceof Error
          ? `${err.message} (if running locally, enable OLLAMA_ORIGINS="*" or switch to Server Proxy)`
          : 'Connection refused',
    };
  }
}

export function buildOllamaMessagesPayload(
  messages: ChatMessage[],
  settings: InferenceSettings,
  workspaceFiles: Record<string, WorkspaceFile>
) {
  const systemContent = buildHarnessSystemPrompt(
    settings.systemPreset,
    settings.customSystemPrompt,
    workspaceFiles
  );

  const formatted: Array<{ role: string; content: string; images?: string[] }> = [
    { role: 'system', content: systemContent },
  ];

  for (const msg of messages) {
    if (msg.role === 'system') continue;
    let content = msg.content;
    const images: string[] = [];

    if (msg.attachments && msg.attachments.length > 0) {
      const textAttachments = msg.attachments.filter((a) => a.kind === 'text' && a.textContent !== undefined);
      if (textAttachments.length > 0) {
        const block = textAttachments
          .map(
            (a) =>
              `<attached_file name="${a.name}">\n${a.textContent}\n</attached_file>`
          )
          .join('\n\n');
        content = `${content}\n\n${block}`;
      }
      for (const att of msg.attachments) {
        if (att.kind === 'image' && att.base64) {
          images.push(att.base64);
        }
      }
    }

    formatted.push({
      role: msg.role,
      content,
      ...(images.length > 0 ? { images } : {}),
    });
  }

  return formatted;
}

export async function streamOllamaChat(params: {
  model: string;
  messages: ChatMessage[];
  settings: InferenceSettings;
  workspaceFiles: Record<string, WorkspaceFile>;
  signal: AbortSignal;
  onChunk: (accumulatedText: string, stats?: GenerationStats) => void;
}): Promise<{ text: string; stats: GenerationStats }> {
  const { model, messages, settings, workspaceFiles, signal, onChunk } = params;
  const cleanEndpoint = settings.endpoint.trim().replace(/\/+$/, '') || 'http://127.0.0.1:11434';

  const body = {
    model,
    stream: true,
    messages: buildOllamaMessagesPayload(messages, settings, workspaceFiles),
    options: {
      temperature: settings.temperature,
      top_p: settings.topP,
      top_k: settings.topK,
      num_ctx: settings.numCtx,
      num_predict: settings.maxTokens,
    },
  };

  const url = settings.transport === 'proxy' ? '/api/ollama/chat' : `${cleanEndpoint}/api/chat`;
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (settings.transport === 'proxy') {
    headers['x-ollama-url'] = cleanEndpoint;
  }

  const startedAt = performance.now();
  let ttftMs: number | undefined;

  const res = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    signal,
  });

  if (!res.ok || !res.body) {
    const errText = await res.text().catch(() => `HTTP ${res.status}`);
    throw new Error(errText || `Ollama returned ${res.status}`);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let accumulated = '';
  let finalStats: GenerationStats = {};

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    const lines = buffer.split('\n');
    buffer = lines.pop() || '';

    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const parsed = JSON.parse(trimmed);
        if (parsed.error) {
          throw new Error(parsed.error);
        }
        const delta = parsed.message?.content || '';
        if (delta) {
          if (ttftMs === undefined) {
            ttftMs = Math.round(performance.now() - startedAt);
          }
          accumulated += delta;
        }
        if (parsed.done) {
          const evalCount = parsed.eval_count as number | undefined;
          const evalDuration = parsed.eval_duration as number | undefined;
          const promptEvalCount = parsed.prompt_eval_count as number | undefined;
          const tokPerSec =
            evalCount && evalDuration && evalDuration > 0
              ? Number((evalCount / (evalDuration / 1e9)).toFixed(1))
              : undefined;
          finalStats = {
            evalCount,
            promptEvalCount,
            tokPerSec,
            ttftMs,
            durationMs: Math.round(performance.now() - startedAt),
          };
        }
        onChunk(accumulated, finalStats);
      } catch (e) {
        if (e instanceof SyntaxError) continue;
        throw e;
      }
    }
  }

  if (!finalStats.durationMs) {
    finalStats.durationMs = Math.round(performance.now() - startedAt);
  }
  return { text: accumulated, stats: finalStats };
}

export async function pullOllamaModel(params: {
  modelName: string;
  endpoint: string;
  transport: 'proxy' | 'direct';
  signal?: AbortSignal;
  onProgress: (status: string, percent: number | null) => void;
}): Promise<void> {
  const { modelName, endpoint, transport, signal, onProgress } = params;
  const cleanEndpoint = endpoint.trim().replace(/\/+$/, '') || 'http://127.0.0.1:11434';
  const url = transport === 'proxy' ? '/api/ollama/pull' : `${cleanEndpoint}/api/pull`;

  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (transport === 'proxy') {
    headers['x-ollama-url'] = cleanEndpoint;
  }

  const res = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify({ name: modelName, stream: true }),
    signal,
  });

  if (!res.ok || !res.body) {
    const text = await res.text().catch(() => `HTTP ${res.status}`);
    throw new Error(text);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() || '';
    for (const line of lines) {
      const t = line.trim();
      if (!t) continue;
      try {
        const json = JSON.parse(t);
        if (json.error) throw new Error(json.error);
        const pct =
          json.total && json.completed
            ? Math.min(100, Math.round((json.completed / json.total) * 100))
            : null;
        onProgress(json.status || 'Downloading...', pct);
      } catch (e) {
        if (e instanceof SyntaxError) continue;
        throw e;
      }
    }
  }
}
