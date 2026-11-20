/**
 * OpenClaw Channel Session Sync
 *
 * Discovers and maps sessions created by OpenClaw channel extensions (e.g. Telegram)
 * to local Cowork sessions so that conversations are visible in the LobsterAI UI.
 */

import { DeliveryMode as ScheduledTaskDeliveryMode } from '../../scheduledTask/constants';
import type { ScheduledTaskJobDelivery } from '../../scheduledTask/cronJobService';
import {
  buildOpenClawCronCacheKey,
  isOpenClawCronSessionKey,
  parseOpenClawCronSessionKey,
} from '../../shared/cowork/openclawCronSessionKey';
import { parseImConversationId, PlatformRegistry } from '../../shared/platform';
import type { CoworkSession, CoworkStore } from '../coworkStore';
import { t } from '../i18n';
import type { IMStore } from '../im/imStore';
import type { IMSessionMapping, Platform } from '../im/types';
import {
  extractCronAnnounceImTarget,
  extractCronJobName,
  hasCronJobDeliverySnapshot,
  isCronRunAnnouncedToIm,
} from './agentEngine/cronDeliveryTarget';

const LOBSTERAI_SESSION_PREFIX = 'lobsterai:';
const FEISHU_GROUP_CHAT_ID_RE = /^oc_/i;
export const DEFAULT_MANAGED_AGENT_ID = 'main';

export interface ManagedSessionKey {
  agentId: string | null;
  sessionId: string;
}

export function buildManagedSessionKey(
  sessionId: string,
  agentId = DEFAULT_MANAGED_AGENT_ID,
): string {
  const normalizedSessionId = sessionId.trim();
  const normalizedAgentId = agentId.trim() || DEFAULT_MANAGED_AGENT_ID;
  return `agent:${normalizedAgentId}:lobsterai:${normalizedSessionId}`;
}

/**
 * 归一「会话行上记录的引擎 key」到引擎真能路由的形态。
 *
 * `cowork_sessions.claude_session_id` 是遗留列：全库只有极个别早期会话有值
 * （2026-10-19 实测 61 个会话里 2 条，值一律是**裸 uuid**，无 agent 命名
 * 空间）。而引擎对裸 key 的解析在 `agents.ownership === "explicit"` 下必然
 * 失败 —— openclawConfigSync 恒写这个值，于是
 * `tryResolveRawLegacyDefaultAgentId` 见 explicit **直接返回 undefined**，
 * `tryResolveSoleAgentId` 在「main + 至少一个数字员工」时同样返回 undefined，
 * 两步都拿不到 owner，`resolveLogicalSessionStoreAgentId` 便抛
 * `AgentSelectionRequiredError`（AGENT_SELECTION_REQUIRED），网关侧报
 * INVALID_REQUEST。
 *
 * 2026-10-19 客户报障即此：老会话（claude_session_id = 5e7e7ccc-…）续聊，
 * `sessions.patch` 32ms、`chat.send` 2ms 双双被拒，整轮 1s 内失败；重试必然
 * 复现，因为每轮都从这一列重新取 key。装了数字员工（≥2 个 agent）的机器上，
 * 任何 2026-07 之前建的老会话都会 100% 发不出消息。
 *
 * 只有带 `agent:` 前缀的 key（managed / cron）才是引擎能路由的形态，故
 * persisted 值仅在形态可路由时沿用，否则重建成 managed key。引擎事件回程
 * 能自己解析 managed key（resolveSessionIdBySessionKey → parseManagedSessionKey
 * → 本地 sessionId），所以这里换 key 不需要配套改回程。
 */
export function resolveEngineSessionKey(
  coworkSessionId: string,
  agentId?: string | null,
  persistedSessionKey?: string | null,
): string {
  const persisted = (persistedSessionKey ?? '').trim();
  if (persisted.startsWith('agent:')) return persisted;
  return buildManagedSessionKey(coworkSessionId, agentId?.trim() || undefined);
}

export function parseManagedSessionKey(
  sessionKey: string | undefined | null,
): ManagedSessionKey | null {
  const raw = (sessionKey ?? '').trim();
  if (!raw) return null;

  if (raw.startsWith(LOBSTERAI_SESSION_PREFIX)) {
    const sessionId = raw.slice(LOBSTERAI_SESSION_PREFIX.length).trim();
    return sessionId ? { agentId: null, sessionId } : null;
  }

  if (!raw.startsWith('agent:')) {
    return null;
  }

  const parts = raw.split(':');
  if (parts.length < 4 || parts[0] !== 'agent' || parts[2] !== 'lobsterai') {
    return null;
  }

  const agentId = parts[1]?.trim();
  const sessionId = parts.slice(3).join(':').trim();
  if (!agentId || !sessionId) {
    return null;
  }

  return { agentId, sessionId };
}

export function isManagedSessionKey(sessionKey: string | undefined | null): boolean {
  return parseManagedSessionKey(sessionKey) !== null;
}

/**
 * 靶标被填成渠道名本身的畸形会话 key。
 *
 * 2026-10-13 客户机实证：定时任务跑完后模型会自己调 `message` 工具再往钉钉发一次
 * （openclawConfigSync.ts 的 MANAGED_DINGTALK_MINIMAL_POLICY_PROMPT 明令禁止这条
 * 路径，但引擎的 message 工具闸门只校验「有没有传 target」、不校验目标是不是真实
 * 会话，模型补一个 target 就放行了）。target 缺失时引擎拿**渠道名**兜底填进
 * peerId 并真的投递出去，生成这类 key：
 *   agent:main:dingtalk-connector:group:dingtalk
 *   agent:main:dingtalk-connector:default:direct:dingtalk
 *   agent:main:dingtalk-connector:group:dingtalk-connector
 *
 * 它们不对应任何真实会话。放行的话 Sidebar 会冒出一对空会话（「[钉钉]
 * group:dingtalk」+「[钉钉] 私聊」），而且**每投递一次就再冒一对**——客户机上
 * 15:16 一对、19:01 又一对，直接违反「一个钉钉联系人只应有一个会话」。真实会话的
 * peerId 是人或群的真实 ID（钉钉是数字 userId 或 cid…），绝不会等于渠道名，所以
 * 判据取「peerId 是不是该平台的渠道名或其别名」。
 */
function isChannelNameAsPeerId(platform: Platform, conversationId: string): boolean {
  const { peerId } = parseImConversationId(conversationId);
  const normalized = peerId.trim().toLowerCase();
  if (!normalized) return false;

  const def = PlatformRegistry.get(platform);
  return [platform, def.channel, ...def.channelAliases]
    .some((name) => name.trim().toLowerCase() === normalized);
}

/**
 * 引擎给「投递配置没带 accountId」拼出来的占位账号段。
 *
 * 定时任务的 delivery 是可以不带 accountId 的（微信单实例表单保存形态），引擎
 * 造投递镜像路由键时走 `buildAgentPeerSessionKey` → `normalizeAccountId(undefined)`
 * → `DEFAULT_ACCOUNT_ID`（`"default"`，openclaw/src/routing/account-id.ts），于是
 * gateway 里出现 `agent:<agent>:openclaw-weixin:default:direct:<peer>`。
 * 微信的真实 bot 账号 id 一律是 `<hash>-im-bot`（`resolveWeixinAccount` 对空
 * accountId 直接抛错），不存在叫 default 的微信账号，所以这条键不对应任何真实
 * 会话——放行就会在左侧凭空多一条「[微信] 私聊」，而且之后每轮定时任务都往里写
 * （2026-11-17 现场：同一个人会话 1→2→3，任务结果全落第 3 条）。
 *
 * 判据只收窄到微信：`default` 在 dingtalk-connector 等插件里可能是真实的单实例
 * 账号段，不能一概当占位符。
 */
const ENGINE_PLACEHOLDER_ACCOUNT_ID = 'default';

function isEnginePlaceholderAccountConversation(
  platform: Platform,
  conversationId: string,
): boolean {
  if (platform !== 'weixin') return false;
  const { accountId } = parseImConversationId(conversationId);
  return (accountId ?? '').trim().toLowerCase() === ENGINE_PLACEHOLDER_ACCOUNT_ID;
}

/** parseChannelSessionKey 的统一出口：畸形 key 与解析失败一样返回 null。 */
function channelSessionKeyResult(
  platform: Platform,
  conversationId: string,
): { platform: Platform; conversationId: string } | null {
  if (!conversationId) return null;
  if (isChannelNameAsPeerId(platform, conversationId)) return null;
  return { platform, conversationId };
}

/**
 * 引擎心跳唤醒会话判定（2026-11-19 微信 26ec8f9e 现场新增）。
 *
 * 引擎的 wake 触发会在**渠道会话键尾部**拼 `:heartbeat` 隔离兄弟
 * （openclaw/src/infra/heartbeat-runner-session.ts：`isolatedSessionKey =
 * ${sessionKey}:heartbeat`），让内部轮询（exec 异步完成事件的自检）不污染
 * 用户会话。引擎自己把这族键当合成会话处理（config/sessions/store-maintenance.ts
 * 的 isSyntheticSessionMaintenanceKey：rest === "heartbeat" / endsWith(":heartbeat")）。
 *
 * 客户端此前不认识这个后缀：parseChannelSessionKey 把整个尾串并进
 * conversationId（`...@im.wechat:heartbeat`），映射查不到 → resolveOrCreateSession
 * 建了一条用户可见的「[微信] 私聊」，心跳轮 final 无正文（模型回 NO_REPLY 被
 * 引擎剥掉，正常）→ failPureEmptyResponse 落「未收到有效回复」假错误卡 →
 * 会话 status=error 左侧挂红叉。用户判词「没干嘛却多了个微信报错」。
 *
 * 判据：剥掉尾部 `/(:heartbeat)+$/` 后能解析成渠道键 = 心跳派生键。真实渠道
 * conversationId（@im.wechat / ou_ / 数字）不可能以 `:heartbeat` 结尾，与引擎
 * store-maintenance 的 endsWith 口径同款。剥不掉、或剥完不是渠道键的（含引擎
 * types.ts 警告的「用户配置键本身以 :heartbeat 结尾」）一律不是。
 */
