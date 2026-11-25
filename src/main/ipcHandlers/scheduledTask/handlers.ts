import fs from 'node:fs';
import path from 'node:path';

import { ipcMain } from 'electron';

import {
  classifyErrorKey,
  CoworkErrorI18nKey,
  isLobsterAIQuotaExhaustedError,
  isUpstreamContentInspectionError,
  isUpstreamEndpointClosedError,
  looksLikeLocalizedErrorCopy,
} from '../../../common/coworkErrorClassify';
import {
  DeliveryMode as STDeliveryMode,
  IpcChannel as ScheduledTaskIpc,
  PayloadKind as STPayloadKind,
  SessionTarget as STSessionTarget,
} from '../../../scheduledTask/constants';
import type { CronJobService } from '../../../scheduledTask/cronJobService';
import { resolveTaskDisplayName } from '../../../scheduledTask/displayName';
import { resolveCronSessionTargetFix } from '../../../scheduledTask/sessionTargetPolicy';
import type {
  ScheduledTask,
  ScheduledTaskDelivery,
  ScheduledTaskInput,
  ScheduledTaskPayload,
} from '../../../scheduledTask/types';
import { AgentId } from '../../../shared/agent/constants';
import { hasLegacyScheduledTaskTitle } from '../../../shared/cowork/scheduledTaskSessionTitle';
import { OpenClawEnginePhase } from '../../../shared/openclawEngine/constants';
import {
  imConversationDisplayName,
  ImPeerKind,
  type ParsedImConversationId,
  parseImConversationId,
  type Platform,
  PlatformRegistry,
} from '../../../shared/platform';
import { t } from '../../i18n';
import {
  peekFreshOpenClawTokenProxyEndpointClosedError,
  peekRecentOpenClawTokenProxyContentInspectionError,
  peekRecentOpenClawTokenProxyQuotaError,
} from '../../libs/openclawTokenProxy';
import { peekQuotaExhaustionEvidence } from '../../libs/quotaExhaustionEvidence';
import {
  dedupeConversationMappings,
  filterConversationMappingsForSelectedAccount,
  listScheduledTaskChannels,
  resolveConversationAgentIdFromMappings,
  resolveGroupDeliveryTargetFromSessions,
  resolveImDeliveryHintsFromSessions,
} from './helpers';

/** Matches auto-generated channel session titles, e.g. "[TG] group:123". */
const AUTO_CHANNEL_TITLE_RE = /^\[[^\]]*\]\s/;
const DINGTALK_PLATFORM: Platform = 'dingtalk';
const WECOM_PLATFORM: Platform = 'wecom';
const CASE_SENSITIVE_GROUP_TARGET_PLATFORMS = new Set<Platform>([
  DINGTALK_PLATFORM,
  WECOM_PLATFORM,
]);
const WEIXIN_PLATFORM: Platform = 'weixin';
/**
 * 私聊通道里按**原始大小写**寻址的平台。微信的 contextToken 是按用户原始 id
 * 存键的（`<accountId>.context-tokens.json`），目标被小写化以后发出去时查不到
 * token，插件直接拒发：
 * `Weixin delivery requires an active conversation context for to=…`
 * （2026-11-05 本机现场，任务 d0eb3a45；引擎侧日志同一条）。
 *
 * 移植自上游 690ad0f00 —— 本分支重写 handlers.ts 时把这处丢了，
 * 导致「已链接微信但定时任务发不出去」在本地仍然复现。
 */
const CASE_SENSITIVE_DIRECT_TARGET_PLATFORMS = new Set<Platform>([
  WEIXIN_PLATFORM,
]);

/**
 * 把「上游内容安全审核拒了这次请求」这条证据补到 cron run 的 error 上。
 *
 * 为什么必须在这一层补（2026-09-28 定时任务「科技早报」同一天 5 次，用户原话
 * 「我已经说了 5 次了，我现在有点崩溃」）：
 * 引擎记在 cron run 上的 error 是它自己 failover 层的结论 ——
 * `LLM request failed: provider rejected the request schema or tool payload.`
 * （上游回的是 400 + `{"code":"data_inspection_failed","message":"<400>
 * ***.***.DataInspectionFailed: Input text data may contain inappropriate content."}`，
 * 引擎把 400 一律判成 failoverReason=format，上游原文一个字都没留下来）。
 * 渲染层的 formatScheduledTaskLastError 只拿得到那句 schema 模板，归类成
 * RequestParameterInvalid → 任务详情页、运行历史都写「请求内容异常，请重新发送
 * 或新建对话后重试。」—— **重发必然再被拦**。
 * 唯一见过上游原文的是同进程的 token proxy，所以只有这一层能翻案。
 *
 * ⚠️ 只**追加**判词，绝不把 error 换成友好文案：渲染层的「技术详情」靠
 * `原文 !== 友好文案` 决定要不要展开原文（resolveScheduledTaskErrorDetail），
 * 换成文案等于把原文吞了 —— 那正是 2026-09-27 用户连问三次「报错呢」要修的东西。
 * 追加后原文更完整（多了上游判词），技术详情里能看到真正的原因。
 *
 * 判据三重收窄，避免误伤真正的「请求参数异常」：
 *   1. 这条 run 自己的 error 得先被归成 RequestParameterInvalid（= 引擎只在
 *      400/schema 类失败上给的结论，等价于「这次失败确实来自上游 400」）；
 *   2. proxy 在 TTL 内确实收到过 `data_inspection_failed`；
 *   3. error 里还没有那段判词（有就说明引擎/别处已经带上了，不重复追加）。
 */
const annotateRunsWithContentInspection = <T extends { error?: string | null }>(runs: T[]): T[] => {
  return runs.map((run) => {
    const raw = typeof run.error === 'string' ? run.error.trim() : '';
    if (!raw) return run;
    if (isUpstreamContentInspectionError(raw)) return run;
    if (classifyErrorKey(raw) !== CoworkErrorI18nKey.RequestParameterInvalid) return run;
    const rejected = peekRecentOpenClawTokenProxyContentInspectionError();
    if (!rejected) return run;
    return { ...run, error: `${raw} (${rejected.message})` };
  });
};

/**
 * 把「上游把这个模型的 endpoint 关了」这条证据补到 cron run 的 error 上
 *（2026-11-05 诊断包 058d3126，定时任务「菜品学习」）。
 *
 * 和上面那条 content inspection 是同一个套路、同一个理由，只是换了证据：
 * 引擎记在 cron run 上的 error 是它自己 failover 层的结论 —— 上游回的是
 *   `400 {"error":{"code":"InvalidEndpoint.ClosedEndpoint","message":"The request
 *   targeted an endpoint that is currently closed or temporarily unavailable."}}`
 * 引擎把 400 一律判成 failoverReason=format，上游原文一个字都没留下来，只剩
 * `LLM request failed: provider rejected the request schema or tool payload.`
 * 渲染层拿这句只能归类成「请求内容异常」——与事实相反（请求内容没错，是那个模型的
 * 入口关了），用户照着提示重发了三轮（15:00/15:15/15:30）全部同败。
 *
 * 唯一见过上游原文的是同进程的 token proxy，所以只有这一层能复述真正的原因。
 *
 * ⚠️ 只**追加**判词，绝不把 error 换成友好文案：渲染层的「技术详情」靠
 * `原文 !== 友好文案` 决定要不要展开原文（resolveScheduledTaskErrorDetail），
 * 换成文案等于把原文吞了。追加后技术详情里能看到上游原话。
 *
 * 判据三重收窄（与 content inspection 那条逐条对应）：
 *   1. 这条 run 自己的 error 得先被归成 RequestParameterInvalid（引擎只在
 *      400/schema 类失败上给这个结论，等价于「这次失败确实来自上游 400」）；
 *   2. proxy 在保鲜窗口内确实收到过 `InvalidEndpoint.ClosedEndpoint`；
 *   3. error 里还没有那段判词（有就说明已经追加过，不重复追加）。
 *
 * 注意：这里**不做翻案**（不改 errorKey）。归类翻案在 resolveOpenClawRuntimeError
 * 那一层做，展示侧据此把这条 run 说成「当前模型已不可用」；本函数只负责让技术详情
 * 里能看到真正的原因，以及让已经落库的历史 run 重新拿到证据。
 */
const annotateRunsWithEndpointClosed = <T extends { error?: string | null }>(runs: T[]): T[] => {
  return runs.map((run) => {
    const raw = typeof run.error === 'string' ? run.error.trim() : '';
    if (!raw) return run;
    if (isUpstreamEndpointClosedError(raw)) return run;
    if (classifyErrorKey(raw) !== CoworkErrorI18nKey.RequestParameterInvalid) return run;
    const closed = peekFreshOpenClawTokenProxyEndpointClosedError();
    if (!closed) return run;
    return { ...run, error: `${raw} (${closed.message})` };
  });
};

/**
 * 把「上游因额度不足拒了请求」这条证据补到 cron 的报错上
 *（run 的 `error`、任务级 `state.lastError` 都走它）。
 *
 * 与上面那条 content inspection 是同一个套路、同一个理由，只是换了证据：
 * 引擎记在 cron run 上的 error 是**它自己 failover 层的结论**，欠费时它只说
 * `LLM request failed.`（上游那句 `403 用户额度不足, 剩余额度: ¥0.000000` 一个字
 * 都没带过来）。渲染层拿这句一问三不知的模板只能归类成「模型请求失败。可以点
 * 「重试」把这条消息再发一次…」——**重试必然再撞同一堵墙**，真正该做的是让管理员
 * 充值。2026-10-12 用户反馈正是此形：账号余额用完，定时任务详情页的运行历史里
 * 几条失败全写着「模型请求失败」，同一时刻会话里说的却是余额不足。
 *
 * 唯一见过上游原文的是同进程的 token proxy，所以只有这一层能翻案。
 *
 * ⚠️ 只**追加**判词，绝不把 error 换成友好文案：渲染层的「技术详情」靠
 * `原文 !== 友好文案` 决定要不要展开原文（resolveScheduledTaskErrorDetail），
 * 换成文案等于把原文吞了。追加后原文更完整（多了上游原话），技术详情里能看到
 * 真正的原因。
 *
 * 判据四重收窄，避免把「真的模型失败」误报成欠费：
 *   1. 这条 error 得是**引擎说不出原因**的那种兜底 —— 引擎但凡给出具体原因
 *      （网络 / 限流 / 模型不允许 / schema 不符…），都轮不到欠费来解释；
 *   2. error 里还没有欠费证据（有就说明别处已经带上了，不重复追加）；
 *   3. 同进程的 token proxy 在 TTL 内确实收到过上游的欠费原文（瞬时型），
 *      或服务端最近下发的平台模型清单是空的（状态型：额度耗尽服务端就不下发
 *      模型目录，此时引擎连一次请求都发不出去，proxy 那条证据赶不上）；
 *   4. 追加后的文本必定命中渲染层的余额规则 —— 上游原话本身带「额度不足」，
 *      状态型那条由我们自己把话说明白。
 */
