import { describe, expect, it } from 'vitest';
import { buildDateAnchorInstruction } from './dateAnchorInstruction';

describe('buildDateAnchorInstruction', () => {
  it('anchors the known Monday that triggered the fix (2026-09-14)', () => {
    const anchor = buildDateAnchorInstruction(new Date(2026, 8, 14, 21, 30, 0));
    expect(anchor).toContain('2026-09-14');
    expect(anchor).toContain('星期一');
  });

  it('anchors Sunday and midweek correctly', () => {
    expect(buildDateAnchorInstruction(new Date(2026, 8, 13))).toContain('星期日');
    expect(buildDateAnchorInstruction(new Date(2026, 8, 16))).toContain('星期三');
  });

  it('rolls the date and weekday across midnight', () => {
    const lateNight = buildDateAnchorInstruction(new Date(2026, 8, 14, 23, 59, 59));
    const nextMinute = buildDateAnchorInstruction(new Date(2026, 8, 15, 0, 0, 1));
    expect(lateNight).toContain('2026-09-14');
    expect(lateNight).toContain('星期一');
    expect(nextMinute).toContain('2026-09-15');
    expect(nextMinute).toContain('星期二');
  });

  it('crosses the year boundary with the right weekday', () => {
    expect(buildDateAnchorInstruction(new Date(2026, 11, 31))).toContain('星期四');
    expect(buildDateAnchorInstruction(new Date(2027, 0, 1))).toContain('星期五');
  });

  it('pads single-digit month and day', () => {
    expect(buildDateAnchorInstruction(new Date(2027, 0, 5))).toContain('2027-01-05');
  });
});

// ==================== 未来两周「日期 → 星期」对照表 ====================
// 背景：2026-10-13 客户机实测（NextWorkTest v1.0.1 + qwen3.7-max），锚里已经
// 给了正确的「今天是 2026-10-13 星期二」，模型答"这个周末天气"时仍把 10月18日
// 标成周六（实为周日），整体错一天。只给"今天"挡不住心算，索性把整张表给它。

describe('未来两周日期→星期对照表', () => {
  const WEEKDAY_CN = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];

  /** 抽出表格行（首行的 [Date anchor] 陈述不匹配）。 */
  const extractWeekdayTable = (text: string): Array<{ date: string; weekday: string }> => {
    const rows = text.matchAll(/^\s{2}(\d{4}-\d{2}-\d{2}) ([^\s(（]+)(?:（今天）)?$/gm);
    return [...rows].map((match) => ({ date: match[1], weekday: match[2] }));
  };

  /** 独立真值：只按日期分量算，不碰本地时区。 */
  const expectedWeekday = (date: string): string => {
    const [year, month, day] = date.split('-').map(Number);
    return WEEKDAY_CN[new Date(Date.UTC(year, month - 1, day)).getUTCDay()];
  };

  const anchorAt = (year: number, month: number, day: number) =>
    buildDateAnchorInstruction(new Date(year, month, day, 10, 32, 0));

  it('pins 2026-10-18 as 星期日 — the day the client got wrong', () => {
    const byDate = new Map(
      extractWeekdayTable(anchorAt(2026, 9, 13)).map((row) => [row.date, row.weekday]),
    );
    expect(byDate.get('2026-10-18')).toBe('星期日');
    // 客户机那次是整体 -1 天，前后两天一并钉住
    expect(byDate.get('2026-10-17')).toBe('星期六');
    expect(byDate.get('2026-10-19')).toBe('星期一');
  });

  it('covers 14 consecutive days starting today, first row marked 今天', () => {
    expect(extractWeekdayTable(anchorAt(2026, 9, 13))).toHaveLength(14);
    expect(anchorAt(2026, 9, 13)).toContain('  2026-10-13 星期二（今天）');
    expect(extractWeekdayTable(anchorAt(2026, 9, 13)).at(-1)).toEqual({
      date: '2026-10-26',
      weekday: '星期一',
    });
  });

  it('matches an independent computation on every row (含跨年与平月)', () => {
    const anchors = [anchorAt(2026, 9, 13), anchorAt(2026, 11, 28), anchorAt(2026, 1, 20)];
    for (const anchor of anchors) {
      for (const { date, weekday } of extractWeekdayTable(anchor)) {
        expect(weekday, date).toBe(expectedWeekday(date));
      }
    }
  });

  it('crosses the year boundary without skipping a day', () => {
    const dates = extractWeekdayTable(anchorAt(2026, 11, 28)).map((row) => row.date);
    expect(dates[0]).toBe('2026-12-28');
    expect(dates[3]).toBe('2026-12-31');
    expect(dates[4]).toBe('2027-01-01');
    expect(dates[13]).toBe('2027-01-10');
  });

  // 既有契约：锚内容同一天内恒定（会话级 system prompt 的前缀缓存依赖它）。
  it('stays constant within a local day and rolls over at midnight', () => {
    const early = extractWeekdayTable(buildDateAnchorInstruction(new Date(2026, 9, 13, 0, 0, 1)));
    const late = extractWeekdayTable(buildDateAnchorInstruction(new Date(2026, 9, 13, 23, 59, 59)));
    expect(early).toEqual(late);
    expect(early[0].date).toBe('2026-10-13');
    // 凌晨 0 点后立刻滚到新的一天（+08 的 0 点，UTC 还停在前一天的 16 点）
    expect(extractWeekdayTable(buildDateAnchorInstruction(new Date(2026, 9, 14, 0, 0, 1)))[0].date).toBe(
      '2026-10-14',
    );
  });
});

