export type StudioThemePresetId = 'warm' | 'nordic' | 'forest' | 'classic';

export interface StudioThemePreset {
  id: StudioThemePresetId;
  name: string;
  tagline: string;
  darkSwatches: [string, string, string];
  lightSwatches: [string, string, string];
}

export const STORAGE_THEME_PRESET_KEY = 'foundry_theme_preset_v1';

export const STUDIO_THEME_PRESETS: readonly StudioThemePreset[] = [
  {
    id: 'warm',
    name: 'Warm Studio',
    tagline: 'Charcoal & sunlit paper',
    darkSwatches: ['#131210', '#1D1B18', '#E08A4F'],
    lightSwatches: ['#EFEAE2', '#FFFDF9', '#B85D24'],
  },
  {
    id: 'nordic',
    name: 'Nordic Slate',
    tagline: 'Fjord slate & mineral light',
    darkSwatches: ['#0B0F15', '#161D28', '#5B9BF8'],
    lightSwatches: ['#EBF0F7', '#FFFFFF', '#2563EB'],
  },
  {
    id: 'forest',
    name: 'Botanical Ink',
    tagline: 'Pine ink & sage paper',
    darkSwatches: ['#0C110E', '#18201B', '#4FAF82'],
    lightSwatches: ['#E9EFEA', '#FCFDFC', '#257A54'],
  },
  {
    id: 'classic',
    name: 'Classic Monochrome',
    tagline: 'Original neutral Foundry',
    darkSwatches: ['#0B0B0D', '#18181B', '#3B82F6'],
    lightSwatches: ['#F4F4F5', '#FFFFFF', '#2563EB'],
  },
] as const;

const VALID_PRESET_IDS = new Set<string>(STUDIO_THEME_PRESETS.map((p) => p.id));

export function resolveStudioThemePreset(raw?: string | null): StudioThemePresetId {
  if (raw && VALID_PRESET_IDS.has(raw)) {
    return raw as StudioThemePresetId;
  }
  return 'warm';
}

export type ThemePreference = 'system' | 'dark' | 'light';

export function resolveThemePreference(raw?: string | null): ThemePreference {
  if (raw === 'light' || raw === 'dark' || raw === 'system') {
    return raw;
  }
  return 'dark';
}

export function resolveEffectiveTheme(
  preference: ThemePreference,
  systemPrefersDark: boolean
): 'dark' | 'light' {
  if (preference === 'system') {
    return systemPrefersDark ? 'dark' : 'light';
  }
  return preference;
}

export function getStudioThemePreset(id: StudioThemePresetId): StudioThemePreset {
  return STUDIO_THEME_PRESETS.find((p) => p.id === id) || STUDIO_THEME_PRESETS[0];
}

export interface TimeOfDayGreeting {
  salutation: string;
  promptLine: string;
}

/**
 * Returns a warm, time-aware greeting without relying on external user profile data.
 */
export function getTimeOfDayGreeting(date: Date = new Date()): TimeOfDayGreeting {
  const hour = date.getHours();
  if (hour >= 5 && hour < 12) {
    return {
      salutation: 'Good morning',
      promptLine: 'What would you like to work on?',
    };
  }
  if (hour >= 12 && hour < 17) {
    return {
      salutation: 'Good afternoon',
      promptLine: 'What are we building today?',
    };
  }
  if (hour >= 17 && hour < 22) {
    return {
      salutation: 'Good evening',
      promptLine: 'What can we explore tonight?',
    };
  }
  return {
    salutation: 'Working late',
    promptLine: 'What shall we tackle next?',
  };
}

export interface ModelFamilyMeta {
  family: string;
  monogram: string;
  badgeClass: string;
}

/**
 * Resolves a model identifier into a clean 2-letter geometric monogram and subtle tonal styling.
 */