const UNINFORMATIVE_RUN_ERROR_KEYS: ReadonlySet<string> = new Set([
  // 引擎的通用 LLM 失败模板（ERROR_RULES 表尾那族）。
  CoworkErrorI18nKey.ModelRequestFailed,
  // 「模型想完了但一个字没吐出来」—— 引擎同样给不出原因，是不是欠费只有证据知道。
  CoworkErrorI18nKey.ModelNoVisibleReply,
  // 未分类的兜底（渲染层那句「任务执行出错。可以点「重试」…」）。
  'coworkErrorUnknown',
]);

/** 平台模型清单为空时的判词 —— 见本函数注释第 3 条。 */
const EMPTY_PLAN_CATALOG_QUOTA_NOTICE =
  '账号余额不足：服务端已不再下发任何平台模型';

const annotateErrorWithQuotaExhaustion = (raw: string): string | null => {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  // 已经带了欠费证据：不重复追加。
  if (isLobsterAIQuotaExhaustedError(trimmed)) return null;

  const key = classifyErrorKey(trimmed);
  const isUninformative = key === null
    // 未分类也可能是引擎自己写的中文友好文案（那种有信息量，别动它）。
    ? !looksLikeLocalizedErrorCopy(trimmed)
    : UNINFORMATIVE_RUN_ERROR_KEYS.has(key);
  if (!isUninformative) return null;

  const proxyEvidence = peekRecentOpenClawTokenProxyQuotaError();
  if (proxyEvidence) {
    // 上游原话原样追加，技术详情里能看到真正被拒的原因。
    return `${trimmed} (${proxyEvidence.message})`;
  }
  if (peekQuotaExhaustionEvidence()) {
    return `${trimmed} (${EMPTY_PLAN_CATALOG_QUOTA_NOTICE})`;
  }
  return null;
};

const annotateRunsWithQuotaExhaustion = <T extends { error?: string | null }>(runs: T[]): T[] => {
  return runs.map((run) => {
    const raw = typeof run.error === 'string' ? run.error : '';
    const annotated = annotateErrorWithQuotaExhaustion(raw);
    return annotated ? { ...run, error: annotated } : run;
  });
};

/** 任务级 `state.lastError` —— 详情页顶部那块红色失败原因走的是它。 */
const annotateTasksWithQuotaExhaustion = (tasks: ScheduledTask[]): ScheduledTask[] => {
  return tasks.map((task) => {
    const lastError = task.state?.lastError;
    const annotated = typeof lastError === 'string'
      ? annotateErrorWithQuotaExhaustion(lastError)
      : null;
    if (!annotated) return task;
    return { ...task, state: { ...task.state, lastError: annotated } };
  });
};

/**
 * 任务级 `state.lastError` 的 endpoint-closed / content-inspection 判词追加 ——
 * run 级那两条（annotateRunsWithEndpointClosed / annotateRunsWithContentInspection）
 * 只挂在 ListRuns / ListAllRuns 上，而详情页顶部 banner 读的是**任务级** lastError
 * （Get / List），此前没过判词追加，于是同一次失败两句话打架（2026-11-09 用户
 * 现场，诊断包 058d3126 第二版）：banner 说「请求内容异常，请重新发送或新建对话
 * 后重试。」，点开的详情弹窗（读翻案后的会话消息）说「当前模型已不可用，请重新
 * 选择」。判据与 run 级逐条一致（三重收窄，见那两条的注释）；判词追加后渲染层
 * classifyErrorKey 认得出（ENDPOINT_CLOSED_PATTERN / DataInspectionFailed 均在
 * ERROR_RULES 里排在 schema 模板之前），banner 与弹窗同文案。
 */
const annotateTasksWithUpstreamEvidence = (tasks: ScheduledTask[]): ScheduledTask[] => {
  return tasks.map((task) => {
    const raw = typeof task.state?.lastError === 'string' ? task.state.lastError.trim() : '';
    if (!raw) return task;
    let annotated = raw;
    if (
      !isUpstreamEndpointClosedError(annotated)
      && classifyErrorKey(annotated) === CoworkErrorI18nKey.RequestParameterInvalid
    ) {
      const closed = peekFreshOpenClawTokenProxyEndpointClosedError();
      if (closed) annotated = `${annotated} (${closed.message})`;
    }
    if (
      !isUpstreamContentInspectionError(annotated)
      && classifyErrorKey(annotated) === CoworkErrorI18nKey.RequestParameterInvalid
    ) {
      const rejected = peekRecentOpenClawTokenProxyContentInspectionError();
      if (rejected) annotated = `${annotated} (${rejected.message})`;
    }
    if (annotated === raw) return task;
    return { ...task, state: { ...task.state, lastError: annotated } };
  });
};

type ConversationMappingForList = {
  imConversationId: string;
  platform: string;
  coworkSessionId: string;
  agentId: string;
  lastActiveAt: string;
};

type AnnounceNormalizationContext = {
  platform: Platform;
  rawTo: string;
  parsedConversation: ParsedImConversationId;
};

/**
 * Announce 投递靶标指向的 IM 渠道是不是已经不存在了 —— 是则给出降级后的
 * delivery（`mode: 'none'`），否则返回 null。
 *
 * 2026-10-19 用户拍板：删掉 IM 机器人之后，引用它的定时任务**不该跟着陪葬**。
 * 原话「难道人家用户的 im 机器人炸了，结果定时任务就不行了么？肯定不是」——
 * 直接降级成「普通的定时任务发送」（不再外发，结果照常落在会话里），而不是等
 * 到点自己跑时引擎拿着一个不存在的渠道去投递。
 *
 * 现场（客户诊断包 nwdiag-8d79c069）：钉钉机器人 A 被删后，任务仍然带着
 * `delivery: { mode: 'announce', channel: 'dingtalk-connector', to: '31ce257c:direct:…' }`，
 * 引擎侧该渠道的配置已经没了，投递报
 * `Invalid DingtalkConfig: clientId is required for token caching`，
 * 而运行历史依旧是一条绿勾，用户完全看不出发生了什么。
 *
 * 判据只取铁证，逐平台不同 —— 共同点是「openclawConfigSync 按什么条件写引擎侧的
 * 渠道配置，这里就按什么条件判它在不在」：
 * - **多实例平台**（dingtalk/feishu/qq/wecom/telegram/discord/popo/nim/email）：
 *   一个实例都不剩。openclawConfigSync 是按实例列表生成渠道配置的，0 个实例 =
 *   引擎那边这个渠道根本不存在，靶标无论指向谁都投不出去。
 * - **netease-bee**：`enabled && clientId && secret` 不成立。这正是
 *   openclawConfigSync.ts 写 `channels['netease-bee']` 的**同一个条件**
 *   （openclawConfigSync.ts:4341），不成立时引擎侧压根没有这个渠道。
 * - **weixin**：客户端开关 `enabled === false`。openclawConfigSync 对它是无条件写
 *   `channels['openclaw-weixin']`（只要插件预装），而引擎的 configured 判据要先过
 *   `enabled`（vendor/.../channel.ts 的 `isConfigured` 只在账号 enabled 时才被问），
 *   所以关掉的微信在引擎侧一定不在 configuredChannels 里。
 *
 * 刻意**不做**的判定（宁可漏过、也不误伤）：
 * - **按 accountId 精确匹配**：平台还剩别的机器人时，靶标指向的那一个可能已删。
 *   但 accountId 的算法逐平台不同（dingtalk/feishu 用 `instanceId.slice(0, 8)`，
 *   NIM 用 deriveNimAccountId，Email 用完整 instanceId —— openclawConfigSync.ts:5194），
 *   猜错就会把一个活靶标改掉。
 * - **微信「开着但没登录」**（token 在 state/openclaw-weixin/accounts/ 下，丢了就是
 *   引擎侧未配置）：客户端要复刻 `resolveWeixinAccount` 的读盘规则才能判准，规则
 *   一漂移就会把正常靶标降级掉。这种情形交给渲染层的错误本地化兜底
 *   （scheduledTasksDeliveryChannelUnavailable），不动任务本身。
 *
 * 降级只改 `mode`，保留 channel/to/accountId：引擎在 `mode !== 'announce'` 时不看
 * 它们（客户端同语义见 cronJobService.hasExplicitDeliveryTarget），留着是为了
 * 用户重新选回投递时还知道原来是发给谁的。
 */
function resolveUnavailableAnnounceDelivery(
  delivery: ScheduledTaskDelivery | undefined,
  imStore: AnnounceDeliveryAvailabilityProbe | undefined,
): ScheduledTaskDelivery | null {
  if (!delivery || delivery.mode !== STDeliveryMode.Announce) return null;
  const channel = typeof delivery.channel === 'string' ? delivery.channel.trim() : '';
  if (!channel) return null;
  const platform = PlatformRegistry.platformOfChannel(channel);
  if (!platform) return null;
  if (isAnnounceTargetStillDeliverable(platform, delivery, imStore)) return null;
  return { ...delivery, mode: STDeliveryMode.None };
}

