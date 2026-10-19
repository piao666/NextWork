import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';

import PushPinIcon from './PushPinIcon';

test.each([false, true])('uses the matching iconfont SVG artwork for slashed=%s', (slashed) => {
  const html = renderToStaticMarkup(React.createElement(PushPinIcon, { slashed, className: 'h-4 w-4' }));
  expect(html).toContain(slashed ? 'icon-NW_icon_quxiaozhiding' : 'icon-NW_icon_zhiding');
  expect(html).toContain(slashed ? 'viewBox="0 0 1088 1024"' : 'viewBox="0 0 1056 1024"');
  expect(html).toContain('fill="currentColor"');
  expect(html).toContain('h-4 w-4');
  expect(html).not.toContain('fill="#');
  expect(html).not.toContain('stroke-width');
  expect(html.match(/<path\b/g)).toHaveLength(slashed ? 2 : 1);
});
