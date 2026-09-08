import path from 'path';
import { describe, expect, test } from 'vitest';

import { resolveLegacyOpenClawWorkspacePath } from './openclawWorkspacePathMigration';

describe('resolveLegacyOpenClawWorkspacePath', () => {
  const stateDir = path.join('C:', 'Users', 'tester', 'AppData', 'Roaming', 'NextWork', 'openclaw', 'state');

  test('maps the legacy NextClaw nested state layout', () => {
    expect(resolveLegacyOpenClawWorkspacePath(
      'C:\\Users\\tester\\AppData\\Roaming\\NextClaw\\NextClaw\\state\\workspace-main\\report.md',
      stateDir,
    )).toBe(path.join(stateDir, 'workspace-main', 'report.md'));
  });

  test('maps the legacy OpenClaw state layout', () => {
    expect(resolveLegacyOpenClawWorkspacePath(
      '/Users/tester/Library/Application Support/NextClaw/openclaw/state/workspace-main/report.md',
      stateDir,
    )).toBe(path.join(stateDir, 'workspace-main', 'report.md'));
  });

  test('does not rewrite a user project path', () => {
    expect(resolveLegacyOpenClawWorkspacePath(
      'C:\\Users\\tester\\NextClaw\\projects\\report.md',
      stateDir,
    )).toBeNull();
  });
});