/**
 * 微信换绑对账（2026-11-09 现场，任务 d8803219「儿歌分享」/ 用户 o9cq80xtk…）：
 * 任务投递靶标钉着 accountId=55102068343e，18:58 用户在微信端重新扫码，引擎
 * clearStaleAccountsForUserId 按同一 userId 删掉旧账号、只留新账号 373f6ccf…。
 * 之后每轮 cron 直投都撞在死账号上：
 *   sendWeixinOutbound: account not configured
 *   → delivery-recovery 拒绝盲重放（send_attempt_started）
 *   → 每轮新建的投递条目永久失败，微信端一条也收不到。
 * 客户端不在引擎调度链路上，唯一可靠的修法是像钉钉机器人被删（BUG-008）一样
 * 在「保存任务 / IM 配置变更 / 启动迁移」这几个时点把失效绑定对账掉。区别在于：
 * 钉钉账号删了只能降级（mode→none），微信换绑是**同一个用户换了个 bot 账号**，
 * to 没变，把 accountId 迁到当前账号即可原地救活。
 *
 * 判定铁证（与插件 resolveWeixinAccount 同一数据源，只读不猜）：
 * - bound accountId 不在 `openclaw-weixin/accounts.json` 索引里（大小写不敏感，
 *   与 IMStore.hasInstanceForAccountKey 同口径）= 账号已被换绑清理；
 * - 目标账号按 userId 匹配 delivery.to（账号文件 accounts/{id}.json 的 userId）；
 *   匹配不出且索引唯一时才用「唯一账号」兜底——多账号场景判不准就不动，
 *   与降级同一取舍：改绑定是持久化的，误伤代价大于漏过。
 *
 * 2026-11-17 追加两件事（任务 21e110af「歌曲分享」，19:20 未投递 + 左侧冒会话）：
 * - **空 accountId 也要补**：微信单实例表单保存不带 accountId，引擎拼投递镜像
 *   路由键时会把空账号兜底成占位账号 `default`，凭空造出
 *   `...:openclaw-weixin:default:direct:<peer>` 会话并接走后续每轮投递。
 *   空的按 userId 唯一匹配 / 索引唯一账号补活账号。
 * - **小写靶标就地还原大小写**：会话键派生的 peerId 一律小写化，而微信
 *   contextToken 按原始 id 存键，小写查不到 → 插件拒发（19:20 那次）。
 *   账号文件的 userId 就是原始写法，只在靶标「全小写」时还原。
 *
 * 返回修正后的 delivery（accountId 换新 / to 还原大小写）；账号活着且靶标无需
 * 改写 / 判不了 / 无可换目标，一律返回 null（调用方按原逻辑走）。
 */
function repairWeixinReboundDeliveryAccount(
  delivery: ScheduledTaskDelivery | undefined,
  deps: Pick<ScheduledTaskHandlerDeps, 'getOpenClawEngineStateDir'>,
): ScheduledTaskDelivery | null {
  if (!delivery || delivery.mode !== STDeliveryMode.Announce) return null;
  const channel = typeof delivery.channel === 'string' ? delivery.channel.trim() : '';
  if (!channel || PlatformRegistry.platformOfChannel(channel) !== 'weixin') return null;

  const stateDir = deps.getOpenClawEngineStateDir?.();
  if (!stateDir) return null;

  const accountIds = readWeixinAccountIndex(stateDir);
  // 索引读不到 = 引擎没起来或目录结构变了：判不了，不动。
  if (!accountIds) return null;
  // 未登录（索引为空）交给平台级降级/错误文案兜底，不在这猜。
  if (accountIds.length === 0) return null;

  const boundAccountId = typeof delivery.accountId === 'string' ? delivery.accountId.trim() : '';
  const boundAlive = boundAccountId
    ? accountIds.some(id => id.trim().toLowerCase() === boundAccountId.toLowerCase())
    : false;

  // 靶标 peer。微信端的原始大小写只保留在账号文件的 userId 里（会话映射派生的
  // peerId 一律被小写化）。
  const rawTo = typeof delivery.to === 'string' ? delivery.to.trim() : '';
  const peer = parseImConversationId(rawTo).peerId.trim();
  const accountsByUser = peer
    ? accountIds
      .map(id => ({ id, userId: readWeixinAccountUserId(stateDir, id) }))
      .filter((entry): entry is { id: string; userId: string } => (
        entry.userId != null && entry.userId.trim().toLowerCase() === peer.toLowerCase()
      ))
    : [];

  // 目标账号：绑定的账号还活着就沿用；失效或压根没绑（微信单实例表单不写
  // accountId）时按 userId 唯一匹配换到活账号，再退「索引唯一账号」兜底。
  // 多账号且判不出唯一目标：不动 —— 改绑定是持久化的，误伤代价大于漏过。
  let accountId = boundAccountId;
  if (!boundAlive) {
    if (accountsByUser.length === 1) {
      accountId = accountsByUser[0].id;
    } else if (accountIds.length === 1) {
      accountId = accountIds[0];
    } else {
      return null;
    }
  }

  // 大小写还原：小写靶标查不到微信 contextToken，插件直接拒发
  // （`Weixin delivery requires an active conversation context`，1117 现场
  // 19:20 那次「未投递」）。只还原「全小写」的靶标 —— 那是会话键小写化的产物；
  // 任务里本来就有混合大小写的，说明它是原生写法，不能拿账号文件去覆盖它，
  // 且只接受「仅大小写不同」的还原。
  const peerIsLowercased = Boolean(peer) && peer === peer.toLowerCase();
  const ownUserId = accountsByUser.find(entry => entry.id === accountId)?.userId
    ?? (accountsByUser.length === 1 ? accountsByUser[0].userId : null);
  const nextTo = peerIsLowercased
    && ownUserId
    && ownUserId !== peer
    && ownUserId.toLowerCase() === peer.toLowerCase()
    ? ownUserId
    : delivery.to;

  const accountChanged = accountId !== boundAccountId;
  const toChanged = nextTo !== delivery.to;
  if (!accountChanged && !toChanged) return null;
  return {
    ...delivery,
    ...(accountChanged ? { accountId } : {}),
    ...(toChanged ? { to: nextTo } : {}),
  };
}

/** 读微信账号索引（QR 登录时写入）；读不到 / 形态不对返回 null（= 判不了）。 */
function readWeixinAccountIndex(stateDir: string): string[] | null {
  try {
    const indexPath = path.join(stateDir, 'openclaw-weixin', 'accounts.json');
    if (!fs.existsSync(indexPath)) return null;
    const parsed: unknown = JSON.parse(fs.readFileSync(indexPath, 'utf-8'));
    if (!Array.isArray(parsed)) return null;
    const ids = parsed.filter((id): id is string => typeof id === 'string' && id.trim() !== '');
    return ids;
  } catch {
    return null;
  }
}

/** 读账号文件里的 userId（换绑匹配用）；读不到返回 null。 */
function readWeixinAccountUserId(stateDir: string, accountId: string): string | null {
  try {
    const filePath = path.join(stateDir, 'openclaw-weixin', 'accounts', `${accountId.trim()}.json`);
    if (!fs.existsSync(filePath)) return null;
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf-8')) as { userId?: unknown };
    return typeof parsed.userId === 'string' && parsed.userId.trim() !== ''
      ? parsed.userId.trim()
      : null;
  } catch {
    return null;
  }
}

/**
 * gateway hints 注入之后的换绑复核（2026-11-12 现场，job d8803219「儿歌分享1」，
 * 16:00 轮未投递）：
 *
 * 表单保存可以不带 accountId（微信单实例渠道选渠道时 channel.accountId 为
 * undefined、选会话只设 notifyTo）。归一化入口的前置对账
 * （repairWeixinReboundDeliveryAccount）对空 accountId 直接放行，随后
 * restoreAnnounceDeliveryHintsFromGateway 的 `!delivery.accountId && hints.accountId`
 * 分支把 gateway 会话里的 lastAccountId 填进空缺——但 gateway sessions.list 里
 * 该 peer 名下可能只剩**换绑前死账号**的残留会话（活账号名下的会话还没建），
 * hints 就把死账号洗回 job。之后到点运行是引擎自主调度的（客户端不在链路上，
 * 见 downgradeJobsWithMissingDeliveryChannels 的注释），
 * `sendWeixinOutbound: account not configured` + delivery-recovery 拒绝盲重放
 * = 这一轮投递永久丢失，直到下一次人工保存/详情/手动运行触发 migrate 才自愈。
 *
 * 所以对账不能只跑在注入之前：hints 填完 accountId 后必须再复核一次，
 * 死账号当场换到活账号。判据复用 repairWeixinReboundDeliveryAccount（索引里
 * 查不到 = 死账号；userId 匹配 / 唯一账号才换），账号活着或判不了就原样不动。
 */
function recheckWeixinReboundAfterGatewayHints(
  normalizedInput: Record<string, any>,
  deps: Pick<ScheduledTaskHandlerDeps, 'getOpenClawEngineStateDir'>,
): void {
  const delivery = normalizedInput?.delivery;
  if (
    !(delivery && delivery.mode === STDeliveryMode.Announce) ||
    typeof delivery.accountId !== 'string' ||
    !delivery.accountId.trim()
  ) {
    return;
  }
  const rebound = repairWeixinReboundDeliveryAccount(delivery, deps);
  if (rebound) {
    console.log(
      '[ScheduledTask] rebound weixin delivery account after gateway hint injection:',
      JSON.stringify({
        from: delivery.accountId,
        to: rebound.accountId,
        deliveryTo: rebound.to,
      }),
    );
    normalizedInput.delivery = rebound;
  }
}

