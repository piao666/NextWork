/**
 * 本地「[定时] xxx」会话标题的判据与降级。
 *
 * 放在 shared 而不是渲染侧，是因为**主进程也要用**：超限卡片「新建对话」把任务换绑
 * 到新会话之后，旧会话要保留为普通历史（用户拍板），第一件事就是把标题里的
 * `[定时] ` 前缀摘掉 —— 不摘的话渲染侧的 hasLegacyScheduledTaskTitle 仍然认它，
 * 侧边栏会同时出现两行定时任务。两处各写一份正则，改一处就会静默漂移。
 */

/** 引擎与早期版本写下的定时任务会话标题前缀（`[定时] ` / `[cron] `）。 */
const LEGACY_SCHEDULED_TASK_TITLE_RE = /^(\[(?:定时|cron)\])\s+/i;

export const hasLegacyScheduledTaskTitle = (title: string): boolean => {
  return LEGACY_SCHEDULED_TASK_TITLE_RE.test(title);
};

/**
 * 去掉定时任务标题前缀；没有前缀就原样返回。
 *
 * 剥完只剩空白（标题本来就是 `[定时] `）时保留原标题 —— 宁可留一个认得出的名字，
 * 也不要给会话一个空标题。
 */
export const getScheduledTaskDisplayTitle = (title: string): string => {
  if (!hasLegacyScheduledTaskTitle(title)) return title;
  const displayTitle = title.replace(LEGACY_SCHEDULED_TASK_TITLE_RE, '').trim();
  return displayTitle || title;
};