export function isHeartbeatWakeChannelKey(sessionKey: string): boolean {
  const key = sessionKey.trim();
  if (!key) return false;
  const stripped = key.replace(/(:heartbeat)+$/, '');
  if (stripped === key || !stripped) return false;
  return parseChannelSessionKey(stripped) !== null;
}

/**
 * 同口径的 mapping 侧判定：im_conversation_id 是 sessionKey 剥掉
 * `agent:{agentId}:{platform}:` 前缀后的尾串（如
 * `108e2f3d7b4b-im-bot:direct:o9cq…@im.wechat:heartbeat`），剥掉
 * `(:heartbeat)+$` 后只要还剩东西（账号:类型:peer 三段式）就算心跳假会话。
 * 真实 conversationId 不以 `:heartbeat` 结尾（见上）。
 */
function isHeartbeatWakeSessionMappingId(imConversationId: string): boolean {
  const id = imConversationId.trim();
  if (!id) return false;
  const stripped = id.replace(/(:heartbeat)+$/, '');
  // 剩余须仍是多段结构（accountId:peerKind:peerId），单段尾串不算 ——
  // 宁可漏删一条可疑映射（下次事件还会走会话闸），不可误删真实会话。
  return stripped !== id && stripped.includes(':');
}

/** Parse a channel sessionKey into platform + conversationId.
 *  Supports three formats:
 *  - OpenClaw format: "agent:{agentId}:{platform}:{subtype}:{conversationId}"
 *  - JSON SessionContext format: "agent:{agentId}:openai-user:{jsonObject}"
 *    where jsonObject contains {"channel":"dingtalk-connector","accountid":"...","chattype":"...","peerid":"..."}
 *  - Legacy format:   "{platform}:{conversationId}"
 *  Exported for reuse by delivery target resolution.
 */
export function parseChannelSessionKey(
  sessionKey: string,
): { platform: Platform; conversationId: string } | null {
  if (!sessionKey || isManagedSessionKey(sessionKey)) return null;

  // Handle OpenClaw format: agent:{agentId}:{platform}:{subtype}:{conversationId}
  // For HTTP-originating sessions (e.g. DingTalk plugin), the format is:
  //   agent:{agentId}:openai-user:{channel}:{conversationId}
  // where parts[2] is "openai-user" and the actual channel name is in parts[3].
  //
  // Since v0.7.5 dingtalk-connector, the format may also be JSON SessionContext:
  //   agent:{agentId}:openai-user:{"channel":"dingtalk-connector","accountid":"...","chattype":"...","peerid":"..."}
  if (sessionKey.startsWith('agent:')) {
    // Try JSON SessionContext format first:
    // Match "agent:{agentId}:{subtype}:{json}" where json starts with '{'
    const jsonIdx = sessionKey.indexOf(':{');
    if (jsonIdx > 0) {
      const jsonStr = sessionKey.slice(jsonIdx + 1);
      try {
        const ctx = JSON.parse(jsonStr);
        if (ctx && typeof ctx.channel === 'string') {
          const platform = PlatformRegistry.platformOfChannel(ctx.channel);
          if (platform) {
            // Build a stable conversationId from the JSON context fields
            const conversationId = ctx.peerid || ctx.conversationId || ctx.accountid || jsonStr;
            return channelSessionKeyResult(platform, conversationId);
          }
        }
      } catch {
        // Not valid JSON, fall through to colon-split parsing
      }
    }

    const parts = sessionKey.split(':');
    // Need at least: agent, agentId, platform, and one more segment
    if (parts.length >= 4) {
      let platform = PlatformRegistry.platformOfChannel(parts[2]);
      if (platform) {
        // Detect per-account-channel-peer format:
        //   agent:{agentId}:{channel}:{accountId}:{peerKind}:{peerId}
        // vs per-channel-peer format:
        //   agent:{agentId}:{channel}:{peerKind}:{peerId}
        // If parts[3] is a peer kind ('direct','group','channel'), it's per-channel-peer.
        // Otherwise parts[3] is an accountId — keep it in conversationId so that
        // different accounts with the same peerId get separate sessions.
        const peerKinds = new Set(['direct', 'group', 'channel']);
        if (parts.length >= 6 && !peerKinds.has(parts[3])) {
          // per-account-channel-peer: include accountId in conversationId for isolation
          const conversationId = parts.slice(3).join(':');
          if (conversationId) return channelSessionKeyResult(platform, conversationId);
        }
        const conversationId = parts.slice(3).join(':');
        if (conversationId) return channelSessionKeyResult(platform, conversationId);
      }
      // Fallback: parts[2] may be a session subtype (e.g. "openai-user");
      // check parts[3] for the actual channel name.
      if (!platform && parts.length >= 5) {
        platform = PlatformRegistry.platformOfChannel(parts[3]);
        if (platform) {
          const conversationId = parts.slice(4).join(':');
          if (conversationId) return channelSessionKeyResult(platform, conversationId);
        }
      }
    }
    return null;
  }

  // Legacy format: {platform}:{conversationId}
  const colonIndex = sessionKey.indexOf(':');
  if (colonIndex <= 0) return null;

  const channelName = sessionKey.slice(0, colonIndex);
  const platform = PlatformRegistry.platformOfChannel(channelName);
  if (!platform) return null;

  const conversationId = sessionKey.slice(colonIndex + 1);
  if (!conversationId) return null;

  return channelSessionKeyResult(platform, conversationId);
}

/**
 * Extract the agentId from a gateway session key.
 * Key format: "agent:{agentId}:{channel}:..." → returns agentId.
 * Returns null for legacy keys or non-agent keys.
 */
export function extractAgentIdFromKey(sessionKey: string): string | null {
  if (!sessionKey.startsWith('agent:')) return null;
  const secondColon = sessionKey.indexOf(':', 6); // skip "agent:"
  if (secondColon <= 6) return null;
  return sessionKey.slice(6, secondColon);
}

/**
 * Extract the accountId from a gateway session key (for multi-instance platforms).
 * Key format: "agent:{agentId}:{channel}:{accountId}:{peerKind}:{peerId}"
 * Returns null if the key doesn't contain an accountId.
 */
export function extractAccountIdFromKey(sessionKey: string): string | null {
  if (!sessionKey.startsWith('agent:')) return null;

  // Try JSON SessionContext format first
  const jsonIdx = sessionKey.indexOf(':{');
  if (jsonIdx > 0) {
    const jsonStr = sessionKey.slice(jsonIdx + 1);
    try {
      const ctx = JSON.parse(jsonStr);
      if (ctx && typeof ctx.accountid === 'string') {
        return ctx.accountid;
      }
    } catch {
      // Not valid JSON
    }
    return null;
  }

  const parts = sessionKey.split(':');
  if (parts.length < 6) return null;
  // agent:{agentId}:{channel}:{accountId}:{peerKind}:{peerId}
  const peerKinds = new Set(['direct', 'group', 'channel']);
  if (!peerKinds.has(parts[3])) {
    // parts[3] is accountId (not a peerKind)
    return parts[3];
  }
  return null;
}

const MULTI_INSTANCE_PLATFORMS = new Set<Platform>(['dingtalk', 'feishu', 'qq', 'email', 'nim', 'wecom', 'telegram', 'discord', 'popo']);

/**
 * Resolve the agent binding for a platform, supporting per-instance bindings.
 * Checks for composite key `platform:instanceId` first (matching by accountId prefix),
 * then falls back to platform-level key, then 'main'.
 */
export function resolveAgentBinding(
  bindings: Record<string, string> | undefined,
  platform: Platform,
  accountId?: string | null,
): string {
  if (!bindings) return 'main';

  // For multi-instance platforms, try per-instance binding first
  if (MULTI_INSTANCE_PLATFORMS.has(platform) && accountId) {
    // Scan bindings for a key like `platform:instanceId` where instanceId starts with accountId
    const prefix = `${platform}:`;
    for (const key of Object.keys(bindings)) {
      if (key.startsWith(prefix)) {
        const instanceId = key.slice(prefix.length);
        if (instanceId === accountId || instanceId.startsWith(accountId)) {
          return bindings[key];
        }
      }
    }
  }

  // Fallback: platform-level binding (legacy or single-instance)
  return bindings[platform] || 'main';
}

/** Match OpenClaw main agent session keys like "agent:main:main" or "agent:secondary:main". */
const MAIN_AGENT_SESSION_RE = /^agent:[^:]+:main$/;

export function isCronSessionKey(sessionKey: string): boolean {
  return isOpenClawCronSessionKey(sessionKey);
}

function getChannelTitlePrefix(platform: string): string {
  const i18nMap: Record<string, string> = {
    feishu: t('channelPrefixFeishu'),
    dingtalk: t('channelPrefixDingtalk'),
    wecom: t('channelPrefixWecom'),
    'wecom-openclaw-plugin': t('channelPrefixWecom'),
    nim: t('channelPrefixNim'),
    weixin: t('channelPrefixWeixin'),
    'netease-bee': t('channelPrefixNeteaseBee'),
  };
  const staticMap: Record<string, string> = {
    telegram: 'TG',
    discord: 'Discord',
    qq: 'QQ',
    popo: 'POPO',
    email: t('channelPrefixEmail'),
  };
  const label = i18nMap[platform] ?? staticMap[platform] ?? platform;
  return `[${label}]`;
}

const PEER_KIND_LABELS: Record<string, string> = {
  direct: '',
  group: 'group:',
  channel: 'ch:',
};

