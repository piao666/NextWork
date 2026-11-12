import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';

import AttachmentCard from './AttachmentCard';
import UserMessageImages, { getCollapsedImageCount } from './UserMessageImages';
import UserMessageItem from './UserMessageItem';

const image = { name: 'original.png', mimeType: 'image/png', base64Data: 'AA==' };

test.each([[768, 6, 3], [400, 6, 1], [200, 6, 1], [768, 3, 3], [186, 1, 1]])(
  'fits collapsed image cards into width %s with %s images', (width, total, expected) => {
    expect(getCollapsedImageCount(width, total)).toBe(expected);
  },
);

test('renders filename cards and an accessible expand control', () => {
  const html = renderToStaticMarkup(React.createElement(UserMessageImages, {
    images: Array.from({ length: 5 }, (_, index) => ({ ...image, name: `${index}.png` })),
    onPreview: () => {},
  }));
  expect(html.match(/<img /g)).toHaveLength(3);
  expect(html).toContain('h-12 w-[186px]');
  expect(html).toContain('h-8 w-8');
  expect(html).toContain('aria-expanded="false"');
});

test('reserves the measured width for translated expand controls', () => {
  expect(getCollapsedImageCount(500, 6, 140)).toBe(1);
  expect(getCollapsedImageCount(500, 6, 104)).toBe(2);
});

test.each([true, false])('image filename cards omit media prefixes with isImage=%s', isImage => {
  const html = renderToStaticMarkup(React.createElement(AttachmentCard, {
    attachment: { path: 'C:/original.png', name: image.name, isImage, dataUrl: 'data:image/png;base64,AA==' },
    label: '图片1',
    onRemove: () => {},
  }));
  expect(html).toContain('data-prompt-image-card="true"');
  expect(html).toContain('original.png');
  expect(html).not.toContain('图片1');
});

test('places sent images before and outside the text bubble', () => {
  const html = renderToStaticMarkup(React.createElement(UserMessageItem, {
    message: { id: 'image-message', type: 'user', content: 'Describe these images', timestamp: 1, metadata: { imageAttachments: [image] } },
    skills: [],
  }));
  expect(html.indexOf('data-user-message-images')).toBeLessThan(html.indexOf('cowork-user-message-bubble'));
  expect(html).toContain('max-w-[768px] mb-4');
  expect(html).not.toContain('max-h-48 max-w-[16rem]');
});

test('image-only messages do not leave an empty gray text bubble', () => {
  const html = renderToStaticMarkup(React.createElement(UserMessageItem, {
    message: { id: 'image-only', type: 'user', content: '', timestamp: 1, metadata: { imageAttachments: [image] } },
    skills: [],
  }));
  expect(html).toContain('data-user-message-images');
  expect(html).not.toContain('cowork-user-message-bubble');
});
