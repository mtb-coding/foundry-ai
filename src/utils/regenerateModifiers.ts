export type RegenerateModifierId = 'shorter' | 'more_detailed' | 'simpler';

export interface RegenerateModifierOption {
  id: RegenerateModifierId;
  label: string;
  description: string;
  instruction: string;
}

export const REGENERATE_MODIFIERS: readonly RegenerateModifierOption[] = [
  {
    id: 'shorter',
    label: 'Shorter',
    description: 'Tighter and more direct',
    instruction:
      'Regenerate your response so it is noticeably shorter, tighter, and more direct. Keep the essential answer and accuracy, cut filler, and avoid unnecessary preamble.',
  },
  {
    id: 'more_detailed',
    label: 'More detailed',
    description: 'Deeper explanation & examples',
    instruction:
      'Regenerate your response with deeper detail, clearer reasoning, concrete examples, and helpful edge-case coverage while staying well-structured.',
  },
  {
    id: 'simpler',
    label: 'Simpler',
    description: 'Plain language, less jargon',
    instruction:
      'Regenerate your response in simpler, clearer plain language. Minimize jargon, break ideas into easy-to-follow steps, and make it immediately approachable.',
  },
] as const;

export function getRegenerateModifier(
  id: RegenerateModifierId | undefined
): RegenerateModifierOption | null {
  if (!id) return null;
  return REGENERATE_MODIFIERS.find((m) => m.id === id) || null;
}

export function buildRegenerateModifierInstruction(
  id: RegenerateModifierId | undefined
): string {
  const mod = getRegenerateModifier(id);
  if (!mod) return '';
  return `<response_style_override mode="${mod.id}">\n${mod.instruction}\n</response_style_override>`;
}

/**
 * Deterministic modifier transform used only in offline Demo Mode so regenerate
 * modifiers produce visibly distinct outputs without a live Ollama server.
 */
export function applyDemoRegenerateModifier(
  text: string,
  id: RegenerateModifierId | undefined
): string {
  const mod = getRegenerateModifier(id);
  if (!mod) return text;

  const trimmed = text.trim();
  if (!trimmed) return text;

  if (mod.id === 'shorter') {
    const paragraphs = trimmed.split(/\n{2,}/);
    const first = paragraphs[0] || trimmed;
    const compact = first.length > 260 ? `${first.slice(0, 257).trimEnd()}...` : first;
    return `${compact}\n\n*(Concise version)*`;
  }

  if (mod.id === 'simpler') {
    return `Here is the plain-language version:\n\n${trimmed}`;
  }

  return `${trimmed}\n\n### Additional Detail\n- **Why it works:** Each step is isolated so you can test and iterate independently.\n- **Next consideration:** Verify edge cases and performance once the core flow is in place.`;
}
