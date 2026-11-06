/**
 * [C5/S5] delivery 判据收口——照 sessionTargetPolicy 的样式。
 *
 * 此前 8 个归一化函数散在 handlers.ts（applyLocalAnnounceDeliveryNormalization /
 * normalizeImAnnounceDeliveryTo / isCasingOnlyTargetDifference /
 * restoreAnnounceDeliveryHintsFromGateway / buildAnnounceNormalizationPatch），
 * 判据是隐式的——Renderer 侧 utils.ts:612 靠注释引用其行为，无类型/测试约束。
 * 本模块把核心判据提取为可导出、可测试的纯函数，作为全部出口的唯一判据源。
 */

export interface DeliveryTargetCandidate {
  channel?: string;
  to?: string;
  accountId?: string;
}

/** 判据一：是否有显式投递靶标（channel + to 均非空）。 */
export function hasExplicitDeliveryTarget(target: DeliveryTargetCandidate): boolean {
  return Boolean(target.channel?.trim() && target.to?.trim());
}

/** 判据二：两个 target 是否仅大小写不同（还原通道的唯一合法差异）。 */
export function isCasingOnlyTargetDifference(current: string, candidate: string): boolean {
  return current.trim().toLowerCase() === candidate.trim().toLowerCase();
}

/** 判据三：畸形靶标——peerId 等于渠道名（或其别名），不是真实会话。 */
export function isChannelNameAsPeerId(
  channel: string,
  peerId: string,
  channelAliases: string[] = [],
): boolean {
  const normalized = peerId.trim().toLowerCase();
  if (!normalized) return false;
  const names = [channel, ...channelAliases].map(name => name.trim().toLowerCase());
  return names.includes(normalized);
}

/** 判据四：渠道已不存在（降级条件——目标 channel 不在当前可用列表）。 */
export function isChannelUnavailable(
  targetChannel: string,
  availableChannels: string[],
): boolean {
  const normalized = targetChannel.trim().toLowerCase();
  return !availableChannels.some(ch => ch.trim().toLowerCase() === normalized);
}

/**
 * 判据五（组合）：还原 gateway 提示是否可采纳。
 * 仅当 candidate 与 current 仅大小写不同才采纳（109eb657 的收口），
 * 带未知前缀或结构差异的候选一律拒绝。
 */
export function shouldAcceptGatewayHint(
  currentTo: string,
  candidateTo: string,
): boolean {
  return isCasingOnlyTargetDifference(currentTo, candidateTo);
}

/** 剥离 IM 子类型前缀（direct:ou_xxx → ou_xxx）。 */
export function stripImSubtypePrefix(conversationId: string): string {
  const trimmed = conversationId.trim();
  if (!trimmed.includes(':')) return trimmed;
  const knownPrefixes = /^(direct|group|user|channel|cid):/;
  if (knownPrefixes.test(trimmed)) {
    return trimmed.replace(knownPrefixes, '');
  }
  // 未知前缀（如 channel:）也剥——引擎侧 isChannelNameAsPeerId 会拦截
  return trimmed.replace(/^[^:]+:/, '');
}
