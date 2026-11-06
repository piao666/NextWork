import { expect, test } from 'vitest';

import { t as mainT } from '../main/i18n';
import { i18nService } from '../renderer/services/i18n';
import { resolveScheduledTaskOnlyErrorKey } from './scheduledTaskOnlyErrorKeys';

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
