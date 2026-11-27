import { afterAll, describe, expect, test } from 'vitest';

import {
  createInlineHtmlPreviewSession,
  destroyPreviewSession,
  isPreviewServerUrl,
  stopHtmlPreviewServer,
} from './htmlPreviewServer';

afterAll(async () => {
  await stopHtmlPreviewServer();
});

describe('inline html preview session (Canvas widget hosting)', () => {
  test('serves the html with a sandbox CSP and no inherited script restrictions', async () => {
    const html = '<!doctype html><html><body class="svg-widget"><script>window.x=1</script></body></html>';
    const { sessionId, url } = await createInlineHtmlPreviewSession(html);
    expect(isPreviewServerUrl(url)).toBe(true);

    const response = await fetch(url);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/html');
    expect(response.headers.get('content-security-policy')).toBe('sandbox allow-scripts');
    expect(await response.text()).toBe(html);

    destroyPreviewSession(sessionId);
    expect((await fetch(url)).status).toBe(404);
  });

  test('rejects a wrong token and any sub-path', async () => {
    const { sessionId, url } = await createInlineHtmlPreviewSession('<p>hi</p>');
    const parsed = new URL(url);
    const wrongToken = `${parsed.origin}${parsed.pathname}?token=nope`;
    expect((await fetch(wrongToken)).status).toBe(403);
    const subPath = `${parsed.origin}/${sessionId}/other.js${parsed.search}`;
    expect((await fetch(subPath)).status).toBe(404);
    destroyPreviewSession(sessionId);
  });

  test('refuses empty documents', async () => {
    await expect(createInlineHtmlPreviewSession('')).rejects.toThrow();
  });
});
