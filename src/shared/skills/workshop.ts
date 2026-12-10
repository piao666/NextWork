/**
 * 技能自进化（Skill Workshop）的跨进程契约。
 *
 * 权威来源是引擎侧，不是本文件：
 * - 方法名 / 权限：openclaw/src/gateway/methods/core-descriptors.ts
 * - 入参与结果 schema：openclaw/packages/gateway-protocol/src/schema/agents-models-skills.ts
 * - 业务类型：openclaw/src/skills/workshop/types.ts
 *
 * 本文件只声明渲染层真正用到的字段。引擎 record 里还有 schema / createdBy / draftHash /
 * autonomousCapture / originRunIds 等字段，那侧照给，我们不透传。
 *
 * 与引擎对齐时注意两处已知的「引擎类型 ⊃ 协议 schema」溢出，别按引擎源码硬编：
 * - SkillProposalManifestEntry 我们有 workspaceMismatch / degradedState 两个可选字段
 * - SkillProposalRecord.draftFile 引擎里是 "PROPOSAL.md" | `generations/<x>/PROPOSAL.md`，
 *   出网关前被强制投影成 "PROPOSAL.md"
 */

/** IPC 通道。命名跟 skills:* 一脉相承，单独分组便于与技能增删改区分。 */
export const SkillWorkshopIpcChannel = {
  List: 'skillWorkshop:list',
  Inspect: 'skillWorkshop:inspect',
  Apply: 'skillWorkshop:apply',
  Reject: 'skillWorkshop:reject',
  /**
   * 【2026-11-18 自进化 S4】多级版本回退。把磁盘上的技能退回上一版本（V4→V3→…逐级），
   * 由 apply 期间追加的回退链决定可退到哪一版（30 天月窗口）。skipped 结果带 reason
   * （如超窗口、无快照），渲染层直接展示。
   */
  Rollback: 'skillWorkshop:rollback',
  /**
   * 【2026-11-18 自进化 S5】市场更新融合。调用方传市场包里的 SKILL.md 全文，
   * 引擎读本地磁盘版本做模型融合，返回融合后的全文（含 frontmatter）。
   * 失败语义（用户拍板）：不写盘、不兜底、返回 error 由客户端弹「融合失败」，
   * 用户可再次操作。
   */
  MergeMarket: 'skillWorkshop:mergeMarket',
  Evaluate: 'skillWorkshop:evaluate',
  RequestRevision: 'skillWorkshop:requestRevision',
  HistoryStatus: 'skillWorkshop:historyStatus',
  HistoryScan: 'skillWorkshop:historyScan',
  /**
   * 【2026-10-31】引擎 cron 自动扫描完成 → 主进程广播给渲染层的事件通道（主→渲染单向推送，
   * 不是 invoke）。背景：引擎侧 60s/1d/3d/7d 的周期扫描产出新提案后，客户端此前**毫无感知**——
   * 列表只在「进页挂载 / 写操作后 / 引擎 ready 预热」三个时机拉，工坊页开着也停在旧快照上
   * （2026-10-31 17:30 引擎扫出 idiom 提案、界面零刷新的真机现场）。主进程本来就在收
   * cron 事件（openclawRuntimeAdapter 的 gateway event 分支），这里只把它接出来。
   */
  HistoryScanFinished: 'skillWorkshop:historyScanFinished',
  GetSettings: 'skillWorkshop:getSettings',
  SetSettings: 'skillWorkshop:setSettings',
} as const;

/**
 * 【2026-12-04】扫描完成事件的载荷：本次扫描的增量（方案 A）。
 *
 * 背景：此前事件不带扫描结果，客户端收到后无从分辨「审了 20 个会话出了 3 条提案」和
 * 「没有候选、什么都没做」，只能每次都刷新提案列表。测试机上 13 个工作区各有一个扫描
 * 任务、1 分钟周期，平均每 4~5 秒「完成」一次，列表接口一天被打了 466 次（90 分位 15 秒），
 * 待处理列表一直在转圈。
 *
 * 三个数由引擎在完成事件里给出（见引擎 `CronEvent.skillHistoryScan`）：
 * - `reviewedSessions`：本次审阅的会话数（所有工作区之和）；
 * - `ideasFound`：本次产出的提案数（所有工作区之和）；
 * - `scannedWorkspaces`：本次真正执行了扫描的工作区数。
 *
 * **字段缺失 = 未知**：引擎版本较旧、执行失败、或事件不带结果时，这三个数不存在。
 * 这种情况必须按「需要刷新」处理，宁可多刷一次也不能漏掉真实的变化。
 */
