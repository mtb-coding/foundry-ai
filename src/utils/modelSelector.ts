import type { ModelThinkingCapability, OllamaModelInfo } from '../types/harness';
import { resolveModelThinkingCapability } from './thinkingLevels';

export interface SplitModelName {
  prefix?: string;
  base: string;
  tag?: string;
}

/**
 * Splits a model identifier like `deepseek-r1:14b` or `anthropic/claude-sonnet-4`
 * into clean typographic segments for readable rendering.
 */
export function splitModelName(rawName: string): SplitModelName {
  const trimmed = (rawName || '').trim();
  if (!trimmed) return { base: '' };

  let prefix: string | undefined;
  let remainder = trimmed;
  const slashIdx = trimmed.indexOf('/');
  if (slashIdx > 0 && slashIdx < trimmed.length - 1) {
    prefix = trimmed.slice(0, slashIdx);
    remainder = trimmed.slice(slashIdx + 1);
  }

  const colonIdx = remainder.lastIndexOf(':');
  if (colonIdx > 0 && colonIdx < remainder.length - 1) {
    return {
      ...(prefix ? { prefix } : {}),
      base: remainder.slice(0, colonIdx),
      tag: remainder.slice(colonIdx + 1),
    };
  }

  return {
    ...(prefix ? { prefix } : {}),
    base: remainder,
  };
}

/**
 * Formats a context window token count into a concise human label (e.g. `128K ctx`, `1M ctx`).
 */
export function formatContextWindow(contextLength?: number): string | null {
  if (typeof contextLength !== 'number' || !Number.isFinite(contextLength) || contextLength <= 0) {
    return null;
  }
  if (contextLength >= 1_000_000) {
    const millions = Math.round((contextLength / 1_000_000) * 10) / 10;
    return `${millions % 1 === 0 ? millions.toFixed(0) : millions}M ctx`;
  }
  // Common powers-of-two context sizes (32768 -> 32K, 65536 -> 64K, 131072 -> 128K)
  if (contextLength % 1024 === 0 && contextLength >= 4096) {
    return `${contextLength / 1024}K ctx`;
  }
  if (contextLength >= 1000) {
    return `${Math.round(contextLength / 1000)}K ctx`;
  }
  return `${contextLength} ctx`;
}

/**
 * Formats model disk size in GB/MB cleanly with tabular digits.
 */
export function formatModelSize(sizeBytes?: number): string | null {
  if (typeof sizeBytes !== 'number' || !Number.isFinite(sizeBytes) || sizeBytes <= 0) {
    return null;
  }
  const gb = sizeBytes / 1_000_000_000;
  if (gb >= 1) {
    return `${gb >= 10 ? gb.toFixed(1) : gb.toFixed(1)} GB`;
  }
  const mb = sizeBytes / 1_000_000;
  return `${Math.round(mb)} MB`;
}

export function getModelThinkingCapability(model: OllamaModelInfo): ModelThinkingCapability {
  if (model.thinkingCapability) return model.thinkingCapability;
  return resolveModelThinkingCapability({
    model: model.name,
    showSupportsThinking:
      typeof model.supportsThinking === 'boolean'
        ? model.supportsThinking
        : model.isReasoning
        ? true
        : null,
  });
}

/**
 * Builds an unboxed, typographically separated metadata list for a model row.
 */
export function buildModelMetadataParts(model: OllamaModelInfo): string[] {
  const parts: string[] = [];

  const param = (model.parameterSize || '').trim();
  if (param && !/^unknown$/i.test(param)) {
    parts.push(param);
  }

  const ctx = formatContextWindow(model.contextLength);
  if (ctx && !param.toLowerCase().includes('ctx')) {
    parts.push(ctx);
  }

  const quant = (model.quantization || '').trim();
  if (quant && !/^(?:default|unknown)$/i.test(quant)) {
    parts.push(quant);
  }

  const cap = getModelThinkingCapability(model);
  if (cap.mode === 'levels') {
    parts.push(`Reasoning (${cap.levels.length} levels)`);
  } else if (cap.mode === 'toggle') {
    parts.push('Reasoning');
  }

  if (model.isVision) {
    parts.push('Vision');
  }

  return parts;
}

/**
 * Filters models by name, family, parameter size, or capability keywords (`vision`, `reasoning`, `thinking`, `levels`).
 */
export function filterModelsByQuery(models: OllamaModelInfo[], rawQuery: string): OllamaModelInfo[] {
  const query = rawQuery.trim().toLowerCase();
  if (!query) return models;

  const terms = query.split(/\s+/).filter(Boolean);
  return models.filter((model) => {
    const cap = getModelThinkingCapability(model);
    const searchable = [
      model.name,
      model.family,
      model.parameterSize,
      model.quantization,
      formatContextWindow(model.contextLength) || '',
      model.isVision ? 'vision multimodal image' : '',
      cap.mode === 'levels' ? 'reasoning thinking levels effort' : '',
      cap.mode === 'toggle' ? 'reasoning thinking' : '',
    ]
      .join(' ')
      .toLowerCase();

    return terms.every((term) => searchable.includes(term));
  });
}
