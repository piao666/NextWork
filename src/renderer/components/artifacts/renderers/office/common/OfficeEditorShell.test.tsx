import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, test, vi } from 'vitest';

import { OfficeTooLargePreview } from './OfficeEditorShell';

// t() returns the key itself, so the markup names the exact copy slot used.
vi.mock('@/services/i18n', () => ({ i18nService: { t: (key: string) => key } }));
// The CSS import is only meaningful to the bundler.
vi.mock('./officeEditor.css', () => ({}));

const LABELS = {
  editor: 'wordEditor', loading: 'wordLoading', tooLarge: 'wordTooLarge', tooLargeNotice: 'wordTooLargeNotice',
  unsupported: 'wordUnsupported', accessFailed: 'wordAccessFailed', inUse: 'wordInUse', readOnly: 'wordReadOnly',
  readOnlyReasons: {},
};

describe('a file too large to edit', () => {
  test('shows the preview with one visible line saying it is read-only, and asks nothing', () => {
    const html = renderToStaticMarkup(<OfficeTooLargePreview labels={LABELS} preview={<div id="preview" />} />);

    expect(html).toContain('wordTooLargeNotice');
    // The preview is still shown, not replaced by a dialog.
    expect(html).toContain('id="preview"');
    // No card, no button: nothing to click before reading the file.
    expect(html).not.toContain('<button');
    expect(html).not.toContain('lobster-office-notice');
  });
});