export type ShortcutActionId =
  | 'command_palette'
  | 'in_chat_search'
  | 'new_session'
  | 'toggle_sidebar'
  | 'open_settings'
  | 'toggle_studio'
  | 'toggle_outline'
  | 'shortcuts_help';

export interface ShortcutDefinition {
  id: string;
  actionId?: ShortcutActionId;
  category: 'Navigation' | 'Chat & Composer' | 'Workspace & Studio' | 'Voice Mode';
  label: string;
  description: string;
  keys: readonly string[];
}

export const KEYBOARD_SHORTCUTS: readonly ShortcutDefinition[] = [
  {
    id: 'nav-palette',
    actionId: 'command_palette',
    category: 'Navigation',
    label: 'Command palette',
    description: 'Search actions, models, themes, files, and sessions',
    keys: ['Mod', 'K'],
  },
  {
    id: 'nav-sidebar',
    actionId: 'toggle_sidebar',
    category: 'Navigation',
    label: 'Toggle sidebar',
    description: 'Show or collapse the sessions sidebar',
    keys: ['Mod', 'B'],
  },
  {
    id: 'nav-new-session',
    actionId: 'new_session',
    category: 'Navigation',
    label: 'New chat',
    description: 'Start a fresh conversation',
    keys: ['Alt', 'N'],
  },
  {
    id: 'nav-settings',
    actionId: 'open_settings',
    category: 'Navigation',
    label: 'Open settings',
    description: 'Open Engine, Voice, Appearance, and Agent settings',
    keys: ['Mod', ','],
  },
  {
    id: 'nav-shortcuts',
    actionId: 'shortcuts_help',
    category: 'Navigation',
    label: 'Keyboard shortcuts',
    description: 'Toggle this shortcuts reference (or press ? outside inputs)',
    keys: ['Mod', '/'],
  },
  {
    id: 'chat-search',
    actionId: 'in_chat_search',
    category: 'Chat & Composer',
    label: 'Find in conversation',
    description: 'Search messages inside the active chat',
    keys: ['Mod', 'Shift', 'F'],
  },
  {
    id: 'chat-outline',
    actionId: 'toggle_outline',
    category: 'Chat & Composer',
    label: 'Toggle conversation outline',
    description: 'Pin or collapse the right-hand turn jump rail',
    keys: ['Mod', 'Shift', 'O'],
  },
  {
    id: 'chat-send',
    category: 'Chat & Composer',
    label: 'Send message / steer',
    description: 'Submit prompt, or steer an active agent turn',
    keys: ['Enter'],
  },
  {
    id: 'chat-newline',
    category: 'Chat & Composer',
    label: 'New line',
    description: 'Insert a newline inside the composer',
    keys: ['Shift', 'Enter'],
  },
  {
    id: 'chat-steer',
    category: 'Chat & Composer',
    label: 'Steer active turn',
    description: 'Inject a steering note into the running agent step',
    keys: ['Mod', 'Enter'],
  },
  {
    id: 'studio-toggle',
    actionId: 'toggle_studio',
    category: 'Workspace & Studio',
    label: 'Toggle Studio pane',
    description: 'Switch between chat-only and split workbench layout',
    keys: ['Mod', 'J'],
  },
  {
    id: 'studio-mention',
    category: 'Workspace & Studio',
    label: 'Mention file',
    description: 'Fuzzy-search and attach a workspace file in the composer',
    keys: ['@'],
  },
  {
    id: 'studio-slash',
    category: 'Workspace & Studio',
    label: 'Slash commands & skills',
    description: 'Switch modes or invoke a SKILL.md playbook',
    keys: ['/'],
  },
  {
    id: 'voice-ptt',
    category: 'Voice Mode',
    label: 'Talk / pause mic',
    description: 'Start or stop listening (or hold in push-to-talk mode)',
    keys: ['Space'],
  },
  {
    id: 'voice-mute',
    category: 'Voice Mode',
    label: 'Toggle mute',
    description: 'Mute or unmute microphone input in Voice Chat',
    keys: ['M'],
  },
  {
    id: 'voice-interrupt',
    category: 'Voice Mode',
    label: 'Stop / exit overlay',
    description: 'Stop active reply or close the active modal/menu',
    keys: ['Esc'],
  },
] as const;

export function formatShortcutKeys(keys: readonly string[], isMac: boolean): string[] {
  return keys.map((token) => {
    if (token === 'Mod') return isMac ? '⌘' : 'Ctrl';
    if (token === 'Alt') return isMac ? '⌥' : 'Alt';
    if (token === 'Shift') return isMac ? '⇧' : 'Shift';
    return token;
  });
}

export function formatShortcutBadge(keys: readonly string[], isMac: boolean): string {
  const parts = formatShortcutKeys(keys, isMac);
  return isMac ? parts.join('') : parts.join('+');
}

export function detectIsMac(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent || '');
}

export interface GlobalShortcutEventLike {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  repeat?: boolean;
}

export interface GlobalShortcutContext {
  isEditableTarget: boolean;
  modalOpen: boolean;
  shortcutsOpen: boolean;
  isVoiceView: boolean;
}

/**
 * Pure matcher for Foundry's global keyboard shortcuts.
 * Returns null when the event should be ignored (repeats, modal locks, or typing '?').
 */
export function matchGlobalShortcut(
  event: GlobalShortcutEventLike,
  ctx: GlobalShortcutContext
): ShortcutActionId | null {
  if (event.repeat) return null;

  const mod = event.metaKey || event.ctrlKey;
  const keyLower = event.key.toLowerCase();

  // Always allow Command Palette via Mod+K
  if (mod && !event.altKey && !event.shiftKey && keyLower === 'k') {
    return 'command_palette';
  }

  // Allow Mod+/ to toggle the shortcuts modal open/closed unless another modal is open
  if (mod && !event.altKey && !event.shiftKey && event.key === '/') {
    if (ctx.modalOpen) return null;
    return 'shortcuts_help';
  }

  // Block all other global shortcuts while any modal is open
  if (ctx.modalOpen || ctx.shortcutsOpen) {
    return null;
  }

  // Mod+Shift+F -> Find in conversation
  if (mod && !event.altKey && event.shiftKey && keyLower === 'f') {
    return 'in_chat_search';
  }

  // Mod+Shift+O -> Toggle conversation outline rail
  if (mod && !event.altKey && event.shiftKey && keyLower === 'o') {
    return 'toggle_outline';
  }

  // Mod+B -> Toggle sidebar
  if (mod && !event.altKey && !event.shiftKey && keyLower === 'b') {
    return 'toggle_sidebar';
  }

  // Mod+, -> Open settings
  if (mod && !event.altKey && !event.shiftKey && event.key === ',') {
    return 'open_settings';
  }

  // Mod+J -> Toggle Studio split pane
  if (mod && !event.altKey && !event.shiftKey && keyLower === 'j') {
    return 'toggle_studio';
  }

  // Alt+N -> New chat (avoids browser-reserved Mod+N new-window shortcut)
  if (!mod && event.altKey && !event.shiftKey && keyLower === 'n') {
    return 'new_session';
  }

  // Bare '?' -> Shortcuts modal when not typing and not in Voice Mode
  if (!mod && !event.altKey && event.key === '?' && !ctx.isEditableTarget && !ctx.isVoiceView) {
    return 'shortcuts_help';
  }

  return null;
}
