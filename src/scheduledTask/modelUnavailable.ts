import { classifyErrorKey, CoworkErrorI18nKey } from '../common/coworkErrorClassify';

// OpenClaw cron 拒绝 payload.model 的报错原文：引擎侧 agents.defaults.models
// allowlist 落后于服务端模型目录（管理端调整后引擎未同步），自动执行的
// 定时任务会因此连续失败。手动重试能恢复，正是因为手动链路带模型目录
// 刷新 + 配置同步。
const CRON_MODEL_ALLOWLIST_RE = /cron payload\.model .* rejected by agents\.defaults\.models allowlist/i;

/**
 * 是否为“任务模型不可用”类失败：目录/allowlist stale、模型被下架或访问
 * 被收回。main 侧用它触发自动重试，renderer 侧用它归类 UI 文案。
 */
export function isScheduledTaskModelUnavailableError(lastError: string | null | undefined): boolean {
  if (!lastError) return false;
  if (CRON_MODEL_ALLOWLIST_RE.test(lastError)) return true;
  const errorKey = classifyErrorKey(lastError);
  return (
    errorKey === 'coworkErrorModelNotFound'
    || errorKey === CoworkErrorI18nKey.ModelAccessDenied
  );
}
