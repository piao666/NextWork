/**
 * fork「续接会话」的标题生成。
 *
 * 为什么不是简单的 `${source.title}（续）`（2026-10-15 用户报障）：
 * 「（续）」是会**累积**的 —— 定时任务超限卡片上连点两次「新建对话」，侧边栏就长出
 * 「科技早报（续）（续）」，点三次是「（续）（续）（续）」。既看不出先后，又长得没边。
 * 用户的要求：改成**编号** —— `科技早报（续1）`、`科技早报（续2）`。
 *
 * 兼容两种历史形态，保证编号**不会因为旧脏标题而继续变长**：
 *   - `X（续）`       旧版本第一次续接写下的，按第 1 次算 → 下一次 fork 给 `（续2）`；
 *   - `X（续）（续）` 旧版本累积出来的脏标题，后缀被**整段剥掉**再编号 →
 *                     base 取 `X`，下一次 fork 给 `（续2）`，不会长成 `（续）（续2）`。
 * 放在 shared 而非主进程内部，是因为渲染侧将来若要按同一规则显示/截断标题，
 * 需要同一份判据 —— 两处各写一套正则，改一处就会静默漂移。
 */

/** 标题末尾的续接后缀：`（续）` 或 `（续N）`（全角括号，与旧版写下的形态一致）。 */
const CONTINUATION_SUFFIX_RE = /（续(\d*)）$/;

/**
 * 由源会话标题推出续接会话的标题。源标题没有续接后缀时给 `（续1）`。
 */
export const buildContinuationSessionTitle = (sourceTitle: string): string => {
  let base = sourceTitle.trim();
  let maxUsed = 0;

  // 一路剥到尾：既兼容旧版的单层「（续）」，也把历史累积的多层后缀一次清干净。
  for (;;) {
    const matched = CONTINUATION_SUFFIX_RE.exec(base);
    if (!matched) break;
    // 注意只有 1 个捕获组：`（`/`）` 是全角括号，不是分组。
    const parsed = Number.parseInt(matched[1], 10);
    // 没带数字的「（续）」按第 1 次算 —— 它正是旧版第一次续接留下的形态。
    maxUsed = Math.max(maxUsed, Number.isFinite(parsed) && parsed > 0 ? parsed : 1);
    const stripped = base.slice(0, matched.index).trim();
    // 剥空（标题本来就叫「（续）」之类）时收手，别交出一个空标题。
    if (!stripped) break;
    base = stripped;
  }

  return `${base}（续${maxUsed + 1}）`;
};