/**
 * Display name for a platform whose direct (1:1) conversations expose no
 * human-readable peer at all. DingTalk gives us only an opaque numeric
 * conversation/user id, so a "direct:" peer used to reach the sidebar as a bare
 * number ("300249264926180255"). Platforms whose direct peer id IS readable — a
 * username, an email local part — stay out of this map on purpose.
 *
 * Weixin joins for BUG-005 (2026-11-03): its direct peer id is a 28-char
 * opaque openid ("o9cq80xtkffxzppsulxyjjvxvu48") that the 20-char truncate
 * silently amputates ("o9cq80xtkffxzppsulx") with no ellipsis hint — the user
 * reads it as a display bug, not a truncation. Same treatment as DingTalk:
 * the platform label ("[微信] 私聊") beats an unrecognizable id.
 */
const DIRECT_PEER_FALLBACK_LABELS: Partial<Record<Platform, string>> = {
  dingtalk: '私聊',
  weixin: '私聊',
};

/**
 * Build a human-readable display name from a structured conversationId.
 *
 * conversationId formats (from parseChannelSessionKey):
 *   - "{peerKind}:{peerId}"                  e.g. "direct:alice@corp.example.com"
 *   - "{accountId}:{peerKind}:{peerId}"      e.g. "bot1:group:12345@popo.netease.com"
 *   - plain id                               e.g. "123456789"
 *
 * Steps:
 *   1. Strip email domain (@...) from the raw conversationId.
 *   2. Extract peerKind (direct/group/channel) and the trailing peerId.
 *   3. For "direct", show just the peerId — unless the platform is listed in
 *      DIRECT_PEER_FALLBACK_LABELS, whose direct peers are opaque ids rather
 *      than names; for "group"/"channel", add a short prefix.
 *   4. Truncate the final result to 20 characters if needed.
 *
 * `platform` is optional: callers pass it when they know it, and without it the
 * function keeps its original "show the peer id" behaviour.
 *
 * @see https://docs.openclaw.ai/reference/session-management-compaction#session-keys-sessionkey
 */
export function buildChannelDisplayName(conversationId: string, platform?: Platform): string {
  // 1. Strip email domain
  const stripped = conversationId.replace(/@[^:]+/g, '');

  // 2. Try to extract peerKind from the segments
  const segments = stripped.split(':');
  for (let i = 0; i < segments.length; i++) {
    const kind = segments[i];
    if (kind in PEER_KIND_LABELS) {
      // A direct peer whose id is the only thing the platform exposes has
      // nothing readable to show; the platform label beats an unrecognizable id.
      if (kind === 'direct') {
        const fallback = platform ? DIRECT_PEER_FALLBACK_LABELS[platform] : undefined;
        if (fallback) return fallback;
      }
      const peerId = segments.slice(i + 1).join(':') || stripped;
      const prefix = PEER_KIND_LABELS[kind];
      const display = `${prefix}${peerId}`;
      return display.length > 20 ? display.slice(0, 20) : display;
    }
  }

  // 3. Fallback: no recognized peerKind, use the stripped value as-is
  return stripped.length > 20 ? stripped.slice(-20) : stripped;
}

export interface ChannelSessionSyncDeps {
  coworkStore: CoworkStore;
  imStore: IMStore;
  getDefaultCwd: (agentId?: string) => string;
  /** Optional synchronous lookup: jobId → human-readable name (for cron session titles). */
  resolveJobName?: (jobId: string) => string | null;
  /**
   * 微信账号是否还在引擎的账号索引里（`openclaw-weixin/accounts.json`）。
   * 重新扫码换绑后插件会按同一 userId 删掉旧 bot 账号，旧账号名下的会话
   * 永远收不到消息；此时新账号与同一 peer 的会话应当接管那条旧会话，而不是
   * 再建一条。返回 null = 判不了（未登录/目录结构变了），一律不动。
   */
  isWeixinAccountLive?: (accountId: string) => boolean | null;
  /** Optional synchronous lookup: jobId → delivery routing (to suppress local
   *  cron sessions for jobs that announce into an IM conversation). */
  resolveJobDelivery?: (jobId: string) => ScheduledTaskJobDelivery | null;
  /**
   * 本地 cron 会话被 reclaimLocalCronSessions 删除后通知渲染侧（发
   * `cowork:sessions:changed`，渲染侧 loadSessions 会把死条目从侧边栏摘掉）。
   *
   * 可选：测试替身不实现就跳过。缺了这个回调的现场（2026-11-09 任务
   * d8803219「儿歌分享」切到微信投递）：旧会话 c7d7c7d4 在 DB 里被删了，
   * 但删除是主进程自己发起的、没有广播，侧边栏死条目一直挂着 ——
   * 18:59 删的会话，19:12 用户还能看到「儿歌分享 · 11 分钟前」，
   * 点进去 load 报 session not found，界面什么都不做。
   */
  notifySessionsRemoved?: (sessionIds: string[]) => void;
}

export class OpenClawChannelSessionSync {
  private readonly coworkStore: CoworkStore;
  private readonly imStore: IMStore;
  private readonly getDefaultCwd: (agentId?: string) => string;
  private readonly resolveJobName: ((jobId: string) => string | null) | null;
  private readonly isWeixinAccountLive: ((accountId: string) => boolean | null) | null;
  private readonly resolveJobDelivery: ((jobId: string) => ScheduledTaskJobDelivery | null) | null;
  private readonly notifySessionsRemoved: ((sessionIds: string[]) => void) | null;

  /** In-memory cache: openclawSessionKey → local sessionId. */
  private readonly syncedSessionKeys = new Map<string, string>();

  /** Keys that have been tried and are not recognized — avoids repeated log noise. */
  private readonly rejectedKeys = new Set<string>();

  /**
   * Sessions created because the agent binding changed.
   * These should skip syncFullChannelHistory to avoid pulling old gateway messages
   * into the new session — only future incremental messages will appear.
   */
  private readonly agentChangedSessionIds = new Set<string>();

  constructor(deps: ChannelSessionSyncDeps) {
    this.coworkStore = deps.coworkStore;
    this.imStore = deps.imStore;
    this.getDefaultCwd = deps.getDefaultCwd;
    this.resolveJobName = deps.resolveJobName ?? null;
    this.isWeixinAccountLive = deps.isWeixinAccountLive ?? null;
    this.resolveJobDelivery = deps.resolveJobDelivery ?? null;
    this.notifySessionsRemoved = deps.notifySessionsRemoved ?? null;
    this.removeLegacyHeartbeatSessions();
  }

  /**
   * 清理修复上线**之前**已经落库的心跳假会话（2026-11-19 微信 26ec8f9e 现场形态：
   * im_conversation_id 以 `:heartbeat` 结尾、会话 status=error、左侧挂红叉）。
   *
   * 判据与 isHeartbeatWakeChannelKey 同口径（mapping 的 conversationId 是
   * sessionKey 剥掉 `agent:{agentId}:{platform}:` 前缀后的尾串，剥掉
   * `(:heartbeat)+$` 后剩下的应是对话 ID 本身）。删除必须**双腿**：
   * coworkStore.deleteSession 不清 im_session_mappings（2026-11-09 定案，
   * deleteSessionRows 只删 cowork_* 三张表），mapping 得走
   * deleteSessionMappingByCoworkSessionId，最后 notifySessionsRemoved 广播
   * —— 否则侧边栏死条目一直挂着（18:59 删的 19:12 还能看见的前科）。
   *
   * 测试替身的 imStore/coworkStore 可能缺这些方法（可选链跳过），幂等：
   * 没有脏数据时是 no-op。
   */
  private removeLegacyHeartbeatSessions(): void {
    try {
      const listMappings = (this.imStore as {
        listSessionMappings?: (platform?: Platform) => IMSessionMapping[];
      }).listSessionMappings;
      if (typeof listMappings !== 'function') return;
      const mappings = listMappings.call(this.imStore);
      const stale = mappings.filter((mapping) => isHeartbeatWakeSessionMappingId(mapping.imConversationId));
      if (stale.length === 0) return;

      const deleteSession = (this.coworkStore as { deleteSession?: (id: string) => unknown }).deleteSession;
      const deleteMappingByCowork = (this.imStore as {
        deleteSessionMappingByCoworkSessionId?: (id: string) => void;
      }).deleteSessionMappingByCoworkSessionId;
      const removedIds: string[] = [];
      for (const mapping of stale) {
        if (typeof deleteSession === 'function') {
          deleteSession.call(this.coworkStore, mapping.coworkSessionId);
        }
        if (typeof deleteMappingByCowork === 'function') {
          deleteMappingByCowork.call(this.imStore, mapping.coworkSessionId);
        }
        removedIds.push(mapping.coworkSessionId);
        this.syncedSessionKeys.delete(mapping.openClawSessionKey ?? '');
      }
      console.log(
        '[ChannelSessionSync] removed legacy heartbeat wake sessions:',
        removedIds.length,
        'sessions',
      );
      this.notifySessionsRemoved?.(removedIds);
    } catch (error) {
      console.warn('[ChannelSessionSync] failed to clean up legacy heartbeat sessions:', error);
    }
  }

  private updateLocalSessionCwdIfNeeded(session: CoworkSession, agentId: string): void {
    const resolvedCwd = this.getDefaultCwd(agentId).trim();
    if (!resolvedCwd || session.cwd === resolvedCwd) {
      return;
    }

    const updateSession = (this.coworkStore as { updateSession?: CoworkStore['updateSession'] }).updateSession;
    if (!updateSession) {
      return;
    }

    updateSession.call(this.coworkStore, session.id, { cwd: resolvedCwd }, { touchUpdatedAt: false });
    console.debug(
      `[ChannelSessionSync] corrected local session ${session.id} cwd for agent ${agentId} to ${resolvedCwd}`,
    );
  }

