import React, { useEffect, useState } from 'react';
import { Check, Image as ImageIcon, Loader2, RefreshCw, Sparkles } from 'lucide-react';
import {
  defaultEndpointForImageBackend,
  defaultModelForImageCloudProvider,
  IMAGE_GEN_ASPECT_RATIOS,
  IMAGE_GEN_CLOUD_PROVIDERS,
  normalizeImageGenSettings,
  UNSUPPORTED_CLOUD_IMAGE_PROVIDERS_NOTE,
  type ImageGenAspectRatio,
  type ImageGenBackendKind,
  type ImageGenCloudProvider,
  type ImageGenHealthResult,
  type ImageGenSettings,
} from '../utils/imageGen';
import { checkImageGenHealth, fetchImageGenModels } from '../utils/imageGenApi';

interface ImageGenSettingsSectionProps {
  imageGen?: ImageGenSettings;
  visible: boolean;
  onChange: (next: ImageGenSettings) => void;
}

const BACKEND_OPTIONS: ReadonlyArray<{
  id: ImageGenBackendKind;
  label: string;
  hint: string;
}> = [
  { id: 'comfyui', label: 'ComfyUI (Local)', hint: 'http://127.0.0.1:8188' },
  { id: 'a1111', label: 'Automatic1111 / Forge / SD.cpp', hint: 'http://127.0.0.1:7860' },
  { id: 'openai_local', label: 'OpenAI-Compatible Local', hint: 'http://127.0.0.1:8080/v1' },
  { id: 'ollama', label: 'Ollama (Experimental)', hint: 'http://127.0.0.1:11434' },
  { id: 'cloud', label: 'Cloud (Opt-In Env Keys)', hint: 'Gemini, OpenAI, xAI, Together, OpenRouter' },
];

