import type BetterSqlite3 from 'better-sqlite3';

/**
 * [2026-11-11] 「预期中断」取证台账（W1-3，只取证、不改渲染、不改状态机）。
 *
 * 背景（1111 诊断包 2e712cff，2026-11-09 现场）：应用在 15:04/15:10 两次静默退出，
 * 退出清理对网关进程树 taskkill /T /F，3 个在跑的 cron run 全灭。A2/A3 打断的 run
 * 有 droppedRunLedger + reconcileUnsurfacedInterruptedCronRun 兜文案（11-07/09/11
 * 三批已上线），但事后诊断时「这次中断是不是应用自己干的」无法回答——退出原因
 * 在那个构建上零日志。本台账只回答这一个问题：**最近一次「应用主动杀网关」
 * 发生在何时、为什么**。
 *
 * 纪律（风险评审 v2 定下的边界）：
 *   - 纯加法：写点两处（runAppCleanup 头部任何 await 之前 / config-sync
 *     withHardRestartGate 回调第一行），读点只在 adapter 的两个 reconcile 路径
 *     打一行日志；渲染与状态机一字不改。
 *   - 单槽 kv（last-write-wins）：顺序多实例（1111 现场的 A/B/C 三实例）共用
 *     userData 共用本表，单槽语义正确；真并发实例下后写覆盖先写，对取证够用。
 *   - 写必须同步（better-sqlite3 单语句，毫秒级）：先于 20s 清理 watchdog 与
 *     任何 await，保证「没写成就退出」只发生在 OS 硬杀这一种不可控情形。
 *   - 读取侧 fail-open：无记录/损坏记录/窗口外 → 一切照旧，行为与现状逐字节
 *     一致（现有 4 组回归测试全绿不动即为验收标准）。
 *
 * kv 布局（与 droppedRunLedger / modelSwitchLedger 同一张 kv 表）：
 *   key   `scheduled_task:expected_interruption:latest`（单槽）
 *   value `{ atMs, cause, trigger, gatewaySpawnedAtMs }`
 */
const KEY = 'scheduled_task:expected_interruption:latest';

/** 匹配窗口：中断 run 的 reconcile 发生在重启后数秒到数分钟内，10 分钟足够宽。 */
export const EXPECTED_INTERRUPTION_MATCH_WINDOW_MS = 10 * 60_000;

export interface ExpectedInterruptionEntry {
  /** 写入时刻（epoch 毫秒）——即应用决定杀网关的时刻。 */
  atMs: number;
  /** 写点家族：`app-cleanup`（runAppCleanup 全族：quit/force-exit/数据迁移还原）
   *  或 `config-sync-restart`（withHardRestartGate 硬重启）。 */
  cause: 'app-cleanup' | 'config-sync-restart';
  /** 具体来源：runAppCleanupAndExit 的 trigger（如 before-quit:quit-confirmed、
   *  SIGTERM、force-exit）或 config-sync 硬重启的 reason。 */
  trigger: string;
  /** 被杀网关的 spawn 时刻（engineManager.getGatewaySpawnedAt()，同步可取）；
   *  网关未运行时为 null——那种杀无可杀，写 null 照样有取证价值（说明清理时
   *  网关本来就不在）。 */
  gatewaySpawnedAtMs: number | null;
}

export function recordExpectedInterruption(
  db: BetterSqlite3.Database,
  entry: ExpectedInterruptionEntry,
): void {
  db.prepare(
    `INSERT INTO kv (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  ).run(KEY, JSON.stringify(entry), Date.now());
}

export function readExpectedInterruption(
  db: BetterSqlite3.Database,
): ExpectedInterruptionEntry | null {
  const row = db.prepare('SELECT value FROM kv WHERE key = ?').get(KEY) as
    | { value: string }
    | undefined;
  if (!row) return null;
  try {
    const parsed = JSON.parse(row.value) as Partial<ExpectedInterruptionEntry>;
    if (typeof parsed.atMs !== 'number' || typeof parsed.cause !== 'string' || typeof parsed.trigger !== 'string') {
      return null;
    }
    return {
      atMs: parsed.atMs,
      cause: parsed.cause as ExpectedInterruptionEntry['cause'],
      trigger: parsed.trigger,
      gatewaySpawnedAtMs: typeof parsed.gatewaySpawnedAtMs === 'number' ? parsed.gatewaySpawnedAtMs : null,
    };
  } catch {
    // 损坏行当无记录处理：台账是取证件，不值得为一条坏行炸掉调用方。
    return null;
  }
}

/**
 * 命中判定 + 单次日志去重：同一条 entry（同 atMs）只在第一次询问时命中，
 * 防止 reconcile 高频轮询把一行取证日志刷成屏。模块级 memo 对单进程语义正确；
 * 进程重启后 memo 清零、窗口通常也已过，不会重刷。
 */
let lastLoggedHitAtMs: number | null = null;

export function shouldLogExpectedInterruptionHit(
  entry: ExpectedInterruptionEntry | null,
  nowMs: number,
  windowMs: number = EXPECTED_INTERRUPTION_MATCH_WINDOW_MS,
): boolean {
  if (!entry) return false;
  if (nowMs - entry.atMs > windowMs || nowMs < entry.atMs) return false;
  if (lastLoggedHitAtMs === entry.atMs) return false;
  lastLoggedHitAtMs = entry.atMs;
  return true;
}
