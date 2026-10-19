import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, test } from 'vitest';

import SidebarExpandIcon from './SidebarExpandIcon';

describe('SidebarExpandIcon', () => {
  test.each([false, true])('uses the local dropdown glyph and muted color when expanded=%s', (isExpanded) => {
    const html = renderToStaticMarkup(React.createElement(SidebarExpandIcon, { isExpanded }));

    expect(html).toContain('data-icon="icon-icon_xiala"');
    expect(html).toContain('text-[#797979]');
    expect(html).toContain('aria-hidden="true"');
    expect(html).toContain('fill="currentColor"');
    expect(html).toContain('width="7.5" height="3.5"');
    expect(html).toContain('style="width:12px;height:12px"');
  });

  test('rotates the 7.5 by 3.5 glyph to point right when collapsed', () => {
    const html = renderToStaticMarkup(React.createElement(SidebarExpandIcon, { isExpanded: false }));

    expect(html).toContain('width="7.5" height="3.5"');
    expect(html).toContain('-rotate-90');
  });

  test('keeps the 7.5 by 3.5 glyph pointing down when expanded', () => {
    const html = renderToStaticMarkup(React.createElement(SidebarExpandIcon, { isExpanded: true }));

    expect(html).toContain('width="7.5" height="3.5"');
    expect(html).not.toContain('-rotate-90');
  });
});
