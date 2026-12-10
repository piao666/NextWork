import { describe, expect, test } from 'vitest';

import { DeliveryMode } from '../../../scheduledTask/constants';
import type { ScheduledTask, ScheduledTaskConversationOption } from '../../../scheduledTask/types';
import { i18nService } from '../../services/i18n';
import type { Model } from '../../store/slices/modelSlice';
import {
  channelOptionMatchesSelection,
  conversationOptionMatchesValue,
  formatDateTimeMinute,
  formatDeliveryLabel,
  formatElapsedDuration,
  formatScheduledTaskLastError,
  formatScheduledTaskRunError,
  getTaskDisplayStatus,
  isEngineInternalSessionKey,
  isLocalProviderSkippedError,
  isPromptScheduleFrequencyMismatch,
  isSavedTaskModelRefTrusted,
  isScheduledTaskBalanceShortageError,
  isScheduledTaskModelUnavailable,
  isValidCronTimeZone,
  localizeScheduledTaskDeliveryError,
  resolveScheduledTaskErrorDetail,
  shouldLoadRunSessionContent,
  shouldShowRunDeliveryBadge,
  stripCronMetadataPrefix,
  TaskDisplayStatus,
} from './utils';

function makeTask(overrides: {
  enabled?: boolean;
  runningAtMs?: number | null;
  lastRunAtMs?: number | null;
  lastStatus?: ScheduledTask['state']['lastStatus'];
  lastError?: string | null;
  payloadModel?: string;
  timeoutSeconds?: number;
}): ScheduledTask {
  return {
    id: 'task-1',
    name: 'Task',
    description: '',
    enabled: overrides.enabled ?? true,
    schedule: { kind: 'cron', expr: '0 9 * * *' },
    sessionTarget: 'isolated',
    wakeMode: 'now',
    payload: {
      kind: 'agentTurn',
      message: 'hello',
      ...(overrides.payloadModel !== undefined ? { model: overrides.payloadModel } : {}),
      ...(overrides.timeoutSeconds !== undefined ? { timeoutSeconds: overrides.timeoutSeconds } : {}),
    },
    delivery: { mode: 'none' },
    agentId: null,
    sessionKey: null,
    state: {
      nextRunAtMs: null,
      lastRunAtMs: overrides.lastRunAtMs ?? null,
      lastStatus: overrides.lastStatus ?? null,
      lastError: overrides.lastError ?? null,
      lastDurationMs: null,
      runningAtMs: overrides.runningAtMs ?? null,
      consecutiveErrors: 0,
    },
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  } as ScheduledTask;
}

function makeServerModel(id: string): Model {
  return { id, name: id, isServerModel: true };
}

describe('getTaskDisplayStatus', () => {
  test('running wins over everything, including paused', () => {
    expect(
      getTaskDisplayStatus(makeTask({ runningAtMs: Date.now() - 1_000, enabled: false })),
    ).toBe(TaskDisplayStatus.Running);
    expect(getTaskDisplayStatus(makeTask({ lastStatus: 'running' }))).toBe(
      TaskDisplayStatus.Running,
    );
  });

  // 2026-11-13 报障（「引擎启动后显示已运行 5m7s」）：引擎冷启动窗口里渲染层拿到
  // 的是快照残影，里面的 runningAtMs 是上一进程留下的瞬时标记；清空它的那次推送
  // 丢了（轮询早退 / ready:false 快照回读都不经过引擎活状态）。原来 1018 行那支
  // 判据「有值就 Running」没有任何时效闸，计时起点从此作废、数字每秒膨胀。
  test('a concluded run (lastRunAtMs >= runningAtMs) stops counting as running', () => {
    // 引擎收尾写 lastRunAtMs = 本轮 startedAt —— 与起飞时写的 runningAtMs 同一
    // 毫秒值（相等或更晚都说明那一轮早收尾了）。顺序执行的前一轮起点必然更早，
    // 所以真在跑的轮次不会命中这个判据（零误报）。
    expect(
      getTaskDisplayStatus(makeTask({
        runningAtMs: 1_700_000_000_000,
        lastRunAtMs: 1_700_000_000_000,
        lastStatus: 'success',
      })),
    ).toBe(TaskDisplayStatus.Success);
    expect(
      getTaskDisplayStatus(makeTask({
        runningAtMs: 1_700_000_000_000,
        lastRunAtMs: 1_700_000_000_500,
        lastStatus: 'error',
      })),
    ).toBe(TaskDisplayStatus.Error);
    // 映射层见 runningAtMs 有值会把 lastStatus 翻成 running（mapGatewayState 的
    // 合流）：同源污染不得经 lastStatus === 'running' 分支 + 15 分钟闸把 Running
    // 续回来 —— 收尾态直接走终局分类。
    expect(
      getTaskDisplayStatus(makeTask({
        runningAtMs: Date.now() - 60_000,
        lastRunAtMs: Date.now() - 60_000,
        lastStatus: 'running',
      })),
    ).not.toBe(TaskDisplayStatus.Running);
  });

  test('a runningAtMs beyond the wall-clock timeout stops counting as running', () => {
    // 缺省上限对齐引擎 agentTurn 安全上限（60 分钟）+ 容差：真在跑的轮次活不到
    // 这之外，越过它的起点一定不是这一轮。
    const staleStartMs = Date.now() - (3_600 * 1000 + 60_000);
    expect(
      getTaskDisplayStatus(makeTask({ runningAtMs: staleStartMs, lastRunAtMs: null, lastStatus: 'success' })),
    ).toBe(TaskDisplayStatus.Success);
  });

  test('the wall-clock limit honors the task timeoutSeconds', () => {
    // 配了 60s 上限：2 分钟前的起点已经越过上限（+30s 容差），按结论判；
    // 30 秒前的起点还在墙内，照常 Running。
    expect(
      getTaskDisplayStatus(makeTask({
        runningAtMs: Date.now() - 120_000,
        lastRunAtMs: null,
        lastStatus: 'success',
        timeoutSeconds: 60,
      })),
    ).toBe(TaskDisplayStatus.Success);
    expect(
      getTaskDisplayStatus(makeTask({
        runningAtMs: Date.now() - 30_000,
        lastRunAtMs: null,
        lastStatus: 'success',
        timeoutSeconds: 60,
      })),
    ).toBe(TaskDisplayStatus.Running);
  });

  test('timeoutSeconds <= 0 falls back to the default safety limit', () => {
    // 引擎把 ≤0 当「无上限」；渲染层不重复引擎分支，按缺省 60 分钟兜底 ——
    // 与 isScheduledTaskTimeoutFailure 的 effectiveTimeoutSeconds 同一约定。
    expect(
      getTaskDisplayStatus(makeTask({
        runningAtMs: Date.now() - 120_000,
        lastRunAtMs: null,
        lastStatus: 'success',
        timeoutSeconds: 0,
      })),
    ).toBe(TaskDisplayStatus.Running);
  });

  test('disabled task shows paused regardless of last result', () => {
    expect(getTaskDisplayStatus(makeTask({ enabled: false, lastStatus: 'error' }))).toBe(
      TaskDisplayStatus.Paused,
    );
  });

  // 引擎的 lastStatus='running' 会残留：run 开始时写进 job state，结束时的写回
  // 一旦被丢（2026-09-27 当天 116 次 started 对 115 次 finished，17:41:15 那一轮
  // 永远没有结局事件）就一直留到下一轮成功才被覆盖；而引擎从不写 runningAtMs，
  // 这个标记是界面判「运行中」的唯一依据。没有时效护栏时卡片会永远显示运行中，
  // 用户看到的就是「上个任务没停止，还显示执行 26 分钟」。
  test('a stale running marker stops counting as running', () => {
    const staleStartMs = Date.now() - 15 * 60 * 1000 - 1_000;
    expect(
      getTaskDisplayStatus(makeTask({ lastStatus: 'running', lastRunAtMs: staleStartMs })),
    ).not.toBe(TaskDisplayStatus.Running);
  });

  test('a fresh running marker still wins', () => {
    expect(
      getTaskDisplayStatus(makeTask({ lastStatus: 'running', lastRunAtMs: Date.now() - 30_000 })),
    ).toBe(TaskDisplayStatus.Running);
  });

  test('without a start timestamp the running marker is trusted', () => {
    // 没有起点就无从谈「陈旧」：宁可多显示一会儿运行中，也不能把真在跑的任务
    // 说成没跑。
    expect(getTaskDisplayStatus(makeTask({ lastStatus: 'running', lastRunAtMs: null }))).toBe(
      TaskDisplayStatus.Running,
    );
  });

  test('enabled task reflects the last run result', () => {
    expect(getTaskDisplayStatus(makeTask({ lastStatus: 'success' }))).toBe(
      TaskDisplayStatus.Success,
    );
    expect(getTaskDisplayStatus(makeTask({ lastStatus: 'error' }))).toBe(TaskDisplayStatus.Error);
    expect(getTaskDisplayStatus(makeTask({ lastStatus: 'skipped' }))).toBe(
      TaskDisplayStatus.Skipped,
    );
  });

  test('enabled task without any run shows never', () => {
    expect(getTaskDisplayStatus(makeTask({}))).toBe(TaskDisplayStatus.Never);
  });
});

