import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';

import UserMessageContent from './UserMessageContent';

test('renders numbered user input as plain text instead of a markdown list', () => {
  const content = '内容包括:\n1. 项目\n2. 核心';
  const html = renderToStaticMarkup(React.createElement(UserMessageContent, { content }));

  expect(html).not.toContain('<ol');
  expect(html).toContain('内容包括:');
  expect(html).toContain('1. 项目');
  expect(html).toContain('2. 核心');
});

test('keeps a leading skill in the same text block without losing the message', () => {
  const html = renderToStaticMarkup(React.createElement(UserMessageContent, {
    content: '帮我制作表格',
    leadingContent: React.createElement('span', { 'data-skill': true }, 'Excel'),
  }));
  expect(html).toContain('<span data-skill="true">Excel</span>帮我制作表格');
});

test('preserves a leading skill when the message starts with an image', () => {
  const html = renderToStaticMarkup(React.createElement(UserMessageContent, {
    content: '![参考](https://example.com/reference.png)\n后面的说明',
    leadingContent: React.createElement('span', { 'data-skill': true }, '设计'),
  }));
  expect(html.match(/data-skill="true"/g)).toHaveLength(1);
  expect(html.indexOf('data-skill')).toBeLessThan(html.indexOf('<img'));
  expect(html).toContain('后面的说明');
});
