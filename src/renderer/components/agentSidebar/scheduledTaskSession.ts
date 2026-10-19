import {
  getScheduledTaskDisplayTitle,
  hasLegacyScheduledTaskTitle,
} from '@shared/cowork/scheduledTaskSessionTitle';

// 判据与降级的实现在 shared（主进程改标题时也用同一份），这里原样透出，
// 渲染侧既有调用点不动。
export { getScheduledTaskDisplayTitle, hasLegacyScheduledTaskTitle };

export const isScheduledTaskSession = (
  scheduledTaskId: string | null | undefined,
  title: string,
  parentSessionId?: string | null,
): boolean => {
  if (parentSessionId?.trim()) return false;
  return Boolean(scheduledTaskId?.trim()) || hasLegacyScheduledTaskTitle(title);
};