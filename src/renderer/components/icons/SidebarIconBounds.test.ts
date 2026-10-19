import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';

import SidebarMenuIcon, { SidebarMenuIconName } from './SidebarMenuIcon';
import SidebarScheduledTaskIcon from './SidebarScheduledTaskIcon';
import SkillSelectionIcon from './SkillSelectionIcon';

test('scheduled tasks render the requested Alibaba icon in a theme-aware 16px slot', () => {
  const html = renderToStaticMarkup(React.createElement(SidebarMenuIcon, {
    name: SidebarMenuIconName.ScheduledTask,
    className: 'h-4 w-4 shrink-0',
  }));
  expect(html).toContain('icon-icon_renwu__dingshirenwu h-4 w-4 shrink-0');
  expect(html).toContain('viewBox="0 0 1024 1024"');
  expect(html).toContain('fill="currentColor"');
  expect(html.match(/<path /g)).toHaveLength(2);
  expect(html).toContain('M53.312 512q0-190.016');
  expect(html).toContain('M544.192 256v242.944');
  expect(html).not.toContain('<script');
});

test('sidebar scheduled icon uses the original alarm contours without the solid font rectangle', () => {
  const html = renderToStaticMarkup(React.createElement(SidebarScheduledTaskIcon, {
    className: 'h-4 w-4 shrink-0',
  }));
  expect(html).toContain('icon-NW_icon_dingshi h-4 w-4 shrink-0');
  expect(html).toContain('viewBox="0 0 1024 1024"');
  expect(html).toContain('fill="currentColor"');
  expect(html).not.toContain('iconfont');
  const path = html.match(/<path d="([^"]+)"/)?.[1] ?? '';
  expect(path.match(/M/g)).toHaveLength(5);
  expect(path).toContain('M285 161');
  expect(path).toContain('M789 92');
  expect(path).toContain('M117 547');
  expect(path).toContain('M203 547');
  expect(path).toContain('M550 343');
  expect(path).not.toContain('H960');
});

test('sidebar skill icon removes internal padding while preserving other skill icons', () => {
  const sidebar = renderToStaticMarkup(React.createElement(SkillSelectionIcon, {
    className: 'h-4 w-4 shrink-0',
    fitToBounds: true,
  }));
  expect(sidebar).toContain('h-4 w-4 shrink-0');
  expect(sidebar).toContain('viewBox="151.304 89.043 786.552 786.552"');
  expect(sidebar).toContain('fill="currentColor"');
  const badge = renderToStaticMarkup(React.createElement(SkillSelectionIcon));
  expect(badge).toContain('viewBox="0 0 1104 1024"');
});

test('sidebar file icon fills its 16px slot without changing its proportions', () => {
  const html = renderToStaticMarkup(React.createElement(SidebarMenuIcon, {
    name: SidebarMenuIconName.File,
    className: 'h-4 w-4 shrink-0',
  }));
  expect(html).toContain('h-4 w-4 shrink-0');
  expect(html).toContain('viewBox="136.464 114.89 794.814 794.814"');
  expect(html).toContain('fill="currentColor"');
  expect(html).not.toContain('preserveAspectRatio="none"');
});
