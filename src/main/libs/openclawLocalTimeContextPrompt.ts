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
  // 注意：本函数只解决「日期 → 星期」；反方向（「周五是哪天」）见
  // formatWeekdayToDateIndex，两张表缺一不可，别把其中一张当成另一张的替代。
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

// 「周X → 日期」反向索引。
//
// 2026-11-04 线上客户机实测（agent 商业化助手 + deepseek-v4.1-flash）：注入里
// 已有正确的 "Current weekday: 星期三" 和未来 14 天正表（第 5 行就是
// "2026-11-06 星期五"），模型却在思维链里写下「周五是 11月7日」，据此把 5 条
// 催办钉钉消息的截止日全写错（用户当场要求撤回重发）。全部 23 条 assistant
// 消息里没有一条引用过正表——它不是看错了表，是没有往下看。
//
// 根因是方向不匹配：正表回答「哪天是周五」，模型这一轮要的是「周五是哪天」。
// 两个方向都得给，否则等于让它自己做反查。2026-10-13 那次（10月18日 周日被
// 标成周六）也是同一种"表在手上仍心算"，只是方向相反。
//
// 口径同 formatUpcomingWeekdays：本地日期分量构造、Date.UTC + getUTCDay()，
// 周一为一周之首（中文习惯）。
const WEEKDAY_SHORT = ['日', '一', '二', '三', '四', '五', '六'];

function formatWeekdayToDateIndex(now: Date): string[] {
  const lines = [
    '- This week / next week — turn a weekday name back into a date by copying from '
      + 'this table, do NOT compute it yourself:',
  ];
  const baseYear = now.getFullYear();
  const baseMonth = now.getMonth() + 1;
  const baseDate = now.getDate();
  // 本周一相对今天的偏移：周日（0）要退到 6 天前。
  const todayDow = new Date(Date.UTC(baseYear, baseMonth - 1, baseDate)).getUTCDay();
  const mondayOffset = todayDow === 0 ? -6 : 1 - todayDow;
  for (let weekIndex = 0; weekIndex < 2; weekIndex += 1) {
    for (let dayIndex = 0; dayIndex < 7; dayIndex += 1) {
      const offset = mondayOffset + weekIndex * 7 + dayIndex;
      const cursor = new Date(Date.UTC(baseYear, baseMonth - 1, baseDate + offset));
      const date = `${cursor.getUTCFullYear()}-${pad(cursor.getUTCMonth() + 1)}-${pad(cursor.getUTCDate())}`;
      const prefix = weekIndex === 0 ? '本周' : '下周';
      const tag = offset === 0 ? '（今天）' : '';
      lines.push(`  ${prefix}${WEEKDAY_SHORT[cursor.getUTCDay()]} ${date}${tag}`);
    }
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
    // 正表的反方向——见 formatWeekdayToDateIndex 上面的注释。
    ...formatWeekdayToDateIndex(now),

    `- Current local ISO datetime (no timezone suffix): ${formatLocalIsoWithoutTimezone(now)}`,
    `- Current unix timestamp (ms): ${now.getTime()}`,
    '- For relative time requests (e.g. "1 minute later", "tomorrow 9am"), compute from this local time unless the user specifies another timezone.',
    '- When calling the `automations` tool with `action: "add"` and `schedule.kind: "at"`, send a future ISO 8601 timestamp with an explicit timezone offset.',
    '- Never send an `at` timestamp that is equal to or earlier than the current local time.',
  ].join('\n');
}