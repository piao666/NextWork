/**
 * Formats cron-style current-time prompt text with local and UTC references.
 */
import { resolveDateTimestampMs } from "@openclaw/normalization-core/number-coercion";
import { formatUserTime, resolveUserTimeFormat, resolveUserTimezone } from "./date-time.js";

type CronStyleNow = {
  userTimezone: string;
  formattedTime: string;
  timeLine: string;
};

type TimeConfigLike = {
  agents?: {
    defaults?: {
      userTimezone?: string;
      timeFormat?: "auto" | "12" | "24";
    };
  };
};

/** Resolve localized and UTC current-time text for agent prompts. */
export function resolveCronStyleNow(cfg: TimeConfigLike, nowMs: number): CronStyleNow {
  const userTimezone = resolveUserTimezone(cfg.agents?.defaults?.userTimezone);
  const userTimeFormat = resolveUserTimeFormat(undefined);
  const timestampMs = resolveDateTimestampMs(nowMs);
  const date = new Date(timestampMs);
  const formattedTime = formatUserTime(date, userTimezone, userTimeFormat) ?? date.toISOString();
  const utcTime = date.toISOString().replace("T", " ").slice(0, 16) + " UTC";
  const timeLine = `Current time: ${formattedTime} (${userTimezone})\nReference UTC: ${utcTime}`;
  return { userTimezone, formattedTime, timeLine };
}

// 固定查表，不依赖 ICU weekday 格式化（locale 差异会让「星期几」在非中文环境漂移）。
// 口径对齐主会话路径的 openclawLocalTimeContextPrompt.ts：日期分量取用户时区，
// 星期用 Date.UTC + getUTCDay() 推导，避免时区换算把日期推前后一天。
const CRON_WEEKDAY_NAMES = ["星期日", "星期一", "星期二", "星期三", "星期四", "星期五", "星期六"];
const CRON_WEEKDAY_SHORT = ["日", "一", "二", "三", "四", "五", "六"];
const CRON_WEEKDAY_TABLE_DAYS = 14;

/**
 * 取某个时刻在用户时区的日期分量（年/月/日）。失败时回退到本地机分量，
 * 与 resolveCronStyleNow 的 timeLine（按用户时区格式化）保持同一个「今天」。
 */
function zonedDateParts(date: Date, timeZone: string): { year: number; month: number; day: number } {
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone,
      year: "numeric",
      month: "numeric",
      day: "numeric",
    }).formatToParts(date);
    const map: Record<string, string> = {};
    for (const part of parts) {
      if (part.type !== "literal") {
        map[part.type] = part.value;
      }
    }
    const year = Number.parseInt(map.year ?? "", 10);
    const month = Number.parseInt(map.month ?? "", 10);
    const day = Number.parseInt(map.day ?? "", 10);
    if (Number.isFinite(year) && Number.isFinite(month) && Number.isFinite(day)) {
      return { year, month, day };
    }
  } catch {
    // fall through to local components
  }
  return { year: date.getFullYear(), month: date.getMonth() + 1, day: date.getDate() };
}

const pad2 = (value: number): string => String(value).padStart(2, "0");

function weekdayOf(year: number, month: number, day: number, offsetDays: number): { date: Date; label: string } {
  const cursor = new Date(Date.UTC(year, month - 1, day + offsetDays));
  return {
    date: cursor,
    label: `${cursor.getUTCFullYear()}-${pad2(cursor.getUTCMonth() + 1)}-${pad2(cursor.getUTCDate())}`,
  };
}

/**
 * 构建中文「日期 ↔ 星期」双向对照锚，用于 cron 无人值守轮的 prompt。
 *
 * 背景：cron 路径此前只有英文 `Current time:` 一行（Tuesday, November 10th…），
 * 模型生成中文早报标题时日期 +1、星期照抄近史块里旧输出的「（周一）」——
 * 2026-11-10 客户机实证（qwen3.6-plus 把 11 月 10 日周二写成周一）。这是同一族
 * 缺口的第三次：主会话路径 2026-10-13 已修、直连路径同批已修，cron 路径当时
 * 因「引擎树不动代码」未补。两个方向都得给（正表答「哪天是周X」，反查表答
 * 「周X是哪天」），只给一张等于留半张表让模型自己补——它补不对。
 */
