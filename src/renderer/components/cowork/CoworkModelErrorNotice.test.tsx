import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';

import CoworkModelErrorNotice from './CoworkModelErrorNotice';

test('aligns technical detail text with the title and model summary', () => {
  const html = renderToStaticMarkup(
    <CoworkModelErrorNotice title="请求超时" detailLine="test-model" detailText="服务商: test-provider" />,
  );

  expect(html).toContain('flex items-start gap-2');
  expect(html).toContain('flex h-6 w-4 shrink-0 items-center');
  expect(html).toContain('padding:8px 24px');
  expect(html).toContain('background:#FCEDED');
  expect(html).toContain('服务商: test-provider');
});

test('keeps a 3px gap instead of overlapping the composer', () => {
  const html = renderToStaticMarkup(<CoworkModelErrorNotice title="请求超时" />);
  expect(html).toContain('class="mb-[3px]"');
  expect(html).not.toContain('-mb-4');
  expect(html).toContain('padding:16px 24px 12px');
});
