import { readFileSync } from 'node:fs';

import { expect, test } from 'vitest';

const source = readFileSync(new URL('./AssistantTurnBlock.tsx', import.meta.url), 'utf8');

test('keeps 16px group gaps and 10px process-item gaps', () => {
  expect(source).toContain('className="mt-4 flex items-center gap-2 text-[15px]');
  expect(source).toContain("flex flex-col gap-[10px]${headerAgent ? ' mt-4' : ''}");
  expect(source).not.toContain("headerAgent ? ' mt-[10px]' : ''");
});