export type SkillHistoryScanFinishedPayload = {
  agentId?: string;
  reviewedSessions?: number;
  ideasFound?: number;
  scannedWorkspaces?: number;
};

/**
 * 这次扫描完成要不要刷新提案列表与「已审阅」统计。
 *
 * 只有当引擎明确报告「这次什么都没做」（三个数都是 0）时才返回 false —— 空转扫描
 * 不消耗模型额度、不产生提案，列表和统计都不会变，刷新只是白白给引擎加一次请求。
 * 任一数字缺失或非数字 ⇒ 未知 ⇒ 刷新。
 */
export function shouldRefreshAfterHistoryScan(
  payload: SkillHistoryScanFinishedPayload | null | undefined,
): boolean {
  if (!payload) return true;
  const { reviewedSessions, ideasFound, scannedWorkspaces } = payload;
  if (
    typeof reviewedSessions !== 'number'
    || typeof ideasFound !== 'number'
    || typeof scannedWorkspaces !== 'number'
  ) {
    return true;
  }
  if (!Number.isFinite(reviewedSessions) || !Number.isFinite(ideasFound) || !Number.isFinite(scannedWorkspaces)) {
    return true;
  }
  return reviewedSessions > 0 || ideasFound > 0 || scannedWorkspaces > 0;
}

/**
 * 提案状态。五处定义等价（引擎类型 / SQLite CHECK / 落盘 zod / 协议 typebox / 前端 union），
 * 我们跟随协议层。
 */
export type SkillProposalStatus = 'pending' | 'applied' | 'rejected' | 'quarantined' | 'stale';

export const SKILL_PROPOSAL_STATUS_LABEL: Record<SkillProposalStatus, string> = {
  pending: '待处理',
  applied: '已应用',
  rejected: '已拒绝',
  quarantined: '已隔离',
  stale: '已过时',
};

/**
 * 扫描门控状态，与上面的提案状态是两个不同枚举，别混。
 * quarantined 表示 apply 前重跑扫描没过（安全扫描失败），由引擎侧写入。
 */
export type SkillProposalScanState = 'pending' | 'clean' | 'failed' | 'quarantined';

export type SkillProposalKind = 'create' | 'update';

export interface SkillProposalSupportFile {
  path: string;
  sizeBytes: number;
  hash: string;
  targetExisted?: boolean;
  targetContentHash?: string;
}

export interface SkillProposalTarget {
  skillName: string;
  skillKey: string;
  skillDir: string;
  skillFile: string;
  source?: string;
  currentContentHash?: string;
}

export interface SkillProposalScanFinding {
  ruleId: string;
  severity: 'info' | 'warn' | 'critical';
  file: string;
  line: number;
  message: string;
  evidence: string;
}

export interface SkillProposalScan {
  state: SkillProposalScanState;
  scannedAt: string;
  critical: number;
  warn: number;
  info: number;
  findings: SkillProposalScanFinding[];
}

export interface SkillProposalEvaluationOutcome {
  pluginId: string;
  pluginVersion?: string;
  evaluatorId: string;
  status: 'completed' | 'skipped' | 'error';
  result?: {
    summary?: string;
    evaluatorVersion?: string;
    mode?: string;
    decision?: 'pass' | 'revise' | 'block';
    decisionReason?: string;
  };
  error?: string;
}

export interface SkillProposalEvaluation {
  id: string;
  proposedVersion: string;
  revisionHash: string;
  trigger: 'manual' | 'apply';
  startedAt: string;
  completedAt: string;
  correlationId?: string;
  targetTreeSha256?: string;
  outcomes: SkillProposalEvaluationOutcome[];
}

