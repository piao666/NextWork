import { readFileSync } from 'node:fs';

import { expect, test } from 'vitest';

const source = readFileSync(new URL('./ToolCallGroup.tsx', import.meta.url), 'utf8');

test('tool detail blocks use 16px padding and the reviewed light background', () => {
  expect(source).toContain('bg-[#F2F2F2] p-4');
  expect(source.match(/rounded-lg bg-\[#F2F2F2\] p-4/g)).toHaveLength(3);
  expect(source.match(/cowork-tool-detail-pre/g)).toHaveLength(3);
  expect(source).not.toContain('bg-surface-inset px-3 py-3');
});

test('tool labels use the reviewed 16px, 6px, 16px vertical rhythm', () => {
  expect(source.match(/mb-4 text-\[10px\]/g)).toHaveLength(2);
  expect(source).toContain("className={toolInputDisplay ? 'mt-1.5' : ''}");
  expect(source).not.toContain('text-muted uppercase tracking-wider mb-1');
});
