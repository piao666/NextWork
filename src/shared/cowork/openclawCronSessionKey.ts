export interface OpenClawCronSessionKey {
  agentId: string | null;
  scheduledTaskId: string;
  cacheKey: string;
}

export const OpenClawCronRunMetadataKey = {
  SessionKey: 'openclawCronRunSessionKey',
  EntryIndex: 'openclawCronRunEntryIndex',
} as const;

const LEGACY_CRON_SESSION_KEY_RE = /^cron:([^:\s]+)$/i;
const AGENT_CRON_SESSION_KEY_RE = /^agent:([^:]+):cron:([^:\s]+)(?::run:(.+))?$/i;

/**
 * 一个 job 的规范 cacheKey —— 「同一个 job 的身份」只有这一种写法。
 *
 * 单独导出是因为它还有一个**反向**用途：换绑（超限卡片「新建对话」）时要先按这个键
 * 把该 job 的绑定写进去，而调用方手里只有 jobId、没有 sessionKey。键的拼法只留这一处
 * 定义，免得两边各写一份字面量、哪天改了其中一处就静默各认各的。
 */
export const buildOpenClawCronCacheKey = (scheduledTaskId: string): string => (
  `cron:${scheduledTaskId.trim()}`
);

/** Parse the OpenClaw session keys used for isolated scheduled-task runs. */
export const parseOpenClawCronSessionKey = (
  sessionKey: string,
): OpenClawCronSessionKey | null => {
  const legacyMatch = sessionKey.match(LEGACY_CRON_SESSION_KEY_RE);
  if (legacyMatch) {
    const scheduledTaskId = legacyMatch[1];
    return {
      agentId: null,
      scheduledTaskId,
      cacheKey: buildOpenClawCronCacheKey(scheduledTaskId),
    };
  }

  const agentMatch = sessionKey.match(AGENT_CRON_SESSION_KEY_RE);
  if (!agentMatch) return null;

  const agentId = agentMatch[1];
  const scheduledTaskId = agentMatch[2];
  // cacheKey 是「同一个 job 的身份」，只认 scheduledTaskId —— 刻意不含 agentId，
  // 也不含 runId。引擎对同一个 job 会同时用两种写法广播事件：
  //
  //   cron:<jobId>                             （legacy，finish/settle 路径实测在用）
  //   agent:<agentId>:cron:<jobId>:run:<runId> （agent 事件流）
  //
  // 以前这里按写法分开缓存，于是同一个 job 拿到两个 cacheKey、两套绑定、两个本地
  // 会话。IM 播报的归属判定只在新写法那条上生效，legacy 那条是「两个轮询缓存都还
  // 空着」时建出来的本地 "[定时]" 会话，之后永久残留 —— 2026-09-27 实测
  // [钉钉] 私聊 与 [定时] 27822e75 各落了一份一模一样的播报正文。
  //
  // 更重的是副作用：handleAgentEvent 的防串台闸要求「按 runId 解析」与「按
  // sessionKey 解析」结果一致，两边分属两个会话时整轮事件被逐条丢弃
  // （sessionId mismatch, dropping，当天 749 次），内容只能靠收尾后从
  // chat.history 回灌。归一后两种写法回落到同一个 cacheKey，该闸自然不再触发。
  //
  // jobId 是 UUID，全局唯一，所以省掉 agentId 不会让不同 agent 撞车。
  return {
    agentId,
    scheduledTaskId,
    cacheKey: buildOpenClawCronCacheKey(scheduledTaskId),
  };
};

/**
 * 从 run 级 cron sessionKey（`agent:<agent>:cron:<jobId>:run:<runId>`）里提取
 * run 段。job 级 key（无 `:run:` 段）返回 null。
 *
 * 用途（2026-11-09 b5cf3031 报障）：引擎台账 task_runs 的 detail.runId 在自动轮
 * 恒为 null（只有 manual 轮落值），run 行透传到渲染层的 runId 因此缺席，运行历史
 * 弹窗的一级切片锚（`:run:${runId}` 后缀匹配）随之失效。但 run 行的 sessionKey
 * （childSessionKey）带 run 段，且它与消息 metadata 里 openclawCronRunSessionKey
 * 的 run 段是同一个 UUID（都是那一轮的 isolated run sessionId）——缺 runId 时从
 * sessionKey 提取即可锚定。
 */
export const extractOpenClawCronRunIdFromSessionKey = (sessionKey: string): string | null => {
  const runId = sessionKey.match(AGENT_CRON_SESSION_KEY_RE)?.[3]?.trim();
  return runId || null;
};

export const isOpenClawCronSessionKey = (sessionKey: string): boolean => (
  parseOpenClawCronSessionKey(sessionKey) !== null
);

/** Identify a cron transcript independently of the routing alias used to read it. */
export const resolveOpenClawCronRunHistoryKey = (
  sessionKey: string,
  historySessionId: unknown,
): string | null => {
  const cronKey = parseOpenClawCronSessionKey(sessionKey);
  if (!cronKey) return null;

  // A base alias can advance between sessions.list and chat.history, so for a
  // **job-level** key the identity has to come from the messages
  // (`history.sessionId`) — only an explicit run key can stand alone.
  //
  // 顺序不能反：入参 sessionKey 本身就带 `:run:<id>` 段时，它指的就是「那一轮」，
  // 必须以它为准。此时再去拿 history.sessionId 覆盖，等于把已经确定下来的 run
  // 身份交给一次跨会话读取的结果去重算 —— 一旦那次读取落回 base alias（或读到
  // 别的一轮），整个 job 的每一轮都会算出同一个 runHistoryKey，下游
  // findCronRunHistoryLocalIndexMatch 的 `key + entryIndex` 判据就跨轮命中，
  // 当轮正文会被 updateMessage 写进别的轮的本地条（不改 created_at），本地库
  // 因此「内容与 key / 时间」大面积错位。
  const explicitRunId = sessionKey.match(AGENT_CRON_SESSION_KEY_RE)?.[3]?.trim() ?? '';
  const runId = explicitRunId
    || (typeof historySessionId === 'string' ? historySessionId.trim() : '');
  return runId ? `${cronKey.cacheKey}:run:${runId}` : null;
};
