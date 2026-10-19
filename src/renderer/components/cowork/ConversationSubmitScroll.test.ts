import { readFileSync } from 'node:fs';
import path from 'node:path';

import { expect, test } from 'vitest';

const source = readFileSync(path.resolve('src/renderer/components/cowork/CoworkSessionDetail.tsx'), 'utf8');
const submitHandler = source.slice(
  source.indexOf('const handleSubmitPrompt = useCallback('),
  source.indexOf('const latestAssistantTurn = useMemo('),
);

test('sending clears detached scrolling and navigation locks before continuing the conversation', () => {
  expect(submitHandler).toContain('clearScrollToBottomSettleTimers();');
  expect(submitHandler).toContain('clearTimeout(navigatingTimerRef.current);');
  expect(submitHandler).toContain('isNavigatingRef.current = false;');
  expect(submitHandler).toContain('userDetachedFromBottomRef.current = false;');
  expect(submitHandler).toContain('updateShouldAutoScroll(true);');
  expect(submitHandler.indexOf('updateShouldAutoScroll(true);')).toBeLessThan(
    submitHandler.indexOf('return onContinue(...args);'),
  );
});

test('sending immediately targets the bottom and keeps the navigation marker in sync', () => {
  expect(submitHandler).toContain("container.scrollTo({ top: container.scrollHeight, behavior: 'auto' });");
  expect(submitHandler).toContain('currentRailIndexRef.current = lastRail;');
  expect(submitHandler).toContain('setCurrentRailIndex(lastRail);');
  expect(source).toContain('onSubmit={handleSubmitPrompt}');
});

test('editing a previous message alone does not resume automatic scrolling', () => {
  const editHandler = source.slice(
    source.indexOf('const handleReEdit = useCallback('),
    source.indexOf('const handleReEdit = useCallback(') + source.slice(source.indexOf('const handleReEdit = useCallback(')).indexOf('\n  }, ['),
  );
  expect(editHandler).not.toContain('updateShouldAutoScroll(true)');
  expect(editHandler).not.toContain('container.scrollTo');
});
