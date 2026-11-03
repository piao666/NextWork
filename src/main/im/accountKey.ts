/**
 * 实例 → OpenClaw 渠道 accountId 的派生规则（2026-11-03 提取）。
 *
 * 这套规则原本只活在 openclawConfigSync.ts（写渠道 accounts 的 key），
 * BUG-008 需要在 imStore 侧反查「job 绑定的 accountId 还有没有对应实例」，
 * 复刻一份必然漂移——106dfeafa 的教训写在 isPlatformStillDeliverable 注释里
 * （「规则一漂移就会把正常靶标降级掉」）。提取成唯一实现，两侧共用。
 *
 * 规则（与 openclawConfigSync 写侧逐字一致）：
 * - NIM：instanceId 前 8 位优先，缺失退 deriveNimAccountId（nimToken 拆段 /
 *   appKey:account），两者都可能为 null；
 * - Email：instanceId 原值（email-1 / email-work / uuid，无截断）；
 * - 其余多实例平台（dingtalk/feishu/qq/wecom/telegram/discord/popo）：
 *   instanceId 前 8 位。
 */

import type { Platform } from '../../shared/platform';

interface AccountKeyInstanceShape {
  instanceId?: string;
  nimToken?: string;
  appKey?: string;
  account?: string;
}

/** NIM 的无 instanceId 兜底派生（nimToken 三段取前两段，或 appKey:account）。 */
export function deriveNimAccountId(
  instance: Pick<AccountKeyInstanceShape, 'nimToken' | 'appKey' | 'account'>,
): string | null {
  const nimToken = instance.nimToken?.trim();
  if (nimToken) {
    const delimiter = nimToken.includes('|') ? '|' : '-';
    const parts = nimToken.split(delimiter).map((part) => part.trim());
    if (parts.length === 3 && parts[0] && parts[1]) {
      return `${parts[0]}:${parts[1]}`;
    }
  }
  if (instance.appKey && instance.account) {
    return `${instance.appKey}:${instance.account}`;
  }
  return null;
}

/**
 * 某实例在 OpenClaw 渠道 accounts 里的 key；派不出（缺 instanceId 且 NIM
 * 兜底也失败）返回 null，调用方按「查无此账号」不处理。
 */
export function deriveInstanceAccountKey(
  platform: Platform,
  instance: AccountKeyInstanceShape,
): string | null {
  if (platform === 'nim') {
    const trimmed = instance.instanceId?.trim();
    if (trimmed) return trimmed.slice(0, 8);
    return deriveNimAccountId(instance);
  }
  if (platform === 'email') {
    return instance.instanceId || null;
  }
  const instanceId = instance.instanceId;
  return instanceId ? instanceId.slice(0, 8) : null;
}