/** 「本次已优化 N 个维度」的数据来源，挂在提案记录的 `optimizedDimensions` 上。 */
export interface SkillProposalOptimizedDimensions {
  /** 显示在界面上的数字：有变化的维度个数；一个都没变时为 3。 */
  count: number;
  /** 进化前后分数有变化的维度个数（分数升高、降低都算）。 */
  changedCount: number;
  /** 进化前注入提示词的 3 个维度（得分最低的 3 个），如 ['dim3', 'dim4', 'dim9']。 */
  hintedDimensions: string[];
  /** 进化前后分数有变化的维度，如 ['dim3']。 */
  changedDimensions: string[];
  /** 进化前各维度分数，键为维度名（dim1…dim9）。 */
  baselineScores: Record<string, number>;
  /** 进化后各维度分数。 */
  candidateScores: Record<string, number>;
}

/** 提案完整记录，apply / reject / evaluate 的返回主体。 */
export interface SkillProposalRecord {  id: string;
  kind: SkillProposalKind;
  status: SkillProposalStatus;
  title: string;
  description: string;
  createdAt: string;
  updatedAt: string;
  origin?: {
    agentId?: string;
    sessionKey?: string;
    runId?: string;
    messageId?: string;
  };
  proposedVersion: string;
  draftFile: string;
  draftHash: string;
  supportFiles?: SkillProposalSupportFile[];
  target: SkillProposalTarget;
  scan: SkillProposalScan;
  evaluation?: SkillProposalEvaluation;
  goal?: string;
  evidence?: string;
  /**
   * 【2026-12-04 算法定案】「本次已优化 N 个维度」的数据来源。
   * 引擎在提案写入时对「提案正文」和「磁盘上的 SKILL.md」各评一次 8 维分，
   * 取前后分数有变化的维度个数作为 `count`（一个都没变则为 3）。
   * 算不出来时没有这个字段：「新建技能」类提案（没有旧版本可比）、评分出错。
   * 上线前就已存在的旧提案，由引擎在读取时按需计算并带上（不写回记录）。
   * 与引擎侧 `SkillProposalOptimizedDimensions`（rubric-compare-evaluator.ts）同结构。
   */
  optimizedDimensions?: SkillProposalOptimizedDimensions;
  appliedAt?: string;
  rejectedAt?: string;
  quarantinedAt?: string;
  staleAt?: string;
  /** 状态原因。stale 的「目标技能已变更」、quarantined 的「扫描失败」都写在这里。 */
  statusReason?: string;
}

/** list 返回的轻量条目，不含正文。 */
export interface SkillProposalManifestEntry {
  id: string;
  kind: SkillProposalKind;
  status: SkillProposalStatus;
  title: string;
  description: string;
  skillName: string;
  skillKey: string;
  createdAt: string;
  updatedAt: string;
  scanState: SkillProposalScanState;
  /** 引擎类型有、协议 schema 没有的溢出字段，防御性保留为可选 */
  workspaceMismatch?: true;
  degradedState?: 'draft-missing';
}

export interface SkillProposalListResult {
  schema: string;
  updatedAt: string;
  proposals: SkillProposalManifestEntry[];
}

/**
 * 1127：回退链摘要（引擎详情附带）。前端点「回退上一版」前的**唯一判据来源**：
 * 有 previous ⇒ 弹确认窗（文案的版本号取 active.version / previous.version）；
 * 没有 ⇒ 最后一版，不弹确认窗，交给引擎 ⇒ 插画提示。
 *
 * 口径与引擎 rollbackSkillVersion 同一套（活跃版本 = 链上最后一条未回退的行）。
 * 此前前端拿界面清单推断，但清单做过 dedupeProposals（每技能只留最新一条已采纳），
 * 旧版本不在清单里 ⇒ 误判最后一版 ⇒ 绕过确认窗真把版本退掉（1127 现场）。
 */
