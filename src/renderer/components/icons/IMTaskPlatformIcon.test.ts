import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';

import IMTaskPlatformIcon, { hasIMTaskPlatformIcon } from './IMTaskPlatformIcon';

test.each([
  ['feishu', 'icon-NW_icon_feishu1', 1],
  ['qq', 'icon-NW_icon_QQ1', 1],
  ['dingtalk', 'icon-NW_icon_dingding1', 1],
  ['weixin', 'icon-NW_icon_weixin1', 2],
] as const)('renders the original %s iconfont artwork', (platform, iconName, pathCount) => {
  const html = renderToStaticMarkup(React.createElement(IMTaskPlatformIcon, {
    className: 'h-4 w-4',
    platform,
  }));
  expect(hasIMTaskPlatformIcon(platform)).toBe(true);
  expect(html).toContain(iconName);
  expect(html).toContain('h-4 w-4');
  expect(html.match(/<path\b/g)).toHaveLength(pathCount);
  expect(html).toContain('fill="#A4B9DE"');
  expect(html).not.toContain('<img');
});

test('renders the requested WeCom iconfont artwork', () => {
  const html = renderToStaticMarkup(React.createElement(IMTaskPlatformIcon, {
    className: 'h-4 w-4',
    platform: 'wecom',
  }));
  expect(hasIMTaskPlatformIcon('wecom')).toBe(true);
  expect(html).toContain('icon-NW_icon_qiyeweixin1');
  expect(html).toContain('h-4 w-4');
  expect(html).toContain('aria-hidden="true"');
  expect(html.match(/<path\b/g)).toHaveLength(1);
  expect(html).toContain('fill="#A4B9DE"');
  expect(html).not.toContain('<img');
});

test('does not replace platforms outside the requested scope', () => {
  expect(hasIMTaskPlatformIcon('telegram')).toBe(false);
  expect(renderToStaticMarkup(React.createElement(IMTaskPlatformIcon, { platform: 'telegram' }))).toBe('');
});
