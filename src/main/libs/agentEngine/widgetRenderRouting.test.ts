import { describe, expect, test } from 'vitest';

import {
  extractWidgetCode,
  looksLikeWidgetCode,
  parseWidgetInput,
  resolveWidgetRenderModelChain,
  WIDGET_RENDER_FLASH_MODEL,
  WIDGET_RENDER_PRO_MODEL,
  WidgetDissatisfactionTracker,
} from './widgetRenderRouting';

describe('parseWidgetInput', () => {
  test('完整代码原样放行', () => {
    expect(parseWidgetInput('<svg viewBox="0 0 10 10"></svg>')).toEqual({ kind: 'code' });
    expect(parseWidgetInput('  <!DOCTYPE html><html></html>')).toEqual({ kind: 'code' });
  });

  test('说明书读出两个判断标记', () => {
    const parsed = parseWidgetInput('修改上一张图: 是\n用户明确不满: 是\n图型：流程图');
    expect(parsed).toMatchObject({ kind: 'brief', revision: true, dissatisfied: true });
  });

  test('标记用中文冒号、带加粗符号也能读到；写「否」为 false', () => {
    const parsed = parseWidgetInput('**修改上一张图：** 否\n- 用户明确不满：否\n图型：柱状图');
    expect(parsed).toMatchObject({ kind: 'brief', revision: false, dissatisfied: false });
  });

  test('没写标记按「否」处理（宁可漏判）', () => {
    expect(parseWidgetInput('图型：时间线\n节点：A、B'))
      .toMatchObject({ kind: 'brief', revision: false, dissatisfied: false });
  });

  test('以 < 开头但不是图形代码的说明书仍按说明书处理', () => {
    expect(looksLikeWidgetCode('<说明>画个图')).toBe(false);
  });
});

describe('WidgetDissatisfactionTracker', () => {
  test('同一张图连续两次明确不满累计到 2', () => {
    const tracker = new WidgetDissatisfactionTracker();
    expect(tracker.record('s1', 'm1', { revision: true, dissatisfied: true })).toBe(1);
    expect(tracker.record('s1', 'm2', { revision: true, dissatisfied: true })).toBe(2);
  });

  test('同一条用户消息里多次出图不重复计数', () => {
    const tracker = new WidgetDissatisfactionTracker();
    tracker.record('s1', 'm1', { revision: true, dissatisfied: true });
    expect(tracker.record('s1', 'm1', { revision: true, dissatisfied: true })).toBe(1);
    expect(tracker.record('s1', 'm1', { revision: false, dissatisfied: false })).toBe(1);
  });

  test('中间一次没表达不满或改画新图，连续性断开清零', () => {
    const tracker = new WidgetDissatisfactionTracker();
    tracker.record('s1', 'm1', { revision: true, dissatisfied: true });
    expect(tracker.record('s1', 'm2', { revision: true, dissatisfied: false })).toBe(0);
    expect(tracker.record('s1', 'm3', { revision: true, dissatisfied: true })).toBe(1);
    expect(tracker.record('s1', 'm4', { revision: false, dissatisfied: true })).toBe(0);
  });

  test('会话之间互不影响', () => {
    const tracker = new WidgetDissatisfactionTracker();
    tracker.record('a', 'm1', { revision: true, dissatisfied: true });
    expect(tracker.peek('b')).toBe(0);
  });
});

describe('resolveWidgetRenderModelChain', () => {
  test('默认 flash，原模型作回落', () => {
    expect(resolveWidgetRenderModelChain(0, 'lobsterai-server/kimi-k3')).toEqual([
      `lobsterai-server/${WIDGET_RENDER_FLASH_MODEL}`,
      'lobsterai-server/kimi-k3',
    ]);
  });

  test('连续两次不满改 pro', () => {
    expect(resolveWidgetRenderModelChain(1, null)[0]).toBe(`lobsterai-server/${WIDGET_RENDER_FLASH_MODEL}`);
    expect(resolveWidgetRenderModelChain(2, 'kimi-k3')[0]).toBe(`lobsterai-server/${WIDGET_RENDER_PRO_MODEL}`);
  });

  test('原模型恰好就是固定模型时，回落到另一个出图模型，不重试同一个（裸 id 与带前缀视为同一个）', () => {
    const flash = `lobsterai-server/${WIDGET_RENDER_FLASH_MODEL}`;
    const pro = `lobsterai-server/${WIDGET_RENDER_PRO_MODEL}`;
    expect(resolveWidgetRenderModelChain(0, WIDGET_RENDER_FLASH_MODEL)).toEqual([flash, pro]);
    expect(resolveWidgetRenderModelChain(0, flash)).toEqual([flash, pro]);
    expect(resolveWidgetRenderModelChain(2, pro)).toEqual([pro, flash]);
  });

  test('拿不到原模型时同样回落到另一个出图模型', () => {
    expect(resolveWidgetRenderModelChain(0, null)).toEqual([
      `lobsterai-server/${WIDGET_RENDER_FLASH_MODEL}`,
      `lobsterai-server/${WIDGET_RENDER_PRO_MODEL}`,
    ]);
  });

  test('原模型是 pro、本次用 flash 时 pro 作回落', () => {
    expect(resolveWidgetRenderModelChain(0, WIDGET_RENDER_PRO_MODEL)).toEqual([
      `lobsterai-server/${WIDGET_RENDER_FLASH_MODEL}`,
      `lobsterai-server/${WIDGET_RENDER_PRO_MODEL}`,
    ]);
  });
});

describe('extractWidgetCode', () => {
  test('取代码围栏里的 SVG', () => {
    const reply = '好的\n```svg\n<svg viewBox="0 0 10 10"><rect/></svg>\n```\n完成';
    expect(extractWidgetCode(reply)).toBe('<svg viewBox="0 0 10 10"><rect/></svg>');
  });

  test('没有围栏时取正文里的完整 svg，并忽略 think 段', () => {
    const reply = '<think>先想想 <svg> 怎么画</think>结果：<svg><g/></svg>';
    expect(extractWidgetCode(reply)).toBe('<svg><g/></svg>');
  });

  test('HTML 文档整份取出', () => {
    expect(extractWidgetCode('```html\n<!DOCTYPE html><html><body>x</body></html>\n```'))
      .toBe('<!DOCTYPE html><html><body>x</body></html>');
  });

  test('被截断的输出（没有闭合 svg）视为失败', () => {
    expect(extractWidgetCode('```svg\n<svg viewBox="0 0 10 10"><rect')).toBeNull();
    expect(extractWidgetCode('抱歉，我无法画这张图')).toBeNull();
  });
});