describe('isScheduledTaskModelUnavailable', () => {
  const syncedModels = [makeServerModel('glm-5.1'), makeServerModel('qwen3.7-max')];

  test('flags a saved model that no longer resolves after the catalog synced', () => {
    expect(isScheduledTaskModelUnavailable(
      makeTask({ payloadModel: 'lobsterai-server/kimi-k2.5' }),
      syncedModels,
    )).toBe(true);
  });

  test('keeps quiet while the server model list has not synced yet', () => {
    const bootstrapOnly = [{ id: 'local-model', name: 'local' }];
    expect(isScheduledTaskModelUnavailable(
      makeTask({ payloadModel: 'lobsterai-server/kimi-k2.5' }),
      bootstrapOnly,
    )).toBe(false);
  });

  test('a still-resolvable model (ref or bare id) is not flagged', () => {
    expect(isScheduledTaskModelUnavailable(
      makeTask({ payloadModel: 'lobsterai-server/glm-5.1' }),
      syncedModels,
    )).toBe(false);
    expect(isScheduledTaskModelUnavailable(
      makeTask({ payloadModel: 'glm-5.1' }),
      syncedModels,
    )).toBe(false);
  });

  test('tasks without a saved payload model are never flagged', () => {
    expect(isScheduledTaskModelUnavailable(makeTask({}), syncedModels)).toBe(false);
    expect(isScheduledTaskModelUnavailable(makeTask({ payloadModel: '' }), syncedModels)).toBe(
      false,
    );
  });

  test('flags a catalog miss even when the last run succeeded', () => {
    // An admin disabling a model removes it from the synced list while the
    // engine's config-synced allowlist still admits it (until the next
    // login/sync), so runs can stay green for a while — the banner is the only
    // signal the model is gone. Its copy states the fact and suggests
    // switching (no "next run will fail" prediction), so showing it next to a
    // green run status is not a contradiction.
    expect(isScheduledTaskModelUnavailable(
      makeTask({ payloadModel: 'lobsterai-server/kimi-k2.5', lastStatus: 'success' }),
      syncedModels,
    )).toBe(true);
  });

  test('flags the task when the engine allowlist rejected the model', () => {
    // The engine's own verdict (payload.model rejected by allowlist) is the
    // strongest signal — it fires even while the catalog still lists the model.
    expect(isScheduledTaskModelUnavailable(
      makeTask({
        payloadModel: 'lobsterai-server/glm-5.1',
        lastStatus: 'error',
        lastError: 'cron payload.model "lobsterai-server/glm-5.1" rejected by agents.defaults.models allowlist',
      }),
      syncedModels,
    )).toBe(true);
  });

  test('flags the new-shape engine rejection (automation model override)', () => {
    // 2026-09-22 实测：引擎换过文案，前缀从 "cron payload.model" 变成
    // "automation model override"，并且不再有 "allowlist" 字样。只认旧文案的正则
    // 整条失配 —— 生产上这条报错英文原文直接透出，main 侧自动重试也一起哑掉。
    // payloadModel 特意取目录里存在的模型，确保命中只可能来自引擎裁决这一条判据。
    expect(isScheduledTaskModelUnavailable(
      makeTask({
        payloadModel: 'lobsterai-server/glm-5.1',
        lastStatus: 'error',
        lastError:
          "automation model override 'kimi-k2.5' rejected by agents.defaults.models: kimi-k2.5 is not in [deepseek-v4-flash-0731, qwen3.6-flash, (天翼云版) DeepSeek-V4-Flash]",
      }),
      syncedModels,
    )).toBe(true);
  });

  test('flags the new-shape rejection when the policy allow list is the rejecting path', () => {
    expect(isScheduledTaskModelUnavailable(
      makeTask({
        payloadModel: 'lobsterai-server/glm-5.1',
        lastStatus: 'error',
        lastError:
          "automation model override 'openai/gpt-5.5' rejected by agents.defaults.modelPolicy.allow: openai/gpt-5.5 is not in [qwen3.6-flash]",
      }),
      syncedModels,
    )).toBe(true);
  });

  test('a malformed model ref is not "unavailable" (switching models would not help)', () => {
    expect(isScheduledTaskModelUnavailable(
      makeTask({
        payloadModel: 'lobsterai-server/glm-5.1',
        lastStatus: 'error',
        lastError: "automation model override 'openai/' rejected: invalid model: openai/",
      }),
      syncedModels,
    )).toBe(false);
  });

  test('flags the task when the engine says model not found even if the catalog lists it', () => {
    expect(isScheduledTaskModelUnavailable(
      makeTask({
        payloadModel: 'lobsterai-server/glm-5.1',
        lastStatus: 'error',
        lastError: 'FailoverError: model "glm-5.1" not found',
      }),
      syncedModels,
    )).toBe(true);
  });

  test('engine hiccup errors do not trigger the model-unavailable banner', () => {
    // 502/timeouts are server-side trouble, not "the model is gone" — the
    // model still resolves and the red error banner already covers them.
    expect(isScheduledTaskModelUnavailable(
      makeTask({
        payloadModel: 'lobsterai-server/glm-5.1',
        lastStatus: 'error',
        lastError: 'FailoverError: HTTP 502: "Token proxy upstream error"',
      }),
      syncedModels,
    )).toBe(false);
  });
});