/**
 * BUG-008（2026-11-03）：判定分两级，先账号级后平台级。
 *
 * 账号级（新增）：job 的 delivery 绑了 accountId 时，反查该 key 是否还有
 * 对应实例。现场 nwdiag-8d79c069：钉钉机器人 A 被删后，dingtalk 平台还剩
 * 其他实例，平台级判定说「可投递」，但 job 指向的 31ce257c 已失效——
 * `Invalid DingtalkConfig: clientId is required` + delivery-recovery 拒绝
 * 盲重放 = 投递永久卡死。用户拍板：绑定的机器人被删 → 默认走普通定时
 * 任务（降级 mode，保留 channel/to/accountId 供重选）。
 *
 * 查询能力缺失（probe 没实现 / 返回 null「判不了」）→ 落回平台级判定，
 * 一律不因缺失而降级（与 isPlatformStillDeliverable 同一取舍：降级是
 * 持久化的，误伤代价远大于漏过）。
 */
function isAnnounceTargetStillDeliverable(
  platform: Platform,
  delivery: ScheduledTaskDelivery,
  imStore: AnnounceDeliveryAvailabilityProbe | undefined,
): boolean {
  const accountKey = typeof delivery.accountId === 'string' ? delivery.accountId.trim() : '';
  if (accountKey && imStore?.hasInstanceForAccountKey) {
    const exists = imStore.hasInstanceForAccountKey(platform, accountKey);
    if (typeof exists === 'boolean') {
      if (exists) return true;
      // 账号确实没了：降级（返回 false），不必再看平台级——平台级判
      // 「还有别的实例」救不回这个 job 指向的账号。
      return false;
    }
    // null = 判不了 → 继续平台级兜底。
  }
  return isPlatformStillDeliverable(platform, imStore);
}

/**
 * 这个平台在客户端还有没有可投递的配置。
 *
 * 返回 `true`（别动降级）是**默认答案**：任何查询能力缺失（测试替身没实现）
 * 或判不准的情形都落在这里 —— 降级是持久化的，误伤的代价远大于漏过。
 */
function isPlatformStillDeliverable(
  platform: Platform,
  imStore: AnnounceDeliveryAvailabilityProbe | undefined,
): boolean {
  if (platform === 'weixin') {
    const config = imStore?.getWeixinConfig?.();
    if (!config) return true;
    return config.enabled === true;
  }
  if (platform === 'netease-bee') {
    const config = imStore?.getNeteaseBeeChanConfig?.();
    if (!config) return true;
    // 与 openclawConfigSync.ts:4341 写渠道条目的条件逐字一致（不 trim：
    // 写侧也是真值判断，这边多剪一次就会出现「客户端说还在、引擎那边没写」）。
    return Boolean(config.enabled && config.clientId && config.secret);
  }
  const remaining = imStore?.countInstancesForPlatform?.(platform);
  // null = 该平台不按实例管理；undefined = 调用方没提供实现。
  return typeof remaining !== 'number' || remaining > 0;
}

/** 降级判定所需的 IM 查询能力；字段缺失即「判不了」，一律不动。 */
type AnnounceDeliveryAvailabilityProbe = {
  countInstancesForPlatform?: (platform: Platform) => number | null;
  getWeixinConfig?: () => { enabled?: boolean } | undefined;
  getNeteaseBeeChanConfig?: () =>
    | { enabled?: boolean; clientId?: string; secret?: string }
    | undefined;
  /** BUG-008：账号级反查——派生 key 等于 accountKey 的实例还在不在。
   *  null = 平台不按实例管理或判不了。实现在 IMStore.hasInstanceForAccountKey。 */
  hasInstanceForAccountKey?: (platform: Platform, accountKey: string) => boolean | null;
};

function normalizeImAnnounceDeliveryTo(
  rawTo: string,
  mappings: readonly ConversationMappingForList[],
  platform: Platform,
): string {
  const parsed = parseImConversationId(rawTo);
  if (
    parsed.peerKind === ImPeerKind.Direct ||
    parsed.peerKind === ImPeerKind.Group ||
    parsed.peerKind === ImPeerKind.Channel
  ) {
    return parsed.peerId;
  }

  // Bare targets for case-sensitive group-id providers are already native ids.
  // Do not replace their case from a lowercased OpenClaw session mapping.
  if (CASE_SENSITIVE_GROUP_TARGET_PLATFORMS.has(platform) && !rawTo.includes(':')) {
    return rawTo;
  }

  // 会话映射来自被小写化的 OpenClaw session key，命中只能说明「是同一个 peer」，
  // 不能拿它的写法当通道原生 id。大小写敏感的通道（微信）必须以调用方给的原始
  // 写法为准 —— 微信的 contextToken 按原始 id 存键，改用小写就查不到、直接拒发。
  // 上游 690ad0f00 的同一个改动，本分支重写时丢了。
  const peer = parsed.peerId.trim().toLowerCase();
  if (peer) {
    for (const mapping of mappings) {
      const mappingParsed = parseImConversationId(mapping.imConversationId);
      if (mappingParsed.peerId.trim().toLowerCase() !== peer) continue;
      return parsed.peerId.trim();
    }
  }

  const colonIdx = rawTo.lastIndexOf(':');
  if (colonIdx > 0) {
    return rawTo.slice(colonIdx + 1);
  }
  return rawTo;
}

export interface ScheduledTaskHandlerDeps {
  getCronJobService: () => CronJobService;
  getIMGatewayManager: () => {
    getIMStore: () =>
      | {
          getSessionMapping: (
            conversationId: string,
            platform: string,
          ) =>
            | {
                coworkSessionId: string;
              }
            | undefined;
          getIMSettings?: () => {
            platformAgentBindings?: Record<string, string>;
          };
          listSessionMappings: (
            platform: string,
            accountId?: string,
          ) => ConversationMappingForList[];
          /**
           * Instances a platform still has configured, or `null` when the
           * platform does not use per-instance config at all (weixin,
           * netease-bee). Optional so lightweight test doubles stay terse: a
           * missing implementation just disables the delivery downgrade.
           */
          countInstancesForPlatform?: (platform: Platform) => number | null;
          /** 微信单渠道配置（`enabled` 即客户端开关）。缺实现 = 不判。 */
          getWeixinConfig?: () => { enabled?: boolean } | undefined;
          /** 网易小蜜蜂单渠道配置（`enabled && clientId && secret`）。缺实现 = 不判。 */
          getNeteaseBeeChanConfig?: () =>
            | { enabled?: boolean; clientId?: string; secret?: string }
            | undefined;
          /** BUG-008：账号级反查（派生 key 是否还有实例）。缺实现 = 不判。
           *  实现在 IMStore.hasInstanceForAccountKey。 */
          hasInstanceForAccountKey?: (platform: Platform, accountKey: string) => boolean | null;
        }
      | undefined;
    primeConversationReplyRoute: (
      platform: string,
      conversationId: string,
      coworkSessionId: string,
    ) => Promise<void>;
  } | null;
  /** Resolve a Cowork session title for conversation display names. */
  getCoworkSessionTitle: (sessionId: string) => string | null;
  getOpenClawRuntimeAdapter: () => {
    getGatewayClient: () => unknown;
    getEngineStatusSnapshot: () => { phase: OpenClawEnginePhase };
    connectGatewayIfNeeded: () => Promise<void>;
    fetchSessionByKey: (
      sessionKey: string,
      options?: { sessionId?: string | null },
    ) => Promise<unknown>;
  } | null;
  /**
   * 该定时任务名下**仍然绑着**它的本地会话（id + 当前标题），改名后要回写标题。
   * 可选：轻量测试替身不实现就跳过同步（见 syncScheduledTaskSessionTitles）。
   */
  listScheduledTaskSessions?: (
    taskId: string,
    agentId: string,
  ) => Array<{ id: string; title: string }>;
  /** 写回会话标题。实现在 main，走 CoworkStore.updateSession（会通知渲染层刷侧边栏）。 */
  updateCoworkSessionTitle?: (sessionId: string, title: string) => void;
  /**
   * 引擎 state 目录（openclawEngineManager.getStateDir()），微信换绑对账要读
   * `openclaw-weixin/accounts.json` 账号索引。可选：轻量测试替身不实现就跳过对账。
   */
  getOpenClawEngineStateDir?: () => string | null;
}

/** Structural view of the OpenClaw gateway client needed for session lookups. */
interface GatewayRpcClient {
  request: <T>(
    method: string,
    params?: unknown,
    opts?: { timeoutMs?: number },
  ) => Promise<T>;
}

function asGatewayRpcClient(value: unknown): GatewayRpcClient | null {
  if (value && typeof (value as GatewayRpcClient).request === 'function') {
    return value as GatewayRpcClient;
  }
  return null;
}

/**
 * Fast, local-only announce normalization. It never queries gateway session
 * history, so it is safe for background migration and manual-run repair.
 */