// ==================== 「周X → 日期」反向索引 ====================
// 背景：2026-11-04 线上实测（商业化助手 + deepseek-v4.1-flash），正表在手，模型
// 仍把「周五」算成 11/7（实为 11/6），5 条钉钉催办全部发错日期。正表答的是「哪天
// 是周五」，模型这一轮要的是「周五是哪天」——反查必须单独给。

describe('本周/下周「周X → 日期」反查表', () => {
  const WEEKDAY_CN = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];

  /** 独立真值：只按日期分量算，不碰本地时区。 */
  const expectedWeekday = (date: string): string => {
    const [year, month, day] = date.split('-').map(Number);
    return WEEKDAY_CN[new Date(Date.UTC(year, month - 1, day)).getUTCDay()];
  };

  /** 抽出反查行（`  本周五 2026-11-06`）。 */
  const extractWeekdayToDate = (text: string): Array<{ label: string; date: string }> => {
    const rows = text.matchAll(/^\s{2}(本周|下周)([一二三四五六日]) (\d{4}-\d{2}-\d{2})(（今天）)?$/gm);
    return [...rows].map((match) => ({ label: `${match[1]}${match[2]}`, date: match[3] }));
  };

  it('pins 本周五 as 2026-11-06 and 本周四 as 2026-11-05 — the day the client got wrong', () => {
    const byLabel = new Map(
      extractWeekdayToDate(
        buildDateAnchorInstruction(new Date(2026, 10, 4, 16, 22, 0)),
      ).map((row) => [row.label, row.date]),
    );
    expect(byLabel.get('本周五')).toBe('2026-11-06');
    expect(byLabel.get('本周四')).toBe('2026-11-05');
    expect(byLabel.get('本周六')).toBe('2026-11-07');
  });

  it('covers this week and next week, Monday first, today tagged', () => {
    const anchor = buildDateAnchorInstruction(new Date(2026, 10, 4, 16, 22, 0));
    const index = extractWeekdayToDate(anchor);
    expect(index).toHaveLength(14);
    expect(index[0]).toEqual({ label: '本周一', date: '2026-11-02' });
    expect(index[6]).toEqual({ label: '本周日', date: '2026-11-08' });
    expect(index[7]).toEqual({ label: '下周一', date: '2026-11-09' });
    expect(index[13]).toEqual({ label: '下周日', date: '2026-11-15' });
    expect(anchor).toContain('本周三 2026-11-04（今天）');
  });

  it('starts the week on Monday even when today is Sunday', () => {
    const index = extractWeekdayToDate(
      buildDateAnchorInstruction(new Date(2026, 10, 8, 9, 0, 0)), // 2026-11-08 周日
    );
    expect(index[0]).toEqual({ label: '本周一', date: '2026-11-02' });
    expect(index[6]).toEqual({ label: '本周日', date: '2026-11-08' });
  });

  it('agrees with the forward weekday table on every row (含跨年与平月)', () => {
    const anchors = [
      buildDateAnchorInstruction(new Date(2026, 10, 4, 10, 32, 0)),
      buildDateAnchorInstruction(new Date(2026, 11, 28, 10, 32, 0)),
      buildDateAnchorInstruction(new Date(2026, 1, 20, 10, 32, 0)),
    ];
    for (const anchor of anchors) {
      // 正表的行是 `  2026-11-06 星期五`，与反查行互不重叠，可直接抽。
      const forward = new Map(
        [...anchor.matchAll(/^\s{2}(\d{4}-\d{2}-\d{2}) (星期[一二三四五六日])(?:（今天）)?$/gm)]
          .map((match) => [match[1], match[2]] as const),
      );
      expect(forward.size).toBeGreaterThanOrEqual(14);
      for (const { label, date } of extractWeekdayToDate(anchor)) {
        // 正表只覆盖「今天起 14 天」，反查表还会带出本周已过的日子，正表里没有
        // 的日期退回独立真值校验——两条链路口径相同，结论必须一致。
        const expected = forward.get(date) ?? expectedWeekday(date);
        expect(expected, `${label} ${date}`).toBe(`星期${label.slice(-1)}`);
      }
    }
  });
});
