/**
 * Browsers offer `navigator.clipboard` only on HTTPS and localhost. This keeps the Copy buttons
 * working when Foundry is opened from another device over plain HTTP.
 */
function copyWithSelection(text: string): Promise<void> {
  const area = document.createElement('textarea');
  area.value = text;
  area.setAttribute('readonly', '');
  area.style.cssText = 'position:fixed;top:0;left:0;opacity:0';
  const focused = document.activeElement;
  document.body.appendChild(area);
  area.select();
  const copied = document.execCommand('copy');
  area.remove();
  if (focused instanceof HTMLElement) focused.focus();
  return copied ? Promise.resolve() : Promise.reject(new Error('Copying is not available.'));
}

if (typeof navigator !== 'undefined' && !navigator.clipboard) {
  Object.defineProperty(navigator, 'clipboard', { value: { writeText: copyWithSelection } });
}
