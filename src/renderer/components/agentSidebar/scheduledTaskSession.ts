import {
  getScheduledTaskDisplayTitle,
  hasLegacyScheduledTaskTitle,
  isScheduledTaskSession,
} from '@shared/cowork/scheduledTaskSessionTitle';

// 判据与降级的实现在 shared（主进程 runTurn 的技能回落、以及改标题时都用同一份），
// 这里原样透出，渲染侧既有调用点不动。
export { getScheduledTaskDisplayTitle, hasLegacyScheduledTaskTitle, isScheduledTaskSession };