describe('isSavedTaskModelRefTrusted', () => {
  test('trusts an untouched ref whose last run succeeded', () => {
    expect(isSavedTaskModelRefTrusted(
      makeTask({ payloadModel: 'lobsterai-server/kimi-k2.5', lastStatus: 'success' }),
      'lobsterai-server/kimi-k2.5',
    )).toBe(true);
  });

  test('does not trust the ref when the last run failed', () => {
    expect(isSavedTaskModelRefTrusted(
      makeTask({ payloadModel: 'lobsterai-server/kimi-k2.5', lastStatus: 'error' }),
      'lobsterai-server/kimi-k2.5',
    )).toBe(false);
  });

  test('does not trust a ref the user changed away from and back to a different value', () => {
    expect(isSavedTaskModelRefTrusted(
      makeTask({ payloadModel: 'lobsterai-server/kimi-k2.5', lastStatus: 'success' }),
      'lobsterai-server/glm-5.1',
    )).toBe(false);
  });
});

describe('formatScheduledTaskLastError', () => {
  test('endpoint-closed 判词追加后的 error 说「当前模型已不可用」（与详情弹窗统一）', () => {
    // 2026-11-09 现场（诊断包 058d3126 第二版）：上游 400 InvalidEndpoint.ClosedEndpoint，
    // 引擎洗成 schema 模板，main 侧 annotateRunsWithEndpointClosed /
    // annotateTasksWithUpstreamEvidence 把 proxy 判词追加到 run.error / state.lastError
    // 尾巴上。修复前 classify 认不出判词 → 运行历史列表与任务 banner 说
    // 「请求内容异常」，详情弹窗（读翻案后的会话消息）说「当前模型已不可用」——
    // 同一轮两句话打架，用户要求统一。
    const annotated = 'LLM request failed: provider rejected the request schema or tool payload. '
      + '({"error":{"message":"The request targeted an endpoint that is currently closed or '
      + 'temporarily unavailable. Request id: 0217942049013153f3d3e58bfdffea9769710a7767b276c3db0389",'
      + '"type":"Bad Request","param":"","code":"InvalidEndpoint.ClosedEndpoint"}})';
    expect(formatScheduledTaskRunError(annotated)).toBe('当前模型已不可用，请重新选择');
    expect(formatScheduledTaskLastError(annotated)).toBe('当前模型已不可用，请重新选择');
  });

  test('replaces a skipped local provider preflight failure with friendly copy', () => {
    const rawError = 'Agent cron job uses lobsterai-server/qwen3.6-flash but the local provider endpoint is not reachable at http://127.0.0.1:50106/v1. Skipping this cron run; OpenClaw will retry the provider preflight on a later scheduled run. Last error: TimeoutError: request timed out';

    expect(formatScheduledTaskLastError(rawError)).toBe(
      i18nService.t('scheduledTasksLocalProviderRetrying'),
    );
  });

  test('replaces the current-shape preflight deadline skip with friendly copy', () => {
    // 2026-11-06 现场（诊断包 定时 科技动态 ca349836）：预检 2500ms 超时被
    // 记成 skipped，引擎现役判词是 `the local provider preflight failed at ...`
    // （model-preflight.runtime.ts 的 formatUnavailableReason），旧正则只认
    // 退役的 `endpoint is not reachable`，从未命中 —— 界面只剩「跳过」两个字。
    const rawError = 'This automation uses lobsterai-server/qwen3.6-plus but the local provider preflight failed at http://127.0.0.1:50585/v1. The candidate is unavailable for this run; OpenClaw will retry its provider preflight on a later scheduled run. Last error: Local provider preflight exceeded its configured 2500ms deadline | request timed out';

    expect(formatScheduledTaskLastError(rawError)).toBe(
      i18nService.t('scheduledTasksLocalProviderRetrying'),
    );
    expect(isLocalProviderSkippedError(rawError)).toBe(true);
  });

  test('replaces the signed-out 503 guard error with the signed-out copy', () => {
    // 2026-11-06 现场（诊断包 定时 每日分享一首古诗 2e712cff）：测试者退出登录
    // 后定时任务照常触发，本机 token proxy 守卫回 503 "No auth tokens available"
    // （请求没出本机），引擎包成 `HTTP 503: "No auth tokens available"`。
    // 用户要求不要说成「服务端出现错误」。
    const raws = [
      'No auth tokens available',
      '503 "No auth tokens available"',
      'HTTP 503: "No auth tokens available"',
    ];
    for (const rawError of raws) {
      expect(formatScheduledTaskLastError(rawError)).toBe(
        i18nService.t('scheduledTasksAuthTokensUnavailable'),
      );
      expect(formatScheduledTaskRunError(rawError)).toBe(
        i18nService.t('scheduledTasksAuthTokensUnavailable'),
      );
      expect(resolveScheduledTaskErrorDetail(rawError)).toBe(rawError);
    }
  });

  test('uses neutral task-model copy for an ambiguous rate-limit error', () => {
    expect(formatScheduledTaskLastError(
      'FailoverError: API rate limit reached. Please try again later.',
    )).toBe(i18nService.t('scheduledTasksModelTemporarilyUnavailable'));
  });

  test('replaces an unavailable task model error with friendly copy', () => {
    // Model-not-found and the cron allowlist rejection share one root cause
    // (task's stored model ref is unavailable), so both route to the
    // re-pick-the-model copy instead of the generic settings guidance.
    expect(formatScheduledTaskLastError('Model qwen3.6-plus was not found')).toBe(
      i18nService.t('scheduledTasksFormValidationModelUnavailable'),
    );
  });

  test('replaces a cron model allowlist rejection with friendly copy', () => {
    const rawError = "cron payload.model 'deepseek-v4-pro-0813' rejected by agents.defaults.models allowlist: deepseek-v4-pro-0813 is not in [qwen3.6-flash]";

    expect(formatScheduledTaskLastError(rawError)).toBe(
      i18nService.t('scheduledTasksFormValidationModelUnavailable'),
    );
  });

  test('replaces the new-shape engine rejection with friendly copy', () => {
    // 用户实际看到的那条（2026-09-22 截图）：模型被停用后，任务详情与运行历史
    // 直接透出这段英文。文案换成中文，判定见 modelUnavailable.ts。
    const rawError =
      "automation model override 'kimi-k2.5' rejected by agents.defaults.models: kimi-k2.5 is not in [deepseek-v4-flash-0731, qwen3.6-flash, (天翼云版) DeepSeek-V4-Flash]";

    expect(formatScheduledTaskLastError(rawError)).toBe(
      i18nService.t('scheduledTasksFormValidationModelUnavailable'),
    );
  });

  test('replaces the engine channel-required delivery error with friendly copy', () => {
    const rawError = 'Channel is required (no configured channels detected). Run 企业AI工作台 channels add to configure one, or pass --channel <channel> after enabling a channel. Use 企业AI工作台 channels list --all to see available channel ids. Set delivery.channel explicitly or use a main session with a previous channel.';

    expect(formatScheduledTaskLastError(rawError)).toBe(
      i18nService.t('scheduledTasksDeliveryChannelRequired'),
    );
  });

  test('replaces the three announce-target validation errors with friendly copy', () => {
    // openclaw/src/cron/delivery-channel-validation.ts 的三条原文，逐条钉住。
    // 2026-11-03 线上：微信开关关掉后手动运行每次都弹
    // `运行任务失败: invalid cron.update params: delivery.channel is not configured: NextWork-weixin`。
    const raws = [
      'invalid cron.update params: delivery.channel is not configured: NextWork-weixin',
      'invalid cron.update params: delivery.channel is not a known channel: dingtalk',
      'invalid cron.update params: delivery.channel must be one of: dingtalk-connector, feishu',
      'invalid cron.update params: delivery.failureDestination.channel is not configured: openclaw-weixin',
    ];

    for (const rawError of raws) {
      const copy = i18nService.t('scheduledTasksDeliveryChannelUnavailable');
      expect(formatScheduledTaskLastError(rawError)).toBe(copy);
      expect(formatScheduledTaskRunError(rawError)).toBe(copy);
      // toast 走这条窄入口：命中就给中文，没命中返回 null（原文照旧）。
      expect(localizeScheduledTaskDeliveryError(rawError)).toBe(copy);
    }
  });

  test('the delivery-error localizer leaves other engine errors alone', () => {
    // toast 不吞网关/模型的英文原文 —— 那些有诊断价值。
    expect(localizeScheduledTaskDeliveryError('ECONNREFUSED 127.0.0.1:18789')).toBeNull();
    expect(localizeScheduledTaskDeliveryError('')).toBeNull();
  });

  test('replaces the missing engine provider credentials error with friendly copy', () => {
    // 2026-11-07 用户拍板：定时任务展示口径里，「应用退出/重启窗口内的失败」一律
    // 说会话流那句（1106 现场三个任务正在跑时退出应用，重启后引擎凭证还没同步
    // 完，古诗/英语两个任务按「没配 provider」报出来；会话窗口里落的却是
    // CronRunNoResult）。AuthMissing 在普通对话里仍是「定时任务触发时应用未启动」，
    // 收窄只发生在定时任务这条展示链（见 utils.ts 的 RESTART_WINDOW_ERROR_KEYS）。
    const rawError = 'FailoverError: No API key found for provider "企业AI工作台". Auth store: C:\\Users\\cy599\\AppData\\Roaming\\NextWorkDev\\openclaw\\state\\agents\\main\\agent\\auth-profiles.json (agentDir: C:\\Users\\cy599\\AppData\\Roaming\\NextWorkDev\\openclaw\\state\\agents\\main\\agent). Configure auth for this agent (openclaw agents add <id>) or copy only portable static auth profiles from the main agentDir.';

    const copy = i18nService.t('coworkErrorCronRunNoResult');
    expect(formatScheduledTaskLastError(rawError)).toBe(copy);
    // 运行历史行与运行弹窗走同一个 sibling，自动同步。
    expect(formatScheduledTaskRunError(rawError)).toBe(copy);
  });

  test('replaces the gateway-restart interruption with the same restart-window copy', () => {
    // 同一现场的第三种形态（小妙招 0c3b20f5）：引擎报
    // `cron: job interrupted by gateway restart`。三个任务必须一字不差地落在
    // 同一句上 —— 这就是问题二/三的收敛点。
    const copy = i18nService.t('coworkErrorCronRunNoResult');
    for (const rawError of [
      'cron: job interrupted by gateway restart',
      'cron: job interrupted by gateway restart (run 8ae855e6)',
    ]) {
      expect(formatScheduledTaskLastError(rawError)).toBe(copy);
      expect(formatScheduledTaskRunError(rawError)).toBe(copy);
      // 技术详情仍给引擎原文（诊断用），只有展示文案被改写。
      expect(resolveScheduledTaskErrorDetail(rawError)).toBe(rawError);
    }
  });

  test('replaces the engine legacy workspace-state block with friendly copy', () => {
    // Copied verbatim off a real failing task's state_json. The engine throws
    // this on every agent turn while a retired workspace-state file sits in the
    // workspace, and it tells the user to run a CLI they have no way to run.
    const rawError =
      'Legacy workspace setup state requires migration for c:\\users\\cy599\\appdata\\roaming\\nextworkdev\\openclaw-8.1\\state\\workspace-main; run openclaw doctor --fix.';

    expect(formatScheduledTaskLastError(rawError)).toBe(
      i18nService.t('scheduledTasksLegacyWorkspaceData'),
    );
    // Run-history rows and the run-session modal reach the same copy through
    // this sibling, which delegates to the rewrite above.
    expect(formatScheduledTaskRunError(rawError)).toBe(
      i18nService.t('scheduledTasksLegacyWorkspaceData'),
    );
  });

  test('unifies the pre-deduction-short-of-balance copy with the enterprise balance copy', () => {
    // [2026-11-26 用户/测试反馈，诊断包 定时 AI行业新闻 e5049c7e] 同一轮失败：
    // 会话错误卡（main 出口）说「当前余额不足，请企业管理员充值后继续使用」，
    // 详情页/运行历史却说「本轮预计消耗超出当前余额，可改用消耗更低的模型继续，
    // 或请企业管理员充值。」—— 并排看是两句。定时任务三处界面统一成企业版那句；
    // 归类本身仍保留 InsufficientBalanceForModelCost（自动换模型依赖它）。
    const rawError = '预扣费额度失败, 用户剩余额度: ¥0.007926, 需要预扣费额度: ¥0.037166 '
      + '(request id: 202611260440004249265398268d9d672PFKEqD)';
    const copy = i18nService.t('coworkErrorEnterpriseInsufficientBalance');
    expect(formatScheduledTaskLastError(rawError)).toBe(copy);
    // 运行历史行与运行弹窗走同一 sibling，自动同步。
    expect(formatScheduledTaskRunError(rawError)).toBe(copy);
    // 技术详情仍给引擎原文（诊断用），只有展示文案被改写。
    expect(resolveScheduledTaskErrorDetail(rawError)).toBe(rawError);
  });

  test('plain insufficient-balance errors keep the same enterprise copy', () => {
    // 引擎洗过的 billing 模板 2026-11-26 起被 classify 判为 ProviderBillingRejected
    // （对话页走「充值或切换账号」新文案）；定时任务侧按本会话拍板仍统一企业版
    // 那句，现场 job.state.lastError 就是这种形态（诊断包 e5049c7e 12:30 那轮）。
    const rawError = '⚠️ lobsterai-server (deepseek-v4.1-flash-1017) returned a billing error — '
      + 'your API key has run out of credits or has an insufficient balance. '
      + 'Check your lobsterai-server billing dashboard and top up or switch to another account.';
    expect(formatScheduledTaskLastError(rawError)).toBe(
      i18nService.t('coworkErrorEnterpriseInsufficientBalance'),
    );
  });

  test('isScheduledTaskBalanceShortageError separates balance from other task failures', () => {
    // 详情页用它把余额类失败整块隐藏（含技术详情）—— 2026-11-26 两次拍板收敛；
    // 运行历史 / 运行弹窗照常显示统一后的企业版文案。
    expect(isScheduledTaskBalanceShortageError(
      '预扣费额度失败, 用户剩余额度: ¥0.007926, 需要预扣费额度: ¥0.037166',
    )).toBe(true);
    expect(isScheduledTaskBalanceShortageError(
      '⚠️ lobsterai-server (qwen3.5-plus) returned a billing error — your API key has run out of credits',
    )).toBe(true);
    expect(isScheduledTaskBalanceShortageError('Channel is required (no configured channels detected).')).toBe(false);
    expect(isScheduledTaskBalanceShortageError('')).toBe(false);
  });

  test('falls back to localized copy for unrelated English task errors', () => {
    // 2026-09-24 用户要求「所有报错都要中文」：分类没认出来的英文模板不再原样
    // 透出，统一换成通用失败提示（引擎原文仍在 run.error 与 main 日志里）。
    expect(formatScheduledTaskLastError('Custom scheduler error: job-state-corrupted')).toBe(
      i18nService.t('coworkErrorUnknown'),
    );
  });

  test('keeps empty and already-localized text unchanged', () => {
    // 成功 run 的 error 是 null/空串，调用方靠原样返回值判空；引擎自己的中文
    // 友好提示与我们自己写的文案也不再改写。
    expect(formatScheduledTaskLastError('')).toBe('');
    expect(formatScheduledTaskLastError('   ')).toBe('   ');
    expect(formatScheduledTaskLastError('任务执行时工作区被占用')).toBe('任务执行时工作区被占用');
  });
});