  private resolveAgentIdForSessionKey(sessionKey: string, platform: Platform): string {
    const keyAgentId = extractAgentIdFromKey(sessionKey);
    if (keyAgentId) return keyAgentId;

    const accountId = extractAccountIdFromKey(sessionKey);
    const imSettings = this.imStore.getIMSettings();
    return resolveAgentBinding(imSettings.platformAgentBindings, platform, accountId);
  }

  private getMappingForSessionKey(
    sessionKey: string,
    parsed: { platform: Platform; conversationId: string },
    agentId: string,
  ) {
    const exactMapping = this.imStore.getSessionMappingByOpenClawSessionKey?.(sessionKey) ?? null;
    if (exactMapping) return exactMapping;
    return this.imStore.getSessionMapping(parsed.conversationId, parsed.platform, agentId);
  }

  private createChannelSession(
    parsed: { platform: Platform; conversationId: string },
    agentId: string,
  ): CoworkSession {
    const titlePrefix = getChannelTitlePrefix(parsed.platform);
    const title = `${titlePrefix} ${buildChannelDisplayName(parsed.conversationId, parsed.platform)}`;
    const cwd = this.getDefaultCwd(agentId);
    console.log(
      '[ChannelSessionSync] creating new cowork session: title=',
      title,
      'cwd=',
      cwd,
      'agentId=',
      agentId,
    );

    const session = this.coworkStore.createSession(title, cwd, '', 'local', [], agentId);
    console.log(
      `[ChannelSessionSync] Created session for ${parsed.platform} conversation ${parsed.conversationId}: ${session.id}`,
    );
    return session;
  }

  /**
   * Check if a gateway session key belongs to the agent currently bound to its platform.
   * When users switch agent bindings, the gateway retains old sessions under the previous
   * agentId. This method filters them out so only the current agent's sessions are processed.
   */
  isCurrentBindingKey(sessionKey: string): boolean {
    const parsed = parseChannelSessionKey(sessionKey);
    if (!parsed) return true; // Not a channel key — let other logic handle it
    const keyAgentId = extractAgentIdFromKey(sessionKey);
    if (!keyAgentId) return true; // Legacy key without agentId — allow
    const accountId = extractAccountIdFromKey(sessionKey);
    if (!accountId) return true; // Account-less group keys are already scoped by agentId.
    const imSettings = this.imStore.getIMSettings();
    const currentAgentId = resolveAgentBinding(
      imSettings.platformAgentBindings,
      parsed.platform,
      accountId,
    );
    return keyAgentId === currentAgentId;
  }

  /**
   * Whether the session was created due to an agent binding change.
   * Such sessions should skip full history sync — only future messages matter.
   */
  isAgentChangedSession(sessionId: string): boolean {
    return this.agentChangedSessionIds.has(sessionId);
  }

  /**
   * Try to resolve or create a local Cowork session for a channel-originated sessionKey.
   * Returns the local sessionId if the sessionKey belongs to a channel, or null if not.
   */
  resolveOrCreateSession(sessionKey: string): string | null {
    // 1. Skip LobsterAI-originated sessions
    if (isManagedSessionKey(sessionKey)) {
      console.log('[ChannelSessionSync] skipped: LobsterAI-originated session');
      return null;
    }

    // 1b. 引擎心跳唤醒的隔离兄弟键（渠道键 + `:heartbeat` 尾串）不建会话：
    // 内部轮询轮（模型被要求回 NO_REPLY）不该出现在用户的会话列表里。
    // 2026-11-19 微信 26ec8f9e 现场就是这条路建出的假「[微信] 私聊」+ 假错误卡。
    if (isHeartbeatWakeChannelKey(sessionKey)) {
      console.log('[ChannelSessionSync] skipped: engine heartbeat wake session:', sessionKey);
      this.rejectedKeys.add(sessionKey);
      return null;
    }

    // 2. Check in-memory cache
    const cached = this.syncedSessionKeys.get(sessionKey);
    if (cached) {
      return cached;
    }

    // 2b. Skip keys already known to be non-channel
    if (this.rejectedKeys.has(sessionKey)) {
      return null;
    }

    // 3. Parse channel info
    const parsed = parseChannelSessionKey(sessionKey);
    if (!parsed) {
      console.log('[ChannelSessionSync] parse failed: not a recognized channel key:', sessionKey);
      this.rejectedKeys.add(sessionKey);
      return null;
    }
    console.log(
      '[ChannelSessionSync] parsed: platform=',
      parsed.platform,
      'conversationId=',
      parsed.conversationId,
    );

    // 引擎占位账号（`default`）的投递镜像键不对应任何真实微信账号：按 peer 归并
    // 到已有会话，绝不新建一条（见 isEnginePlaceholderAccountConversation）。
    const placeholderPeer = this.resolveEnginePlaceholderPeer(parsed);
    if (placeholderPeer !== null) {
      const reused = this.resolveConversationByDeliveryTarget(
        PlatformRegistry.channelOf(parsed.platform),
        placeholderPeer,
      );
      if (reused) {
        this.syncedSessionKeys.set(sessionKey, reused.sessionId);
        console.log(
          '[ChannelSessionSync] mapped engine placeholder-account session onto existing conversation:',
          sessionKey,
          '→',
          reused.sessionId,
        );
        return reused.sessionId;
      }
      console.log(
        '[ChannelSessionSync] skipped engine placeholder-account session without a real conversation:',
        sessionKey,
      );
      this.rejectedKeys.add(sessionKey);
      return null;
    }

    const agentId = this.resolveAgentIdForSessionKey(sessionKey, parsed.platform);

    // 4. Check persistent mapping in im_session_mappings
    let existingMapping = this.getMappingForSessionKey(sessionKey, parsed, agentId);
    if (!existingMapping) {
      const legacyMapping = this.imStore.getSessionMapping(parsed.conversationId, parsed.platform);
      if (legacyMapping?.agentId === agentId) {
        existingMapping = legacyMapping;
      }
    }
    console.log(
      '[ChannelSessionSync] existing mapping:',
      existingMapping
        ? `coworkSessionId=${existingMapping.coworkSessionId} agentId=${existingMapping.agentId}`
        : 'none',
    );
    if (existingMapping) {
      // Verify the Cowork session still exists
      const session = this.coworkStore.getSession(existingMapping.coworkSessionId);
      if (session) {
        const currentAgentId = agentId;
        if (existingMapping.agentId !== currentAgentId) {
          console.log(
            '[ChannelSessionSync] agent binding changed:',
            existingMapping.agentId,
            '→',
            currentAgentId,
            '— creating new session',
          );
          const titlePrefix = getChannelTitlePrefix(parsed.platform);
          const title = `${titlePrefix} ${buildChannelDisplayName(parsed.conversationId, parsed.platform)}`;
          const cwd = this.getDefaultCwd(currentAgentId);
          const newSession = this.coworkStore.createSession(
            title,
            cwd,
            '',
            'local',
            [],
            currentAgentId,
          );
          console.log('[ChannelSessionSync] created new session for agent change:', newSession.id);
          this.imStore.updateSessionMappingTarget(
            existingMapping.imConversationId,
            parsed.platform,
            newSession.id,
            currentAgentId,
            sessionKey,
            existingMapping.agentId,
          );
          this.syncedSessionKeys.set(sessionKey, newSession.id);
          // Mark so pollChannelSessions skips full history sync for this session —
          // old gateway messages should not be pulled into the new session.
          this.agentChangedSessionIds.add(newSession.id);
          return newSession.id;
        }
        this.updateLocalSessionCwdIfNeeded(session, currentAgentId);
        console.log(
          '[ChannelSessionSync] existing cowork session found, reusing:',
          existingMapping.coworkSessionId,
        );
        this.syncedSessionKeys.set(sessionKey, existingMapping.coworkSessionId);
        if (
          existingMapping.imConversationId === parsed.conversationId &&
          existingMapping.openClawSessionKey !== sessionKey
        ) {
          this.imStore.updateSessionOpenClawSessionKey(
            parsed.conversationId,
            parsed.platform,
            sessionKey,
            existingMapping.agentId,
          );
        }
        this.imStore.updateSessionLastActive(
          existingMapping.imConversationId,
          parsed.platform,
          existingMapping.agentId,
        );
        return existingMapping.coworkSessionId;
      }
      // Session was deleted, remove stale mapping
      console.log('[ChannelSessionSync] cowork session deleted, removing stale mapping');
      this.imStore.deleteSessionMapping(
        existingMapping.imConversationId,
        parsed.platform,
        existingMapping.agentId,
      );
    }

    // 4b. 微信换绑接管：重扫码后旧 bot 账号被插件按同一 userId 删掉，旧账号名下
    // 的会话再也收不到消息。此时新账号与同一 peer 的会话应当继续用那条会话，
    // 而不是在左侧再冒一条「旧对话不再继续」（2026-11-17 现场：会话 1→2→3）。
    // 只接管「确认已失效」的账号名下的会话；旧账号还活着（多 bot 各聊各的）不动。
    const reboundSessionId = this.rebindDeadWeixinAccountConversation(
      parsed,
      agentId,
      sessionKey,
    );
    if (reboundSessionId) {
      return reboundSessionId;
    }

    // 5. Create new Cowork session
    const session = this.createChannelSession(parsed, agentId);

    // 6. Persist mapping
    this.imStore.createSessionMapping(parsed.conversationId, parsed.platform, session.id, agentId, sessionKey);
    console.log(
      '[ChannelSessionSync] persisted mapping: conversationId=',
      parsed.conversationId,
      '→ sessionId=',
      session.id,
    );

    // 7. Cache
    this.syncedSessionKeys.set(sessionKey, session.id);

    return session.id;
  }

