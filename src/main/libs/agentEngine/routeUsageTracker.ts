/**
 * 每轮「Skill 是否真被用 / 还是内置工具兜底」的观测（P6 后专项，B/C 前补）。
 *
 * 背景：只看 Gateway filter 或 browser tool 事件都无法判断 playwright Skill 是否真的被
 * Agent 使用——playwright Skill 底层调用的就是同一个内置 browser 工具。这里按 run_id
 * 累计三类证据：
 *  - skill_filter：本轮下发的 skill（由调用方注入）；
 *  - skill_read：工具调用里是否命中 skills/<id>/SKILL.md；
 *  - tool calls：browser / exec / web 三类工具调用计数。
 *
 * 输出 route_used 四分类：skill_guided / skill_surfaced_unread / tool_only / no_tool。
 * 纯逻辑，不读文件、不发请求；落盘由调用方负责。
 */

export type RouteUsed =
  | 'skill_guided'
  | 'skill_surfaced_unread'
  | 'tool_only'
  | 'no_tool';

export interface RouteUsage {
  skillFilter: string[] | null;
  skillReads: string[];
  browserToolCalls: number;
  execToolCalls: number;
  webToolCalls: number;
}

export interface RouteUsageReport {
  skill_filter: string[] | null;
  skill_read: boolean;
  skill_read_ids: string[];
  browser_tool_calls: number;
  exec_tool_calls: number;
  web_tool_calls: number;
  route_used: RouteUsed;
}

export const createRouteUsage = (): RouteUsage => ({
  skillFilter: null,
  skillReads: [],
  browserToolCalls: 0,
  execToolCalls: 0,
  webToolCalls: 0,
});

const SKILL_MD_PATTERN = /skills[\\/]+([A-Za-z0-9._-]+)[\\/]+SKILL\.md/i;
const EXEC_TOOL_NAMES = new Set(['exec', 'shell', 'bash', 'command', 'run_command', 'process']);
const WEB_TOOL_NAMES = new Set(['web_search', 'web_fetch', 'websearch', 'webfetch']);

const serialize = (value: unknown): string => {
  if (typeof value === 'string') return value;
  if (value === null || value === undefined) return '';
  try { return JSON.stringify(value); } catch { return ''; }
};

/**
 * 记录一次工具事件。`phase` 可为 start/result，只计数一次（默认按 start 计数，
 * 传 result 时仅做 SKILL.md 读取识别，避免重复计数）。
 */
export const recordToolUsage = (
  usage: RouteUsage,
  event: { toolName: string; args?: unknown; phase?: 'start' | 'result' },
): void => {
  const name = (event.toolName || '').toLowerCase();
  const text = serialize(event.args);
  // SKILL.md 读取识别：任意工具参数里出现 skills/<id>/SKILL.md。
  const match = text.match(SKILL_MD_PATTERN);
  if (match && event.phase !== 'result') {
    const id = match[1];
    if (!usage.skillReads.includes(id)) usage.skillReads.push(id);
  }
  if (event.phase === 'result') return;
  if (name === 'browser' || name.includes('browser')) usage.browserToolCalls += 1;
  else if (EXEC_TOOL_NAMES.has(name)) usage.execToolCalls += 1;
  else if (WEB_TOOL_NAMES.has(name)) usage.webToolCalls += 1;
};

export const finalizeRouteUsage = (usage: RouteUsage): RouteUsageReport => {
  const skillRead = usage.skillReads.length > 0;
  const hasSkillFilter = (usage.skillFilter?.length ?? 0) > 0;
  const hasToolCalls = usage.browserToolCalls + usage.execToolCalls + usage.webToolCalls > 0;
  const routeUsed: RouteUsed = skillRead && hasSkillFilter
    ? 'skill_guided'
    : hasSkillFilter && !skillRead
      ? 'skill_surfaced_unread'
      : hasToolCalls
        ? 'tool_only'
        : 'no_tool';
  return {
    skill_filter: usage.skillFilter,
    skill_read: skillRead,
    skill_read_ids: [...usage.skillReads],
    browser_tool_calls: usage.browserToolCalls,
    exec_tool_calls: usage.execToolCalls,
    web_tool_calls: usage.webToolCalls,
    route_used: routeUsed,
  };
};
