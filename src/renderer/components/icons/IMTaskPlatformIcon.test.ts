import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';

import IMTaskPlatformIcon, { hasIMTaskPlatformIcon } from './IMTaskPlatformIcon';

test.each([
  ['feishu', 'icon-NW_icon_feishu', 1],
  ['qq', 'icon-NW_icon_QQ', 1],
  ['dingtalk', 'icon-NW_icon_dingding', 1],
  ['weixin', 'icon-NW_icon_weixin', 2],
] as const)('renders the original %s iconfont artwork', (platform, iconName, pathCount) => {
  const html = renderToStaticMarkup(React.createElement(IMTaskPlatformIcon, {
    className: 'h-4 w-4',
    platform,
  }));
  expect(hasIMTaskPlatformIcon(platform)).toBe(true);
  expect(html).toContain(iconName);
  expect(html).toContain('h-4 w-4');
  expect(html.match(/<path\b/g)).toHaveLength(pathCount);
  expect(html).not.toContain('<img');
});

test('renders the supplied WeCom SVG in the existing icon slot', () => {
  const html = renderToStaticMarkup(React.createElement(IMTaskPlatformIcon, {
    className: 'h-4 w-4',
    platform: 'wecom',
  }));
  expect(hasIMTaskPlatformIcon('wecom')).toBe(true);
  expect(html).toContain('src="/new/NW_icon_wecom.svg"');
  expect(html).toContain('h-4 w-4 object-contain');
  expect(html).toContain('alt=""');
  expect(html).toContain('aria-hidden="true"');
  expect(html).toContain('draggable="false"');
  expect(html).not.toContain('<path');
});

test('does not replace platforms outside the requested scope', () => {
  expect(hasIMTaskPlatformIcon('telegram')).toBe(false);
  expect(renderToStaticMarkup(React.createElement(IMTaskPlatformIcon, { platform: 'telegram' }))).toBe('');
});
