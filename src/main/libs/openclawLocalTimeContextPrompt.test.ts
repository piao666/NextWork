import { test, expect } from 'vitest';
import { buildOpenClawLocalTimeContextPrompt } from './openclawLocalTimeContextPrompt';

test('openclaw local time context prompt makes future at-timestamps explicit', () => {
  const now = new Date('2026-03-15T08:28:00.000Z');
  const prompt = buildOpenClawLocalTimeContextPrompt(now);

  expect(prompt).toMatch(/authoritative current local time/i);
  expect(prompt).toMatch(/Current local datetime: /);
  expect(prompt).toMatch(/Current weekday: 星期/);
  expect(prompt).toMatch(/UTC[+-]\d{2}:\d{2}/);
  expect(prompt).toMatch(new RegExp(`Current unix timestamp \\(ms\\): ${now.getTime()}`));
  expect(prompt).toMatch(/future ISO 8601 timestamp with an explicit timezone offset/i);
  expect(prompt).toMatch(/Never send an `at` timestamp that is equal to or earlier/i);
});

test('openclaw local time context prompt states the correct weekday for a known Monday', () => {
  // 本地字段构造，时区无关：2026-09-14 是星期一（周末翻车案发日）。
  const prompt = buildOpenClawLocalTimeContextPrompt(new Date(2026, 8, 14, 21, 30, 0));
  expect(prompt).toContain('Current weekday: 星期一');
  expect(prompt).toContain('2026-09-14 21:30:00');
});

// ==================== 未来两周「日期 → 星期」对照表 ====================
// 背景：2026-10-13 客户机实测（NextWorkTest v1.0.1 + qwen3.7-max），锚里已经
// 给了正确的「Current weekday: 星期二」，模型答"这个周末天气"时仍把 10月18日
// 标成周六（实为周日）、10月19日 标成周日，整体错一天——而它同一段引用的气温
// 与降水量和 open-meteo 逐位吻合，说明数据读对了、星期算错了。既然有锚在手它
// 也算不对，就把整张表喂进去，禁止它自己推。

const WEEKDAY_CN = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];

/** 抽出表格行（表头与正文都不匹配）。 */
function extractWeekdayTable(text: string): Array<{ date: string; weekday: string }> {
  const rows = text.matchAll(/^\s{2}(\d{4}-\d{2}-\d{2}) ([^\s(（]+)(?: \(today\))?$/gm);
  return [...rows].map((match) => ({ date: match[1], weekday: match[2] }));
}

/** 独立真值：只按日期分量算，不碰本地时区。 */
function expectedWeekday(date: string): string {
  const [year, month, day] = date.split('-').map(Number);
  return WEEKDAY_CN[new Date(Date.UTC(year, month - 1, day)).getUTCDay()];
}

test('weekday table pins 2026-10-18 as 星期日 — the day the client got wrong', () => {
  const prompt = buildOpenClawLocalTimeContextPrompt(new Date(2026, 9, 13, 10, 32, 0));
  const byDate = new Map(extractWeekdayTable(prompt).map((row) => [row.date, row.weekday]));
  expect(byDate.get('2026-10-18')).toBe('星期日');
  // 客户机那次是整体 -1 天，前后两天一并钉住
  expect(byDate.get('2026-10-17')).toBe('星期六');
  expect(byDate.get('2026-10-19')).toBe('星期一');
});

test('weekday table covers 14 consecutive days starting today', () => {
  const prompt = buildOpenClawLocalTimeContextPrompt(new Date(2026, 9, 13, 10, 32, 0));
  expect(extractWeekdayTable(prompt).map((row) => row.date)).toEqual([
    '2026-10-13', '2026-10-14', '2026-10-15', '2026-10-16', '2026-10-17',
    '2026-10-18', '2026-10-19', '2026-10-20', '2026-10-21', '2026-10-22',
    '2026-10-23', '2026-10-24', '2026-10-25', '2026-10-26',
  ]);
  expect(prompt).toContain('  2026-10-13 星期二 (today)');
  expect(prompt).toContain('do NOT compute it yourself');
});

test('every weekday table row matches an independent computation', () => {
  const prompts = [
    buildOpenClawLocalTimeContextPrompt(new Date(2026, 9, 13, 10, 32, 0)),
    buildOpenClawLocalTimeContextPrompt(new Date(2026, 11, 28, 9, 0, 0)), // 跨年
    buildOpenClawLocalTimeContextPrompt(new Date(2026, 1, 20, 9, 0, 0)), // 28 天平月
    buildOpenClawLocalTimeContextPrompt(new Date(2027, 6, 4, 9, 0, 0)), // 非闰年 7 月
  ];
  for (const prompt of prompts) {
    for (const { date, weekday } of extractWeekdayTable(prompt)) {
      expect(weekday, date).toBe(expectedWeekday(date));
    }
  }
});

test('weekday table crosses the year boundary without skipping a day', () => {
  const dates = extractWeekdayTable(
    buildOpenClawLocalTimeContextPrompt(new Date(2026, 11, 28, 9, 0, 0)),
  ).map((row) => row.date);
  expect(dates[0]).toBe('2026-12-28');
  expect(dates[3]).toBe('2026-12-31');
  expect(dates[4]).toBe('2027-01-01');
  expect(dates[13]).toBe('2027-01-10');
});

test('weekday table depends only on the local calendar day', () => {
  // 同一本地日内的任意时刻，表必须逐字相同——这条同时挡住"误用 UTC 日期分量"：
  // +08 的凌晨在 UTC 还停在前一天，用 UTC 分量会让首行退回 10-12。
  const earlyMorning = buildOpenClawLocalTimeContextPrompt(new Date(2026, 9, 13, 0, 30, 0));
  const lateNight = buildOpenClawLocalTimeContextPrompt(new Date(2026, 9, 13, 23, 30, 0));
  expect(extractWeekdayTable(earlyMorning)).toEqual(extractWeekdayTable(lateNight));
  expect(extractWeekdayTable(earlyMorning)[0].date).toBe('2026-10-13');
});
