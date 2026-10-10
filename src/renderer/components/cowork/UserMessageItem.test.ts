import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';

import UserMessageItem from './UserMessageItem';

test('reveals metadata only from the bubble, visible actions, or keyboard navigation', () => {
  const html = renderToStaticMarkup(React.createElement(UserMessageItem, {
    message: { id: 'user-1', type: 'user', content: '测试消息', timestamp: 1 },
    skills: [],
    onReEdit: () => undefined,
  }));

  expect(html).toContain('peer/user-bubble cowork-user-message-bubble w-fit');
  expect(html).not.toContain('group/user-message');
  expect(html).not.toContain('focus-within');
  expect(html).not.toContain('tabindex="0"');
  const metadata = html.match(/<div class="[^"]*peer-hover\/user-bubble:opacity-100[^"]*">/)?.[0];
  expect(metadata).toContain('w-fit max-w-full');
  expect(metadata).not.toMatch(/\sw-full\s/);
  expect(metadata).toContain('opacity-0 pointer-events-none');
  expect(metadata).toContain('peer-hover/user-bubble:pointer-events-auto');
  expect(metadata).toContain('hover:opacity-100 hover:pointer-events-auto');
  expect(metadata).toContain('has-[:focus-visible]:opacity-100');
  expect(metadata).toContain('pt-0.5');
  expect(html).toContain('cowork-user-message-time');
  const actions = html.match(/<button\b[^>]*>/g) ?? [];
  expect(actions).toHaveLength(2);
  for (const action of actions) {
    expect(action).not.toContain('tabindex="-1"');
  }
});