function applyLocalAnnounceDeliveryNormalization(
  normalizedInput: Record<string, any>,
  deps: Pick<ScheduledTaskHandlerDeps, 'getIMGatewayManager'>,
): AnnounceNormalizationContext | null {
  const { getIMGatewayManager } = deps;
  const delivery = normalizedInput.delivery;
  if (!(delivery && delivery.mode === STDeliveryMode.Announce && delivery.channel && delivery.to)) {
    return null;
  }
  const platform = PlatformRegistry.platformOfChannel(delivery.channel);
  if (!platform) return null;
  const imStore = getIMGatewayManager()?.getIMStore();
  const mappings = imStore?.listSessionMappings(platform) ?? [];
  const imSettings = imStore?.getIMSettings?.();

  normalizedInput.sessionTarget = STSessionTarget.Isolated;
  if (normalizedInput.payload?.kind === STPayloadKind.SystemEvent) {
    normalizedInput.payload = {
      kind: STPayloadKind.AgentTurn,
      message: normalizedInput.payload.text || '',
    };
  }

  // Strip conversation-id prefixes (e.g. "acc:direct:ou_xxx" -> "ou_xxx").
  // Outbound delivery targets must stay channel-native ids. For Feishu groups
  // this is the raw chat id (oc_xxx), not the OpenClaw session peer kind
  // marker (group:oc_xxx).
  const rawTo: string = delivery.to;
  const parsedConversation = parseImConversationId(rawTo);
  delivery.to = normalizeImAnnounceDeliveryTo(rawTo, mappings, platform);
  // 会话 id 的账号段（`<accountId>:direct:<peer>`）在剥前缀时会被丢掉，而引擎
  // 拼投递镜像路由键时要用 delivery.accountId：缺失就兜底成引擎占位账号
  // `default`（openclaw/src/routing/account-id.ts DEFAULT_ACCOUNT_ID），镜像
  // 落进一条并不存在的「[微信] 私聊」——之后每轮投递都往这条里写，左侧同一个人
  // 冒出多条会话（2026-11-17 现场，任务 21e110af「歌曲分享」）。
  // 只补空位，且只认微信 bot 账号形态（`<hash>-im-bot`，`@im.bot` 归一后同形）：
  // 任务自己绑定的 accountId 一律不覆盖，`channel:direct:<peer>` 这类历史脏值
  // 也不当账号。
  if (!delivery.accountId && platform === WEIXIN_PLATFORM) {
    const conversationAccountId = parsedConversation.accountId?.trim() ?? '';
    if (/^[a-z0-9]+-im-bot$/i.test(conversationAccountId)) {
      delivery.accountId = conversationAccountId;
      console.log(
        '[ScheduledTask] restored delivery.accountId from conversation target:',
        conversationAccountId,
      );
    }
  }
  if (delivery.to !== rawTo) {
    console.debug(
      '[ScheduledTask] normalized IM delivery.to:',
      rawTo,
      '->',
      delivery.to,
    );
  }

  // IM conversations can be bound to a non-main agent. Run the job under that
  // agent so the gateway mirrors the delivered result into the conversation
  // session the LobsterAI record maps to, instead of a main-agent shadow
  // session that stays invisible in the UI.
  const existingAgentId = typeof normalizedInput.agentId === 'string'
    ? normalizedInput.agentId.trim()
    : '';
  if (!existingAgentId || existingAgentId === AgentId.Main) {
    try {
      const boundAgentId = resolveConversationAgentIdFromMappings(
        mappings,
        rawTo,
        parsedConversation.accountId ?? delivery.accountId,
        {
          platform,
          platformAgentBindings: imSettings?.platformAgentBindings,
        },
      );
      if (boundAgentId && boundAgentId !== AgentId.Main) {
        normalizedInput.agentId = boundAgentId;
        console.log(
          '[ScheduledTask] bound delivery job to conversation agent:',
          boundAgentId,
        );
      }
    } catch (error) {
      console.warn('[ScheduledTask] failed to resolve conversation agent binding:', error);
    }
  }

  return { platform, rawTo, parsedConversation };
}

/**
 * 判断 gateway 还原值是否只在「大小写」上与当前目标不同。
 *
 * 这个还原（`resolveImDeliveryHintsFromSessions`）存在的唯一正当理由是
 * **找回被会话键小写化的原始大小写**，不包含改结构。2026-10-10 客户机实证：
 * 任务投递目标被写成 `channel:060600286821508330`（`0606…` 其实是她的钉钉
 * 私聊 userid，不是群 channel id），归一化刚把它剥成裸 id，这一层又从 gateway
 * 会话的 `lastTo` 把 `channel:` 前缀原样贴回去 —— 落库带前缀后，
 * dingtalk-connector 的 `normalizeDingtalkTarget` 只认 `user:`/`group:`，
 * `messaging.ts` 的兜底分支把整个字符串当成 userId 去查人，必然查不到，
 * 发送静默失败。用户侧表现就是「钉钉只收到一条、客户端说发了好几条」。
 *
 * 所以只有长度与结构相同、仅大小写不同的还原才允许采纳；多了/换了前缀
 * （`channel:`、`group:`、`user:` 等）一律拒绝，保留归一化后的目标。
 */
function isCasingOnlyTargetDifference(current: string, candidate: string): boolean {
  return current !== candidate && current.toLowerCase() === candidate.toLowerCase();
}

async function restoreAnnounceDeliveryHintsFromGateway(
  normalizedInput: Record<string, any>,
  context: AnnounceNormalizationContext,
  deps: Pick<ScheduledTaskHandlerDeps, 'getOpenClawRuntimeAdapter'>,
  options?: { casingOnly?: boolean },
): Promise<void> {
  const { getOpenClawRuntimeAdapter } = deps;
  const delivery = normalizedInput.delivery;
  if (!(delivery && delivery.mode === STDeliveryMode.Announce && delivery.channel && delivery.to)) {
    return;
  }

  // Conversation ids are lowercased session-key derivatives; case-sensitive
  // channels (e.g. weixin) silently drop sends to a wrong-case peer id, and a
  // missing accountId makes the cron delivery route into a fresh "default"
  // account session instead of the existing conversation. Restore both from
  // the gateway's session store, which keeps the original casing.
  //
  // 只还原大小写：gateway 里的 `lastTo` 可能本身就是历史写脏的值
  // （2026-10-10 实证 `channel:0606…` 被当成"权威大小写"贴回已剥净的目标，
  // 导致钉钉投递连续失败），结构不同的还原一律拒绝。判据见
  // `isCasingOnlyTargetDifference`。
  try {
    if (await ensureScheduledTaskGatewayClient(getOpenClawRuntimeAdapter)) {
      const client = asGatewayRpcClient(getOpenClawRuntimeAdapter()?.getGatewayClient());
      if (client) {
        const result = await client.request<{ sessions?: unknown[] }>(
          'sessions.list',
          { includeGlobal: true, includeUnknown: true, limit: 500 },
          { timeoutMs: 10_000 },
        );
        const sessions = Array.isArray(result?.sessions) ? result.sessions : [];
        const selectedAccountId = typeof delivery.accountId === 'string'
          ? delivery.accountId
          : undefined;
        if (!options?.casingOnly) {
          const hints = resolveImDeliveryHintsFromSessions({
            sessions,
            channel: delivery.channel,
            peerId: delivery.to,
            preferredAccountId: context.parsedConversation.accountId,
          });
          if (hints) {
            if (isCasingOnlyTargetDifference(delivery.to, hints.to)) {
              console.log(
                '[ScheduledTask] restored delivery.to casing from gateway session:',
                delivery.to,
                '->',
                hints.to,
              );
              delivery.to = hints.to;
            } else if (hints.to !== delivery.to) {
              console.warn(
                '[ScheduledTask] ignored non-casing delivery.to from gateway session:',
                delivery.to,
                '!=',
                hints.to,
              );
            }
            if (!delivery.accountId && hints.accountId) {
              delivery.accountId = hints.accountId;
            }
          }
        }

        if (
          options?.casingOnly &&
          CASE_SENSITIVE_DIRECT_TARGET_PLATFORMS.has(context.platform)
        ) {
          // 私聊靶标的历史修复：只找回同一个小写化 peer 的原始大小写，
          // 绝不据此改账号路由（accountId 仍以任务里存的为准）。
          const hints = resolveImDeliveryHintsFromSessions({
            sessions,
            channel: delivery.channel,
            peerId: delivery.to,
            preferredAccountId: selectedAccountId ?? context.parsedConversation.accountId,
          });
          if (
            hints &&
            hints.to !== delivery.to &&
            hints.to.toLowerCase() === delivery.to.toLowerCase()
          ) {
            console.log(
              `[ScheduledTask] restored ${context.platform} direct delivery.to casing from gateway session:`,
              delivery.to,
              '->',
              hints.to,
            );
            delivery.to = hints.to;
          }
          // 空 accountId 必须补：它会让引擎把投递镜像路由到占位账号 `default`
          // 拼出来的假会话键（`...:<channel>:default:direct:<peer>`），左侧凭空
          // 多一条重复会话且后续每轮都往里写。只补空位，已存的账号绑定不动 ——
          // 这正是上面「绝不据此改账号路由」的边界；补进来的若是换绑前的死账号，
          // 调用方的 recheckWeixinReboundAfterGatewayHints 会当场换到活账号。
          if (hints?.accountId && !delivery.accountId) {
            delivery.accountId = hints.accountId;
            console.log(
              `[ScheduledTask] restored ${context.platform} delivery.accountId from gateway session:`,
              hints.accountId,
            );
          }
        }

        if (CASE_SENSITIVE_GROUP_TARGET_PLATFORMS.has(context.platform)) {
          const nativeGroupTarget = resolveGroupDeliveryTargetFromSessions({
            sessions,
            platform: context.platform,
            peerId: delivery.to,
            preferredAccountId: selectedAccountId,
          });
          if (nativeGroupTarget && nativeGroupTarget !== delivery.to) {
            console.log(
              `[ScheduledTask] restored ${context.platform} group delivery.to casing from gateway origin:`,
              delivery.to,
              '->',
              nativeGroupTarget,
            );
            delivery.to = nativeGroupTarget;
          }
        }
      }
    }
  } catch (error) {
    console.warn('[ScheduledTask] failed to restore IM delivery target from gateway sessions:', error);
  }
}

async function primeAnnounceReplyRoute(
  context: AnnounceNormalizationContext,
  deps: Pick<ScheduledTaskHandlerDeps, 'getIMGatewayManager'>,
): Promise<void> {
  if (context.platform === 'dingtalk') {
    const { getIMGatewayManager } = deps;
    const imStore = getIMGatewayManager()?.getIMStore();
    const mapping = imStore?.getSessionMapping(context.rawTo, context.platform);
    if (mapping) {
      await getIMGatewayManager()!.primeConversationReplyRoute(
        context.platform,
        context.rawTo,
        mapping.coworkSessionId,
      );
    }
  }
}

/**
 * Normalizes an announce-mode delivery payload for OpenClaw native delivery.
 * Mutates `normalizedInput` in place: sets sessionTarget, converts SystemEvent
 * payloads to AgentTurn, strips IM subtype prefixes from delivery.to, restores
 * the channel-native target casing/account from gateway sessions, and primes
 * the DingTalk reply route when needed.
 */
