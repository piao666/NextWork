import { readFileSync } from 'node:fs';
import path from 'node:path';

import { expect, test } from 'vitest';

test('only the home footer has a background, not the conversation footer', () => {
  const source = readFileSync(path.resolve('src/renderer/components/cowork/CoworkPromptInput.tsx'), 'utf8');
  const home = readFileSync(path.resolve('src/renderer/components/cowork/CoworkHomePromptView.tsx'), 'utf8');
  const sharedClass = home.match(/const LARGE_PROMPT_CONTEXT_FOOTER_CLASS = '([^']+)'/)?.[1];
  expect(sharedClass).toBeDefined();
  expect(sharedClass).not.toContain('bg-');
  expect(source).toContain('h-[50px] shrink-0 rounded-b-2xl pl-[26px] pr-4 grid grid-cols-[minmax(0,1fr)_auto] items-center bg-transparent');
  expect(home).toContain('flex flex-wrap items-center gap-1 bg-[#F3F4F6] dark:bg-white/[0.05]');
  expect(home.match(/data-skin-prompt-context-footer="true"/g)).toHaveLength(1);
});