export function getModelFamilyMeta(modelName?: string | null): ModelFamilyMeta {
  const normalized = (modelName || '').trim().toLowerCase();

  if (normalized.includes('gemma')) {
    return {
      family: 'Gemma',
      monogram: 'Gm',
      badgeClass:
        'bg-sky-500/12 text-sky-700 border-sky-500/25 dark:bg-sky-400/14 dark:text-sky-300 dark:border-sky-400/25',
    };
  }
  if (normalized.includes('gemini')) {
    return {
      family: 'Gemini',
      monogram: 'Ge',
      badgeClass:
        'bg-blue-500/12 text-blue-700 border-blue-500/25 dark:bg-blue-400/14 dark:text-blue-300 dark:border-blue-400/25',
    };
  }
  if (normalized.includes('qwen')) {
    return {
      family: 'Qwen',
      monogram: 'Qw',
      badgeClass:
        'bg-indigo-500/12 text-indigo-700 border-indigo-500/25 dark:bg-indigo-400/14 dark:text-indigo-300 dark:border-indigo-400/25',
    };
  }
  if (normalized.includes('claude')) {
    return {
      family: 'Claude',
      monogram: 'Cl',
      badgeClass:
        'bg-amber-500/14 text-amber-800 border-amber-500/25 dark:bg-amber-400/14 dark:text-amber-300 dark:border-amber-400/25',
    };
  }
  if (normalized.includes('llama')) {
    return {
      family: 'Llama',
      monogram: 'Ll',
      badgeClass:
        'bg-violet-500/12 text-violet-700 border-violet-500/25 dark:bg-violet-400/14 dark:text-violet-300 dark:border-violet-400/25',
    };
  }
  if (normalized.includes('deepseek')) {
    return {
      family: 'DeepSeek',
      monogram: 'Ds',
      badgeClass:
        'bg-cyan-500/12 text-cyan-700 border-cyan-500/25 dark:bg-cyan-400/14 dark:text-cyan-300 dark:border-cyan-400/25',
    };
  }
  if (normalized.includes('ornith')) {
    return {
      family: 'Ornith',
      monogram: 'Or',
      badgeClass:
        'bg-emerald-500/12 text-emerald-700 border-emerald-500/25 dark:bg-emerald-400/14 dark:text-emerald-300 dark:border-emerald-400/25',
    };
  }
  if (normalized.includes('mistral') || normalized.includes('mixtral') || normalized.includes('codestral')) {
    return {
      family: 'Mistral',
      monogram: 'Mi',
      badgeClass:
        'bg-orange-500/12 text-orange-700 border-orange-500/25 dark:bg-orange-400/14 dark:text-orange-300 dark:border-orange-400/25',
    };
  }
  if (normalized.includes('gpt') || normalized.includes('o1') || normalized.includes('o3') || normalized.includes('o4')) {
    return {
      family: 'OpenAI',
      monogram: 'Gp',
      badgeClass:
        'bg-teal-500/12 text-teal-700 border-teal-500/25 dark:bg-teal-400/14 dark:text-teal-300 dark:border-teal-400/25',
    };
  }
  if (normalized.includes('phi')) {
    return {
      family: 'Phi',
      monogram: 'Ph',
      badgeClass:
        'bg-rose-500/12 text-rose-700 border-rose-500/25 dark:bg-rose-400/14 dark:text-rose-300 dark:border-rose-400/25',
    };
  }
  if (normalized.includes('grok')) {
    return {
      family: 'Grok',
      monogram: 'Gk',
      badgeClass:
        'bg-zinc-500/14 text-zinc-700 border-zinc-500/25 dark:bg-zinc-400/14 dark:text-zinc-200 dark:border-zinc-400/25',
    };
  }

  // Fallback: derive clean 2-letter monogram from base name
  const cleaned = normalized
    .replace(/^[^/]+\//, '')
    .replace(/:.*$/, '')
    .replace(/[^a-z0-9]/g, '');
  const monogram = cleaned.length >= 2
    ? `${cleaned[0].toUpperCase()}${cleaned[1]}`
    : cleaned.length === 1
    ? cleaned[0].toUpperCase()
    : 'AI';

  return {
    family: 'Local',
    monogram,
    badgeClass:
      'bg-zinc-500/12 text-zinc-700 border-zinc-400/30 dark:bg-white/[0.08] dark:text-zinc-300 dark:border-white/[0.12]',
  };
}