export interface SkillProposalRollbackChainSummary {
  /** 整条链，按 sequence 升序（旧 → 新）。 */
  entries: {
    sequence: number;
    proposalId: string;
    /** 对应提案的 proposedVersion（提案记录缺失时省略）。 */
    version?: string;
    appliedAt: string | null;
    rolledBackAt: string | null;
  }[];
  /** 当前活跃版本（最后一条未回退的）；整条链都已回退时省略。 */
  active?: { sequence: number; proposalId: string; version?: string };
  /** 活跃版本在链上的前一条；活跃版本已是第一条时省略。 */
  previous?: { sequence: number; proposalId: string; version?: string };
  /**
   * 1128（产品口径）：能不能退。引擎按回退时的同一套闸判定（有活跃版本 /
   * 30 天窗口内 / 有快照）。**前端只认这一个字段**：
   * true ⇒ 弹确认窗；false ⇒ 弹「该技能暂无可回退的版本」。
   * 回退只有这两种表现，不允许「不弹窗、直接回退」。
   */
  canRollback: boolean;
  /**
   * 退回去的是哪一版（canRollback=true 时才有）：
   * - 前面有链记录 ⇒ version = 前一条的真实版本号；
   * - 活跃版本是链上第一条但有快照（市场自带技能的首次进化）⇒ 退回初始内容，
   *   isInitial=true、不带 version。
   */
  target?: { sequence: number; proposalId: string; version?: string; isInitial: boolean };
}

/**
 * 【2026-12-07 产品口径】详情接口附带的「技能当前状态」（引擎 `currentSkill`）。
 *
 * 回退只恢复磁盘上的 SKILL.md，不改提案记录（状态仍是 applied、版本号与草稿不变）。
 * 回退后界面据此把详情显示成**技能当前的样子**，否则与回退前一字不差。
 * - `rolledBack`：这条提案对应的那一版是否已被回退；
 * - `currentContent`：磁盘上当前的 SKILL.md；
 * - `activeVersion`：当前生效的版本号；退回初始内容时没有。
 * 旧引擎不带这个字段 ⇒ 界面照原样显示提案内容。
 */
export interface SkillProposalCurrentSkillState {
  rolledBack: boolean;
  currentContent?: string;
  activeVersion?: string;
}

export interface SkillProposalInspectResult {
  record: SkillProposalRecord;
  /**
   * 乐观锁用的哈希。引擎 inspect 必给，但协议 schema 标为可选、前端历史上按 null 处理，
   * 所以这里也按可选收——拿不到就不发写请求，别拿 undefined 去撞乐观锁。
   */
  revisionHash?: string;
  content: string;
  supportFiles?: { path: string; content: string }[];
  /** 1127：回退链摘要；旧引擎 / 链读不到时省略。 */
  rollbackChain?: SkillProposalRollbackChainSummary;
  /** 【2026-12-07】技能当前状态；没有链记录 / 旧引擎时省略。 */
  currentSkill?: SkillProposalCurrentSkillState;
}

export interface SkillProposalApplyResult {
  record: SkillProposalRecord;
  targetSkillFile: string;
}

/**
 * 【2026-11-18 自进化 S4】回退结果。ok = 磁盘已恢复上一版（restoredSequence =
 * 被退掉的链序号）；skipped = 闸拦下（reason：无链/超 30 天窗口/无快照等），磁盘未动。
 *
 * 【2026-11-25 回退口径】ok 可带 restoredVersion（如 'v2'，与看板卡片外显的
 * record.proposedVersion 同口径）⇒ 前端弹「已经回退至 V2.0 版本」。
 *
 * 【2026-11-25c】撤销/不采纳线已按产品口径删除：最后一个版本（链空/无快照）
 * 回退维持原版 skipped 灰提示（「该技能还没有可回退的历史版本」等），不做
 * 撤销、不删技能、提案状态不变。此前的 revoked/revokeKind/needsConfirm
 * 字段已随之移除。
 */
export interface SkillProposalRollbackResult {
  status: 'ok' | 'skipped';
  reason?: string;
  restoredSequence?: number;
  restoredVersion?: string;
  targetSkillFile: string;
}

/**
 * 【2026-11-18 自进化 S5】市场融合结果。ok = mergedContent（融合后 SKILL.md 全文，
 * 引擎已剥围栏、frontmatter 三道闸过）；error = 融合失败原文（客户端直接弹）。
 */
