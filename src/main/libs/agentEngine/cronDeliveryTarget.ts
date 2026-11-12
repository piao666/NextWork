import { DeliveryMode } from '../../../scheduledTask/constants';
import { parseOpenClawCronSessionKey } from '../../../shared/cowork/openclawCronSessionKey';
import { PlatformRegistry } from '../../../shared/platform';

/** Resolved IM delivery target extracted from a gateway cron "finished" event. */
export interface CronDeliveredTarget {
  channel: string;
  to: string;
  accountId?: string;
  agentId?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/**
 * Extracts the resolved delivery target from a cron event payload when the
 * run finished and its announce delivery actually went out. Cron deliveries
 * mirror into the target conversation's gateway transcript without bumping
 * the session's activity timestamp, so LobsterAI uses this signal to pull the
 * mirrored message into the mapped IM conversation record.
 *
 * Returns null for non-finished events, undelivered runs, or payloads without
 * a resolved channel target.
 */
export function extractCronDeliveredTarget(payload: unknown): CronDeliveredTarget | null {
  if (!isRecord(payload)) return null;
  if (payload.action !== 'finished') return null;

  const delivery = isRecord(payload.delivery) ? payload.delivery : null;
  const delivered = payload.delivered === true || delivery?.delivered === true;
  if (!delivered) return null;

  const resolved = delivery && isRecord(delivery.resolved) ? delivery.resolved : null;
  const channel = typeof resolved?.channel === 'string' ? resolved.channel.trim() : '';
  const to = typeof resolved?.to === 'string' ? resolved.to.trim() : '';
  if (!channel || !to) return null;

  const accountId =
    typeof resolved?.accountId === 'string' && resolved.accountId.trim()
      ? resolved.accountId.trim()
      : undefined;

  const job = isRecord(payload.job) ? payload.job : null;
  const jobAgentId = typeof job?.agentId === 'string' ? job.agentId.trim() : '';
  const sessionKey = typeof payload.sessionKey === 'string' ? payload.sessionKey.trim() : '';
  const sessionAgentId = sessionKey.match(/^agent:([^:]+):cron:/i)?.[1]?.trim() ?? '';
  const agentId = jobAgentId || sessionAgentId || undefined;

  return {
    channel,
    to,
    ...(accountId ? { accountId } : {}),
    ...(agentId ? { agentId } : {}),
  };
}

/**
 * Resolves the OpenClaw session key a cron run executes under, from the job
 * snapshot carried on a cron event. Same precedence for every action: an
 * explicit persistent session target wins, then the bound main/current session,
 * then the key the gateway scoped the event to.
 */
function extractCronEventSessionKey(payload: Record<string, unknown>): string | null {
  const job = isRecord(payload.job) ? payload.job : null;
  const sessionTarget = typeof job?.sessionTarget === 'string' ? job.sessionTarget.trim() : '';
  if (sessionTarget.startsWith('session:')) {
    const persistentKey = sessionTarget.slice('session:'.length).trim();
    if (persistentKey) return persistentKey;
  }

  const jobSessionKey = typeof job?.sessionKey === 'string' ? job.sessionKey.trim() : '';
  if ((sessionTarget === 'current' || sessionTarget === 'main') && jobSessionKey) {
    return jobSessionKey;
  }

  const eventSessionKey = typeof payload.sessionKey === 'string' ? payload.sessionKey.trim() : '';
  if (eventSessionKey) return eventSessionKey;

  return jobSessionKey || null;
}

/**
 * Returns the execution transcript key that should be reconciled after a cron run.
 *
 * 投递到 IM 的 job 没有本地 "[定时]" 会话（见
 * OpenClawChannelSessionSync.resolveOrCreateCronSession），它的 run 属于那个 IM
 * 会话 —— 所以这里返回 null，别把正文再同步一份到本地会话去。
 *
 * 2026-10-13 二次反转：当晚 18:10 曾删掉这道互斥判据（连带把 IM 归属路径整体
 * 下线），改因是投递镜像同步每 10 秒触发一次 `[Reconcile] full replace`、抹掉
 * 用户重试产出的内容。但那个改法同时砍掉了「任务结果归属回机器人对话渠道」，
 * 客户机上变成「选了钉钉机器人却只落本地『[定时]』会话」。客户要的是两边都有，
 * 重复用「正文只落一处」保证即可 —— 投递镜像那条路现在只负责把引擎已投递的
 * 消息拉进 IM 会话记录，本地 "[定时]" 会话则由本函数挡住不再产生。
 */
export function extractCronFinishedSessionKey(payload: unknown): string | null {
  if (!isRecord(payload) || payload.action !== 'finished') return null;
  if (extractCronDeliveredTarget(payload)) return null;

  return extractCronEventSessionKey(payload);
}

/**
 * Returns the session key a cron run executes under, taken from the gateway's
 * run events (`started` / `finished`). LobsterAI uses it to keep the sidebar's
 * 执行中 state in step with the run: up the moment it is admitted, and released
 * the moment it reports back — without waiting for the polling fallback.
 *
 * Unlike extractCronFinishedSessionKey this ignores delivery routing: a run
 * must be trackable even when its result is announced into an IM conversation,
 * because the job may still own a local "[定时]" session.
 *
 * A "started" event carries no execution session key — and an isolated job has
 * no bound session target to fall back to — so the key is rebuilt in the
 * engine's own shape (`agent:<id>:cron:<jobId>`, or the bare `cron:<jobId>`
 * form it also accepts when the job names no agent).
 */
export function extractCronRunSessionKey(payload: unknown): string | null {
  if (!isRecord(payload)) return null;
  if (payload.action !== 'started' && payload.action !== 'finished') return null;

  const job = isRecord(payload.job) ? payload.job : null;
  const sessionTarget = typeof job?.sessionTarget === 'string' ? job.sessionTarget.trim() : '';

  // Detached targets run in a per-job session the engine derives from the job id
  // (openclaw/src/cron/isolated-agent/run-prepare.ts). Events carry no execution
  // key, so rebuild it — unless the job's bound key is a cron key already, which
  // the engine then keeps as-is. Any other target keeps its own conversation and
  // is not this path's business: for "main" jobs synthesizing a cron key would
  // invent a local "[定时]" session that should not exist.
  if (sessionTarget === 'isolated' || sessionTarget === 'current') {
    const jobSessionKey = typeof job?.sessionKey === 'string' ? job.sessionKey.trim() : '';
    if (jobSessionKey && parseOpenClawCronSessionKey(jobSessionKey)) return jobSessionKey;

    const jobId = typeof payload.jobId === 'string' && payload.jobId.trim()
      ? payload.jobId.trim()
      : typeof job?.id === 'string'
        ? job.id.trim()
        : '';
    if (!jobId) return null;

    const agentId = typeof job?.agentId === 'string' ? job.agentId.trim() : '';
    return agentId ? `agent:${agentId}:cron:${jobId}` : `cron:${jobId}`;
  }

  return extractCronEventSessionKey(payload);
}

/**
 * Payload kinds the gateway owns outright: the heartbeat monitor, the skill
 * collection review, and the skill workshop history scan
 * (openclaw/src/cron/types.ts isSystemOwnedCronPayloadKind). They converge from
 * the gateway itself, are never created by a client, and are not scheduled tasks
 * the user can see — so they must not surface a local "[定时]" session or an
 * 执行中 state.
 *
 * 与引擎的 `SYSTEM_OWNED_DECLARATION_PREFIXES` 逐项对齐，漏一项就会为系统任务
 * 造出一条假的本地会话（1027 就是 `skillHistoryScan` 漏在这里）。
 */
const SYSTEM_OWNED_CRON_PAYLOAD_KINDS = new Set([
  'heartbeat',
  'skillCollectionReview',
  'skillHistoryScan',
]);

/** Whether a cron event belongs to one of the gateway's own system jobs. */
export function isSystemOwnedCronJob(payload: unknown): boolean {
  if (!isRecord(payload)) return false;
  const job = isRecord(payload.job) ? payload.job : null;
  const jobPayload = job && isRecord(job.payload) ? job.payload : null;
  const kind = typeof jobPayload?.kind === 'string' ? jobPayload.kind.trim() : '';
  return SYSTEM_OWNED_CRON_PAYLOAD_KINDS.has(kind);
}

/**
 * Whether a cron run's result is announced into an IM conversation instead of
 * being kept in a local "[定时]" session. Such jobs deliberately get no local
 * session (see OpenClawChannelSessionSync.resolveOrCreateCronSession) — their
 * run belongs to that IM conversation, which already has its own real-time
 * status path.
 *
 * Read from the job snapshot on the event rather than the polling delivery
 * cache, which may still be cold when a run starts.
 */
export function isCronRunAnnouncedToIm(payload: unknown): boolean {
  if (!isRecord(payload)) return false;
  const job = isRecord(payload.job) ? payload.job : null;
  const delivery = job && isRecord(job.delivery) ? job.delivery : null;
  const mode = typeof delivery?.mode === 'string' ? delivery.mode.trim() : '';
  const channel = typeof delivery?.channel === 'string' ? delivery.channel.trim() : '';
  return mode === DeliveryMode.Announce && Boolean(channel) && PlatformRegistry.isIMChannel(channel);
}

/** Resolved IM target read off a cron job's own delivery definition. */
export interface CronAnnounceImTarget {
  channel: string;
  to: string;
  accountId?: string;
  agentId?: string;
}

/**
 * Reads the IM delivery target off the job snapshot a cron event carries —
 * available the moment the run is admitted, unlike `extractCronDeliveredTarget`,
 * which only sees the resolved target after the delivery already went out.
 *
 * LobsterAI needs the pre-run target to attribute the run's real-time events to
 * the IM conversation that will receive its result: the engine broadcasts a
 * run's chat/agent events only under the run's own session key, so without this
 * mapping the app drops every one of them and the user sees nothing until the
 * delivery mirror lands after the run finished.
 */
export function extractCronAnnounceImTarget(payload: unknown): CronAnnounceImTarget | null {
  if (!isRecord(payload)) return null;
  const job = isRecord(payload.job) ? payload.job : null;
  const delivery = job && isRecord(job.delivery) ? job.delivery : null;
  if (!delivery) return null;

  const mode = typeof delivery.mode === 'string' ? delivery.mode.trim() : '';
  if (mode !== DeliveryMode.Announce) return null;

  const channel = typeof delivery.channel === 'string' ? delivery.channel.trim() : '';
  if (!channel || !PlatformRegistry.isIMChannel(channel)) return null;

  const to = typeof delivery.to === 'string' ? delivery.to.trim() : '';
  if (!to) return null;

  const accountId = typeof delivery.accountId === 'string' && delivery.accountId.trim()
    ? delivery.accountId.trim()
    : undefined;

  const agentId = typeof job?.agentId === 'string' && job.agentId.trim()
    ? job.agentId.trim()
    : undefined;

  return {
    channel,
    to,
    ...(accountId ? { accountId } : {}),
    ...(agentId ? { agentId } : {}),
  };
}

/**
 * The job's human-readable name, read from the job snapshot a cron event
 * carries — null when the snapshot has none.
 *
 * Same reasoning as isCronRunAnnouncedToIm: the polling name cache
 * (CronJobService.getJobNameSync) is empty until the first `cron.list` lands
 * and is cleared whenever polling stops, so a run that finishes inside that
 * window has nothing cached to name its session with. Reading the snapshot
 * keeps the "[定时]" title readable instead of degrading to a job-id prefix
 * (2026-09-24: a restart at 15:38:52 had the job's run finish at 15:39:26 —
 * a title of "[定时] 1ec93355" instead of "[定时] 测试定时任务").
 */
export function extractCronJobName(payload: unknown): string | null {
  if (!isRecord(payload)) return null;
  const job = isRecord(payload.job) ? payload.job : null;
  // displayName 优先：它是引擎给的人类可读标签，`name` 是路由/去重身份（对话里
  // 由模型建的任务常常是英文 slug）。会话标题是给人看的，所以先取 displayName
  // （2026-11-07：`daily-idiom-share` 任务在侧栏标题里也显示成英文）。
  const displayName = typeof job?.displayName === 'string' ? job.displayName.trim() : '';
  if (displayName) return displayName;
  const name = typeof job?.name === 'string' ? job.name.trim() : '';
  return name || null;
}

/**
 * 事件快照里是否带了投递配置。带了就是引擎给的真值（`delivery.mode` 一定在），
 * 不必再等轮询缓存热起来。
 *
 * isCronRunAnnouncedToIm 只在「是 IM 播报」时返回 true，判不出「不是」——
 * 快照里压根没有 delivery 字段时它也返回 false。调用方需要区分这两种情况：
 * 「快照明确说不是 IM」（可以放心建本地会话）和「这条事件不足以判断路由」
 * （不该建，见 OpenClawChannelSessionSync.resolveOrCreateCronSession 的延迟建会话）。
 */
export function hasCronJobDeliverySnapshot(payload: unknown): boolean {
  if (!isRecord(payload)) return false;
  const job = isRecord(payload.job) ? payload.job : null;
  return job !== null && isRecord(job.delivery);
}