  /**
   * Try to resolve (but NOT create) a local Cowork session for a channel sessionKey.
   * Used by polling to avoid creating empty sessions when no new messages have arrived.
   * Returns the local sessionId if found, or null if not mapped.
   */
  resolveSession(sessionKey: string): string | null {
    if (isManagedSessionKey(sessionKey)) return null;

    // Check in-memory cache
    const cronKey = parseOpenClawCronSessionKey(sessionKey);
    const cached = this.syncedSessionKeys.get(cronKey?.cacheKey ?? sessionKey)
      ?? this.syncedSessionKeys.get(sessionKey);
    if (cached) {
      return cached;
    }

    // Run-scoped cron keys are intentionally not added to rejectedKeys. Their
    // stable cache key is populated by resolveOrCreateCronSession, so retaining
    // every unique runId here would grow memory over the lifetime of the app.
    if (cronKey) return null;

    if (this.rejectedKeys.has(sessionKey)) return null;

    // Parse channel info
    const parsed = parseChannelSessionKey(sessionKey);
    if (!parsed) {
      this.rejectedKeys.add(sessionKey);
      return null;
    }

    // 引擎占位账号的投递镜像键：只允许归并到 peer 的已有会话，查不到就跳过
    //（见 isEnginePlaceholderAccountConversation）。
    const placeholderPeer = this.resolveEnginePlaceholderPeer(parsed);
    if (placeholderPeer !== null) {
      const reused = this.resolveConversationByDeliveryTarget(
        PlatformRegistry.channelOf(parsed.platform),
        placeholderPeer,
      );
      if (reused) {
        this.syncedSessionKeys.set(sessionKey, reused.sessionId);
        return reused.sessionId;
      }
      return null;
    }

    const agentId = this.resolveAgentIdForSessionKey(sessionKey, parsed.platform);

    // Check persistent mapping
    let existingMapping = this.getMappingForSessionKey(sessionKey, parsed, agentId);
    if (!existingMapping) {
      const legacyMapping = this.imStore.getSessionMapping(parsed.conversationId, parsed.platform);
      if (legacyMapping?.agentId === agentId) {
        existingMapping = legacyMapping;
      }
    }
    if (existingMapping) {
      const session = this.coworkStore.getSession(existingMapping.coworkSessionId);
      if (session) {
        this.updateLocalSessionCwdIfNeeded(session, existingMapping.agentId);
        this.syncedSessionKeys.set(sessionKey, existingMapping.coworkSessionId);
        if (
          existingMapping.imConversationId === parsed.conversationId &&
          existingMapping.openClawSessionKey !== sessionKey
        ) {
          this.imStore.updateSessionOpenClawSessionKey(
            parsed.conversationId,
            parsed.platform,
            sessionKey,
            existingMapping.agentId,
          );
        }
        return existingMapping.coworkSessionId;
      }
      // Stale mapping, clean up
      this.imStore.deleteSessionMapping(
        existingMapping.imConversationId,
        parsed.platform,
        existingMapping.agentId,
      );
    }

    return null;
  }

  /**
   * 解析出引擎占位账号会话键（`...:<channel>:default:direct:<peer>`）对应的
   * peerId；不是占位键返回 null。
   *
   * 见 isEnginePlaceholderAccountConversation 的现场说明。
   */
  private resolveEnginePlaceholderPeer(
    parsed: { platform: Platform; conversationId: string },
  ): string | null {
    if (!isEnginePlaceholderAccountConversation(parsed.platform, parsed.conversationId)) {
      return null;
    }
    const { peerId } = parseImConversationId(parsed.conversationId);
    return peerId.trim() || null;
  }

  /**
   * 微信换绑后接管旧账号名下的会话。
   *
   * 重新扫码登录时插件 `clearStaleAccountsForUserId` 会按同一 userId 删掉旧
   * bot 账号（插件正常行为，防同一用户多账号），但 `im_session_mappings` 里那条
   * 旧账号的映射还指向用户正在看的会话。新账号首条入站消息的会话 id
   * （`<新accountId>:direct:<peer>`）查不到映射 —— 不接管就会在左侧再建一条
   * 「[微信] 私聊」，用户看到的正是「旧的没继续对话」（2026-11-17 现场：
   * 会话 1→2→3，任务结果也落进新壳）。
   *
   * 判据刻意收窄：platform=weixin、direct、peer 相同、旧账号**确认已失效**
   * （`isWeixinAccountLive` 返回 false）、旧会话仍然存在。多个失效映射时取最近
   * 活跃的一条；任一条件判不了就返回 null，走原来的新建逻辑。
   */
  private rebindDeadWeixinAccountConversation(
    parsed: { platform: Platform; conversationId: string },
    agentId: string,
    sessionKey: string,
  ): string | null {
    if (parsed.platform !== 'weixin' || !this.isWeixinAccountLive) return null;
    const current = parseImConversationId(parsed.conversationId);
    const currentAccountId = current.accountId?.trim();
    const peer = current.peerId.trim().toLowerCase();
    if (!currentAccountId || !peer || current.peerKind !== 'direct') return null;

    for (const mapping of this.imStore.listSessionMappings(parsed.platform)) {
      const mapped = parseImConversationId(mapping.imConversationId);
      if (mapped.peerKind !== 'direct') continue;
      if (mapped.peerId.trim().toLowerCase() !== peer) continue;
      const mappedAccountId = mapped.accountId?.trim();
      if (!mappedAccountId || mappedAccountId === currentAccountId) continue;
      if (this.isWeixinAccountLive(mappedAccountId) !== false) continue;
      if (!this.coworkStore.getSession(mapping.coworkSessionId)) continue;
      this.imStore.createSessionMapping(
        parsed.conversationId,
        parsed.platform,
        mapping.coworkSessionId,
        agentId,
        sessionKey,
      );
      this.imStore.updateSessionLastActive(
        mapping.imConversationId,
        parsed.platform,
        mapping.agentId,
      );
      this.syncedSessionKeys.set(sessionKey, mapping.coworkSessionId);
      console.log(
        '[ChannelSessionSync] rebound weixin conversation after account re-login:',
        parsed.conversationId,
        '→',
        mapping.coworkSessionId,
        `(dead account ${mappedAccountId})`,
      );
      return mapping.coworkSessionId;
    }
    return null;
  }

  /**
   * Resolve the local conversation record for a channel delivery target
   * (e.g. a cron announce that just went out to `channel` + `to`).
   * Matches the peer id case-insensitively because conversation ids derive
   * from lowercased session keys while delivery targets keep native casing.
   * Returns null when no mapping with a usable OpenClaw session key exists.
   */
  resolveConversationByDeliveryTarget(
    channel: string,
    to: string,
    accountId?: string,
  ): { sessionId: string; sessionKey: string } | null {
    const platform = PlatformRegistry.platformOfChannel(channel);
    if (!platform) return null;
    const peer = parseImConversationId(to).peerId.trim().toLowerCase();
    if (!peer) return null;

    const imSettings = (this.imStore as {
      getIMSettings?: () => { platformAgentBindings?: Record<string, string> };
    }).getIMSettings?.();
    const preferredAgentId = accountId
      ? resolveAgentBinding(imSettings?.platformAgentBindings, platform, accountId)
      : null;
    let fallback: { sessionId: string; sessionKey: string } | null = null;

    // Mappings are sorted by lastActiveAt DESC. Direct chats can match the
    // account prefix directly; account-less groups need the current bot binding
    // to disambiguate multiple agent-scoped mappings for the same group.
    for (const mapping of this.imStore.listSessionMappings(platform)) {
      const parsed = parseImConversationId(mapping.imConversationId);
      if (parsed.peerId.trim().toLowerCase() !== peer) continue;
      // 引擎占位账号（`default`）下的映射是投递镜像造出来的假会话，不能拿来当
      // 真实会话复用 —— 否则后续投递会继续被它接走（见
      // isEnginePlaceholderAccountConversation）。
      if (isEnginePlaceholderAccountConversation(platform, mapping.imConversationId)) continue;
      if (accountId && parsed.accountId && parsed.accountId !== accountId) continue;
      const sessionKey = mapping.openClawSessionKey?.trim();
      if (!sessionKey) continue;
      if (!this.coworkStore.getSession(mapping.coworkSessionId)) continue;
      const candidate = { sessionId: mapping.coworkSessionId, sessionKey };
      if (accountId && parsed.accountId === accountId) return candidate;
      if (
        preferredAgentId &&
        !parsed.accountId &&
        parsed.peerKind === 'group' &&
        mapping.agentId === preferredAgentId
      ) {
        return candidate;
      }
      fallback = fallback ?? candidate;
    }
    return fallback;
  }

  /**
   * Resolve the OpenClaw conversation that receives an outbound delivery
   * mirror. Feishu's current cron route sends a native `oc_...` group target
   * successfully but mirrors it into an account-scoped direct session. Keep
   * that runtime-specific route separate from canonical group ownership used
   * by scheduled-task target selection.
   */
  resolveOrCreateConversationForDeliveryMirror(
    channel: string,
    to: string,
    accountId?: string,
    agentId?: string,
  ): { sessionId: string; sessionKey: string } | null {
    const platform = PlatformRegistry.platformOfChannel(channel);
    if (!platform) return null;

    const peerId = parseImConversationId(to).peerId.trim();
    if (!peerId) return null;
    // 靶标是渠道名本身（模型在定时任务里自己发钉钉时引擎拿渠道名兜底填的）——
    // 不对应任何真实会话，建出来的只会是空壳，见 isChannelNameAsPeerId。
    if (isChannelNameAsPeerId(platform, peerId)) return null;

    const normalizedAccountId = accountId?.trim();
    if (platform === 'feishu' && normalizedAccountId && FEISHU_GROUP_CHAT_ID_RE.test(peerId)) {
      const imSettings = (this.imStore as {
        getIMSettings?: () => { platformAgentBindings?: Record<string, string> };
      }).getIMSettings?.();
      const mirrorAgentId = agentId?.trim()
        || resolveAgentBinding(
          imSettings?.platformAgentBindings,
          platform,
          normalizedAccountId,
        );
      const sessionKey = [
        'agent',
        mirrorAgentId,
        PlatformRegistry.channelOf(platform),
        normalizedAccountId,
        'direct',
        peerId,
      ].join(':');
      const sessionId = this.resolveOrCreateSession(sessionKey);
      return sessionId ? { sessionId, sessionKey } : null;
    }

    return this.resolveConversationByDeliveryTarget(channel, peerId, normalizedAccountId);
  }