async function applyAnnounceDeliveryNormalization(
  normalizedInput: Record<string, any>,
  deps: Pick<ScheduledTaskHandlerDeps, 'getIMGatewayManager' | 'getOpenClawRuntimeAdapter' | 'getOpenClawEngineStateDir'>,
): Promise<void> {
  // 微信换绑对账要排在一切归一化之前（与 buildAnnounceNormalizationPatch 同序）：
  // 失效的 accountId 先换到当前活账号，后续 gateway hints 的账号路由
  //（preferredAccountId）与本地会话过滤才不会继续撞在死账号上。1111 现场：
  // 用户把任务渠道从钉钉改成微信保存，从旧会话带出的死 accountId 在 Update
  // 入口无人对账，每轮投递都报 weixin not configured（未投递），且表单的
  // 对话下拉按死账号过滤后显示「该机器人还没有会话」。
  const rebound = repairWeixinReboundDeliveryAccount(normalizedInput.delivery, deps);
  if (rebound) {
    console.log(
      '[ScheduledTask] rebound weixin delivery account after re-login:',
      JSON.stringify({
        from: normalizedInput.delivery?.accountId,
        to: rebound.accountId,
        deliveryTo: rebound.to,
      }),
    );
    normalizedInput.delivery = rebound;
  }
  const context = applyLocalAnnounceDeliveryNormalization(normalizedInput, deps);
  if (!context) return;
  await restoreAnnounceDeliveryHintsFromGateway(normalizedInput, context, deps);
  // hints 填进来的 accountId 可能是换绑前死账号的残留（见
  // recheckWeixinReboundAfterGatewayHints 的现场注释）：注入之后必须复核，
  // 否则死账号落库，到点轮由引擎自主投递，客户端再无对账时机。
  recheckWeixinReboundAfterGatewayHints(normalizedInput, deps);
  await primeAnnounceReplyRoute(context, deps);
}

/**
 * 运行历史请求诊断用：把过滤条件压成可直接打印的形状。
 * 移植自上游 bc9343243 —— 历史加载是"参数越界就整段失败"的路径（见
 * cronJobService 里 CRON_RUNS_MAX_PAGE_SIZE 的说明），出问题时日志里要能一眼
 * 看到当时请求的是什么范围。
 */
function describeRunFilter(
  filter?: import('../../../scheduledTask/types').RunFilter,
): Record<string, string | undefined> | null {
  if (!filter) return null;
  return {
    startDate: filter.startDate,
    endDate: filter.endDate,
    status: filter.status,
  };
}

/**
 * 这里曾有一条归一化：把 `isolated`（无 sessionKey、非 IM 投递）改写为 `main`，
 * 想借 main 的稳定 `cron:<jobId>` 会话让历次运行共享上下文（0924 报障「每轮重新
 * 自我介绍」）。
 *
 * 它从未生效过，而且会误伤：引擎的 cron 校验写死了 `main` 只接受
 * `payload.kind = systemEvent / script`（或它自有的 heartbeat /
 * skillCollectionReview），agentTurn 只能是 isolated / current / `session:<key>`。
 * 于是每一轮 `cron.update` 都被引擎回
 * `main cron jobs require payload.kind="systemEvent" or "script"` —— 迁移路径把
 * 它吞进主进程日志（见 migrateScheduledTaskSessionTargets），而用户编辑任务时
 * 直接看到「保存失败：…」，改模型这种必然携带 payload 的编辑 100% 触发。
 *
 * 0925 又试过把 agentTurn 挪到 `session:cron:<jobId>` 求跨轮上下文，形态存得下、
 * 每次运行却在引擎 admission 阶段失败（详见 scheduledTask/sessionTargetPolicy.ts
 * 文件头），也已撤回。判据现在收在 sessionTargetPolicy 一处，建任务、改任务、
 * list 自愈、启动迁移四个出口共用，这里不再插手。
 */

function cloneDelivery(delivery?: ScheduledTaskDelivery): ScheduledTaskDelivery | undefined {
  return delivery ? { ...delivery } : undefined;
}

function clonePayload(payload: ScheduledTaskPayload): ScheduledTaskPayload {
  return { ...payload };
}

function stableJson(value: unknown): string {
  return JSON.stringify(value);
}

async function buildAnnounceNormalizationPatch(
  task: ScheduledTask,
  deps: Pick<
    ScheduledTaskHandlerDeps,
    'getIMGatewayManager' | 'getOpenClawRuntimeAdapter' | 'getOpenClawEngineStateDir'
  >,
): Promise<Partial<ScheduledTaskInput> | null> {
  // 降级判定必须排在一切归一化之前：一旦确定这个渠道已经没有实例可解析，后面
  // 那套（剥前缀、从 gateway 会话还原大小写 —— dingtalk/wecom 还要一次
  // `sessions.list` RPC，见 CASE_SENSITIVE_GROUP_TARGET_PLATFORMS）就都是白做，
  // 那个渠道已经没有会话可查了。降级只动 delivery，其余字段保持原样。
  const downgraded = resolveUnavailableAnnounceDelivery(
    task.delivery,
    deps.getIMGatewayManager()?.getIMStore(),
  );
  if (downgraded) {
    console.log(
      '[ScheduledTask] delivery channel no longer exists, downgraded job to a plain run:',
      JSON.stringify({
        id: task.id,
        channel: task.delivery?.channel,
        to: task.delivery?.to,
      }),
    );
    return { delivery: downgraded };
  }

  const normalizedInput: Record<string, any> = {
    sessionTarget: task.sessionTarget,
    payload: clonePayload(task.payload),
    delivery: cloneDelivery(task.delivery),
    agentId: task.agentId ?? undefined,
    sessionKey: task.sessionKey ?? undefined,
  };
  // 微信换绑对账排在归一化之前：失效的 accountId 要先换到当前账号，
  // 后续 gateway hints 的账号路由（preferredAccountId）才能落到活账号上。
  const rebound = repairWeixinReboundDeliveryAccount(normalizedInput.delivery, deps);
  if (rebound) {
    console.log(
      '[ScheduledTask] rebound weixin delivery account after re-login:',
      JSON.stringify({
        id: task.id,
        from: normalizedInput.delivery?.accountId,
        to: rebound.accountId,
        deliveryTo: rebound.to,
      }),
    );
    normalizedInput.delivery = rebound;
  }
  const context = applyLocalAnnounceDeliveryNormalization(normalizedInput, deps);
  if (!context) return null;
  const normalizedTo = typeof normalizedInput.delivery?.to === 'string'
    ? normalizedInput.delivery.to.trim()
    : '';
  if (
    (CASE_SENSITIVE_GROUP_TARGET_PLATFORMS.has(context.platform) ||
      CASE_SENSITIVE_DIRECT_TARGET_PLATFORMS.has(context.platform)) &&
    normalizedTo &&
    normalizedTo === normalizedTo.toLowerCase()
  ) {
    // Historical repair must only restore the case-sensitive native target id;
    // it must not infer or change account routing from gateway metadata.
    await restoreAnnounceDeliveryHintsFromGateway(normalizedInput, context, deps, {
      casingOnly: true,
    });
  }
  // 归一化里可能刚补了 accountId（靶标账号段 / gateway hints），它可能是换绑前
  // 的死账号。迁移是引擎自主投递前最后一个客户端对账时点，必须当场复核。
  recheckWeixinReboundAfterGatewayHints(normalizedInput, deps);

  const patch: Partial<ScheduledTaskInput> = {};
  if (normalizedInput.sessionTarget !== task.sessionTarget) {
    patch.sessionTarget = normalizedInput.sessionTarget;
  }
  if (stableJson(normalizedInput.payload) !== stableJson(task.payload)) {
    patch.payload = normalizedInput.payload;
  }
  if (stableJson(normalizedInput.delivery) !== stableJson(task.delivery)) {
    patch.delivery = normalizedInput.delivery;
  }
  if (
    normalizedInput.agentId !== undefined &&
    normalizedInput.agentId !== (task.agentId ?? undefined)
  ) {
    patch.agentId = normalizedInput.agentId;
  }
  if (
    normalizedInput.sessionKey !== undefined &&
    normalizedInput.sessionKey !== (task.sessionKey ?? undefined)
  ) {
    patch.sessionKey = normalizedInput.sessionKey;
  }

  return Object.keys(patch).length > 0 ? patch : null;
}

async function migrateScheduledTaskAnnounceJob(
  task: ScheduledTask,
  deps: Pick<
    ScheduledTaskHandlerDeps,
    'getCronJobService' | 'getIMGatewayManager' | 'getOpenClawRuntimeAdapter' | 'getOpenClawEngineStateDir'
  >,
): Promise<boolean> {
  const patch = await buildAnnounceNormalizationPatch(task, deps);
  if (!patch) return false;
  await deps.getCronJobService().updateJob(task.id, patch);
  console.log(
    '[ScheduledTask] migrated IM announce job:',
    JSON.stringify({
      id: task.id,
      deliveryChannel: task.delivery?.channel,
      deliveryTo: task.delivery?.to,
      patchedFields: Object.keys(patch),
    }),
  );
  return true;
}

export async function migrateScheduledTaskAnnounceJobs(
  deps: Pick<
    ScheduledTaskHandlerDeps,
    'getCronJobService' | 'getIMGatewayManager' | 'getOpenClawRuntimeAdapter' | 'getOpenClawEngineStateDir'
  >,
): Promise<{ checked: number; updated: number }> {
  const tasks = await deps.getCronJobService().listJobs();
  let updated = 0;
  for (const task of tasks) {
    if (await migrateScheduledTaskAnnounceJob(task, deps)) {
      updated += 1;
    }
  }
  const result = { checked: tasks.length, updated };
  if (updated > 0) {
    console.log('[ScheduledTask] migrated existing IM announce jobs:', JSON.stringify(result));
  }
  return result;
}

