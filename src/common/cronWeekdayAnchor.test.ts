import { describe, expect, it } from 'vitest';

import { stripCronWeekdayAnchorBlock } from './cronWeekdayAnchor';

/**
 * 样本取自 2026-11-11 客户机实证诊断包（娱乐新闻 e3f78708，run 5bb4ad21）：
 * 引擎在 [cron:…] 前缀 + Current time/Reference UTC 两行之后拼进的真实锚表。
 * （今天）后缀只在正表首行与反查表当日行出现，形态按引擎 current-time.ts。
 */
const REAL_TABLE = [
  '日期星期对照（星期一律照抄本表，禁止自己推算）:',
  '- 当前日期: 2026-11-11 星期三',
  '- 日期 → 星期（照抄，禁止心算）:',
  '  2026-11-11 星期三（今天）',
  '  2026-11-12 星期四',
  '  2026-11-13 星期五',
  '  2026-11-14 星期六',
  '  2026-11-15 星期日',
  '  2026-11-16 星期一',
  '- 周 → 日期（照抄，禁止心算）:',
  '  本周一 2026-11-09',
  '  本周三 2026-11-11（今天）',
  '  本周日 2026-11-15',
  '  下周日 2026-11-22',
].join('\n');

describe('stripCronWeekdayAnchorBlock', () => {
  it('剥掉真实形态的整张锚表，只留任务正文', () => {
    const input = `收集今日的娱乐新闻\n\n${REAL_TABLE}\n\n以下是本任务最近几次运行实际发出的内容…`;
    const out = stripCronWeekdayAnchorBlock(input);
    expect(out).toBe('收集今日的娱乐新闻\n\n以下是本任务最近几次运行实际发出的内容…');
  });

  it('时间行已剥、表在文首的残留形态也能剥', () => {
    const input = `收集今日的娱乐新闻\n\n\n${REAL_TABLE}\n\n无人值守前言…`;
    const out = stripCronWeekdayAnchorBlock(input);
    expect(out).not.toContain('日期星期对照');
    expect(out).not.toContain('星期日');
    expect(out).toContain('收集今日的娱乐新闻');
  });

  it('表后没有历史块（首轮运行）时剥到文末（残留一个无害尾换行）', () => {
    const input = `提醒中午吃饭\n${REAL_TABLE}`;
    const out = stripCronWeekdayAnchorBlock(input);
    expect(out).toBe('提醒中午吃饭\n');
  });

  it('不含表头锚的普通消息原样返回', () => {
    const input = '2026-11-15 星期日 我自己写的备忘';
    expect(stripCronWeekdayAnchorBlock(input)).toBe(input);
  });

  it('幂等：剥过的文本再剥一遍不变', () => {
    const input = `任务正文\n\n${REAL_TABLE}\n\n历史`;
    const once = stripCronWeekdayAnchorBlock(input);
    expect(stripCronWeekdayAnchorBlock(once)).toBe(once);
  });

  it('行形态残缺（用户手打的假表头后没有结构行）不误剥', () => {
    const input = '日期星期对照（随便写的）:\n这是普通内容';
    // 表头在但结构行不匹配 —— 整块正则不命中，内容保持原样。
    expect(stripCronWeekdayAnchorBlock(input)).toBe(input);
  });
});