  getOpenClawSessionKeyForCoworkSession(sessionId: string): {
    isChannelSession: boolean;
    sessionKey: string | null;
  } {
    const normalizedSessionId = sessionId.trim();
    if (!normalizedSessionId) {
      return { isChannelSession: false, sessionKey: null };
    }

    const mapping = this.imStore.getSessionMappingByCoworkSessionId(normalizedSessionId);
    if (!mapping) {
      return { isChannelSession: false, sessionKey: null };
    }

    const sessionKey = mapping.openClawSessionKey?.trim() || null;
    return { isChannelSession: true, sessionKey };
  }

  /** Check whether a sessionKey belongs to a recognized channel, main agent, or cron session. */
  isChannelSessionKey(sessionKey: string): boolean {
    if (!sessionKey || isManagedSessionKey(sessionKey)) return false;
    if (parseChannelSessionKey(sessionKey) !== null) return true;
    if (MAIN_AGENT_SESSION_RE.test(sessionKey)) return true;
    if (isCronSessionKey(sessionKey)) return true;
    return false;
  }

  /**
   * Resolve or create a local Cowork session for the OpenClaw main agent session
   * (e.g. "agent:main:main"). This handles events that flow through the main session
   * rather than per-channel sessions.
   */
  resolveOrCreateMainAgentSession(sessionKey: string): string | null {
    if (isManagedSessionKey(sessionKey)) return null;
    if (!MAIN_AGENT_SESSION_RE.test(sessionKey)) return null;

    const cached = this.syncedSessionKeys.get(sessionKey);
    if (cached) {
      return cached;
    }

    const cwd = this.getDefaultCwd('main');
    console.log('[ChannelSessionSync] creating main agent session: key=', sessionKey, 'cwd=', cwd);
    const session = this.coworkStore.createSession('[OpenClaw]', cwd, '', 'local');
    console.log('[ChannelSessionSync] created main agent session:', session.id);

    this.syncedSessionKeys.set(sessionKey, session.id);
    return session.id;
  }

  /**
   * Resolve or create a local Cowork session for an OpenClaw cron-isolated session key.
   * Supported formats:
   *   - "cron:{jobId}"
   *   - "agent:{agentId}:cron:{jobId}"
   *   - "agent:{agentId}:cron:{jobId}:run:{runId}"
   * Each cron job gets one persistent local session that is reused across runs,
   * keeping the full run history in a single conversation.
   *
   * `jobSnapshot` is the `job` object carried on the cron event; callers that
   * have one must pass it, because the polling caches it supplements are cold
   * until the first `cron.list` lands. Callers that only hold a session key
   * (polling recovery) omit it and rely on those caches.
   */
  /**
   * 这个 job 是不是「把结果播报到 IM 会话」。只看轮询缓存里的 delivery 配置
   * （事件里带了任务快照时调用方另有 isCronRunAnnouncedToIm 可判）。
   *
   * 缓存未热时返回 false —— 判不出来不等于不是，调用方各自按自己的窗口语义兜底：
   * resolveOrCreateCronSession 用「快照 / 缓存都判不出就别建会话」挡住，
   * findExistingCronSessionId 则维持原行为（命中旧绑定就继续用）。
   */
  private cronJobAnnouncesToIm(jobId: string): boolean {
    const delivery = this.resolveJobDelivery?.(jobId) ?? null;
    return delivery?.mode === ScheduledTaskDeliveryMode.Announce
      && Boolean(delivery.channel)
      && PlatformRegistry.isIMChannel(delivery.channel as string);
  }

  /**
   * Resolves the IM conversation a cron run's result is announced into, so the
   * run can be attributed to the conversation the user is actually watching.
   *
   * Prefers the event's job snapshot — a run admitted while the polling caches
   * are still cold (right after a restart) still resolves from it — then falls
   * back to the polling delivery cache.
   */
  private resolveImDeliverySession(jobSnapshot: unknown, jobId: string): string | null {
    const snapshot = extractCronAnnounceImTarget(jobSnapshot);
    const cached = this.resolveJobDelivery?.(jobId) ?? null;

    const cachedChannelIsIm = Boolean(
      cached?.channel && PlatformRegistry.isIMChannel(cached.channel),
    );
    const channel = snapshot?.channel ?? (cachedChannelIsIm ? cached?.channel ?? '' : '');
    const to = snapshot?.to ?? cached?.to ?? '';
    if (!channel || !to) {
      console.debug(
        '[ChannelSessionSync] announcing cron run has no resolvable IM target yet:',
        { jobId, channel, hasTo: Boolean(to) },
      );
      return null;
    }

    const conversation = this.resolveOrCreateConversationForDeliveryMirror(
      channel,
      to,
      snapshot?.accountId ?? cached?.accountId,
      snapshot?.agentId,
    );
    if (!conversation) {
      console.debug(
        '[ChannelSessionSync] no IM conversation mapped for announcing cron run:',
        { jobId, channel, to },
      );
      return null;
    }

    // 记下这个 IM 会话承载的是哪个任务：用户盯着的就是这个会话，输入框底部要
    // 显示任务真正用的模型，而 IM 会话自己的 model_override 是空的 → 不记归属
    // 就只能显示 Auto（2026-09-28 用户报障：科技早报跑完，底部写着 Auto）。
    // 独立列而不复用 scheduled_task_id，理由见 CoworkStore 的同名方法。
    this.coworkStore.setSessionAttributedTaskId(conversation.sessionId, jobId);

    console.log(
      '[ChannelSessionSync] cron run attributed to its IM conversation.',
      `Job ${jobId}.`,
      `Session ${conversation.sessionId}.`,
      `SessionKey ${conversation.sessionKey}.`,
    );
    return conversation.sessionId;
  }

  /**
   * 回收某个 cron job 名下遗留的本地 "[定时]" 会话，`keepSessionId` 那条除外。
   *
   * 两个调用点，对应同一个现象的两个出口：
   *   1. 确认这个 job 是 IM 播报 —— 它整个不再需要本地会话，不传 keep，全删；
   *   2. 复用已持久化的本地会话 —— 只有最近那条会被复用，其余的是死壳，
   *      传 keep 保住正在用的那条。
   *
   * 这里推翻了原先「只摘绑定，不删会话」的取舍。那条取舍的前提是「旧会话只安静地
   * 留在侧边栏」，但前提本身就不成立：一个 job 的本地会话是批量扫出来的，
   * getSessionIdByScheduledTaskId 又只认最近一条，于是更旧的那些既不会被复用、
   * 也永远不会被清理。客户看见的就是「同一个定时任务多出来一个对话」
   * （2026-10-13 报障：英语对话任务同时挂着 "[钉钉] 私聊" 和 "[定时] e063ea24"，
   * 且它还在被启动同步刷新时间戳，于是顶在侧边栏前排）。
   *
   * 运行记录不会丢：定时任务的运行历史另有一份，不依赖这个会话。
   */
  private reclaimLocalCronSessions(jobId: string, agentId: string, keepSessionId?: string): void {
    const list = (
      this.coworkStore as {
        listSessionIdsByScheduledTaskId?: CoworkStore['listSessionIdsByScheduledTaskId'];
      }
    ).listSessionIdsByScheduledTaskId;
    if (typeof list !== 'function') return;

    const ids: string[] = list.call(this.coworkStore, jobId, agentId);
    const reclaimable = ids.filter((id) => {
      if (id === keepSessionId) return false;
      // 正在跑的 run 不能连会话一起删掉：下一轮还会往它写，界面会瞬间闪空。
      const session = this.coworkStore.getSession(id, 0);
      return Boolean(session) && session.status !== 'running';
    });
    if (reclaimable.length === 0) return;

    for (const id of reclaimable) this.onSessionDeleted(id);
    console.log(
      '[ChannelSessionSync] reclaimed stale local cron session(s):',
      { jobId, agentId, sessionIds: reclaimable },
    );
    this.coworkStore.deleteSessions(reclaimable);
    // 删除是主进程发起的，渲染侧列表只有 `cowork:sessions:changed` 这一个刷新入口
    //（services/cowork.ts 的 onSessionsChanged → loadSessions）——不推的话侧边栏
    // 死条目一直挂着，点进去 load 报 not found（2026-11-09 现场，见 dep 的注释）。
    try {
      this.notifySessionsRemoved?.(reclaimable);
    } catch (error) {
      console.warn('[ChannelSessionSync] failed to notify renderer of reclaimed sessions:', error);
    }
  }