/**
 * 把所有「投递靶标指向的渠道已经没了」的定时任务降级成普通发送。
 *
 * 与 `migrateScheduledTaskAnnounceJobs` 的分工：那边修的是 delivery 的**格式**
 * （剥 `channel:` 前缀、从 gateway 会话还原大小写），跟着启动迁移 / 列表自愈 /
 * 手动运行跑；这边管的是**可用性**，只在 IM 配置变更时跑 —— 定时任务到点是
 * **引擎自己调度**的，客户端不在链路上，删机器人那一刻是唯一能赶在下一次触发
 * 之前拦住它的时点。
 *
 * 只降级、不做其它归一化：这条链在用户每次保存 IM 配置时都会走，不该顺带触发
 * gateway 会话查询（dingtalk/wecom 的归一化要一次 `sessions.list`）。
 *
 * 幂等：`resolveUnavailableAnnounceDelivery` 只认 `mode === 'announce'`，降级过的
 * 任务再扫一遍直接返回 null。
 */
export async function downgradeJobsWithMissingDeliveryChannels(
  deps: Pick<
    ScheduledTaskHandlerDeps,
    'getCronJobService' | 'getIMGatewayManager' | 'getOpenClawEngineStateDir'
  >,
): Promise<{ checked: number; downgraded: number }> {
  const jobs = await deps.getCronJobService().listJobs();
  const imStore = deps.getIMGatewayManager()?.getIMStore();
  let downgraded = 0;
  for (const job of jobs) {
    // 微信换绑先对账再降级：同一个用户换了个 bot 账号（to 没变）属于「可救活」，
    // 直接降级会把用户还想要的微信播报改成本地运行（见
    // repairWeixinReboundDeliveryAccount 的现场注释）。
    const rebound = repairWeixinReboundDeliveryAccount(job.delivery, deps);
    if (rebound) {
      try {
        await deps.getCronJobService().updateJob(job.id, { delivery: rebound });
        console.log(
          '[ScheduledTask] rebound weixin delivery account after re-login:',
          JSON.stringify({ id: job.id, from: job.delivery?.accountId, to: rebound.accountId }),
        );
      } catch (error) {
        // 引擎没起来 / 正在重启时 updateJob 会失败 —— 下一次配置变更或启动迁移
        //（migrateScheduledTaskAnnounceJobs 同样带对账）还会补上。
        console.warn('[ScheduledTask] failed to rebound weixin delivery account:', job.id, error);
      }
      continue;
    }
    const next = resolveUnavailableAnnounceDelivery(job.delivery, imStore);
    if (!next) continue;
    try {
      await deps.getCronJobService().updateJob(job.id, { delivery: next });
      downgraded += 1;
      console.log(
        '[ScheduledTask] downgraded job to a plain run (delivery channel is gone):',
        JSON.stringify({ id: job.id, channel: job.delivery?.channel, to: job.delivery?.to }),
      );
    } catch (error) {
      // 引擎没起来 / 正在重启时 updateJob 会失败 —— 不打断 IM 配置保存，
      // 下一次配置变更或启动迁移还会补上。
      console.warn('[ScheduledTask] failed to downgrade job delivery:', job.id, error);
    }
  }
  return { checked: jobs.length, downgraded };
}

/**
 * 存量任务里 sessionTarget 与 payload.kind 不匹配时给出的修正补丁。判据见
 * sessionTargetPolicy —— agentTurn 拉回 isolated，systemEvent 推回 main。
 */
function buildSessionTargetPatch(task: ScheduledTask): Partial<ScheduledTaskInput> | null {
  const sessionTarget = resolveCronSessionTargetFix({
    sessionTarget: task.sessionTarget,
    payload: task.payload,
  });
  // 只动 sessionTarget：sessionKey 是任务刻意绑定的投递/唤醒通道，改目标跟它无关，
  // 顺手清掉等于静默解绑。
  return sessionTarget ? { sessionTarget } : null;
}

/**
 * 修掉两类非法组合：0924 那条写反的归一化留下的 `agentTurn + main`（引擎会拒收
 * 整个任务，用户改什么都保存失败），以及 0925 实验留下的 `session:cron:<jobId>`
 * （形态合法、每次运行都在引擎 admission 阶段失败）。每次都跑一遍、幂等：形态已
 * 合法的任务被 buildSessionTargetPatch 直接跳过。
 */
export async function migrateScheduledTaskSessionTargets(
  deps: Pick<ScheduledTaskHandlerDeps, 'getCronJobService'>,
): Promise<{ checked: number; updated: number }> {
  const tasks = await deps.getCronJobService().listJobs();
  let updated = 0;
  for (const task of tasks) {
    const patch = buildSessionTargetPatch(task);
    if (!patch) continue;
    try {
      await deps.getCronJobService().updateJob(task.id, patch);
      updated += 1;
      console.log(
        '[ScheduledTask] migrated task onto a legal session target:',
        JSON.stringify({ id: task.id, name: task.name, sessionTarget: patch.sessionTarget }),
      );
    } catch (error) {
      console.warn(
        '[ScheduledTask] failed to migrate task session target:',
        task.id,
        error instanceof Error ? error.message : String(error),
      );
    }
  }
  const result = { checked: tasks.length, updated };
  if (updated > 0) {
    console.log('[ScheduledTask] migrated tasks with illegal session targets:', JSON.stringify(result));
  }
  return result;
}

async function ensureScheduledTaskGatewayClient(
  getOpenClawRuntimeAdapter: ScheduledTaskHandlerDeps['getOpenClawRuntimeAdapter'],
): Promise<boolean> {
  const adapter = getOpenClawRuntimeAdapter();
  if (!adapter) return false;
  if (adapter.getGatewayClient()) return true;

  // While the engine is still installing/starting, report not-ready instead
  // of blocking on gateway startup; the renderer reloads via the refresh
  // event after the first successful cron poll.
  if (adapter.getEngineStatusSnapshot().phase !== OpenClawEnginePhase.Running) {
    return false;
  }

  await adapter.connectGatewayIfNeeded();
  return Boolean(adapter.getGatewayClient());
}

/**
 * 任务改名后，把它名下那条会话的标题从 `[定时] 旧名` 改成 `[定时] 新名`。
 *
 * 会话标题是 ChannelSessionSync 第一次为这个任务建壳时**从 job name 抄下来写死一次**的
 *（openclawChannelSessionSync 里那句 "a title is written exactly once"），任务侧改名
 * 从不回写 —— 2026-10-21 用户实证：详情页把「测试1」改成「测试2」，左侧列表还挂着
 * 「测试1」。左侧渲染的是 `cowork_sessions.title`（AgentTaskRow 取 task.title），不是
 * job name，所以只改引擎侧的 job 永远追不上。
 *
 * 只改**自动生成**的标题，判据就是那个 `[定时] `/`[cron] ` 前缀：用户在侧边栏手动
 * 重命名过的会话没有前缀（cowork:session:rename 写的是用户输入的原样标题），那是一个
 * 明确的人工选择，不能被任务改名覆盖掉。
 *
 * 重名不写、非自动标题不写 —— 两者都会白白触发一次会话投影通知，让渲染层刷一遍列表。
 */
const syncScheduledTaskSessionTitles = (
  task: ScheduledTask,
  deps: Pick<ScheduledTaskHandlerDeps, 'listScheduledTaskSessions' | 'updateCoworkSessionTitle'>,
): void => {
  // 取 displayName 优先，与建壳时的口径（cronDeliveryTarget.extractCronJobName）一致。
  // 只用 name 会反向降级：`daily-idiom-share` 任务的壳标题本来是「每日成语分享」，
  // 用户改一次调度就走到这里，标题会被改写成英文 slug（2026-11-07）。
  const taskName = resolveTaskDisplayName(task).trim();
  const { listScheduledTaskSessions, updateCoworkSessionTitle } = deps;
  if (!taskName || !listScheduledTaskSessions || !updateCoworkSessionTitle) return;

  const nextTitle = `[${t('cronSessionPrefix')}] ${taskName}`;
  // agentId 为空 = main（与 createSession / listSessionIdsByScheduledTaskId 的口径一致）。
  for (const session of listScheduledTaskSessions(task.id, task.agentId?.trim() || AgentId.Main)) {
    if (session.title === nextTitle) continue;
    if (!hasLegacyScheduledTaskTitle(session.title)) continue;
    updateCoworkSessionTitle(session.id, nextTitle);
  }
};

