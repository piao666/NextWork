import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, test, vi } from 'vitest';

import { OpenClawEnginePhase, OpenClawEngineWarningCode } from '../../../shared/openclawEngine/constants';
import type { OpenClawEngineStatus } from '../../types/cowork';
import EngineStartupWarningNotice from './EngineStartupWarningNotice';

const snapshot = vi.hoisted(() => ({ status: null as OpenClawEngineStatus | null }));

vi.mock('../../services/cowork', () => ({
  coworkService: { getOpenClawEngineStatusSnapshot: () => snapshot.status },
}));
vi.mock('../../services/i18n', () => ({ i18nService: { t: (key: string) => key } }));

describe('EngineStartupWarningNotice', () => {
  test('renders the migrated-session warning while the gateway is usable', () => {
    snapshot.status = {
      phase: OpenClawEnginePhase.Running,
      version: '2026.8.1',
      message: 'OpenClaw gateway is running on loopback:18790.',
      canRetry: false,
      warning: OpenClawEngineWarningCode.LegacySessionMigrationFailed,
    };

    const html = renderToStaticMarkup(React.createElement(EngineStartupWarningNotice));

    expect(html).toContain('coworkEngineWarningLegacySessionMigration');
    expect(html).toContain('coworkEngineWarningDismiss');
  });

  test('stays hidden while the failure overlay owns the screen', () => {
    snapshot.status = {
      phase: OpenClawEnginePhase.Error,
      version: '2026.8.1',
      message: '引擎网关启动失败。',
      canRetry: true,
      warning: OpenClawEngineWarningCode.LegacySessionMigrationFailed,
    };

    expect(renderToStaticMarkup(React.createElement(EngineStartupWarningNotice))).toBe('');
  });

  test('ignores a warning code it has no wording for', () => {
    snapshot.status = {
      phase: OpenClawEnginePhase.Running,
      version: '2026.8.1',
      canRetry: false,
      warning: 'something_new_from_main',
    };

    expect(renderToStaticMarkup(React.createElement(EngineStartupWarningNotice))).toBe('');
  });

  test('renders nothing without a warning', () => {
    snapshot.status = {
      phase: OpenClawEnginePhase.Running,
      version: '2026.8.1',
      canRetry: false,
    };

    expect(renderToStaticMarkup(React.createElement(EngineStartupWarningNotice))).toBe('');
  });
});