export function buildCronWeekdayAnchor(cfg: TimeConfigLike, nowMs: number): string | undefined {
  const userTimezone = resolveUserTimezone(cfg.agents?.defaults?.userTimezone);
  const timestampMs = resolveDateTimestampMs(nowMs);
  const now = new Date(timestampMs);
  const { year, month, day } = zonedDateParts(now, userTimezone);

  const lines: string[] = [
    "日期星期对照（星期一律照抄本表，禁止自己推算）:",
    `- 当前日期: ${year}-${pad2(month)}-${pad2(day)} ${CRON_WEEKDAY_NAMES[new Date(Date.UTC(year, month - 1, day)).getUTCDay()]}`,
    "- 日期 → 星期（照抄，禁止心算）:",
  ];
  for (let offset = 0; offset < CRON_WEEKDAY_TABLE_DAYS; offset += 1) {
    const { date, label } = weekdayOf(year, month, day, offset);
    const suffix = offset === 0 ? "（今天）" : "";
    lines.push(`  ${label} ${CRON_WEEKDAY_NAMES[date.getUTCDay()]}${suffix}`);
  }

  lines.push("- 周 → 日期（照抄，禁止心算）:");
  const todayDow = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
  const mondayOffset = todayDow === 0 ? -6 : 1 - todayDow;
  for (let weekIndex = 0; weekIndex < 2; weekIndex += 1) {
    const prefix = weekIndex === 0 ? "本周" : "下周";
    for (let dayIndex = 0; dayIndex < 7; dayIndex += 1) {
      const offset = mondayOffset + weekIndex * 7 + dayIndex;
      const { date, label } = weekdayOf(year, month, day, offset);
      const tag = offset === 0 ? "（今天）" : "";
      lines.push(`  ${prefix}${CRON_WEEKDAY_SHORT[date.getUTCDay()]} ${label}${tag}`);
    }
  }
  return lines.join("\n");
}

/**
 * Append a fresh current-time block, or refresh a previously helper-injected one,
 * so heartbeat/cron prompts flowing through this helper repeatedly never leak a
 * stale `Current time:` value (issue #44993).
 */
// Matches the helper's own injected two-line `Current time: ...\nReference UTC: ...` block.
// Upstream #42654 split the helper output across two lines:
//   Line 1: `Current time: <formattedTime> (<userTimezone>)`
//   Line 2: `Reference UTC: YYYY-MM-DD HH:MM UTC`
// The natural-language `formattedTime` portion is locale/format-dependent (e.g.
// `Thursday, April 30th, 2026 - 10:00 AM` from `formatUserTime`, or an ISO fallback),
// so we anchor on the helper-only deterministic shape: `(<TZ>)` on line 1 immediately
// followed by `Reference UTC: <ISO UTC>` on line 2. The `(TZ)` group rejects parens (so
// timezone IDs like `Asia/Seoul` are accepted), and the strict `Reference UTC:` prefix
// plus ISO+UTC tail rejects user-authored reminder lines that happen to start with
// `Current time:` but lack the helper's exact two-line tail format.
const CURRENT_TIME_LINE_RE =
  /^Current time: .+? \([^)]+\)\nReference UTC: \d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC$/gm;

export function appendCronStyleCurrentTimeLine(text: string, cfg: TimeConfigLike, nowMs: number) {
  const base = text.trimEnd();
  if (!base) {
    return base;
  }
  const { timeLine } = resolveCronStyleNow(cfg, nowMs);
  if (!CURRENT_TIME_LINE_RE.test(base)) {
    return `${base}\n${timeLine}`;
  }
  CURRENT_TIME_LINE_RE.lastIndex = 0;
  let replaced = false;
  const refreshed = base.replace(CURRENT_TIME_LINE_RE, () => {
    if (replaced) {
      return "";
    }
    replaced = true;
    return timeLine;
  });
  return refreshed
    .replace(/\n{3,}/g, "\n\n")
    .replace(/\n\n+(?=Current time:)/g, "\n")
    .trimEnd();
}
