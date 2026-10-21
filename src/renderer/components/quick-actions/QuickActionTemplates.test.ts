import { readFileSync } from 'node:fs';

import { expect, test } from 'vitest';

import type { QuickActionsI18n } from '../../types/quickAction';

const templates: QuickActionsI18n = JSON.parse(readFileSync(new URL('../../../../public/quick-actions-i18n.json', import.meta.url), 'utf8'));

test.each(['zh', 'en'] as const)('built-in %s templates do not insert an empty line after the opening sentence', (language) => {
  const prompts = Object.values(templates[language]).flatMap(action => Object.values(action.prompts ?? {}));
  expect(prompts).toHaveLength(16);
  for (const { prompt } of prompts) {
    expect(prompt).not.toMatch(/^[^\n]*\n\s*\n/);
    expect(prompt.split('\n')[1].trim()).not.toBe('');
  }
});

test.each(['zh', 'en'] as const)('template compaction preserves later paragraph breaks and numbered items in %s', (language) => {
  const training = templates[language].pptx.prompts['pptx-training'].prompt;
  expect(training).toContain('\n1. ');
  expect(training).toContain('\n7. ');
  expect(training).toMatch(/\n\n[^\n]+$/);
});
