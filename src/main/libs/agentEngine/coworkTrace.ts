/**
 * 全链路 `[CoworkTrace]` 统一日志（改造问题清单 A-03）。
 *
 * 目标：任何一轮「UI 提交 → IPC → 适配器 turn → 网关 ack → 首段回流 → 完成」调试，
 * 只需 `grep ""[CoworkTrace]" <app日志>` 一行出该 session 的完整时间线。
 *
 * 每个 session 会记录一次 turn 起点（markCoworkTurnStart），其后所有 `coworkTrace`
 * 打印相对起点的 `+Ns` 偏移 + 绝对 ISO 时间戳，方便看每一段的耗时分布。
 * turn 完成后调用 `finishCoworkTurn` 清掉内存基线，避免长驻时泄漏。
 */
const turnStarts = new Map<string, number>();

/** 标记某 session 一次 turn 的起点（一般放在适配器 runTurn 真正开始处）。 */
export const markCoworkTurnStart = (sessionId: string, atMs = Date.now()): void => {
  turnStarts.set(sessionId, atMs);
};

/**
 * 打印一条统一时间线日志。
 * @param sessionId 会话 id
 * @param phase 阶段名（小写点分，如 ipc.startSession / adapter.ack / stream.forward / engine.complete）
 * @param extra 附加信息（可选，如 messageType / abortReason）
 */
export const coworkTrace = (sessionId: string, phase: string, extra = ''): void => {
  const base = turnStarts.get(sessionId);
  const now = Date.now();
  const offset = base === undefined ? '' : `+${now - base}ms`;
  const suffix = extra ? ` ${extra}` : '';
  // 统一前缀：`[CoworkTrace] <ISO时间> <phase> session=<id> +<N>ms <extra>`
  console.log(`[CoworkTrace] ${new Date(now).toISOString()} ${phase} session=${sessionId} ${offset}${suffix}`);
};

/** 一轮 turn 结束（无论成败），清掉内存基线。 */
export const finishCoworkTurn = (sessionId: string): void => {
  turnStarts.delete(sessionId);
};