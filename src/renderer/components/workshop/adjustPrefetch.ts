/**
 * 「修改」弹窗打开时，要不要预取提案详情（2026-12-01）。
 *
 * 纯判据，无副作用。调用方（WorkshopView 的「弹窗预取」effect）拿返回值去发请求。
 *
 * 背景：点「发送修改」后的链路第一步是 `ensureDetail` —— 详情没缓存时要现发 inspect
 * 拿 revisionHash，而 inspect 在引擎发「就绪」后的头 30 多秒里会被启动维护拖到
 * 8~34 秒。那段时间用户只能盯着按钮上的「提交中…」。弹窗一打开就补读，
 * 用户读提案、打修订意见的几秒正好把它消化掉。
 *
 * 为什么单独抽成函数：WorkshopView 是个大组件，项目里也没有渲染测试依赖
 * （无 @testing-library），判据写在 effect 里就没法测。这里的每一条分支都对应一种
 * 真实场景，见各 case 的注释与同名测试文件。
 */

export type AdjustPrefetchInput = {
  /** 弹窗当前瞄准的提案 id；弹窗关着时为 null。 */
  targetId: string | null;
  /** 本次弹窗已经为哪条提案补读过（ref 的当前值）；没补读过为 null。 */
  prefetchedFor: string | null;
  /** 这条提案的详情里现在有没有可用的 revisionHash。 */
  hasRevisionHash: boolean;
};

export type AdjustPrefetchDecision = {
  /** 要写回去的 ref 值。 */
  nextPrefetchedFor: string | null;
  /** 要为其发 inspect 的提案 id；不需要发时为 null。 */
  inspectId: string | null;
};

const NO_INSPECT = (nextPrefetchedFor: string | null): AdjustPrefetchDecision => ({
  nextPrefetchedFor,
  inspectId: null,
});

export const decideAdjustPrefetch = (input: AdjustPrefetchInput): AdjustPrefetchDecision => {
  // 弹窗关着：清掉记录，下次打开重新来。
  if (input.targetId === null) return NO_INSPECT(null);

  // 本次弹窗已经为这条补读过 ⇒ 不再发。
  // effect 的依赖里有 `details`，下面三种情况都会让它重跑，这里一律挡住：
  //   ① 读成功、详情回来了 —— 此时 hasRevisionHash 已为 true，下一道闸也能挡，
  //      但判据不该依赖「引擎一定给了哈希」；
  //   ② 读失败 —— details 没变，任何别的 state 触发重渲染都会重跑 ⇒ 不挡就是失败风暴；
  //   ③ 读回来却没有 revisionHash —— hasRevisionHash 仍是 false，只有这道闸能挡。
  if (input.prefetchedFor === input.targetId) return NO_INSPECT(input.prefetchedFor);

  // 已有可用哈希 ⇒ 什么都不做。列表路径的「修改」按钮本来就要求有哈希才可点，
  // 所以那条路上这里恒不发请求；看板路径下详情已加载完时同样零请求。
  if (input.hasRevisionHash) return NO_INSPECT(input.targetId);

  // 没有哈希（从没读过 / 读失败 / 读回来却缺哈希）⇒ 立刻补读，并记下「已为这条补读过」。
  return { nextPrefetchedFor: input.targetId, inspectId: input.targetId };
};
