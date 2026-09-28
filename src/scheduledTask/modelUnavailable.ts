import { classifyErrorKey, CoworkErrorI18nKey, isLobsterAIQuotaExhaustedError } from '../common/coworkErrorClassify';

// OpenClaw cron 拒绝 payload.model 的报错原文（引擎侧
// openclaw/src/cron/isolated-agent/model-selection.ts -> formatCronPayloadModelRejection）：
// 引擎的 agents.defaults.models 名单落后于服务端模型目录，或任务引用的模型
// 已被停用/回收，自动执行的定时任务会因此连续失败。
//
// ⚠️ 引擎换过一次文案，必须两种都认（2026-09-22 实测）：
//   旧：cron payload.model "x" rejected by agents.defaults.models allowlist: x is not in [...]
//   新：automation model override 'x' rejected by agents.defaults.models: x is not in [...]
// 只按旧文案匹配会整条失配 —— 报错漏翻中文（详情块/运行历史透出英文原文），
// main 侧自动重试也跟着哑掉（它与展示侧共用本函数）。所以判定不锚定措辞，
// 只认「谁被拒 + 拒绝理由」两段：前缀（旧/新两种）→ rejected → 名单类理由。
// 引擎再改文案时，只要理由还是"不在名单里"，仍然命中。
//
// 不命中的形态（也不该命中）：`automation model override 'openai/' rejected:
// invalid model: openai/` 是 ref 格式写错，换模型救不了，属于配置错误。
const CRON_MODEL_OVERRIDE_REJECTION_RE =
  /(?:cron payload\.model|automation model override)[\s\S]{0,300}?\brejected\b[\s\S]{0,300}?(?:is not in \[|model not allowed|allowlist)/i;

/**
 * 是否为“任务模型不可用”类失败：目录/allowlist stale、模型被下架或访问
 * 被收回。main 侧用它触发自动重试，renderer 侧用它归类 UI 文案。
 */
export function isScheduledTaskModelUnavailableError(lastError: string | null | undefined): boolean {
  if (!lastError) return false;
  if (CRON_MODEL_OVERRIDE_REJECTION_RE.test(lastError)) return true;
  // 欠费优先于「模型不可用」。上游对余额耗尽常回带 forbidden / 无权访问 字样的
  // 403（NewAPI 实测：`403 用户额度不足, 剩余额度: ¥0.000000`，引擎还会把它归一成
  // failoverReason=auth、文案只剩 `LLM request failed.`），会被下面的权限规则抢答成
  // ModelAccessDenied。界面于是把「该充值」说成「该重新选择模型」—— 换哪个模型都没钱；
  // main 侧还会据此真的改掉 payload.model 重跑并 toast「已自动切换到 …」。
  // 2026-09-27 账号 17800000012 实测（测试反馈：以前提示余额不足，现在提示模型不可用）。
  // 复用 token proxy 收集欠费证据的同一个判定，不另立正则。
  if (isLobsterAIQuotaExhaustedError(lastError)) return false;
  const errorKey = classifyErrorKey(lastError);
  return (
    errorKey === 'coworkErrorModelNotFound'
    || errorKey === CoworkErrorI18nKey.ModelAccessDenied
  );
}
