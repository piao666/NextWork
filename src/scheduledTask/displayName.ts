/**
 * 定时任务「人类可读名」的统一取值。
 *
 * 引擎侧的 job 有**两套名字**：
 *  - `name`：必填、参与 `[cron:<id> <name>]` 路由前缀拼装与声明式收敛
 *    （`normalizeRequiredName`），对话里由模型创建的任务常常是英文 slug；
 *  - `displayName`：可选的人类可读标签（`normalizeDeclarativeLabel`，
 *    schema 描述是「Human-readable label」），模型建任务时会顺手写上中文名。
 *
 * App 侧此前只读 `name`，于是 `{name: "daily-idiom-share", displayName: "每日成语分享"}`
 * 这类任务在列表、详情、运行历史、删除确认里全部显示成英文 slug
 * （2026-11-07 用户截图反馈）。所有面向用户的名称出口都应走这里。
 *
 * 反过来，**写回引擎的路径不要用它**（表单编辑、cron.update 的 name patch）：
 * `name` 是 job 身份，把它换成 displayName 会改掉路由前缀与去重身份。
 */
export interface TaskNameCarrier {
  name: string;
  displayName?: string;
}

/** displayName 优先（去掉首尾空白后仍非空才算），否则退回 name。 */
export function resolveTaskDisplayName(task: TaskNameCarrier): string {
  const label = (task.displayName ?? '').trim();
  return label || task.name;
}
