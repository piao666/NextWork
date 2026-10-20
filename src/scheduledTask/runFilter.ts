import type { RunFilter, ScheduledTaskRun } from './types';

/**
 * Shared run-history date/status filter — one implementation for both the
 * service-side pagination loops (cronJobService) and the renderer's live run
 * filtering (TaskRunHistory / AllRunsHistory).
 *
 * [P-11 修复] 2026-10-20 收口前，渲染层有两份本地拷贝用 UTC ISO 字符串做字典序比较
 * （`run.startedAt < filter.endDate + 'T23:59:59'`），而 startedAt 是 UTC 串：UTC+8 下
 * 本地 00:00–07:59 开始的 run 其 UTC 串日期前移一天，字符串比较把它误判为早于起始日
 * 而隐藏——服务端（f5e678bf 已修，本地日语义）包含它、客户端二次过滤又滤掉它。
 * 本模块以「本地日边界 + 时间戳比较」统一两侧语义（移植自上游 9aaba1dec 的共享层）。
 */
export function createRunFilter(
  filter: RunFilter = {},
): (run: Pick<ScheduledTaskRun, 'startedAt' | 'status'>) => boolean {
  const { startDate, endDate, status } = filter;
  const startMs = startDate
    ? new Date(`${startDate}T00:00:00`).getTime()
    : Number.NEGATIVE_INFINITY;
  const end = endDate ? new Date(`${endDate}T00:00:00`) : null;
  // Use the next local midnight to include the entire end date, including
  // milliseconds, and account for days shortened or extended by daylight saving.
  if (end) end.setDate(end.getDate() + 1);
  const endMs = end?.getTime() ?? Number.POSITIVE_INFINITY;

  return run => {
    if (status && run.status !== status) return false;
    if (!startDate && !endDate) return true;
    const startedAtMs = new Date(run.startedAt).getTime();
    return startedAtMs >= startMs && startedAtMs < endMs;
  };
}
