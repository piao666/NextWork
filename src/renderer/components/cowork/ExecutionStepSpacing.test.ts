import { readFileSync } from 'node:fs';
import path from 'node:path';

import { expect, test } from 'vitest';

const sourceFor = (name: string) => readFileSync(path.resolve(`src/renderer/components/cowork/${name}.tsx`), 'utf8');

test('uses the same 16px spacing between top-level steps and grouped steps', () => {
  const turn = sourceFor('AssistantTurnBlock');
  const group = sourceFor('ActivityGroupBlock');
  expect(turn).toContain("className={`flex flex-col gap-4${headerAgent ? ' mt-4' : ''}`}");
  expect(group).toContain('className="mt-4 flex flex-col gap-4"');
  expect(group).not.toContain('mt-2 space-y-1');
});

test.each(['ThinkingBlock', 'ToolCallGroup', 'ActivityGroupBlock', 'MediaPollingIndicator'])(
  '%s does not add vertical padding around its heading', (name) => {
    const source = sourceFor(name);
    expect(source).not.toContain('className="overflow-hidden py-1"');
    expect(source).not.toContain('className="relative py-1"');
    expect(source).not.toContain('className="py-1"');
  },
);
