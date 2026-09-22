import { describe, expect, test } from 'vitest';

import {
  isTextEditingSafeShortcut,
  matchesShortcut,
  matchesShortcutWhileEditing,
} from './shortcuts';

describe('isTextEditingSafeShortcut', () => {
  test('returns false for empty or missing bindings', () => {
    expect(isTextEditingSafeShortcut(undefined)).toBe(false);
    expect(isTextEditingSafeShortcut('')).toBe(false);
  });

  test('accepts bindings carrying a Cmd/Ctrl modifier', () => {
    expect(isTextEditingSafeShortcut('CommandOrControl+Shift+H')).toBe(true);
    expect(isTextEditingSafeShortcut('CommandOrControl+/')).toBe(true);
    expect(isTextEditingSafeShortcut('Ctrl+Alt+H')).toBe(true);
    expect(isTextEditingSafeShortcut('Cmd+K')).toBe(true);
  });

  test('rejects bindings that plain typing could produce', () => {
    expect(isTextEditingSafeShortcut('Enter')).toBe(false);
    expect(isTextEditingSafeShortcut('Shift+H')).toBe(false);
    // Alt alone is unsafe: Option+key inserts special characters on macOS.
    expect(isTextEditingSafeShortcut('Alt+H')).toBe(false);
  });
});

describe('matchesShortcut', () => {
  test('does not trigger Ctrl+Alt shortcuts while Windows AltGr is composing text', () => {
    const event = {
      key: 'e',
      ctrlKey: true,
      altKey: true,
      metaKey: false,
      shiftKey: false,
      getModifierState: (modifier: string) => modifier === 'AltGraph',
    } as unknown as KeyboardEvent;

    expect(matchesShortcut(event, 'Ctrl+Alt+E')).toBe(false);
  });
});

describe('matchesShortcutWhileEditing', () => {
  test('allows the default stop shortcut while a text field is focused', () => {
    const event = {
      key: '.',
      code: 'Period',
      ctrlKey: true,
      altKey: false,
      metaKey: false,
      shiftKey: false,
      getModifierState: () => false,
    } as unknown as KeyboardEvent;

    expect(matchesShortcutWhileEditing(event, 'CommandOrControl+.')).toBe(true);
  });

  test('rejects plain typing shortcuts and non-matching modified keys', () => {
    const plainEvent = {
      key: '.',
      code: 'Period',
      ctrlKey: false,
      altKey: false,
      metaKey: false,
      shiftKey: false,
      getModifierState: () => false,
    } as unknown as KeyboardEvent;
    const modifiedEvent = {
      ...plainEvent,
      key: ',',
      code: 'Comma',
      ctrlKey: true,
    } as unknown as KeyboardEvent;

    expect(matchesShortcutWhileEditing(plainEvent, '.')).toBe(false);
    expect(matchesShortcutWhileEditing(modifiedEvent, 'CommandOrControl+.')).toBe(false);
  });
});
