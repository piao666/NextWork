// @vitest-environment jsdom
import React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useMinHoldLabel } from '../../src/renderer/components/cowork/useMinHoldLabel';

// 无 @testing-library：用 createRoot + act 的最小渲染验证 hook 行为。
// （项目测试基建里没有 hook 测试先例，这里立最简版本。）
describe('useMinHoldLabel 语义状态行最短存活', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const renderProbe = () => {
    const host = document.createElement('div');
    const root = createRoot(host);
    const state: { label: string | null } = { label: null };
    const Probe: React.FC<{ label: string | null; streaming: boolean }> = ({ label, streaming }) => {
      const { label: held } = useMinHoldLabel(label, streaming, 2_000);
      state.label = held;
      return React.createElement(React.Fragment, null, held);
    };
    const render = (label: string | null, streaming: boolean) => {
      act(() => {
        root.render(React.createElement(Probe, { label, streaming }));
      });
    };
    const unmount = () => {
      act(() => { root.unmount(); });
    };
    return { render, state, unmount };
  };

  it('label 变 null 后在 hold 窗口内继续显示旧值，到期释放', () => {
    const { render, state, unmount } = renderProbe();
    render('正在读取文件', true);
    expect(state.label).toBe('正在读取文件');

    // 10ms 后数据侧 label 消失（尾部跳回 thinking）——真机实测的死亡点。
    act(() => { vi.advanceTimersByTime(10); });
    render(null, true);
    expect(state.label).toBe('正在读取文件');

    // hold 到期后释放为 null。
    act(() => { vi.advanceTimersByTime(2_000); });
    render(null, true);
    expect(state.label).toBeNull();
    unmount();
  });

  it('hold 窗口外 label 变 null 立即跟 null', () => {
    const { render, state, unmount } = renderProbe();
    render('正在读取文件', true);
    act(() => { vi.advanceTimersByTime(3_000); });
    render(null, true);
    expect(state.label).toBeNull();
    unmount();
  });

  it('流式结束立即清空，不被 hold 拖住（终态档接管）', () => {
    const { render, state, unmount } = renderProbe();
    render('正在生成回复', true);
    render('正在生成回复', false);
    expect(state.label).toBeNull();
    unmount();
  });

  it('换 label 立即上屏；同值刷新不重置计时', () => {
    const { render, state, unmount } = renderProbe();
    render('正在读取文件', true);
    // 同值刷新：不重置（1s 后刷新，再 1.5s 时 hold 已过期释放）。
    act(() => { vi.advanceTimersByTime(1_000); });
    render('正在读取文件', true);
    act(() => { vi.advanceTimersByTime(1_500); });
    render(null, true);
    expect(state.label).toBeNull(); // 距首现已 2.5s > 2s

    // 换新值：立即上屏。
    render('正在写入文件', true);
    expect(state.label).toBe('正在写入文件');
    unmount();
  });
});
