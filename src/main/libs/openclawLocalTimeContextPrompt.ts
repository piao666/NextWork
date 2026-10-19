function pad(value: number): string {
  return String(value).padStart(2, '0');
}

function formatLocalDateTime(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function formatLocalIsoWithoutTimezone(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function formatUtcOffset(date: Date): string {
  const offsetMinutes = -date.getTimezoneOffset();
  const sign = offsetMinutes >= 0 ? '+' : '-';
  const absMinutes = Math.abs(offsetMinutes);
  const hours = Math.floor(absMinutes / 60);
  const minutes = absMinutes % 60;
  return `${sign}${pad(hours)}:${pad(minutes)}`;
}

// 固定查表，不依赖 ICU weekday 格式化（Windows 小 icu 环境下最稳）。
const WEEKDAY_NAMES = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];

// 未来两周的「日期 → 星期」对照表。
//
// 2026-10-13 客户机实测（NextWorkTest v1.0.1 + qwen3.7-max）：锚里已经给了正确
// 的 "Current weekday: 星期二"，模型答"这个周末天气"时仍把 10月18日 标成周六
// （实为周日）、10月19日 标成周日，整体错一天；而它同一段引用的气温与降水量和
// open-meteo 逐位吻合——数据读对了，星期算错了。只给"今天"等于留半张表让模型
// 自己补，既然补不对，就把整张表喂进去，它只许查表。
//
// 计算口径对齐 SKILLs/chinese-calendar/scripts/workdays.js（那边的 HARD RULES
// 第一条就是"禁止心算"）：日期按 UTC 构造、用 getUTCDay() 取星期，避免本地时区
// 把日期推前/推后一天。节假日与调休仍归那个技能——它要联网拉国务院数据、只能
// 异步跑，而这里是每轮同步注入，不引入任何 IO。
const FORECAST_WEEKDAY_DAYS = 14;

function formatUpcomingWeekdays(now: Date): string[] {
  const lines = [
    '- Upcoming weekdays — copy the weekday from this table, do NOT compute it yourself:',
  ];
  const baseYear = now.getFullYear();
  const baseMonth = now.getMonth() + 1;
  const baseDate = now.getDate();
  for (let offset = 0; offset < FORECAST_WEEKDAY_DAYS; offset += 1) {
    const cursor = new Date(Date.UTC(baseYear, baseMonth - 1, baseDate + offset));
    const year = cursor.getUTCFullYear();
    const month = cursor.getUTCMonth() + 1;
    const day = cursor.getUTCDate();
    const suffix = offset === 0 ? ' (today)' : '';
    lines.push(`  ${year}-${pad(month)}-${pad(day)} ${WEEKDAY_NAMES[cursor.getUTCDay()]}${suffix}`);
  }
  return lines;
}

export function buildOpenClawLocalTimeContextPrompt(now = new Date()): string {
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'unknown';
  const utcOffset = formatUtcOffset(now);

  return [
    '## Local Time Context',
    '- Treat this section as the authoritative current local time for this machine.',
    `- Current local datetime: ${formatLocalDateTime(now)} (timezone: ${timezone}, UTC${utcOffset})`,
    // 星期必须显式给出：模型心算 weekday 是已知抽风源（2026-09-14 晚同模型
    // 同一晚把 9月15日 标成"周一"，9月16日 标成"周二"），日期给足星期没给
    // 等于留半个锚。
    `- Current weekday: ${WEEKDAY_NAMES[now.getDay()]}`,
    // 只给"今天"不够——见 formatUpcomingWeekdays 上面的注释。
    ...formatUpcomingWeekdays(now),
    `- Current local ISO datetime (no timezone suffix): ${formatLocalIsoWithoutTimezone(now)}`,
    `- Current unix timestamp (ms): ${now.getTime()}`,
    '- For relative time requests (e.g. "1 minute later", "tomorrow 9am"), compute from this local time unless the user specifies another timezone.',
    '- When calling the `automations` tool with `action: "add"` and `schedule.kind: "at"`, send a future ISO 8601 timestamp with an explicit timezone offset.',
    '- Never send an `at` timestamp that is equal to or earlier than the current local time.',
  ].join('\n');
}