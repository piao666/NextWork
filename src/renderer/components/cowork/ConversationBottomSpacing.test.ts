import { readFileSync } from 'node:fs';
import path from 'node:path';

import { expect, test } from 'vitest';

test('includes turn padding in the 24px result-to-composer gap', () => {
  const turnSource = readFileSync(path.resolve('src/renderer/components/cowork/AssistantTurnBlock.tsx'), 'utf8');
  const sessionSource = readFileSync(path.resolve('src/renderer/components/cowork/CoworkSessionDetail.tsx'), 'utf8');

  expect(turnSource).toContain('className={`py-2 ${COWORK_DETAIL_GUTTER_CLASS}`}');
  expect(turnSource).toContain("turn.userMessage ? 'pt-6 pb-3' : 'py-3'");
  const scrollContainerClassName = sessionSource.match(/className="(cowork-scrollbar[^"]*)"/)?.[1];
  expect(scrollContainerClassName).toBe('cowork-scrollbar relative h-full min-h-0 overflow-y-auto pt-3');
  expect(sessionSource).toContain('<div className="h-1" data-conversation-bottom-spacer />');
  expect(sessionSource).toContain("'pb-0 pt-0'");
  expect(sessionSource).not.toContain('<div className="h-20" />');
  expect((2 + 3 + 1) * 4).toBe(24);
});
