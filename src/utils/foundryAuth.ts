export function foundryAuthHeaders(): Record<string, string> {
  if (typeof document === 'undefined') return {};
  const token = document
    .querySelector('meta[name="foundry-token"]')
    ?.getAttribute('content')
    ?.trim();
  return token ? { 'X-Foundry-Token': token } : {};
}