// BUG-004（2026-11-03）：跑满墙钟上限的超时失败，chat 出口被引擎洗成
// `⚠️ Agent couldn't generate a response. …`（归类 ModelNoVisibleReply），界面
// 会显示「思考已完成，但没有输出内容」—— 指错方向。带上 durationMs/timeoutSeconds
// 证据（run.durationMs / task.state.lastDurationMs + payload.timeoutSeconds）后
// 三个界面改写成超时文案，引擎原文照旧留在「技术详情」里（用户拍板：超时就说是
// 超时，并且记录报错内容）。判据与 main 侧自动重试共用（scheduledTask/timeoutFailure）。
describe('BUG-004 timeout evidence rewrite', () => {
  // 现场：job d115b4f6，2026-10-15，durationMs 1005484 vs timeoutSeconds 1000。
  const washedTimeoutError =
    '⚠️ Agent couldn\'t generate a response. Note: some tool actions may have '
    + 'already been executed — please verify before retrying.';
  const evidence = { durationMs: 1_005_484, timeoutSeconds: 1000 };

  test('rewrites the washed no-reply error as the timeout copy when evidence is present', () => {
    expect(formatScheduledTaskLastError(washedTimeoutError, evidence)).toBe(
      i18nService.t('coworkErrorModelResponseTimeout'),
    );
    expect(formatScheduledTaskRunError(washedTimeoutError, evidence)).toBe(
      i18nService.t('coworkErrorModelResponseTimeout'),
    );
  });

  test('without evidence the same error keeps its original (misleading) mapping', () => {
    // 只有拿到时长证据才改写：不传 evidence 的调用方（历史遗留路径）行为不变。
    expect(formatScheduledTaskLastError(washedTimeoutError)).toBe(
      i18nService.t('coworkErrorModelNoVisibleReply'),
    );
  });

  test('duration well below the limit is not rewritten', () => {
    // 真空响应（几秒就失败）不归超时 —— 时长是硬证据。
    expect(
      formatScheduledTaskLastError(washedTimeoutError, { durationMs: 4_563, timeoutSeconds: 1000 }),
    ).toBe(i18nService.t('coworkErrorModelNoVisibleReply'));
  });

  test('missing timeoutSeconds falls back to the engine default 3600s', () => {
    // AllRunsHistory 跨任务列表拿不到 payload.timeoutSeconds：跑满缺省安全上限
    // （AGENT_TURN_SAFETY_TIMEOUT_MS = 60min）同样该判超时。
    expect(
      formatScheduledTaskLastError(washedTimeoutError, { durationMs: 3_601_000 }),
    ).toBe(i18nService.t('coworkErrorModelResponseTimeout'));
  });

  test('operator-cancel and other own-key errors are never rewritten', () => {
    // ownKey（操作者取消/投递渠道等）在超时改写之前就返回：被取消的 run 哪怕
    // 时长贴上限（先跑了很久才被停），说的也必须是「已取消」而不是超时。
    expect(
      formatScheduledTaskLastError('Cancelled by operator.', {
        durationMs: 1_005_484,
        timeoutSeconds: 1000,
      }),
    ).toBe(i18nService.t('scheduledTasksRunCancelled'));
  });

  test('the technical-details disclosure still carries the raw engine text', () => {
    // 「记录报错内容」：改写成超时文案后，原文 ≠ 文案 → 技术详情照旧展开。
    expect(resolveScheduledTaskErrorDetail(washedTimeoutError, evidence)).toBe(washedTimeoutError);
  });
});

