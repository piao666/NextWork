import { expect, test } from 'vitest';

import { ArtifactPreviewProtocol } from '../../shared/artifactPreview/constants';
import { SkinProtocol } from '../../shared/skin/constants';
import { buildMainWindowContentSecurityPolicy } from './mainWindowContentSecurityPolicy';

test('packaged and early migration documents use the same restricted script policy', () => {
  const policy = buildMainWindowContentSecurityPolicy({ isDev: false, devPort: '5180', allowWordWasm: true });
  expect(policy.split('; ').find(rule => rule.startsWith('script-src'))).toBe("script-src 'self' 'wasm-unsafe-eval'");
  expect(policy).toContain(ArtifactPreviewProtocol.LocalFile + ':');
  expect(policy).toContain(SkinProtocol.Scheme + ':');
  expect(policy).toContain('connect-src * data:');
});

test('WASM is limited to app documents and development retains the selected server port', () => {
  const policy = buildMainWindowContentSecurityPolicy({ isDev: true, devPort: '5175', allowWordWasm: false });
  expect(policy).toContain('http://localhost:5175 ws://localhost:5175');
  expect(policy).not.toContain('wasm-unsafe-eval');
});
