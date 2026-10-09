import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';

import UserMessageItem from './UserMessageItem';

test('reveals the timestamp and message actions together on hover or keyboard focus', () => {
  const html = renderToStaticMarkup(React.createElement(UserMessageItem, {
    message: { id: 'user-1', type: 'user', content: '测试消息', timestamp: 1 },
    skills: [],
    onReEdit: () => undefined,
  }));

  expect(html).toContain('group/user-message');
  const timestamp = html.match(/<span class="cowork-user-message-time[^"]*">/)?.[0];
  expect(timestamp).toContain('opacity-0');
  expect(timestamp).toContain('group-hover/user-message:opacity-100');
  expect(timestamp).toContain('group-focus-within/user-message:opacity-100');
  const actions = html.match(/<button\b[^>]*>/g) ?? [];
  expect(actions).toHaveLength(2);
  for (const action of actions) {
    expect(action).toContain('opacity-0 pointer-events-none');
    expect(action).toContain('group-hover/user-message:opacity-100');
    expect(action).toContain('group-hover/user-message:pointer-events-auto');
    expect(action).toContain('group-focus-within/user-message:opacity-100');
    expect(action).not.toContain('tabindex="-1"');
  }
});