describe('formatScheduledTaskRunError', () => {
  test('sanitizes internal brand/provider names out of a run error', () => {
    const rawError =
      'Agent cron job uses lobsterai-server/qwen3.6-plus but the local provider endpoint is not reachable at http://127.0.0.1:59639/v1. Skipping this cron run; OpenClaw will retry the provider preflight on a later scheduled run. Last error: TimeoutError: request timed out';

    const formatted = formatScheduledTaskRunError(rawError);
    // The preflight-skip branch rewrites the whole message to friendly copy,
    // so no internal name should survive.
    expect(formatted).not.toMatch(/lobster|openclaw/i);
  });

  test('strips the lobsterai provider prefix from a generic run error', () => {
    const rawError = 'lobsterai-server/qwen3.6-plus returned 500: upstream timeout';
    const formatted = formatScheduledTaskRunError(rawError);
    // No internal brand/provider name should reach the user.
    expect(formatted).not.toMatch(/lobster|openclaw/i);
  });

  test('returns empty string for null/empty input', () => {
    expect(formatScheduledTaskRunError(null)).toBe('');
    expect(formatScheduledTaskRunError(undefined)).toBe('');
    expect(formatScheduledTaskRunError('')).toBe('');
  });
});

describe('formatScheduledTaskRunError', () => {
  test('sanitizes internal brand/provider names out of a run error', () => {
    const rawError =
      'Agent cron job uses lobsterai-server/qwen3.6-plus but the local provider endpoint is not reachable at http://127.0.0.1:59639/v1. Skipping this cron run; OpenClaw will retry the provider preflight on a later scheduled run. Last error: TimeoutError: request timed out';

    const formatted = formatScheduledTaskRunError(rawError);
    // The preflight-skip branch rewrites the whole message to friendly copy,
    // so no internal name should survive.
    expect(formatted).not.toMatch(/lobster|openclaw/i);
  });

  test('strips the lobsterai provider prefix from a generic run error', () => {
    const rawError = 'lobsterai-server/qwen3.6-plus returned 500: upstream timeout';
    const formatted = formatScheduledTaskRunError(rawError);
    // No internal brand/provider name should reach the user.
    expect(formatted).not.toMatch(/lobster|openclaw/i);
  });

  test('returns empty string for null/empty input', () => {
    expect(formatScheduledTaskRunError(null)).toBe('');
    expect(formatScheduledTaskRunError(undefined)).toBe('');
    expect(formatScheduledTaskRunError('')).toBe('');
  });
});

describe('formatElapsedDuration', () => {
  test('formats seconds, minutes and hours', () => {
    expect(formatElapsedDuration(0)).toBe('0s');
    expect(formatElapsedDuration(42_000)).toBe('42s');
    expect(formatElapsedDuration(3 * 60_000 + 12_000)).toBe('3m 12s');
    expect(formatElapsedDuration(65 * 60_000)).toBe('1h 05m');
  });

  test('handles invalid input', () => {
    expect(formatElapsedDuration(-5)).toBe('0s');
    expect(formatElapsedDuration(Number.NaN)).toBe('0s');
  });
});