export function registerScheduledTaskHandlers(deps: ScheduledTaskHandlerDeps): void {
  const { getCronJobService, getIMGatewayManager, getOpenClawRuntimeAdapter, getCoworkSessionTitle, getOpenClawEngineStateDir } = deps;

  ipcMain.handle(ScheduledTaskIpc.List, async () => {
    try {
      if (!(await ensureScheduledTaskGatewayClient(getOpenClawRuntimeAdapter))) {
        // 引擎还没起来：把上次读到的列表先给出去（见 ScheduledTaskSnapshotStore），
        // 让定时任务页有东西可显示。ready 仍返回 false —— 它的语义是"网关还没连上"，
        // 渲染层据此知道这只是快照，等第一轮轮询的 refresh 事件再回读一次真的。
        let snapshot: ScheduledTask[] = [];
        try {
          snapshot = getCronJobService().listJobsSnapshot();
        } catch (error) {
          console.warn('[ScheduledTask] failed to read the task list snapshot:', error);
        }
        return { success: true, ready: false, tasks: annotateTasksWithQuotaExhaustion(annotateTasksWithUpstreamEvidence(snapshot)) };
      }
      const tasks = await getCronJobService().listJobs();
      return { success: true, ready: true, tasks: annotateTasksWithQuotaExhaustion(annotateTasksWithUpstreamEvidence(tasks)) };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to list tasks',
      };
    }
  });

  ipcMain.handle(ScheduledTaskIpc.Get, async (_event, id: string) => {
    try {
      const task = await getCronJobService().getJob(id);
      return { success: true, task: task ? annotateTasksWithQuotaExhaustion(annotateTasksWithUpstreamEvidence([task]))[0] : task };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to get task',
      };
    }
  });

  ipcMain.handle(ScheduledTaskIpc.Create, async (_event, input: any) => {
    try {
      const normalizedInput = input && typeof input === 'object' ? { ...input } : {};
      await applyAnnounceDeliveryNormalization(normalizedInput, {
        getIMGatewayManager,
        getOpenClawRuntimeAdapter,
        getOpenClawEngineStateDir,
      });

      const task = await getCronJobService().addJob(normalizedInput);
      return { success: true, task };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to create task',
      };
    }
  });

  ipcMain.handle(ScheduledTaskIpc.Update, async (_event, id: string, input: any) => {
    try {
      const normalizedInput = input && typeof input === 'object' ? { ...input } : {};
      await applyAnnounceDeliveryNormalization(normalizedInput, {
        getIMGatewayManager,
        getOpenClawRuntimeAdapter,
        getOpenClawEngineStateDir,
      });

      const task = await getCronJobService().updateJob(id, normalizedInput);
      // 改名要跟着走到它名下那条会话的标题上。改别的字段（delivery / schedule 等）
      // 也走这个 handler，那种情况下面的「标题已经等于新名」会直接跳过。
      // 判据与保护见 syncScheduledTaskSessionTitles。
      syncScheduledTaskSessionTitles(task, deps);
      return { success: true, task };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to update task',
      };
    }
  });

  ipcMain.handle(ScheduledTaskIpc.Delete, async (_event, id: string) => {
    try {
      await getCronJobService().removeJob(id);
      return { success: true, result: true };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to delete task',
      };
    }
  });

  ipcMain.handle(ScheduledTaskIpc.Toggle, async (_event, id: string, enabled: boolean) => {
    try {
      const task = await getCronJobService().toggleJob(id, enabled);
      return { success: true, task };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to toggle task',
      };
    }
  });

  ipcMain.handle(ScheduledTaskIpc.RunManually, async (_event, id: string) => {
    try {
      const cronJobService = getCronJobService();
      const task = await cronJobService.getJob(id);
      if (task) {
        await migrateScheduledTaskAnnounceJob(task, {
          getCronJobService,
          getIMGatewayManager,
          getOpenClawRuntimeAdapter,
          // 1111：此前漏传，repairWeixinReboundDeliveryAccount 第一步就靠它读
          // 引擎 state 的微信账号索引，拿不到直接静默跳过——手动运行成了换绑
          // 对账的盲区（现场：15:58 手动运行，死 accountId 原样进了引擎）。
          getOpenClawEngineStateDir,
        });
      }
      // 2026-11-12 用户拍板删除「自动换模型」链路：手动运行不再先换模型（任务里钉
      // 的是用户自己选的模型，报错就按报错展示）。switchedTo 恒 null —— 渲染层
      // runManually 对 null 不弹「已切换」toast。
      // 2026-11-19 产品第 3 条：同一任务在飞轮未结束时改为排队（引擎侧不再拒
      // 绝），queuedBehindActiveRun 透传给渲染层显示排队提示。
      const queuedBehindActiveRun = await cronJobService.runJob(id);
      return { success: true, switchedTo: null, queuedBehindActiveRun };
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      console.error(`[IPC] Manual run failed for ${id}:`, msg);
      return { success: false, error: msg };
    }
  });

  ipcMain.handle(ScheduledTaskIpc.Stop, async (_event, id: string) => {
    // [S1/P-01] 2026-10-21：Stop 接真——此前硬编码 {success:true, result:false}
    // 是欺骗性空壳（渲染层 stopTask/按钮三层死代码掩盖了能力缺失）。
    // 引擎已有 tasks.cancel 原语（task-registry-cancel.ts:101 对 runtime=cron
    // 走 cancelActiveCronTaskRun），App 侧接上即可。
    try {
      const result = await getCronJobService().stopRun(id);
      return {
        success: true,
        found: result.found,
        cancelled: result.cancelled,
        reason: result.reason ?? null,
      };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to stop task',
      };
    }
  });

  ipcMain.handle(
    ScheduledTaskIpc.ListRuns,
    async (
      _event,
      taskId: string,
      limit?: number,
      offset?: number,
      filter?: import('../../../scheduledTask/types').RunFilter,
    ) => {
      try {
        console.debug('[ScheduledTask] list job run history request:', JSON.stringify({
          taskId,
          limit,
          offset,
          filter: describeRunFilter(filter),
        }));
        // 与 ListAllRuns 对齐：网关没就绪时明确回 ready:false，让渲染层显示
        // 「引擎启动中」并在 onRefresh 后自动重放，而不是把一次没发出去的查询
        // 当成「这个任务没有运行记录」。
        if (!(await ensureScheduledTaskGatewayClient(getOpenClawRuntimeAdapter))) {
          console.debug('[ScheduledTask] list job run history deferred; gateway is not ready.');
          return { success: true, ready: false, runs: [] };
        }
        const runs = annotateRunsWithQuotaExhaustion(
          annotateRunsWithContentInspection(
            annotateRunsWithEndpointClosed(
              await getCronJobService().listRuns(taskId, limit, offset, filter),
            ),
          ),
        );
        console.debug('[ScheduledTask] list job run history result:', JSON.stringify({
          taskId,
          limit,
          offset,
          returnedCount: runs.length,
        }));
        return { success: true, ready: true, runs };
      } catch (error) {
        console.warn('[ScheduledTask] list job run history failed:', JSON.stringify({
          taskId,
          limit,
          offset,
          filter: describeRunFilter(filter),
          error: error instanceof Error ? error.message : String(error),
        }));
        return {
          success: false,
          error: error instanceof Error ? error.message : 'Failed to list runs',
        };
      }
    },
  );

  ipcMain.handle(ScheduledTaskIpc.CountRuns, async (_event, taskId: string) => {
    try {
      const count = await getCronJobService().countRuns(taskId);
      return { success: true, count };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to count runs',
      };
    }
  });

  ipcMain.handle(
    ScheduledTaskIpc.ListAllRuns,
    async (
      _event,
      limit?: number,
      offset?: number,
      filter?: import('../../../scheduledTask/types').RunFilter,
    ) => {
      try {
        console.debug('[ScheduledTask] list all run history request:', JSON.stringify({
          limit,
          offset,
          filter: describeRunFilter(filter),
        }));
        if (!(await ensureScheduledTaskGatewayClient(getOpenClawRuntimeAdapter))) {
          console.debug('[ScheduledTask] list all run history deferred; gateway is not ready.');
          return { success: true, ready: false, runs: [] };
        }
        const runs = annotateRunsWithQuotaExhaustion(
          annotateRunsWithContentInspection(
            annotateRunsWithEndpointClosed(
              await getCronJobService().listAllRuns(limit, offset, filter),
            ),
          ),
        );
        console.debug('[ScheduledTask] list all run history result:', JSON.stringify({
          limit,
          offset,
          returnedCount: runs.length,
        }));
        return { success: true, ready: true, runs };
      } catch (error) {
        console.warn('[ScheduledTask] list all run history failed:', JSON.stringify({
          limit,
          offset,
          filter: describeRunFilter(filter),
          error: error instanceof Error ? error.message : String(error),
        }));
        return {
          success: false,
          error: error instanceof Error ? error.message : 'Failed to list all runs',
        };
      }
    },
  );

  ipcMain.handle(
    ScheduledTaskIpc.ResolveSession,
    async (
      _event,
      input: string | { sessionId?: string | null; sessionKey?: string | null },
    ) => {
      try {
        const sessionKey = typeof input === 'string' ? input : (input.sessionKey ?? '');
        const sessionId = typeof input === 'string' ? null : (input.sessionId ?? null);
        if (!sessionKey) return { success: true, session: null };
        // Fetch session history from OpenClaw (returns transient session, not persisted)
        const session = await getOpenClawRuntimeAdapter()?.fetchSessionByKey(sessionKey, {
          sessionId,
        });
        return { success: true, session: session ?? null };
      } catch (error) {
        return {
          success: false,
          error: error instanceof Error ? error.message : 'Failed to resolve session',
        };
      }
    },
  );

  ipcMain.handle(ScheduledTaskIpc.ListChannels, async () => {
    try {
      return { success: true, channels: listScheduledTaskChannels() };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to list channels',
      };
    }
  });

  ipcMain.handle(
    ScheduledTaskIpc.ListChannelConversations,
    async (_event, channel: string, accountId?: string, filterAccountId?: string) => {
      try {
        const platform = PlatformRegistry.platformOfChannel(channel);
        if (!platform) return { success: true, conversations: [] };
        const imStore = getIMGatewayManager()?.getIMStore();
        if (!imStore) return { success: true, conversations: [] };
        const selectedAccountId = filterAccountId ?? accountId;
        const imSettings = imStore.getIMSettings?.();
        const platformAgentBindings = imSettings
          ? (imSettings.platformAgentBindings ?? {})
          : undefined;
        const rawMappings = imStore.listSessionMappings(platform, selectedAccountId);
        const filteredMappings = filterConversationMappingsForSelectedAccount(
          rawMappings,
          platform,
          selectedAccountId,
          platformAgentBindings,
        );
        const mappings = dedupeConversationMappings(filteredMappings);
        const conversations = mappings.map(m => {
          const parsed = parseImConversationId(m.imConversationId);
          const sessionTitle = getCoworkSessionTitle(m.coworkSessionId)?.trim();
          // Channel-synced sessions get auto titles like "[TG] group:123"; only a
          // title the user renamed (no "[...] " prefix) beats the parsed peer id.
          const customTitle =
            sessionTitle && !AUTO_CHANNEL_TITLE_RE.test(sessionTitle) ? sessionTitle : undefined;
          return {
            conversationId: m.imConversationId,
            platform: m.platform,
            coworkSessionId: m.coworkSessionId,
            lastActiveAt: m.lastActiveAt,
            ...(parsed.peerKind ? { peerKind: parsed.peerKind } : {}),
            displayName: customTitle ?? imConversationDisplayName(m.imConversationId),
          };
        });
        return { success: true, conversations };
      } catch (error) {
        return {
          success: false,
          error: error instanceof Error ? error.message : 'Failed to list conversations',
        };
      }
    },
  );
}
