/**
 * 本地知识审计内的有界并发助手。
 *
 * 链路里所有模型调用（提取、裁决）都通过 mapLimit 限流，加上协调器的全局执行
 * 队列（runChain）一次只跑一个批次，因此同一时刻整个审计进程的在途模型调用数
 * 始终 <= 并发上限（KNOWLEDGE_AUDIT_MODEL_CONCURRENCY，固定 4，与
 * docClassify/core/llm.ts 的 DEFAULT_CONCURRENCY 口径一致）。
 */

/**
 * 有上限地并发跑 fn(items[i], i)，结果按下标放回，输出与顺序跑一致。
 * 任一任务抛错后不再启动新任务，等已启动的任务结束后抛下标最小的那个错误
 * （与顺序跑时先碰到的是同一个）。
 */
export async function mapLimit<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  const errors = new Map<number, unknown>();
  let next = 0;
  const worker = async (): Promise<void> => {
    while (errors.size === 0 && next < items.length) {
      const index = next++;
      try {
        results[index] = await fn(items[index], index);
      } catch (error) {
        errors.set(index, error);
      }
    }
  };
  const size = Math.max(1, Math.min(Math.floor(limit) || 1, Math.max(items.length, 1)));
  await Promise.all(Array.from({ length: size }, worker));
  if (errors.size > 0) throw errors.get(Math.min(...errors.keys()));
  return results;
}