describe('conversationOptionMatchesValue', () => {
  const conversationId = 'weixin-bot-1:direct:wxid_zhangsan@im.wechat';

  test('matches the saved bare peer id regardless of casing', () => {
    // Saved targets carry the channel-native casing while conversation ids
    // derive from lowercased OpenClaw session keys.
    expect(
      conversationOptionMatchesValue(
        'openclaw-weixin',
        conversationId,
        'WxId_ZhangSan@im.wechat',
      ),
    ).toBe(true);
  });

  test('matches full conversation ids and trailing segments', () => {
    expect(conversationOptionMatchesValue('openclaw-weixin', conversationId, conversationId)).toBe(
      true,
    );
    expect(
      conversationOptionMatchesValue(
        'openclaw-weixin',
        conversationId,
        'direct:wxid_zhangsan@im.wechat',
      ),
    ).toBe(true);
  });

  test('rejects different peers and empty values', () => {
    expect(
      conversationOptionMatchesValue('openclaw-weixin', conversationId, 'someone-else@im.wechat'),
    ).toBe(false);
    expect(conversationOptionMatchesValue('openclaw-weixin', conversationId, '')).toBe(false);
  });
});

describe('channelOptionMatchesSelection', () => {
  test('single-instance options match regardless of the saved accountId', () => {
    const option = { value: 'openclaw-weixin', label: 'WeChat' };
    expect(channelOptionMatchesSelection(option, 'openclaw-weixin', undefined)).toBe(true);
    expect(channelOptionMatchesSelection(option, 'openclaw-weixin', 'weixin-bot-1')).toBe(
      true,
    );
    expect(channelOptionMatchesSelection(option, 'telegram', undefined)).toBe(false);
  });

  test('multi-instance options require the exact accountId', () => {
    const option = { value: 'feishu', label: '生产实例', accountId: '5ba0851a' };
    expect(channelOptionMatchesSelection(option, 'feishu', '5ba0851a')).toBe(true);
    expect(channelOptionMatchesSelection(option, 'feishu', 'other')).toBe(false);
    expect(channelOptionMatchesSelection(option, 'feishu', undefined)).toBe(false);
  });
});

describe('formatDeliveryLabel', () => {
  const conversation: ScheduledTaskConversationOption = {
    conversationId: 'weixin-bot-1:direct:wxid_zhangsan@im.wechat',
    platform: 'weixin',
    coworkSessionId: 'session-1',
    lastActiveAt: 1,
    peerKind: 'direct',
    displayName: '张三',
  };

  test('resolves the saved target to the friendly conversation name', () => {
    const label = formatDeliveryLabel(
      {
        mode: DeliveryMode.Announce,
        channel: 'openclaw-weixin',
        to: 'WxId_ZhangSan@im.wechat',
      },
      { conversations: [conversation] },
    );
    expect(label).toContain('张三');
    expect(label).not.toContain('WxId_ZhangSan');
  });

  test('falls back to the parsed target when no conversation matches', () => {
    const label = formatDeliveryLabel(
      { mode: DeliveryMode.Announce, channel: 'openclaw-weixin', to: 'someone-else@im.wechat' },
      { conversations: [conversation] },
    );
    expect(label).toContain('someone-else');
  });

  test('shows the channel instance name the form picker uses, without mode jargon', () => {
    const channels = [
      { value: 'feishu', label: '1 号', accountId: 'acc-1' },
      { value: 'feishu', label: '2 号', accountId: 'acc-2' },
    ];
    const label = formatDeliveryLabel(
      { mode: DeliveryMode.Announce, channel: 'feishu', accountId: 'acc-2', to: 'wangning' },
      { channels },
    );
    expect(label).toContain('2 号');
    expect(label).toContain('wangning');
    expect(label).not.toContain(i18nService.t('scheduledTasksFormDeliveryModeAnnounce'));
  });
});

describe('formatDateTimeMinute', () => {
  test('drops seconds from the rendered timestamp', () => {
    const label = formatDateTimeMinute(new Date(2026, 6, 6, 13, 0, 59));
    expect(label).toMatch(/\d{1,2}:\d{2}/);
    expect(label).not.toContain(':59');
  });
});

describe('stripCronMetadataPrefix', () => {
  test('removes the cron routing tag from the prompt', () => {
    expect(
      stripCronMetadataPrefix('[cron:e49b2a3b-0030 科技早报] 请收集并总结新闻'),
    ).toBe('请收集并总结新闻');
  });

  test('keeps text without a cron tag unchanged', () => {
    expect(stripCronMetadataPrefix('普通消息 [cron:not-a-prefix]')).toBe(
      '普通消息 [cron:not-a-prefix]',
    );
  });

  test('only strips the leading tag, not later brackets', () => {
    expect(stripCronMetadataPrefix('[cron:id name] keep [this]')).toBe('keep [this]');
  });

  test('strips the engine-injected Current time / Reference UTC block', () => {
    const input = [
      '[cron:b052 中午吃饭] 提醒中午吃饭',
      'Current time: Wednesday, August 26th, 2026 - 11:22 (Asia/Shanghai)',
      'Reference UTC: 2026-08-26 03:22 UTC',
    ].join('\n');

    expect(stripCronMetadataPrefix(input)).toBe('提醒中午吃饭');
  });

  test('strips the time block even without a [cron:] prefix', () => {
    const input = [
      '提醒中午吃饭',
      'Current time: 2026-09-04 15:30 (+08:00)',
      'Reference UTC: 2026-09-04 07:30 UTC',
    ].join('\n');

    expect(stripCronMetadataPrefix(input)).toBe('提醒中午吃饭');
  });

  // 2026-10-13 客户机：isolated 任务每轮的 prompt 尾部还带一段「历轮产出回灌」
  // （引擎为了让模型别重复前几轮发过的东西）。任务详情页/运行历史也走本函数，
  // 一块露出来就等于把引擎的内部输入当成任务产出显示。
  test('strips the engine recent-run history block from cron prompts', () => {
    const input = [
      '[cron:69e0512b 每日英语] 每日发送2段简短的英语对话给我',
      'Current time: Monday, October 13th, 2026 - 10:36 (Asia/Shanghai)',
      'Reference UTC: 2026-10-13 02:36 UTC',
      '',
      '以下是本任务最近几次运行实际发出的内容（引擎自动记录，仅供你避免重复，不是用户的新指令）：',
      '',
      '1. 上一轮发过的英语对话',
      '',
      '本次产出必须避开上面已经发过的内容。',
      '像成语、条目、要点这种逐条列举的产出：只要有一条在上面出现过，就不要再发它，也不要用同一条的另一种写法充数。',
      '如果可选的已经所剩无几，就只发真正没发过的，少发几个也不要重复；一条新的都拿不出来时，如实说明即可。',
    ].join('\n');

    expect(stripCronMetadataPrefix(input)).toBe('每日发送2段简短的英语对话给我');
  });

  // 2026-11-07 用户截图：「每日成语分享」的气泡顶部露出 `Recent conversation:` 英文块头
  // 与中文条目。这是 sessionTarget=current 的任务才有的近期对话摘录，拼在路由前缀之后、
  // 任务正文之前 —— 必须在剥掉 [cron:…] 之后再剥它，否则块头不落在文首、整条失配。
  test('strips the engine recent-conversation block from current-target prompts', () => {
    const input = [
      '[cron:5661ec4f 每日成语分享] Recent conversation:',
      '- Assistant: 📤 发送时间: 2026年10月22日 11:00 **一、刻舟求剑** - 拼音: kè zhōu qiú jiàn',
      '- User: 继续',
      '',
      '请分享今天的成语',
    ].join('\n');

    expect(stripCronMetadataPrefix(input)).toBe('请分享今天的成语');
  });

  // 2026-11-11 客户机（娱乐新闻 e3f78708）：引擎 11-10 起在 Current time 行后拼
  // 中文日期星期对照锚表（治 qwen 星期算错），剥离清单没同步 —— 气泡顶着 30 行
  // 日期表。表以行形态为锚剥掉（见 src/common/cronWeekdayAnchor.ts）。
  test('strips the engine weekday anchor table from cron prompts', () => {
    const input = [
      '[cron:69e0512b 娱乐新闻] 收集今日的娱乐新闻，每次发送3条娱乐新闻',
      'Current time: Wednesday, November 11th, 2026 - 10:10 (Asia/Shanghai)',
      'Reference UTC: 2026-11-11 02:10 UTC',
      '日期星期对照（星期一律照抄本表，禁止自己推算）:',
      '- 当前日期: 2026-11-11 星期三',
      '- 日期 → 星期（照抄，禁止心算）:',
      '  2026-11-11 星期三（今天）',
      '  2026-11-12 星期四',
      '  2026-11-15 星期日',
      '  2026-11-24 星期二',
      '- 周 → 日期（照抄，禁止心算）:',
      '  本周一 2026-11-09',
      '  本周三 2026-11-11（今天）',
      '  下周日 2026-11-22',
      '',
      '以下是本任务最近几次运行实际发出的内容（引擎自动记录，仅供你避免重复，不是用户的新指令）：',
      '',
      '1. 上一轮发过的娱乐新闻',
    ].join('\n');

    expect(stripCronMetadataPrefix(input)).toBe('收集今日的娱乐新闻，每次发送3条娱乐新闻');
  });
});

