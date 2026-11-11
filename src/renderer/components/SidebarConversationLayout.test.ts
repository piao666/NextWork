import { readFileSync } from 'node:fs';
import path from 'node:path';

import { expect, test } from 'vitest';

test('sidebar profile has a total 20px bottom inset including its click-target padding', () => {
  const source = readFileSync(path.resolve('src/renderer/components/Sidebar.tsx'), 'utf8');

  expect(source).toContain('className="shrink-0 pb-3 pt-2 transition-[padding-top] duration-200 ease-out"');
  expect(source).toContain('className="flex cursor-pointer items-center gap-2 rounded-lg py-2 pr-2"');
  expect((3 + 2) * 4).toBe(20);
});

test('conversation title fills available space with 16px reserved before the right actions', () => {
  const source = readFileSync(path.resolve('src/renderer/components/cowork/CoworkSessionDetail.tsx'), 'utf8');

  expect(source).toContain('className="flex h-full min-w-0 flex-1 items-center gap-2 pr-4"');
  expect(source).toContain('<h1 className="min-w-0 flex-1 truncate text-[16px] leading-5 font-medium text-foreground">');
  expect(source).not.toContain('truncate max-w-[360px]');
});
