import { describe, expect, test } from 'vitest';

import { isDefaultQuickCommand, resolveDefaultQuickCommandPrompt } from './agentQuickCommands';

describe('agent quick command defaults', () => {
  test('prefers the explicitly marked default prompt', () => {
    expect(resolveDefaultQuickCommandPrompt([
      { prompt: 'first question', isDefault: null },
      { prompt: 'default question', isDefault: true },
    ])).toBe('default question');
  });

  test('uses the first valid prompt when the backend does not mark a default', () => {
    expect(resolveDefaultQuickCommandPrompt([
      { prompt: '  ' , isDefault: null },
      { prompt: ' actual question ', isDefault: null },
    ])).toBe('actual question');
  });

  test('accepts legacy numeric and snake-case default values', () => {
    expect(isDefaultQuickCommand({ isDefault: 1 })).toBe(true);
    expect(isDefaultQuickCommand({ is_default: '1' })).toBe(true);
  });
});
