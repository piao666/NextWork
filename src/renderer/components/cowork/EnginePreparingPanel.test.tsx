import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, test, vi } from 'vitest';

import EnginePreparingPanel from './EnginePreparingPanel';

// i18n 返回 key 本身，断言就能直接盯住用了哪几个文案槽位。
vi.mock('../../services/i18n', () => ({ i18nService: { t: (key: string) => key } }));

// 面板自带引擎状态订阅（不靠 CoworkView 透传），测试里给一份空实现，
// 免得真的去碰 preload / IPC。
vi.mock('../../services/cowork', () => ({
  coworkService: {
    getOpenClawEngineStatusSnapshot: () => null,
    getOpenClawEngineStatus: () => Promise.resolve(null),
    onOpenClawEngineStatus: () => () => {},
  },
}));

describe('EnginePreparingPanel', () => {
  test('renders the preparing copy instead of a bare spinning placeholder', () => {
    const html = renderToStaticMarkup(<EnginePreparingPanel />);
    expect(html).toContain('enginePreparingSplashTitle');
    expect(html).toContain('enginePreparingSplashSubtitle');
  });

  test('carries the progress bar so the wait reads as progress, not a stall', () => {
    const html = renderToStaticMarkup(<EnginePreparingPanel />);
    expect(html).toContain('role="progressbar"');
    expect(html).toContain('common/loading-main.png');
  });

  test('shows one tip at a time, starting from the first', () => {
    const html = renderToStaticMarkup(<EnginePreparingPanel />);
    expect(html).toContain('engineStartingTipLabel');
    expect(html).toContain('engineStartingTip1');
    expect(html).not.toContain('engineStartingTip2');
  });

  test('carries a stable hook so the placeholder is identifiable while UI art is pending', () => {
    const html = renderToStaticMarkup(<EnginePreparingPanel />);
    expect(html).toContain('data-cowork-engine-preparing="true"');
  });
});