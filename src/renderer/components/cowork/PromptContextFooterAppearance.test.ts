import { readFileSync } from 'node:fs';

import { expect, test } from 'vitest';

const source = readFileSync(new URL('./CoworkPromptInput.tsx', import.meta.url), 'utf8');
const footer = source.slice(source.indexOf('data-skin-prompt-context-footer="true"'), source.indexOf("{i18nService.t('aiGeneratedDisclaimer')}", source.indexOf('data-skin-prompt-context-footer="true"')));

test.each(['showFolderMenu', 'showAgentMenu'])('footer arrow follows %s with a rotation transition', (state) => {
  expect(footer).toContain(`transition-transform duration-200 \${${state} ? 'rotate-180' : ''}`);
  expect(footer).toContain(`aria-expanded={${state}}`);
});

test('folder and agent triggers share the media picker hover background and horizontal padding', () => {
  const triggers = footer.slice(0, footer.indexOf('{showAgentMenu && ('));
  expect(triggers.match(/hover:bg-surface-raised/g)).toHaveLength(2);
  expect(triggers.match(/rounded-lg px-2/g)).toHaveLength(2);
  expect(triggers).not.toContain('bg-background/80');
});

test('agent selection uses the same checkmark and reserved icon slot as chat models', () => {
  expect(footer).toContain('{isSelectedAgent && <ModelSelectionCheckIcon />}');
  expect(footer).toContain('flex h-4 w-4 shrink-0 items-center justify-center');
  expect(footer).toContain('aria-pressed={isSelectedAgent}');
  expect(footer).not.toContain('<CheckIcon');
});