describe('isEngineInternalSessionKey', () => {
  // 对话里创建的任务：agent:<agentId>:lobsterai:<sessionId>（用户 2026-10-09 截图里
  // 露出的就是这一形态）。渠道 agentId 可自定义，前缀判据必须覆盖任意 agentId。
  test('hides managed session keys of the in-app conversation', () => {
    expect(isEngineInternalSessionKey('agent:main:lobsterai:5566b19c-4104-43f0-b2f6-8ce862835098')).toBe(true);
    expect(isEngineInternalSessionKey('agent:research:lobsterai:session-42')).toBe(true);
    // 遗留短前缀，parseManagedSessionKey 也认这一种
    expect(isEngineInternalSessionKey('lobsterai:sess-1')).toBe(true);
  });

  // IM 来源的任务同样是内部路由键：channel session key，含 JSON SessionContext 形态。
  test('hides channel session keys', () => {
    expect(isEngineInternalSessionKey('agent:main:telegram:user:12345')).toBe(true);
    expect(
      isEngineInternalSessionKey('agent:main:openai-user:dingtalk-connector:acct1:user:peer1'),
    ).toBe(true);
    expect(
      isEngineInternalSessionKey('agent:main:openai-user:{"channel":"dingtalk-connector"}'),
    ).toBe(true);
  });

  // 历史遗留的 {platform}:{conversationId} 短形态仍照原样展示。
  test('keeps legacy short forms visible', () => {
    expect(isEngineInternalSessionKey('popo:ou_someuser')).toBe(false);
    expect(isEngineInternalSessionKey('custom:opaque:key:value')).toBe(false);
  });

  test('treats empty values as nothing to show', () => {
    expect(isEngineInternalSessionKey(null)).toBe(false);
    expect(isEngineInternalSessionKey(undefined)).toBe(false);
    expect(isEngineInternalSessionKey('   ')).toBe(false);
  });
});

// 2026-11-05 现场（诊断包 7e16bbaf）：任务正文「每天」配 cron */10，用户改成
// 「每次」后频率级防重复判据失效、每轮全量出稿。判定必须双向（更密 / 更稀都
// 报）、保守（认不出的表达式不判）且绝不接进表单阻断校验。
describe('isPromptScheduleFrequencyMismatch', () => {
  test('现场形态：正文「每天」+ cron */10 报错配', () => {
    expect(
      isPromptScheduleFrequencyMismatch('每天推荐2个热度最高的娱乐新闻给我，不要重复', 'cron', '*/10 * * * *'),
    ).toBe(true);
  });

  test('正文「每次」不构成频率约束，同调度不报', () => {
    expect(
      isPromptScheduleFrequencyMismatch('每次推荐2个热度最高的娱乐新闻给我，不要重复', 'cron', '*/10 * * * *'),
    ).toBe(false);
  });

  test('频率词与调度档位一致时不报', () => {
    expect(isPromptScheduleFrequencyMismatch('每天发一条', 'daily', '')).toBe(false);
    expect(isPromptScheduleFrequencyMismatch('每天发一条', 'cron', '0 9 * * *')).toBe(false);
    expect(isPromptScheduleFrequencyMismatch('每周汇总', 'weekly', '')).toBe(false);
    expect(isPromptScheduleFrequencyMismatch('每小时提醒', 'cron', '0 * * * *')).toBe(false);
    expect(isPromptScheduleFrequencyMismatch('每小时提醒', 'hourly', '')).toBe(false);
  });

  test('反向错配也报：正文「每天」配每周调度', () => {
    expect(isPromptScheduleFrequencyMismatch('每天发一条', 'weekly', '')).toBe(true);
    expect(isPromptScheduleFrequencyMismatch('每天发一条', 'cron', '0 9 * * 1')).toBe(true);
  });

  test('cron 每 15 分钟配「每天」也报；dom 约束走月级档', () => {
    expect(isPromptScheduleFrequencyMismatch('每天发一条', 'cron', '*/15 * * * *')).toBe(true);
    expect(isPromptScheduleFrequencyMismatch('每周发一条', 'cron', '0 9 1 * *')).toBe(true);
    expect(isPromptScheduleFrequencyMismatch('每天发一条', 'cron', '0 9 1 * *')).toBe(true);
  });

  test('「每月」不在词表：正文只写每月时不判', () => {
    expect(isPromptScheduleFrequencyMismatch('每月发一条', 'daily', '')).toBe(false);
  });

  test('解析不了的 cron 字段与 once/advanced 不判（宁漏勿误）', () => {
    expect(isPromptScheduleFrequencyMismatch('每天发一条', 'cron', 'L W * * MON')).toBe(false);
    expect(isPromptScheduleFrequencyMismatch('每天发一条', 'cron', '')).toBe(false);
    expect(isPromptScheduleFrequencyMismatch('每天发一条', 'once', '')).toBe(false);
    expect(isPromptScheduleFrequencyMismatch('每天发一条', 'advanced', '')).toBe(false);
  });

  test('无频率词的正文一律不报', () => {
    expect(isPromptScheduleFrequencyMismatch('推荐2个娱乐新闻', 'cron', '*/10 * * * *')).toBe(false);
    expect(isPromptScheduleFrequencyMismatch('', 'daily', '')).toBe(false);
  });
});

