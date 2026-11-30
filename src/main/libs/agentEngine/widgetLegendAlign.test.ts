import { describe, expect, test } from 'vitest';

import { alignWidgetLegends } from './widgetLegendAlign';

/**
 * 2026-11-27「春节出行方式占比」环形图：图例色块 `y=360 height=12`（中心 366），文字按默认字母基线
 * 写在 y=371，没写 dominant-baseline —— 字的视觉中心比色块低半个字高。
 */
const LEGEND = (textY: number, baseline = '') => [['自驾出行 74.6亿人次', 60], ['公路营业性客运 12.8亿人次', 260], ['铁路 5.38亿人次', 480]]
  .map(([label, x]) => `<rect x="${x}" y="360" width="12" height="12" rx="2" fill="var(--accent-fill)"/>`
    + `<text x="${Number(x) + 18}" y="${textY}"${baseline} style="font-size:12px">${label}</text>`).join('');

const chart = (legend: string) => '<svg data-chart="pie" viewBox="0 0 680 400">'
  + '<circle cx="340" cy="170" r="110" fill="none" stroke-width="80" stroke-dasharray="100 691" data-x="自驾出行" data-y="74.6亿人次" data-pct="79.3%"/>'
  + `${legend}</svg>`;

describe('alignWidgetLegends', () => {
  test('现场：图例文字改为与色块中心同一水平线、dominant-baseline=central', () => {
    const { code, fixed } = alignWidgetLegends(chart(LEGEND(371)));
    expect(fixed).toBe(3);
    expect(code).toContain('<text x="78" y="366" style="font-size:12px" dominant-baseline="central">自驾出行 74.6亿人次</text>');
    expect(code.match(/y="366"/g)).toHaveLength(3);
    // 数据元素、色块不动
    expect(code).toContain('<rect x="60" y="360" width="12" height="12"');
    expect(alignWidgetLegends(code)).toEqual({ code, fixed: 0 });
  });

  test('已经对齐的图例不动', () => {
    const aligned = chart(LEGEND(366, ' dominant-baseline="central"'));
    expect(alignWidgetLegends(aligned)).toEqual({ code: aligned, fixed: 0 });
  });

  test('写了 dominant-baseline=hanging 的也改成 central', () => {
    const { code } = alignWidgetLegends(chart(LEGEND(360, ' dominant-baseline="hanging"')));
    expect(code).not.toContain('hanging');
    expect(code.match(/y="366" dominant-baseline="central"/g)).toHaveLength(3);
  });

  test('非数据图（流程图里的小方块 + 文字）不动', () => {
    const flow = `<svg viewBox="0 0 680 400">${LEGEND(371)}</svg>`;
    expect(alignWidgetLegends(flow)).toEqual({ code: flow, fixed: 0 });
  });

  test('只有一组色块 + 文字不算图例', () => {
    const single = chart('<rect x="60" y="360" width="12" height="12"/><text x="78" y="371">注</text>');
    expect(alignWidgetLegends(single).fixed).toBe(0);
  });
});