  resolveOrCreateCronSession(sessionKey: string, jobSnapshot?: unknown): string | null {
    const cronKey = parseOpenClawCronSessionKey(sessionKey);
    if (!cronKey) return null;

    // Jobs that announce their result into an IM conversation don't get a
    // local "[定时]" session: the delivered message lands in the IM
    // conversation record, and a per-job session here would duplicate it.
    // Run transcripts stay accessible from the scheduled-task run history.
    //
    // They do, however, need to be attributed to that IM conversation. The
    // engine broadcasts a run's chat/agent events only under the run's own
    // session key, so returning null here left those events with no local
    // session to land in — the app dropped every one of them and the result
    // surfaced only once the delivery mirror was reconciled after the run
    // finished («整轮跑完才一次性冒出»).
    //
    // Routing is read off the event's job snapshot first (when the caller has
    // it): both polling caches are empty until the first `cron.list` lands and
    // are cleared by stopPolling, so a run that finishes inside that window
    // used to slip past this guard and create a session the job never wanted.
    const cachedAnnouncesToIm = this.cronJobAnnouncesToIm(cronKey.scheduledTaskId);
    if (isCronRunAnnouncedToIm(jobSnapshot) || cachedAnnouncesToIm) {
      // Deliberately no fallback to a local "[定时]" session: when the target
      // cannot be resolved the run stays untracked rather than duplicating the
      // conversation it delivers into.
      //
      // 顺手把这个 job 的本地绑定从缓存里摘掉 —— IM 分支不写 syncedSessionKeys，
      // 不摘的话陈旧绑定会一直活着，等下一次「判不出 IM」的调用翻出来用。
      // 2026-09-27 22:32 实测：started 事件归属 fadf60a7（IM），3 秒后同一个 run 的
      // finished 事件归属 f26561a6（本地 "[定时]"），同一份科技早报正文落了两个
      // 会话 —— 引擎那边只跑了一次，界面上却像「两个对话都执行了」。
      // finished 事件的 payload 不带投递目标，而此时轮询缓存又冷，IM 判定必然失效，
      // 所以这里不摘，这条路径就永远有这个漏。
      //
      // 摘绑定，并回收这个 job 名下**多余的**旧 "[定时]" 会话 —— 缓存冷时先建、
      // 之后确认是 IM 播报的那些，就靠这里收尾。见 reclaimLocalCronSessions。
      //
      // ⚠️ 2026-11-12 起回收必须带 keep：任务在「不通知」时期攒下的正主会话**保留
      // 休眠**，不再跟着删。删了的话，用户把通知从微信/钉钉切回「不通知」（每切换
      // 一次都会走一遍这里），下一轮 run 的持久会话查询（resolveOrCreateCronSession
      // 复用路径）查不到，只能新建 —— 左侧对话列表每切一次渠道就多一条记录，旧的那
      // 条在 DB 里已死、点开 not found（1.1.1 灰度包实机：生活妙招分享来回切，旧壳
      // 全部点不开）。休眠期间事件照旧只归 IM 会话（本分支的返回值不变），切回
      // 「不通知」后复用路径把这条会话接回来继续写 —— 一个 job 始终只有一条对话。
      const announceAgentId = cronKey.agentId || DEFAULT_MANAGED_AGENT_ID;
      const newestLocalSessionId = typeof this.coworkStore.getSessionIdByScheduledTaskId === 'function'
        ? this.coworkStore.getSessionIdByScheduledTaskId(cronKey.scheduledTaskId, announceAgentId)
        : null;
      this.syncedSessionKeys.delete(cronKey.cacheKey);
      this.syncedSessionKeys.delete(sessionKey);
      this.reclaimLocalCronSessions(cronKey.scheduledTaskId, announceAgentId, newestLocalSessionId ?? undefined);
      return this.resolveImDeliverySession(jobSnapshot, cronKey.scheduledTaskId);
    }

    // 走到这里说明「确定不是 IM 投递」或「此刻判不出来」。先复用已有会话 ——
    // 复用不受缓存冷热影响，缓存冷的那几十秒里已存在的会话照常收事件；
    // 真要新建一个时才会撞上下面那道闸（判不出路由就不建）。

    const cached = this.syncedSessionKeys.get(cronKey.cacheKey)
      ?? this.syncedSessionKeys.get(sessionKey);
    if (cached) {
      this.syncedSessionKeys.set(cronKey.cacheKey, cached);
      return cached;
    }

    const jobId = cronKey.scheduledTaskId;
    const agentId = cronKey.agentId || DEFAULT_MANAGED_AGENT_ID;
    const persistedSessionId = typeof this.coworkStore.getSessionIdByScheduledTaskId === 'function'
      ? this.coworkStore.getSessionIdByScheduledTaskId(jobId, agentId)
      : null;
    if (persistedSessionId) {
      const persistedSession = this.coworkStore.getSession(persistedSessionId, 0);
      if (persistedSession) {
        this.updateLocalSessionCwdIfNeeded(persistedSession, agentId);
        this.syncedSessionKeys.set(cronKey.cacheKey, persistedSessionId);
        // 同一个任务名下留下过多条本地会话时，只有最近这条会被复用，其余的是死壳
        // —— getSessionIdByScheduledTaskId 的 ORDER BY created_at DESC LIMIT 1。
        // 不回收的话侧边栏就永远多挂着一条点进去没有归属的旧 "[定时]"，
        // 和 IM 播报型的残留是同一个现象的两个出口。
        this.reclaimLocalCronSessions(jobId, agentId, persistedSessionId);
        console.debug(
          '[ChannelSessionSync] reusing persisted cron session:',
          { jobId, agentId, sessionId: persistedSessionId },
        );
        return persistedSessionId;
      }
      console.warn(
        '[ChannelSessionSync] ignored stale persisted cron session lookup:',
        { jobId, agentId, sessionId: persistedSessionId },
      );
    }

    // 新建前的最后一道闸：投递路由必须判得出来。
    //
    // 判不出只有两种可能（getJobDeliverySync 返回 null）：轮询缓存还没热，或者这个
    // job 根本不在 cron.list 里。两种都不该建 —— 此刻建出来的是个赌注：announce→IM
    // 的任务会被误建一个本地壳，而标题是**写一次就定死**的（没有第二遍会去改名），
    // 于是它永远叫 "[定时] <jobId 前 8 位>"，和任务名对不上，用户根本认不出这是谁
    // （2026-10-13 客户报障的 [定时] e063ea24 就是这么来的，且同一秒并发了另一个）。
    //
    // 原先这里的取舍是「判不出来时也建，是刻意的」，理由是「挂起会让非 IM 的任务
    // 因缓存没热而永远建不出会话」。那个前提不成立：轮询是周期性的（实测 10 秒一轮），
    // 缓存热了下一轮自然就建出来 —— 代价只是这个任务的首个 run 晚几十秒才有本地会话，
    // 而它的消息在引擎 transcript 里，轮到时会一并拉回来。
    //
    // resolveJobDelivery 没接线时保持原行为（照建）：不能让一条缺失的依赖把会话全饿死。
    const routingKnown =
      hasCronJobDeliverySnapshot(jobSnapshot)
      || this.resolveJobDelivery === null
      || this.resolveJobDelivery(jobId) !== null;
    if (!routingKnown) {
      console.debug(
        '[ChannelSessionSync] deferring cron session until delivery routing is known:',
        { jobId, agentId },
      );
      return null;
    }

    // Prefer the human-readable job name for the session title; fall back to a
    // short UUID prefix. The snapshot wins over the polling cache for the same
    // cold-cache reason as the delivery routing above, and a title is written
    // exactly once — there is no later pass that would correct a degraded one.
    const jobName = extractCronJobName(jobSnapshot) ?? this.resolveJobName?.(jobId) ?? null;
    const cronLabel = t('cronSessionPrefix');
    const title = jobName
      ? `[${cronLabel}] ${jobName}`
      : `[${cronLabel}] ${jobId.length > 8 ? jobId.slice(0, 8) : jobId}`;
    const cwd = this.getDefaultCwd(agentId);
    console.log(
      '[ChannelSessionSync] creating cron session: key=',
      sessionKey,
      'title=',
      title,
      'cwd=',
      cwd,
    );
    const session = this.coworkStore.createSession(
      title,
      cwd,
      '',
      'local',
      [],
      agentId,
      '',
      { scheduledTaskId: jobId },
    );
    console.log('[ChannelSessionSync] created cron session:', session.id);

    this.syncedSessionKeys.set(cronKey.cacheKey, session.id);
    return session.id;
  }

  /**
   * Look up the local session already bound to a cron job, without creating one
   * and without consulting delivery routing.
   *
   * Delivery routing only decides whether a job gets a local "[定时]" session in
   * the first place. A session that already exists in the sidebar — e.g. one
   * created before the delivery cache was warm — must keep reporting its run
   * status wherever the job happens to announce its result, so status paths use
   * this lookup instead of resolveOrCreateCronSession.
   *
   * 例外：播报到 IM 的 job 一律不认本地 "[定时]" 会话，哪怕它已经存在 ——
   * 「已存在的会话继续报状态」这条取舍已被推翻。2026-09-27 实测：同一个 job 两边
   * 同时写（本地会话收实时事件、IM 会话收投递镜像），同一份播报正文落两处；
   * 更重的是 handleAgentEvent 的防串台闸看到「按 runId 解析」与「按 sessionKey
   * 解析」分属两个会话，把整轮流式事件逐条丢掉（当天 749 次）。
   *
   * 这里返回 null 之后，调用方随即走 resolveOrCreateCronSession，把 run 归属到
   * IM 会话；那里会顺手把历史上已经建出来的旧 "[定时]" 会话回收掉。
   * （原先写的是「留在侧边栏不动」—— 那条取舍已推翻，见 reclaimLocalCronSessions。）
   */
  /**
   * [#59/#47] 2026-10-21：标题纠正——任务名晚于会话创建时（冷缓存首建顶着
   * jobId 前 8 位），复用路径发现标题与任务名不匹配时自动纠正。
   * 此前标题一次写死（代码注释自认「没有第二遍会去改名」），用户改任务名后
   * 左侧列表永远显示旧名/id 前缀。
   */
  updateCronSessionTitleIfNeeded(
    sessionId: string,
    jobId: string,
    jobName: string | null,
  ): void {
    if (!jobName?.trim()) return;
    const session = this.coworkStore.getSession(sessionId);
    if (!session) return;
    const currentTitle = session.title?.trim() ?? '';
    const cronLabel = t('cronSessionPrefix');
    const expectedTitle = `[${cronLabel}] ${jobName.trim()}`;
    // 已经正确：不动
    if (currentTitle === expectedTitle) return;
    // 不是 [定时] 前缀的会话：不动（可能是用户改过名）
    if (!currentTitle.startsWith(`[${cronLabel}]`)) return;
    // 当前是 jobId 前缀或旧任务名：纠正为新名
    const oldPrefix = currentTitle.slice(cronLabel.length + 3, 11); // "[定时] " 后取 8 位
    const isJobIdPrefix = currentTitle === `[${cronLabel}] ${jobId.slice(0, 8)}`;
    const isOldJobName = currentTitle !== expectedTitle && currentTitle.startsWith(`[${cronLabel}] `);
    if (isJobIdPrefix || isOldJobName) {
      this.coworkStore.updateSession(sessionId, { title: expectedTitle });
      console.log(
        '[ChannelSessionSync] corrected cron session title:',
        { sessionId, jobId, from: currentTitle, to: expectedTitle },
      );
    }
  }

