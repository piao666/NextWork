import { expect, test } from 'vitest';

import { t as mainT } from '../main/i18n';
import { i18nService } from '../renderer/services/i18n';
import { isLocalProviderSkippedError, resolveScheduledTaskOnlyErrorKey } from './scheduledTaskOnlyErrorKeys';

// 2026-10-15 客户机实录（娱乐新闻 e533d1f0，job 833bc376，FailoverError）。
// 同一句原文此前在 main 落库链被通用表说成「访问流量太密集啦…」、任务侧
// 说成「当前任务模型暂不可用…」—— 2026-11-04 统一后，main 落库链
// （surfaceCronRunFailureMessage）与本函数同判据同文案。
const RATE_LIMIT_RAW = '⚠️ API rate limit reached. Please try again later.';

test('限流原文归类到定时任务专属文案（不再是「访问流量太密集」）', () => {
  expect(resolveScheduledTaskOnlyErrorKey(RATE_LIMIT_RAW))
    .toBe('scheduledTasksModelTemporarilyUnavailable');
});

test('普通对话链的通用兜底 `LLM request failed.` 不进任务表', () => {
  // 报错一/二（模型请求失败 vs 当前任务模型暂不可用）的统一口径：这句原文
  // 两边都判不出面别（classify=ModelRequestFailed），都回落通用文案
  // 「模型请求失败」—— main 单方面把它判进任务表会制造新的两句话。
  expect(resolveScheduledTaskOnlyErrorKey('LLM request failed.')).toBeNull();
});

test('预扣费 403 不被「模型不可用」文案吃掉', () => {
  expect(resolveScheduledTaskOnlyErrorKey(
    'HTTP 403: 预扣费额度失败, 用户剩余额度: ¥5.558049, 需要预扣费额度: ¥7.216267',
  )).toBeNull();
});

// 2026-11-06 现场（诊断包 定时 科技动态 ca349836）：本地 provider 预检
// 2500ms 超时，引擎把 run 记成 skipped + run.error 带「跳过」全句。正则此前
// 只认退役判词 `endpoint is not reachable`，现役的 `preflight failed` 从未
// 命中，界面只剩「跳过」状态词。两条判词（现役 + 退役）都要进本地服务文案。
test('本地 provider 预检失败（现役判词）归类到「本地服务暂未就绪」', () => {
  const current = 'This automation uses lobsterai-server/qwen3.6-plus but the local provider preflight failed at http://127.0.0.1:50585/v1. The candidate is unavailable for this run; OpenClaw will retry its provider preflight on a later scheduled run. Last error: Local provider preflight exceeded its configured 2500ms deadline | request timed out';
  expect(resolveScheduledTaskOnlyErrorKey(current))
    .toBe('scheduledTasksLocalProviderRetrying');
  expect(isLocalProviderSkippedError(current)).toBe(true);
  // 退役判词（旧版引擎落的历史 run 记录）同判。
  const legacy = 'Agent cron job uses lobsterai-server/qwen3.6-flash but the local provider endpoint is not reachable at http://127.0.0.1:50106/v1. Skipping this cron run; OpenClaw will retry the provider preflight on a later scheduled run. Last error: TimeoutError: request timed out';
  expect(resolveScheduledTaskOnlyErrorKey(legacy))
    .toBe('scheduledTasksLocalProviderRetrying');
  expect(isLocalProviderSkippedError(legacy)).toBe(true);
  // 无关错误不误收（渲染层用它决定 skipped 提示横幅显不显示）。
  expect(isLocalProviderSkippedError('Model qwen3.6-plus was not found')).toBe(false);
  expect(isLocalProviderSkippedError('')).toBe(false);
});

// 2026-11-06 现场（诊断包 定时 每日分享一首古诗 2e712cff）：退出登录窗口里
// 定时任务三次触发，本机 token proxy 守卫回 503 "No auth tokens available"，
// 引擎包成 `HTTP 503: "No auth tokens available"`，此前被通用 `\b50[023]\b`
// 规则说成「服务端出现错误，请稍后重试」—— 不是服务端故障，是账号未登录。
test('signed-out token guard 503 归类到「账号未登录」文案', () => {
  for (const raw of [
    'No auth tokens available',
    '503 "No auth tokens available"',
    'HTTP 503: "No auth tokens available"',
  ]) {
    expect(resolveScheduledTaskOnlyErrorKey(raw)).toBe('scheduledTasksAuthTokensUnavailable');
  }
  // 不误收：真正的服务端 502/503（有上游原文）仍走通用链。
  expect(resolveScheduledTaskOnlyErrorKey('FailoverError: HTTP 502: "Token proxy upstream error"')).toBeNull();
  expect(resolveScheduledTaskOnlyErrorKey('HTTP 503: Service Unavailable')).toBeNull();
});

// 2026-11-05 现场：用户在「Cron 时区」填 `bejing`，表单原样透传给引擎，
// cron.add 在第三方 cron 库（croner 的 CronDate/toTZ）里炸掉，整段英文原文
// 糊在「保存失败：」后面。原文最外层被网关包成 `invalid cron.add params: ...`，
// 内层四条判词必须都认得出（注意 `timezone` 与 `time zone` 差一个空格）。
test('非法 Cron 时区的引擎原文归类到一句中文', () => {
  const site = "保存失败: invalid cron.add params: CronDate: Failed to convert date to timezone 'bejing'. This may happen with invalid timezone names or dates. Original error: toTZ: Invalid timezone 'beijing' or date. Please provide a valid IANA timezone (e.g., 'America/New_York', 'Europe/Stockholm'). Original error: Invalid time zone specified: beijing";
  expect(resolveScheduledTaskOnlyErrorKey(site)).toBe('scheduledTasksInvalidCronTimezone');
  expect(resolveScheduledTaskOnlyErrorKey(
    "Failed to convert date to timezone 'bejing'.",
  )).toBe('scheduledTasksInvalidCronTimezone');
  expect(resolveScheduledTaskOnlyErrorKey(
    "toTZ: Invalid timezone 'beijing' or date.",
  )).toBe('scheduledTasksInvalidCronTimezone');
  expect(resolveScheduledTaskOnlyErrorKey(
    'Please provide a valid IANA timezone (e.g., America/New_York).',
  )).toBe('scheduledTasksInvalidCronTimezone');
  expect(resolveScheduledTaskOnlyErrorKey(
    'Invalid time zone specified: beijing',
  )).toBe('scheduledTasksInvalidCronTimezone');
});

// coworkActiveError 的 isNamedCauseCopy 靠两侧文案整句前缀匹配决定错误条
// 弹不弹 —— main/i18n 与 renderer/services/i18n 对这 8 个 key 的文案只要
// 漂移一个字，错误条就静默失弹。这条用例把两侧锁死。
const OWN_KEYS = [
  'scheduledTasksLocalProviderRetrying',
  'scheduledTasksAuthTokensUnavailable',
  'scheduledTasksDeliveryChannelRequired',
  'scheduledTasksDeliveryChannelUnavailable',
  'scheduledTasksLegacyWorkspaceData',
  'scheduledTasksRunCancelledJobPaused',
  'scheduledTasksRunCancelled',
  'scheduledTasksModelTemporarilyUnavailable',
  'scheduledTasksFormValidationModelUnavailable',
  'scheduledTasksInvalidCronTimezone',
] as const;

test('main 与 renderer 两张 i18n 表的任务专属文案一字不差', () => {
  for (const key of OWN_KEYS) {
    expect(mainT(key), key).toBe(i18nService.t(key));
  }
});
