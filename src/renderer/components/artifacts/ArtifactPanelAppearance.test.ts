import { readFileSync } from 'node:fs';

import { expect, test } from 'vitest';

const source = readFileSync(new URL('./ArtifactPanel.tsx', import.meta.url), 'utf8');

test('artifact title header keeps 24px left padding and 12px action padding', () => {
  expect(source).toContain('h-10 flex items-center gap-2 border-b border-border pl-6 pr-3 shrink-0');
  expect(source).not.toContain('h-10 flex items-center gap-2 px-3 border-b border-border shrink-0');
});
