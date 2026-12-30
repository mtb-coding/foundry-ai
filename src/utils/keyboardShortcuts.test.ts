import test from 'node:test';
import assert from 'node:assert/strict';
import {
  KEYBOARD_SHORTCUTS,
  formatShortcutBadge,
  formatShortcutKeys,
  matchGlobalShortcut,
} from './keyboardShortcuts';

const BASE_CTX = {
  isEditableTarget: false,
  modalOpen: false,
  shortcutsOpen: false,
  isVoiceView: false,
};

test('formatShortcutKeys and formatShortcutBadge adapt to Mac and non-Mac platforms', () => {
  assert.deepEqual(formatShortcutKeys(['Mod', 'Shift', 'O'], true), ['⌘', '⇧', 'O']);
  assert.deepEqual(formatShortcutKeys(['Mod', 'Shift', 'O'], false), ['Ctrl', 'Shift', 'O']);
  assert.deepEqual(formatShortcutKeys(['Alt', 'N'], true), ['⌥', 'N']);
  assert.equal(formatShortcutBadge(['Mod', 'K'], true), '⌘K');
  assert.equal(formatShortcutBadge(['Mod', 'K'], false), 'Ctrl+K');
  assert.ok(KEYBOARD_SHORTCUTS.length >= 10);
});

test('matchGlobalShortcut matches every global binding cleanly', () => {
  assert.equal(
    matchGlobalShortcut({ key: 'k', metaKey: true, ctrlKey: false, altKey: false, shiftKey: false }, BASE_CTX),
    'command_palette'
  );
  assert.equal(
    matchGlobalShortcut({ key: 'F', metaKey: false, ctrlKey: true, altKey: false, shiftKey: true }, BASE_CTX),
    'in_chat_search'
  );
  assert.equal(
    matchGlobalShortcut({ key: 'O', metaKey: true, ctrlKey: false, altKey: false, shiftKey: true }, BASE_CTX),
    'toggle_outline'
  );
  assert.equal(
    matchGlobalShortcut({ key: 'b', metaKey: false, ctrlKey: true, altKey: false, shiftKey: false }, BASE_CTX),
    'toggle_sidebar'
  );
  assert.equal(
    matchGlobalShortcut({ key: ',', metaKey: true, ctrlKey: false, altKey: false, shiftKey: false }, BASE_CTX),
    'open_settings'
  );
  assert.equal(
    matchGlobalShortcut({ key: 'j', metaKey: false, ctrlKey: true, altKey: false, shiftKey: false }, BASE_CTX),
    'toggle_studio'
  );
  assert.equal(
    matchGlobalShortcut({ key: 'n', metaKey: false, ctrlKey: false, altKey: true, shiftKey: false }, BASE_CTX),
    'new_session'
  );
  assert.equal(
    matchGlobalShortcut({ key: '/', metaKey: true, ctrlKey: false, altKey: false, shiftKey: false }, BASE_CTX),
    'shortcuts_help'
  );
  assert.equal(
    matchGlobalShortcut({ key: '?', metaKey: false, ctrlKey: false, altKey: false, shiftKey: true }, BASE_CTX),
    'shortcuts_help'
  );
});

test('matchGlobalShortcut respects repeat, modal locks, editable targets, and voice mode', () => {
  assert.equal(
    matchGlobalShortcut({ key: 'b', metaKey: true, ctrlKey: false, altKey: false, shiftKey: false, repeat: true }, BASE_CTX),
    null
  );

  // Command palette stays accessible even over modals
  assert.equal(
    matchGlobalShortcut(
      { key: 'k', metaKey: true, ctrlKey: false, altKey: false, shiftKey: false },
      { ...BASE_CTX, modalOpen: true }
    ),
    'command_palette'
  );

  // Mod+/ closes shortcuts modal when shortcutsOpen=true, but is blocked by other modals
  assert.equal(
    matchGlobalShortcut(
      { key: '/', metaKey: true, ctrlKey: false, altKey: false, shiftKey: false },
      { ...BASE_CTX, shortcutsOpen: true }
    ),
    'shortcuts_help'
  );
  assert.equal(
    matchGlobalShortcut(
      { key: '/', metaKey: true, ctrlKey: false, altKey: false, shiftKey: false },
      { ...BASE_CTX, modalOpen: true }
    ),
    null
  );

  // Other shortcuts are blocked while modal or shortcuts sheet is open
  assert.equal(
    matchGlobalShortcut(
      { key: 'j', metaKey: true, ctrlKey: false, altKey: false, shiftKey: false },
      { ...BASE_CTX, modalOpen: true }
    ),
    null
  );
  assert.equal(
    matchGlobalShortcut(
      { key: 'b', metaKey: true, ctrlKey: false, altKey: false, shiftKey: false },
      { ...BASE_CTX, shortcutsOpen: true }
    ),
    null
  );

  // Bare '?' is ignored in inputs and voice view
  assert.equal(
    matchGlobalShortcut(
      { key: '?', metaKey: false, ctrlKey: false, altKey: false, shiftKey: true },
      { ...BASE_CTX, isEditableTarget: true }
    ),
    null
  );
  assert.equal(
    matchGlobalShortcut(
      { key: '?', metaKey: false, ctrlKey: false, altKey: false, shiftKey: true },
      { ...BASE_CTX, isVoiceView: true }
    ),
    null
  );
});
