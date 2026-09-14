/**
 * 每轮注入的日期锚点（tier-1 直连通道专用）。
 *
 * 引擎路径的星期锚已由 openclawLocalTimeContextPrompt 的 weekday 字段承载
 * （该注入挂在 buildOutboundPrompt sections，每轮都有）。direct 直连轮不走
 * 引擎 system prompt，连 "Current date" 都没有——无工具轮里模型心算星期更没
 * 有兜底，所以这里单独补一个轻量锚。实测背景：2026-09-14 晚同模型同一晚
 * 既写对 "9月15日 周二" 也写错 "9月15日（周一）"（main log），纯抽风，无
 * 数据源污染——信息补齐而非提示词纪律（决策：模型蠢，只做轻约束）。
 *
 * 锚内容同一天内恒定，不破坏会话级 system prompt 的前缀缓存。
 */

const WEEKDAY_NAMES = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];

const pad2 = (value: number): string => String(value).padStart(2, '0');

export const buildDateAnchorInstruction = (now: Date = new Date()): string => {
  const date = `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
  const weekday = WEEKDAY_NAMES[now.getDay()];
  return `[Date anchor] 今天是 ${date} ${weekday}。涉及日期/星期的换算一律以本行为准，不要凭记忆推。`;
};
