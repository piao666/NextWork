import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';

import EmployeeHintIcon from './EmployeeHintIcon';

test('uses the full-frame Alibaba outline hint glyph rather than the padded task error icon', () => {
  const html = renderToStaticMarkup(React.createElement(EmployeeHintIcon, { className: 'h-3.5 w-3.5' }));
  expect(html).toContain('data-icon="icon-NC_icon_tishiL"');
  expect(html).toContain('viewBox="0 0 1024 1024"');
  expect(html).toContain('fill="currentColor"');
  expect(html).toContain('aria-hidden="true"');
  expect(html).toContain('class="h-3.5 w-3.5"');
});