export interface SkillProposalMergeMarketResult {
  status: 'ok' | 'error';
  mergedContent?: string;
  error?: string;
  revisedProposalId?: string;
}

export interface SkillProposalEvaluateResult {
  record: SkillProposalRecord;
  evaluation: SkillProposalEvaluation;
}

export interface SkillProposalRequestRevisionResult {
  runId: string;
  status: 'started' | 'in_flight' | 'ok' | 'timeout' | 'error';
}

/** historyStatus 与 historyScan 返回同一个结构。 */
export interface SkillHistoryScanResult {
  schema: string;
  hasScanned: boolean;
  /** 累计已审阅会话数 */
  reviewedSessions: number;
  /** 累计已找到创意数 */
  ideasFound: number;
  hasMore: boolean;
  lastScanReviewed: number;
  lastScanIdeas: number;
  lastScanAt?: string;
  oldestReviewedAt?: string;
  newestReviewedAt?: string;
}

/**
 * 自主进化开关。引擎侧 skills.workshop.autonomous.mode 只有三态，界面上是一个开关，
 * 这里显式记录映射，避免以后有人以为是布尔透传：
 *   开 → propose（生成待处理提案，走人工审核）
 *   关 → off（完全不自主捕获）
 * auto（提案经扫描门控后自动 apply）本产品不暴露，因为界面上有审核队列，语义冲突。
 */
export type SkillWorkshopAutonomousMode = 'off' | 'propose' | 'auto';

export const SKILL_WORKSHOP_AUTONOMOUS_ENABLED_MODE: SkillWorkshopAutonomousMode = 'propose';
export const SKILL_WORKSHOP_AUTONOMOUS_DISABLED_MODE: SkillWorkshopAutonomousMode = 'off';

/**
 * 自动扫描历史会话的间隔天数，界面上是顶栏那个「1天 ⌄」。
 *
 * ⚠️ **2026-10-26：这才是「扫不扫」的开关，`autonomousEnabled` 不是。** 引擎侧
 * `skills.workshop.autonomous` 是两个独立字段：
 *   · `mode`（= 本文件的 autonomousEnabled）只管**扫出来的提案是待审还是自动应用**；
 *   · `historyScanIntervalDays` 才是**唯一的扫描开关**（引擎 `history-scan-cron.ts` 原话：
 *     "The interval is the only switch"），**0 = 不扫**，此时 `resolveSkillHistoryScanMonitorSpecs`
 *     直接 `return []`，连 cron job 都不会排（还会把已有的清理掉）。
 * 所以只发 mode 不发这个字段 = 引擎读到默认 0 = **永远不扫** —— 界面永远停在「尚未扫描」、
 * 「已审阅 0 个会话」。这正是测试反馈「开了自主进化也检测不到任何技能」的根因。
 * 引擎 schema 收 0-30，**允许小数**（2026-10-31 放宽：当时为了 1/5/10 分钟调试档位
 * 把「整数天」放开，调试档位于 2026-11-01 连同调试条删除，但放宽保留；
 * 11-02、11-22 两度恢复用于测试，2026-11-28 再次删除）。
 * 【2026-11-30 第三次恢复，口径换成 1/3/5 分钟】用户原话：「把之前我们技能自己进化的
 * 测试功能加回来，就是1，3，5分钟扫描周期的」—— 自进化扫描的线上问题（Intel Mac
 * 1.2.0：过杆技能扫不出来）排查耗时一下午，根因之一就是「1 天档最坏要等近 24 小时
 * 才轮到定时扫描」，没法快速复现。分钟档让测试能在几分钟内看到定时扫描的结果。
 * ⚠️ 这次是**长驻**的测试档位，不是用完即删：前两次都是「恢复 → 测完删」，
 *    下次再出问题又得重新加一遍。要下线请连同 coworkStore 的 parse 一起改。
 * 界面上给的是 1/3/5 分钟 + 1/3/7 天。
 */