export const ImageGenSettingsSection: React.FC<ImageGenSettingsSectionProps> = ({
  imageGen,
  visible,
  onChange,
}) => {
  const cfg = normalizeImageGenSettings(imageGen);
  const [testing, setTesting] = useState(false);
  const [health, setHealth] = useState<ImageGenHealthResult | null>(null);
  const [loadingModels, setLoadingModels] = useState(false);
  const [availableModels, setAvailableModels] = useState<string[]>([]);
  const [modelsError, setModelsError] = useState<string | null>(null);

  const [endpointDraft, setEndpointDraft] = useState(cfg.endpoint);
  const [modelDraft, setModelDraft] = useState(cfg.model);
  const [negativePromptDraft, setNegativePromptDraft] = useState(cfg.negativePrompt);

  useEffect(() => {
    setEndpointDraft(cfg.endpoint);
  }, [cfg.endpoint]);

  useEffect(() => {
    setModelDraft(cfg.model);
  }, [cfg.model]);

  useEffect(() => {
    setNegativePromptDraft(cfg.negativePrompt);
  }, [cfg.negativePrompt]);

  const patch = (updates: Partial<ImageGenSettings>) => {
    onChange(normalizeImageGenSettings({ ...cfg, ...updates }));
  };

  const getEffectiveCfg = (): ImageGenSettings =>
    normalizeImageGenSettings({
      ...cfg,
      endpoint: endpointDraft,
      model: modelDraft,
      negativePrompt: negativePromptDraft,
    });

  const handleBackendChange = (nextBackend: ImageGenBackendKind) => {
    setHealth(null);
    setAvailableModels([]);
    setModelsError(null);
    const nextEndpoint =
      nextBackend === 'cloud'
        ? cfg.cloudProvider === 'custom_cloud'
          ? cfg.endpoint
          : ''
        : defaultEndpointForImageBackend(nextBackend);
    const nextModel =
      nextBackend === 'cloud'
        ? defaultModelForImageCloudProvider(cfg.cloudProvider)
        : '';
    patch({
      backend: nextBackend,
      endpoint: nextEndpoint,
      model: nextModel,
    });
  };

  const handleCloudProviderChange = (nextProvider: ImageGenCloudProvider) => {
    setHealth(null);
    setAvailableModels([]);
    setModelsError(null);
    patch({
      cloudProvider: nextProvider,
      model: defaultModelForImageCloudProvider(nextProvider),
      endpoint: nextProvider === 'custom_cloud' ? cfg.endpoint : '',
    });
  };

  const handleTestConnection = async () => {
    setTesting(true);
    setHealth(null);
    const effective = getEffectiveCfg();
    try {
      const res = await checkImageGenHealth(effective);
      setHealth(res);
    } catch (err) {
      setHealth({
        ok: false,
        backend: effective.backend,
        detail: err instanceof Error ? err.message : 'Health check failed',
      });
    } finally {
      setTesting(false);
    }
  };

  const handleRefreshModels = async () => {
    setLoadingModels(true);
    setModelsError(null);
    const effective = getEffectiveCfg();
    try {
      const res = await fetchImageGenModels(effective);
      if (res.ok) {
        setAvailableModels(res.models);
        if (!effective.model && res.models.length > 0) {
          patch({ model: res.models[0] });
        }
      } else {
        setModelsError(res.error || 'Could not fetch models.');
      }
    } catch (err) {
      setModelsError(err instanceof Error ? err.message : 'Could not fetch models.');
    } finally {
      setLoadingModels(false);
    }
  };

  const activeCloudMeta = IMAGE_GEN_CLOUD_PROVIDERS.find((p) => p.id === cfg.cloudProvider);
  const modelSuggestions =
    cfg.backend === 'cloud'
      ? activeCloudMeta?.models || []
      : availableModels;

  return (
    <section
      id="settings-sec-imagegen"
      data-testid="settings-imagegen-section"
      className={`space-y-3 pt-4 border-t border-zinc-200/80 dark:border-white/[0.07] scroll-mt-4 ${
        visible ? '' : 'hidden'
      }`}
    >
      <div className="flex items-start justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100 flex items-center gap-2">
            <ImageIcon className="w-4 h-4 text-zinc-500 dark:text-zinc-400" />
            Image Generation
          </h3>
          <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5">
            Generate images via <code className="font-mono">/image &lt;prompt&gt;</code> or the
            conditional <code className="font-mono">generate_image</code> agent tool using a local
            diffusion server or opt-in cloud provider.
          </p>
        </div>

        <label className="inline-flex items-center gap-2 text-xs font-medium text-zinc-700 dark:text-zinc-300 cursor-pointer shrink-0">
          <span>Enable</span>
          <input
            type="checkbox"
            data-testid="settings-imagegen-enable-toggle"
            checked={cfg.enabled}
            onChange={(e) => patch({ enabled: e.target.checked })}
            className="w-4 h-4 accent-zinc-900 dark:accent-zinc-100 rounded"
          />
        </label>
      </div>

      <div className="rounded-xl border border-zinc-200/80 dark:border-white/[0.08] bg-zinc-50/60 dark:bg-white/[0.02] p-3.5 space-y-3.5">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label
              htmlFor="imagegen-backend"
              className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-400 mb-1"
            >
              Image Backend
            </label>
            <select
              id="imagegen-backend"
              data-testid="settings-imagegen-backend-select"
              value={cfg.backend}
              onChange={(e) => handleBackendChange(e.target.value as ImageGenBackendKind)}
              className="w-full rounded-lg border border-zinc-200 dark:border-white/[0.1] bg-white dark:bg-[#141417] px-2.5 py-1.5 text-xs text-zinc-900 dark:text-zinc-100 focus:outline-none focus:ring-1 focus:ring-zinc-400"
            >
              {BACKEND_OPTIONS.map((opt) => (
                <option key={opt.id} value={opt.id}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          {cfg.backend === 'cloud' ? (
            <div>
              <label
                htmlFor="imagegen-cloud-provider"
                className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-400 mb-1"
              >
                Cloud Image Provider
              </label>
              <select
                id="imagegen-cloud-provider"
                data-testid="settings-imagegen-cloud-provider-select"
                value={cfg.cloudProvider}
                onChange={(e) =>
                  handleCloudProviderChange(e.target.value as ImageGenCloudProvider)
                }
                className="w-full rounded-lg border border-zinc-200 dark:border-white/[0.1] bg-white dark:bg-[#141417] px-2.5 py-1.5 text-xs text-zinc-900 dark:text-zinc-100 focus:outline-none focus:ring-1 focus:ring-zinc-400"
              >
                {IMAGE_GEN_CLOUD_PROVIDERS.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label} ({p.envVar})
                  </option>
                ))}
              </select>
            </div>
          ) : (
            <div>
              <label
                htmlFor="imagegen-endpoint"
                className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-400 mb-1"
              >
                Server URL
              </label>
              <input
                id="imagegen-endpoint"
                data-testid="settings-imagegen-endpoint-input"
                type="text"
                value={endpointDraft}
                onChange={(e) => setEndpointDraft(e.target.value)}
                onBlur={() => {
                  const trimmed = endpointDraft.trim();
                  const nextEndpoint = trimmed || defaultEndpointForImageBackend(cfg.backend);
                  setEndpointDraft(nextEndpoint);
                  if (nextEndpoint !== cfg.endpoint) {
                    patch({ endpoint: nextEndpoint });
                  }
                }}
                placeholder={defaultEndpointForImageBackend(cfg.backend)}
                className="w-full rounded-lg border border-zinc-200 dark:border-white/[0.1] bg-white dark:bg-[#141417] px-2.5 py-1.5 text-xs font-mono text-zinc-900 dark:text-zinc-100 focus:outline-none focus:ring-1 focus:ring-zinc-400"
              />
            </div>
          )}
        </div>

        {cfg.backend === 'cloud' && cfg.cloudProvider === 'custom_cloud' && (
          <div>
            <label
              htmlFor="imagegen-custom-cloud-url"
              className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-400 mb-1"
            >
              Custom Cloud HTTPS Base URL
            </label>
            <input
              id="imagegen-custom-cloud-url"
              data-testid="settings-imagegen-custom-cloud-url"
              type="text"
              value={endpointDraft}
              onChange={(e) => setEndpointDraft(e.target.value)}
              onBlur={() => {
                const trimmed = endpointDraft.trim();
                setEndpointDraft(trimmed);
                if (trimmed !== cfg.endpoint) {
                  patch({ endpoint: trimmed });
                }
              }}
              placeholder="https://api.example.com/v1"
              className="w-full rounded-lg border border-zinc-200 dark:border-white/[0.1] bg-white dark:bg-[#141417] px-2.5 py-1.5 text-xs font-mono text-zinc-900 dark:text-zinc-100 focus:outline-none focus:ring-1 focus:ring-zinc-400"
            />
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div className="sm:col-span-2">
            <div className="flex items-center justify-between mb-1">
              <label
                htmlFor="imagegen-model"
                className="text-[11px] font-medium text-zinc-600 dark:text-zinc-400"
              >
                Model / Checkpoint
              </label>
              <button
                type="button"
                data-testid="settings-imagegen-refresh-models-btn"
                onClick={handleRefreshModels}
                disabled={loadingModels}
                className="inline-flex items-center gap-1 text-[11px] text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100 disabled:opacity-50 cursor-pointer"
              >
                {loadingModels ? (
                  <Loader2 className="w-3 h-3 animate-spin" />
                ) : (
                  <RefreshCw className="w-3 h-3" />
                )}
                <span>Refresh models</span>
              </button>
            </div>
            <input
              id="imagegen-model"
              data-testid="settings-imagegen-model-input"
              list="imagegen-model-suggestions"
              type="text"
              value={modelDraft}
              onChange={(e) => setModelDraft(e.target.value)}
              onBlur={() => {
                const trimmed = modelDraft.trim();
                setModelDraft(trimmed);
                if (trimmed !== cfg.model) {
                  patch({ model: trimmed });
                }
              }}
              placeholder={
                cfg.backend === 'cloud'
                  ? activeCloudMeta?.defaultModel || 'gemini-3.1-flash-lite-image'
                  : 'Leave blank to use active/first checkpoint'
              }
              className="w-full rounded-lg border border-zinc-200 dark:border-white/[0.1] bg-white dark:bg-[#141417] px-2.5 py-1.5 text-xs font-mono text-zinc-900 dark:text-zinc-100 focus:outline-none focus:ring-1 focus:ring-zinc-400"
            />
            {modelSuggestions.length > 0 && (
              <datalist id="imagegen-model-suggestions">
                {modelSuggestions.map((m) => (
                  <option key={m} value={m} />
                ))}
              </datalist>
            )}
            {modelsError && (
              <p className="mt-1 text-[11px] text-amber-600 dark:text-amber-400">{modelsError}</p>
            )}
          </div>

          <div>
            <label
              htmlFor="imagegen-aspect"
              className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-400 mb-1"
            >
              Aspect Ratio
            </label>
            <select
              id="imagegen-aspect"
              data-testid="settings-imagegen-aspect-select"
              value={cfg.aspectRatio}
              onChange={(e) =>
                patch({
                  aspectRatio: e.target.value as ImageGenAspectRatio,
                  size: '',
                })
              }
              className="w-full rounded-lg border border-zinc-200 dark:border-white/[0.1] bg-white dark:bg-[#141417] px-2.5 py-1.5 text-xs font-mono text-zinc-900 dark:text-zinc-100 focus:outline-none focus:ring-1 focus:ring-zinc-400"
            >
              {IMAGE_GEN_ASPECT_RATIOS.map((ratio) => (
                <option key={ratio} value={ratio}>
                  {ratio}
                </option>
              ))}
            </select>
          </div>
        </div>

        {(cfg.backend === 'comfyui' || cfg.backend === 'a1111') && (
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label
                htmlFor="imagegen-steps"
                className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-400 mb-1"
              >
                Sampling Steps
              </label>
              <input
                id="imagegen-steps"
                data-testid="settings-imagegen-steps-input"
                type="number"
                min={1}
                max={100}
                value={cfg.steps}
                onChange={(e) => patch({ steps: Number(e.target.value) || 20 })}
                className="w-full rounded-lg border border-zinc-200 dark:border-white/[0.1] bg-white dark:bg-[#141417] px-2.5 py-1.5 text-xs font-mono tabular-nums text-zinc-900 dark:text-zinc-100 focus:outline-none focus:ring-1 focus:ring-zinc-400"
              />
            </div>
            <div className="sm:col-span-2">
              <label
                htmlFor="imagegen-negative"
                className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-400 mb-1"
              >
                Default Negative Prompt (optional)
              </label>
              <input
                id="imagegen-negative"
                data-testid="settings-imagegen-negative-input"
                type="text"
                value={negativePromptDraft}
                onChange={(e) => setNegativePromptDraft(e.target.value)}
                onBlur={() => {
                  const trimmed = negativePromptDraft.trim();
                  setNegativePromptDraft(trimmed);
                  if (trimmed !== cfg.negativePrompt) {
                    patch({ negativePrompt: trimmed });
                  }
                }}
                placeholder="blurry, low quality, watermark"
                className="w-full rounded-lg border border-zinc-200 dark:border-white/[0.1] bg-white dark:bg-[#141417] px-2.5 py-1.5 text-xs text-zinc-900 dark:text-zinc-100 focus:outline-none focus:ring-1 focus:ring-zinc-400"
              />
            </div>
          </div>
        )}

        {cfg.backend === 'comfyui' && (
          <div>
            <label
              htmlFor="imagegen-comfy-workflow"
              className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-400 mb-1"
            >
              Custom ComfyUI API Workflow JSON (optional)
            </label>
            <textarea
              id="imagegen-comfy-workflow"
              data-testid="settings-imagegen-comfy-workflow"
              rows={3}
              value={cfg.comfyWorkflowJson}
              onChange={(e) => patch({ comfyWorkflowJson: e.target.value })}
              placeholder='Leave blank for default txt2img graph, or paste ComfyUI API JSON using __FOUNDRY_PROMPT__, __FOUNDRY_NEGATIVE__, __FOUNDRY_WIDTH__, __FOUNDRY_HEIGHT__, __FOUNDRY_STEPS__, __FOUNDRY_SEED__, __FOUNDRY_MODEL__.'
              className="w-full rounded-lg border border-zinc-200 dark:border-white/[0.1] bg-white dark:bg-[#141417] px-2.5 py-1.5 text-[11px] font-mono text-zinc-900 dark:text-zinc-100 focus:outline-none focus:ring-1 focus:ring-zinc-400"
            />
          </div>
        )}

        {cfg.backend === 'cloud' && (
          <p
            data-testid="settings-imagegen-cloud-note"
            className="text-[11px] text-zinc-500 dark:text-zinc-400 leading-relaxed flex items-start gap-1.5"
          >
            <Sparkles className="w-3.5 h-3.5 shrink-0 mt-0.5 text-zinc-400" />
            <span>{UNSUPPORTED_CLOUD_IMAGE_PROVIDERS_NOTE}</span>
          </p>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          <button
            type="button"
            data-testid="settings-imagegen-test-btn"
            onClick={handleTestConnection}
            disabled={testing}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-zinc-200 dark:border-white/[0.12] bg-white dark:bg-white/[0.04] hover:bg-zinc-100 dark:hover:bg-white/[0.08] text-xs font-medium text-zinc-800 dark:text-zinc-200 disabled:opacity-50 cursor-pointer transition-colors"
          >
            {testing ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Check className="w-3.5 h-3.5" />
            )}
            <span>Test Connection</span>
          </button>

          {health && (
            <span
              data-testid="settings-imagegen-health-status"
              className={`text-[11px] font-mono ${
                health.ok
                  ? 'text-emerald-600 dark:text-emerald-400'
                  : 'text-amber-600 dark:text-amber-400'
              }`}
            >
              {health.detail}
              {typeof health.latencyMs === 'number' ? ` · ${health.latencyMs}ms` : ''}
            </span>
          )}
        </div>
      </div>
    </section>
  );
};