  findExistingCronSessionId(sessionKey: string): string | null {
    const cronKey = parseOpenClawCronSessionKey(sessionKey);
    if (!cronKey) return null;
    if (this.cronJobAnnouncesToIm(cronKey.scheduledTaskId)) return null;

    const cached = this.syncedSessionKeys.get(cronKey.cacheKey)
      ?? this.syncedSessionKeys.get(sessionKey);
    if (cached) return cached;

    const agentId = cronKey.agentId || DEFAULT_MANAGED_AGENT_ID;
    const persistedSessionId = typeof this.coworkStore.getSessionIdByScheduledTaskId === 'function'
      ? this.coworkStore.getSessionIdByScheduledTaskId(cronKey.scheduledTaskId, agentId)
      : null;
    if (!persistedSessionId) return null;
    if (!this.coworkStore.getSession(persistedSessionId, 0)) return null;

    this.syncedSessionKeys.set(cronKey.cacheKey, persistedSessionId);
    return persistedSessionId;
  }

  /**
   * 按 jobId 找该任务**当前那条会话**（没有则 null）。
   *
   * 与 findExistingCronSessionId 的差别只在入参：那条要一个
   * `agent:<id>:cron:<jobId>` 形态的 sessionKey（调用方都在处理 cron 事件，手上
   * 就有），这条只吃 jobId —— 给**没有 sessionKey 可用**的出口用（限流重试用尽、
   * 超时重试用尽、重启打断对账）。
   *
   * 只读不建：找不到就返回 null，绝不顺手 resolveOrCreate —— 这个出口的语义是
   *「往已有会话里补一条说明」，没有会话可补时静默跳过，不该因为一条提示凭空造出一个
   * 会话来。也刻意不写 syncedSessionKeys 缓存：这些出口每次任务运行最多走到一次，
   * 没有热路径可言。
   *
   * ⚠️ **IM 播报型任务也必须能定位到会话**（2026-11-11 本机现场定案）。这里原先
   * 有一句 `if (this.cronJobAnnouncesToIm(jobId)) return null;`，理由抄的是
   * findExistingCronSessionId 那条：「这类任务的失败提示该走 IM 自己的投递链路，
   * 不在本地 "[定时]" 会话里另开一处说法」。但那条理由只对「给 job 另建一个本地
   * [定时] 壳」成立，对 **attributed 会话**恰恰相反 —— 播报型任务的结果本身就落在
   * IM 会话里（`attributed_task_id` 列），那条会话就是用户在左侧列表里盯着的那一行。
   * 返回 null 之后 reconcile 闸① 直接早退，一个字都落不进去：
   *
   *   17:50:53 引擎把这一轮判成 error（`cron: job interrupted by gateway restart`）→
   *   `[CronRunStatus] interrupted-run reconcile: no local session for the job; skipping`
   *   → 会话 26c9acfb 停在 completed、左侧无红叉、会话里也没有任何报错条。
   *
   * 而且运行历史弹窗走的是另一条路（OpenClawRuntimeAdapter.resolveLocalSessionIdForCronJob
   * 直接查 scheduled_task_id → attributed_task_id，没有这层 announce 判断），
   * 于是同一个 job 弹窗能拿到会话、列表拿不到 —— 两条路口径分叉。
   *
   * 现在改成「scheduled_task_id 落空后回落 attributed_task_id」，与弹窗那条同序。
   * 仍然只读不建，不会给播报型任务凭空造出本地 [定时] 壳。
   *
   * 注意与 resolveOrCreateCronSession / findExistingCronSessionId 的区别：那两条是
   * **给 run 找落点**（会新建、要服从投递路由），announce 型必须让位给 IM 会话；
   * 本条只**读**已存在的归属，两类都要认。
   *
   * 2026-11-12 起顺序投递感知：announce 型 job 的本地 "[定时]" 会话改为**休眠保留**
   * （不再删除，见 resolveOrCreateCronSession 的 announce 分支），于是第 1 步
   * （scheduled_task_id）不再天然为空 —— 不加处理的话，错误/打断对账会落进那条
   * 休眠会话，而用户在 IM 渠道里盯着的 attributed 会话反而拿不到红叉，等于把
   * 1111 的修复翻回去。announce 型一律 attributed 优先、休眠会话兜底；
   * 「不通知」型维持 scheduled 优先（此时 attributed 若有也是上一段播报期的
   * 残留，不该抢正主的归属）。
   */
  findCronSessionIdByJobId(jobId: string): string | null {
    const normalizedJobId = jobId.trim();
    if (!normalizedJobId) return null;

    const resolveScheduled = (): string | null => {
      const persistedSessionId = typeof this.coworkStore.getSessionIdByScheduledTaskId === 'function'
        ? this.coworkStore.getSessionIdByScheduledTaskId(normalizedJobId, DEFAULT_MANAGED_AGENT_ID)
        : null;
      if (persistedSessionId && this.coworkStore.getSession(persistedSessionId, 0)) {
        return persistedSessionId;
      }
      return null;
    };

    // IM 播报型任务：结果落在 attributed 会话里，那条就是用户盯着的行。
    const resolveAttributed = (): string | null => {
      const attributedSessionId = typeof this.coworkStore.getSessionIdByAttributedTaskId === 'function'
        ? this.coworkStore.getSessionIdByAttributedTaskId(normalizedJobId)
        : null;
      if (!attributedSessionId) return null;
      if (!this.coworkStore.getSession(attributedSessionId, 0)) return null;
      return attributedSessionId;
    };

    if (this.cronJobAnnouncesToIm(normalizedJobId)) {
      return resolveAttributed() ?? resolveScheduled();
    }
    return resolveScheduled() ?? resolveAttributed();
  }

  clearCache(): void {
    this.syncedSessionKeys.clear();
    this.rejectedKeys.clear();
  }

  /**
   * job 当前是否把结果播报进 IM 会话（只读投递配置，不碰任何绑定）。
   *
   * 给 ChannelSessionSync 之外的归属查询用（如 adapter 的
   * resolveLocalSessionIdForCronJob）：本地 "[定时]" 会话休眠保留后，「这个 job
   * 的会话在哪」的答案取决于投递形态 —— announce 型看 attributed_task_id，
   * 不通知型看 scheduled_task_id —— 两个查询口必须同一个判据，否则弹窗和列表
   * 各指各的。缓存冷时判不出返回 false，调用方回落既有的兜底顺序。
   */
  isCronJobAnnouncingToIm(jobId: string): boolean {
    return this.cronJobAnnouncesToIm(jobId.trim());
  }

  /**
   * 把某个定时任务的本地会话绑定**换到另一条会话**上（超限卡片「新建对话」那条路）。
   *
   * 绑定有两层，这是内存那一层；SQLite 的 `scheduled_task_id` 那一层由调用方的
   * `coworkStore.rebindScheduledTaskSession` 负责，必须一起换 —— 只换一层的话，
   * 缓存热时走内存、缓存冷时走库（resolveOrCreateCronSession 先查缓存再查库），
   * 同一个任务会一会儿落新会话、一会儿落旧会话。
   *
   * 必须先**清掉该 job 名下所有写法**再写规范键：同一个 job 的 key 有两种写法
   *（`cron:<jobId>` 与 `agent:<agentId>:cron:<jobId>:run:<runId>`），归一后 cacheKey
   * 只有一种，但 `syncedSessionKeys` 里两种写法都可能躺着旧会话的条目 ——
   * resolveOrCreateCronSession 的 `get(cacheKey) ?? get(sessionKey)` 两条路都会 set。
   * 只覆盖规范键的话，残留下来的那种写法下一次照样把事件引回旧会话。
   *
   * `rejectedKeys` 只记「试过、不认」，不影响命中；但既然这里明确知道该 job 是有效的，
   * 留着它只会让后续判定走弯路，一并删掉。
   */
  rebindCronSession(jobId: string, newSessionId: string): void {
    const normalizedJobId = jobId.trim();
    const normalizedSessionId = newSessionId.trim();
    if (!normalizedJobId || !normalizedSessionId) return;

    const canonicalKey = buildOpenClawCronCacheKey(normalizedJobId);
    for (const key of [...this.syncedSessionKeys.keys()]) {
      const parsed = parseOpenClawCronSessionKey(key);
      if (parsed?.cacheKey === canonicalKey) this.syncedSessionKeys.delete(key);
    }
    this.syncedSessionKeys.set(canonicalKey, normalizedSessionId);
    this.rejectedKeys.delete(canonicalKey);
    console.log('[ChannelSessionSync] rebound cron session binding:', {
      jobId: normalizedJobId,
      sessionId: normalizedSessionId,
    });
  }

  /**
   * Purge in-memory cache entries for a deleted session so that
   * new messages with the same sessionKey can create a fresh session.
   */
  onSessionDeleted(sessionId: string): void {
    for (const [key, id] of this.syncedSessionKeys.entries()) {
      if (id === sessionId) {
        this.syncedSessionKeys.delete(key);
        // Also remove from rejectedKeys in case it was previously rejected,
        // so that re-discovery can succeed.
        this.rejectedKeys.delete(key);
      }
    }
  }
}
