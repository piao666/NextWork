/**
 * 「这个任务的 sessionTarget 该是什么」的唯一判据。
 *
 * 引擎的 cron 校验把组合写死了（openclaw/src/cron/service/jobs-validation.ts
 * 的 assertSupportedJobSpec）：
 *   - `main` 只接受 payload.kind = systemEvent / script（以及引擎自有的 heartbeat /
 *     skillCollectionReview），agentTurn 一律拒收；
 *   - isolated / current / `session:<key>` 只接受 agentTurn / command（isolated 另
 *     外允许 script），systemEvent 拒收。
 * 也就是说 sessionTarget 不是自由字段，它和 payload.kind 是绑死的 —— 修正方向只
 * 有一个：agentTurn 拉回 isolated，systemEvent 推回 main。
 *
 * 四次出口共用这一份判据：建任务（cronJobService.addJob）、改任务
 * （cronJobService.updateJob → normalizeJobSessionTarget）、列任务自愈
 * （buildGatewayJobRepairPatch）、引擎启动迁移
 * （migrateScheduledTaskSessionTargets）。0924 那次事故正是判据分散的代价：主进程
 * 那一半在 applyLocalSessionTargetNormalization 里把方向写反了（isolated → main），
 * 于是每一轮 cron.update 都被引擎回 `main cron jobs require
 * payload.kind="systemEvent" or "script"`，用户在编辑页改模型时看到「保存失败：…」。
 *
 * ⚠️ 不要再用 `session:cron:<jobId>` 去求「历次运行共享上下文」。
 * 0925 试过：形态能存下来（引擎只校验非空、无 NUL），但每次运行都在引擎 admission
 * 阶段失败 —— 实测 992ms 结束、引擎审计表里连 agent.run.started 都没有，状态里留下
 * `Session "agent:main:cron:<jobId>:run:<id>" changed while starting work. Retry.`，
 * 任务从此稳定地一次也跑不起来。机制见 run-prepare.ts：`cron:` 开头的 base key 会走
 * run-scoped 分支（runSessionKey = `<agentKey>:run:<sessionId>`），而 `session:` 目标
 * 不是 detached（forceNew=false）→ 复用旧 sessionId，算出来的 runSessionKey 与 entry
 * 实际落的键对不上，admission 每次都判「会话变了」。引擎自己的用例用的内层 key 是
 * `agent:main:main:thread:9999` 这种规范会话键，不是 `cron:` 前缀。
 * 想要跨轮历史，得在引擎侧解决（或换成非 `cron:` 前缀的规范键再实测），不能在客户端
 * 靠塞一个 `session:` 目标实现。
 */

import { PayloadKind, SessionTarget, SessionTargetPrefix } from './constants';

/** 0925 那次「稳定 cron 会话」实验留下的形态：`session:cron:<jobId>`。 */
const LEGACY_STABLE_SESSION_TARGET_PREFIX = `${SessionTargetPrefix.Persistent}cron:`;

/**
 * 是不是 0925 实验留下的坏形态（`session:cron:...`）。
 *
 * 需要它是因为 `session:<key>` 本身是**合法**目标：任务刻意绑定某个具名会话时
 * （见 buildGatewayJobRepairPatch 里用 job.sessionKey 构造的那种）必须原样保留，
 * 只有内层 key 以 `cron:` 开头的才是我们要清掉的残留。
 */
export function isLegacyStableCronSessionTarget(sessionTarget: unknown): boolean {
  return (
    typeof sessionTarget === 'string' &&
    sessionTarget.trim().startsWith(LEGACY_STABLE_SESSION_TARGET_PREFIX)
  );
}

/**
 * 这个任务该被改成的 sessionTarget，或 null（当前形态合法，不必动）。
 *
 * 只认我们自己产生的两种 payload kind。引擎自有的 heartbeat /
 * skillCollectionReview 任务不碰 —— 它们的形态是引擎自己定的。
 */
export function resolveCronSessionTargetFix(job: {
  sessionTarget?: string | null;
  payload?: { kind?: unknown } | null;
}): SessionTarget | null {
  const kind = job.payload?.kind;

  if (kind === PayloadKind.SystemEvent) {
    // systemEvent 只能跑在 main 上；被归一化到别处的（含坏形态）推回去。
    return job.sessionTarget === SessionTarget.Main ? null : SessionTarget.Main;
  }

  if (kind !== PayloadKind.AgentTurn) {
    return null;
  }

  // agentTurn 落在 main 上：0924 那条写反的归一化留下的，引擎会拒收整个任务。
  if (job.sessionTarget === SessionTarget.Main) {
    return SessionTarget.Isolated;
  }
  // 0925 实验残留，一跑就挂（见文件头）。
  if (isLegacyStableCronSessionTarget(job.sessionTarget)) {
    return SessionTarget.Isolated;
  }
  // isolated / current / 刻意绑定的 session:<key>：合法，不动。
  return null;
}