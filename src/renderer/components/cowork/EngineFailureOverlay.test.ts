import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, test, vi } from 'vitest';

import { OpenClawEnginePhase } from '../../../shared/openclawEngine/constants';
import type { OpenClawEngineStatus } from '../../types/cowork';
import EngineFailureOverlay from './EngineFailureOverlay';

const snapshot = vi.hoisted(() => ({ status: null as OpenClawEngineStatus | null }));

vi.mock('../../services/cowork', () => ({
  coworkService: { getOpenClawEngineStatusSnapshot: () => snapshot.status },
}));
vi.mock('../../services/i18n', () => ({ i18nService: { t: (key: string) => key } }));
vi.mock('../../services/logReporter', () => ({ LogReporterAction: {}, reportYdAnalyzer: vi.fn() }));

describe('EngineFailureOverlay', () => {
  test('shows the initial startup cause without requiring a repair attempt', () => {
    snapshot.status = {
      phase: OpenClawEnginePhase.Error,
      version: '2026.8.1',
      message: '引擎运行组件缺失，安装未完成。',
      canRetry: true,
    };

    const html = renderToStaticMarkup(React.createElement(EngineFailureOverlay));

    expect(html).toContain('role="dialog"');
    expect(html).toContain(snapshot.status.message);
    expect(html).toContain('coworkOpenClawQuickRepair');
  });

  test('keeps raw English engine diagnostics out of the detail block', () => {
    snapshot.status = {
      phase: OpenClawEnginePhase.Error,
      version: '2026.8.1',
      message: 'main: Transcript file is missing: /Users/wutata/Library/Application Support/'
        + 'NextWorkTest/openclaw/state/agents/main/sessions/380b7f2d-bf12-4ba1-91dc-1690060cb5f9.jsonl',
      canRetry: true,
    };

    const html = renderToStaticMarkup(React.createElement(EngineFailureOverlay));

    expect(html).toContain('role="dialog"');
    expect(html).not.toContain('Transcript file is missing');
    expect(html).not.toContain('380b7f2d');
  });

  test('does not offer repair while the supervisor is recovering', () => {
    snapshot.status = {
      phase: OpenClawEnginePhase.Starting,
      version: '2026.8.1',
      message: 'Restarting OpenClaw gateway (attempt 1/5)...',
      canRetry: false,
    };

    expect(renderToStaticMarkup(React.createElement(EngineFailureOverlay))).toBe('');
  });
});
