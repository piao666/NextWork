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
