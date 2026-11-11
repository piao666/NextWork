import { readFileSync } from 'node:fs';
import path from 'node:path';

import { expect, test } from 'vitest';

const sourceFor = (name: string) => readFileSync(path.resolve(`src/renderer/components/cowork/${name}.tsx`), 'utf8');

test('uses 10px for both top-level blue gaps and grouped red gaps', () => {
  const turn = sourceFor('AssistantTurnBlock');
  const group = sourceFor('ActivityGroupBlock');
  expect(turn).toContain("className={`flex flex-col gap-[10px]${headerAgent ? ' mt-[10px]' : ''}`}");
  expect(turn).toContain('className="mt-[10px] flex items-center gap-2 text-[15px] leading-[24px] text-secondary"');
  expect(group).toContain('className="mt-[10px] flex flex-col gap-[10px]"');
  expect(group).not.toContain('mt-2 space-y-1');
  expect(sourceFor('AssistantMessageItem')).toContain('[&>p]:my-[10px] [&>p:first-child]:mt-0 [&>p:last-child]:mb-0');
});

test.each(['ThinkingBlock', 'ToolCallGroup', 'ActivityGroupBlock', 'MediaPollingIndicator'])(
  '%s does not add vertical padding around its heading', (name) => {
    const source = sourceFor(name);
    expect(source).not.toContain('className="overflow-hidden py-1"');
    expect(source).not.toContain('className="relative py-1"');
    expect(source).not.toContain('className="py-1"');
  },
);
