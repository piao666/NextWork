import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';

import ExecutionIcon from './ExecutionIcon';
import { EXECUTION_ICON_PATHS, ExecutionIconName } from './executionIconPaths';

test.each(Object.values(ExecutionIconName))('renders %s using original SVG paths and inherited color', (name) => {
  const html = renderToStaticMarkup(React.createElement(ExecutionIcon, { name }));
  expect(html).toContain(`data-execution-icon="${name}"`);
  expect(html).toContain('viewBox="0 0 1024 1024"');
  expect(html).toContain('h-4 w-4 shrink-0');
  expect(html).toContain('fill="currentColor"');
  expect(html).not.toContain('fill="#');
  expect(html).not.toContain('iconfont');
  expect(html).not.toContain('<script');
  expect(html.match(/<path\b/g)).toHaveLength(EXECUTION_ICON_PATHS[name].length);
  for (const path of EXECUTION_ICON_PATHS[name]) {
    expect(html).toContain(`d="${path}"`);
  }
});

test('preserves font rendering for icons outside the replacement scope', () => {
  const html = renderToStaticMarkup(React.createElement(ExecutionIcon, {
    name: 'icon-NW_icon_duihua_shendusikao',
  }));
  expect(html).toContain('iconfont icon-NW_icon_duihua_shendusikao');
  expect(html).not.toContain('<svg');
});
