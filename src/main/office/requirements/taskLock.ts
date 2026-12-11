/**
 * 任务级串行化（审查修复三轮 1）：同一任务的回验/提交/确认互斥，
 * 消除"加载快照→异步解析→写回旧快照"的并发覆盖窗口。
 * 主进程单线程异步：promise 链即可；跨进程不适用（单主进程假设）。
 */
const locks = new Map<string, Promise<unknown>>();

export function withTaskLock<T>(taskId: string, fn: () => Promise<T> | T): Promise<T> {
  const prev = locks.get(taskId) ?? Promise.resolve();
  const run: Promise<T> = prev.then((): Promise<T> | T => fn(), (): Promise<T> | T => fn());
  const settled: Promise<void> = run.then((): void => undefined, (): void => undefined);
  locks.set(taskId, settled);
  // 链尾清理：无后续等待者时移除，避免 Map 无限增长
  void settled.then((): void => {
    if (locks.get(taskId) === settled) locks.delete(taskId);
  });
  return run;
}