export const SKILL_WORKSHOP_SCAN_INTERVAL_MINUTE_OPTIONS = [1, 3, 5] as const;
/** 一天的分钟数：分钟档换算成「天」落同一个字段（引擎侧字段单位是天）。 */
const MINUTES_PER_DAY = 24 * 60;
/**
 * 默认扫描周期：**1 天**。
 *
 * ⚠️ 必须单独定义，不能拿档位列表的 `[0]` 当默认 —— 1130 加回分钟档后列表第一项是
 * 「1 分钟」，拿它当默认等于把所有用户的默认扫描频率从 1 天改成 1 分钟。
 */
export const DEFAULT_SKILL_WORKSHOP_SCAN_INTERVAL_DAYS = 1;
/**
 * 完整的档位列表（天）：分钟档在前（从短到长），再接天档。
 * 分钟档落的是小数天（`分钟数 / 1440`），与天档同一个字段、同一条下发链路。
 */
export const SKILL_WORKSHOP_SCAN_INTERVAL_DAY_OPTIONS: readonly number[] = [
  ...SKILL_WORKSHOP_SCAN_INTERVAL_MINUTE_OPTIONS.map((minutes) => minutes / MINUTES_PER_DAY),
  1,
  3,
  7,
];

/**
 * 扫描周期（天）→ 界面文案。**天档原样、不足一天换成时/分**。
 *
 * ⚠️ 两点都踩过：
 *   · 不能 `days === 档位` 反查预置列表 —— 引擎侧合法范围是 0-30 的**任意数**，
 *     库里出现 0.5 / 2.5 这类值时反查会落成空串；
 *   · 小数天换算分钟必须 `Math.round`：`1 / 1440 * 1440` 在 IEEE754 下是
 *     **0.9999999999999999**，不取整界面上会冒出「2分钟」。
 *
 * 调试分钟档已删（2026-11-01 / 2026-11-28），但小数天依旧合法；若有人把值设成 0.5 天，
 * 显示 `12小时` 而不是 `720分钟`。days > 0 的分钟/小时换算仍用 24*60。
 */
export const formatScanIntervalDays = (days: number): string => {
  if (!Number.isFinite(days) || days <= 0) return '0天（不扫）';
  if (days >= 1) return `${days}天`;
  const minutes = Math.round(days * (24 * 60));
  if (minutes < 60) return `${minutes}分钟`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest === 0 ? `${hours}小时` : `${hours}小时${rest}分钟`;
};

export interface SkillWorkshopSettings {
  autonomousEnabled: boolean;
  /** 见 SKILL_WORKSHOP_SCAN_INTERVAL_DAY_OPTIONS。0 = 不扫（关掉自主进化时下发 0）。 */
  scanIntervalDays: number;
  /**
   * 「上一次关闭自主进化的时刻」（ISO 字符串，从未关闭过 = 空字符串）。
   *
   * 2026-10-31 需求方口径：进化工坊要能直接看到这个时刻，用来测「长时间开启关闭」。
   * 由主进程 `coworkStore.setConfig` 在开关**由开变关**的那一刻写入（重复写关态不刷新）。
   * **只读，不参与任何下发或判定**——渲染层只拿去显示。
   */
  lastDisabledAt: string;
}

/**
 * 乐观锁冲突的判据。引擎在 details.code 里给 SKILL_PROPOSAL_REVISION_CHANGED，
 * 并附 expected/current 两个哈希；message 文本本身不可靠，别按文案匹配。
 */
export const SKILL_PROPOSAL_REVISION_CHANGED_CODE = 'SKILL_PROPOSAL_REVISION_CHANGED';

export interface SkillProposalRevisionChangedDetails {
  code: typeof SKILL_PROPOSAL_REVISION_CHANGED_CODE;
  expectedRevisionHash?: string;
  currentRevisionHash?: string;
}

/** 所有 workshop IPC 的统一返回外壳。 */
export interface SkillWorkshopIpcResponse<T> {
  success: boolean;
  data?: T;
  error?: string;
  /** 引擎错误码，如 INVALID_REQUEST；乐观锁冲突时为 SKILL_PROPOSAL_REVISION_CHANGED */
  code?: string;
  /** 引擎就绪闸拦下来的情形，渲染层据此提示「引擎未就绪」而不是「操作失败」 */
  engineNotReady?: boolean;
}