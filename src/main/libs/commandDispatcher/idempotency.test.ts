import { beforeEach, describe, expect, test } from 'vitest';

import { clearProcessedCommands, isProcessedCommand } from './idempotency';

describe('isProcessedCommand', () => {
  beforeEach(() => {
    clearProcessedCommands();
  });

  test('first sighting returns false, repeats return true', () => {
    expect(isProcessedCommand('cmd-1')).toBe(false);
    expect(isProcessedCommand('cmd-1')).toBe(true);
    expect(isProcessedCommand('cmd-1')).toBe(true);
  });

  test('different command ids are independent', () => {
    expect(isProcessedCommand('cmd-1')).toBe(false);
    expect(isProcessedCommand('cmd-2')).toBe(false);
    expect(isProcessedCommand('cmd-1')).toBe(true);
  });

  test('evicts the oldest entry beyond 1000 entries', () => {
    for (let i = 0; i < 1_000; i++) {
      isProcessedCommand(`cmd-${i}`);
    }
    expect(isProcessedCommand('cmd-0')).toBe(true);
    // Pushing one more evicts cmd-0 from the cache.
    isProcessedCommand('cmd-1000');
    expect(isProcessedCommand('cmd-0')).toBe(false);
    expect(isProcessedCommand('cmd-999')).toBe(true);
  });
});