// 2026-11-05 现场：时区填成 `bejing`（既拼错又非 IANA 名），表单原样透传给引擎，
// cron.add 在 croner 的 CronDate/toTZ 里炸出一大段英文原文。判据必须与引擎同源
// （都是 Intl.DateTimeFormat 试一遍），既不误拦引擎认得的别名，也不放过漏网的写法。
describe('isValidCronTimeZone', () => {
  test('现场形态：bejing / beijing / Asia/Beijing 一律判非法', () => {
    expect(isValidCronTimeZone('bejing')).toBe(false);
    expect(isValidCronTimeZone('beijing')).toBe(false);
    expect(isValidCronTimeZone('Asia/Beijing')).toBe(false);
    expect(isValidCronTimeZone('Shanghai')).toBe(false);
  });

  test('标准 IANA 名合法，大小写不敏感', () => {
    expect(isValidCronTimeZone('Asia/Shanghai')).toBe(true);
    expect(isValidCronTimeZone('asia/shanghai')).toBe(true);
    expect(isValidCronTimeZone('  Asia/Shanghai  ')).toBe(true);
    expect(isValidCronTimeZone('UTC')).toBe(true);
  });

  test('引擎认得的别名不误拦（US/Eastern、PRC、Japan、Etc/GMT-8）', () => {
    expect(isValidCronTimeZone('US/Eastern')).toBe(true);
    expect(isValidCronTimeZone('PRC')).toBe(true);
    expect(isValidCronTimeZone('Japan')).toBe(true);
    expect(isValidCronTimeZone('Etc/GMT-8')).toBe(true);
  });

  test('GMT+8 / UTC+8 这类偏移写法引擎不认，判非法', () => {
    expect(isValidCronTimeZone('GMT+8')).toBe(false);
    expect(isValidCronTimeZone('UTC+8')).toBe(false);
  });

  test('留空合法（表示用系统时区），纯空白同视', () => {
    expect(isValidCronTimeZone('')).toBe(true);
    expect(isValidCronTimeZone('   ')).toBe(true);
  });
});

// 2026-11-12 测试口径：「定时任务报错的时候，只展示报错信息」，没有会话来源时
// 也别再空转重试、最后端出「会话记录同步失败，请稍后重试」。
describe('shouldLoadRunSessionContent', () => {
  test('失败 / 跳过的 run 不拉会话内容（只展示报错）', () => {
    // 即使 sessionId / sessionKey 都在，失败轮也没有「跑成功对应的一段会话」，
    // 正文区应当留空、只由顶部错误行承担。
    expect(
      shouldLoadRunSessionContent({
        runStatus: 'error',
        sessionId: 'sess-1',
        sessionKey: 'agent:main:cron:job-1:run:run-1',
      }),
    ).toBe(false);
    expect(
      shouldLoadRunSessionContent({ runStatus: 'skipped', sessionId: 'sess-1' }),
    ).toBe(false);
  });

  test('成功 run 照常加载（原默认逻辑不变）', () => {
    expect(
      shouldLoadRunSessionContent({ runStatus: 'success', sessionId: 'sess-1' }),
    ).toBe(true);
    expect(
      shouldLoadRunSessionContent({
        runStatus: 'success',
        sessionKey: 'agent:main:cron:job-1',
      }),
    ).toBe(true);
    // runStatus 缺席（老调用方 / 老台账记录）按原逻辑：有来源就拉。
    expect(shouldLoadRunSessionContent({ sessionId: 'sess-1' })).toBe(true);
  });

  test('完全没有会话来源时不发请求、不进重试', () => {
    expect(shouldLoadRunSessionContent({ runStatus: 'success' })).toBe(false);
    expect(
      shouldLoadRunSessionContent({ runStatus: 'success', sessionId: null, sessionKey: null }),
    ).toBe(false);
    expect(
      shouldLoadRunSessionContent({ runStatus: 'success', sessionId: '   ', sessionKey: '' }),
    ).toBe(false);
  });
});

/**
 * [2026-12-04 现场] 数字员工对话里建的「每日韩语学习」（通知=默认播报摘要、没选
 * 渠道）运行成功后，历史行挂着黄色「未投递 · 请重新连接钉钉」。那一轮没有任何
 * 故障：模型跑完、结果已落对话，是引擎替用户自动挑了钉钉当投递目标、没发出去
 * 才记的 not-delivered。run.deliveryChannel 是引擎推断的，不能作为「用户选过
 * 渠道」的依据，所以本函数只认 task.delivery。
 */
describe('shouldShowRunDeliveryBadge', () => {
  test('本案：announce + 未选渠道 + 未投递 → 不显示', () => {
    expect(
      shouldShowRunDeliveryBadge({ mode: DeliveryMode.Announce }, 'not-delivered'),
    ).toBe(false);
  });

  test('没选渠道但引擎投递成功 → 绿标照常显示', () => {
    expect(
      shouldShowRunDeliveryBadge({ mode: DeliveryMode.Announce }, 'delivered'),
    ).toBe(true);
  });

  test('不通知（none）的任务：未投递不显示，投递成功照常显示', () => {
    expect(shouldShowRunDeliveryBadge({ mode: DeliveryMode.None }, 'not-delivered')).toBe(
      false,
    );
    expect(shouldShowRunDeliveryBadge({ mode: DeliveryMode.None }, 'delivered')).toBe(true);
  });

  test('channel=last（最近会话）不算用户选过目标', () => {
    expect(
      shouldShowRunDeliveryBadge({ mode: DeliveryMode.Announce, channel: 'last' }, 'not-delivered'),
    ).toBe(false);
    expect(
      shouldShowRunDeliveryBadge(
        { mode: DeliveryMode.Announce, channel: '  ' },
        'not-delivered',
      ),
    ).toBe(false);
  });

  test('用户明确选了渠道：未投递照旧显示（他要的通知没到，必须看得见）', () => {
    expect(
      shouldShowRunDeliveryBadge(
        { mode: DeliveryMode.Announce, channel: 'dingtalk-connector', to: 'ou_123' },
        'not-delivered',
      ),
    ).toBe(true);
    // 只选渠道、没选会话：与「没选渠道」同等对待（2026-12-04 拍板）。
    expect(
      shouldShowRunDeliveryBadge(
        { mode: DeliveryMode.Announce, channel: 'dingtalk-connector' },
        'not-delivered',
      ),
    ).toBe(true);
  });

  test('delivered / not-delivered 以外的状态一律不显示（维持 2026-11-05 口径）', () => {
    for (const status of ['unknown', 'not-requested', null, undefined, '']) {
      expect(
        shouldShowRunDeliveryBadge(
          { mode: DeliveryMode.Announce, channel: 'dingtalk-connector', to: 'ou_123' },
          status,
        ),
      ).toBe(false);
    }
  });

  test('delivery 缺席时按「没选渠道」处理', () => {
    expect(shouldShowRunDeliveryBadge(undefined, 'not-delivered')).toBe(false);
    expect(shouldShowRunDeliveryBadge(null, 'delivered')).toBe(true);
  });
});
