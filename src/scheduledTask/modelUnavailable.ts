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
 *
 * 宽判据，不区分「谁拒的」。要区分时用下面的 isUpstreamModelMissingError
 * （兜底决议需要知道是引擎 allowlist 拒的，还是上游网关说没有）。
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

/**
 * 上游（推理网关）明确回答「没有这个模型」—— 请求**发出去了**，是对方回 404 /
 * model_not_found 打回来的。
 *
 * 与 isScheduledTaskModelUnavailableError 的分工：后者是「该不该提示用户重新选
 * 模型」的宽判据（allowlist 拒绝、访问被收回、上游 404 都算在内）；本条只挑出
 * **上游 404** 这一种，用途是给兜底决议提供「模型目录已经不可信」的证据 ——
 * 见 cronModelFallback 的 `currentModelRejectedUpstream`。
 *
 * 为什么必须和 allowlist 拒绝分开（2026-10-12 客户实测）：
 * 引擎 allowlist 拒绝时请求根本没出本机，刷新一次目录/配置再拿同一个模型重跑，
 * 完全可能就通了 —— 这正是兜底里 `retry-current` 存在的理由。而上游已经明说没有
 * 这个模型时，**服务端的模型列表接口却还列着它**（列表与推理网关两条链路不一致），
 * 于是「目录里有它 → 判重跑」会变成永久自旋：那一晚测试网关
 * model-api-test.maas.com.cn 对 glm-4.7 每轮回 `404 Model not exist`，任务连续
 * 失败 7 次，日志里只有一串 `auto-retried ... after model catalog refresh`，
 * 从来没有 `switched the job to`。判据要能把这两种失败分开，兜底才敢在目录说
 * 「它还在」的时候照样换掉它。
 */
export function isUpstreamModelMissingError(lastError: string | null | undefined): boolean {
  if (!lastError) return false;
  // allowlist 拒绝：请求没出本机，不属于「上游说没有」，保留重跑那条路。
  if (CRON_MODEL_OVERRIDE_REJECTION_RE.test(lastError)) return false;
  // 引擎的 failover 决策行（`reason=model_not_found`）与最终报错文案（404
  // Model not exist.）都可能落进 lastError，两种都认，不锚定单一措辞。
  if (/model_not_found|Model not exist/i.test(lastError)) return true;
  return classifyErrorKey(lastError) === 'coworkErrorModelNotFound';
}
