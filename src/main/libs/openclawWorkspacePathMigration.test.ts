import path from 'path';
import { describe, expect, test } from 'vitest';

import {
  extractLegacyOpenClawWorkspaceTail,
  resolveLegacyOpenClawWorkspacePath,
} from './openclawWorkspacePathMigration';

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

  test('maps a workspace path from the current profile pre-8.1 home', () => {
    expect(resolveLegacyOpenClawWorkspacePath(
      '/Users/tester/Library/Application Support/NextWorkTest/openclaw/state/workspace-main/memory/2026-10-09.md',
      stateDir,
    )).toBe(path.join(stateDir, 'workspace-main', 'memory', '2026-10-09.md'));
  });

  test('rewrites the workspace root itself, not only paths below it', () => {
    expect(resolveLegacyOpenClawWorkspacePath(
      '/Users/tester/Library/Application Support/NextWorkTest/openclaw/state/workspace-main',
      stateDir,
    )).toBe(path.join(stateDir, 'workspace-main'));
  });

  test('sees its own output, so repeated rewrites stay stable', () => {
    expect(resolveLegacyOpenClawWorkspacePath(
      '/Users/tester/Library/Application Support/NextWork/openclaw-8.1/state/workspace-main/report.md',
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

describe('extractLegacyOpenClawWorkspaceTail', () => {
  test('returns null for values that are not app-owned workspace paths', () => {
    expect(extractLegacyOpenClawWorkspaceTail('')).toBeNull();
    expect(extractLegacyOpenClawWorkspaceTail('/Users/tester/projects/app')).toBeNull();
    // A workspace directory that is NOT under a `state/` segment: the
    // pre-adoption layout, handled by the file-moving migration instead.
    expect(extractLegacyOpenClawWorkspaceTail('/Users/tester/NextWork/workspace-main')).toBeNull();
  });
});
