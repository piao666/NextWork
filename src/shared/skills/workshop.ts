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

/** 提案完整记录，apply / reject / evaluate 的返回主体。 */
export interface SkillProposalRecord {
  id: string;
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

export interface SkillProposalInspectResult {
  record: SkillProposalRecord;
  /**
   * 乐观锁用的哈希。引擎 inspect 必给，但协议 schema 标为可选、前端历史上按 null 处理，
   * 所以这里也按可选收——拿不到就不发写请求，别拿 undefined 去撞乐观锁。
   */
  revisionHash?: string;
  content: string;
  supportFiles?: { path: string; content: string }[];
}

export interface SkillProposalApplyResult {
  record: SkillProposalRecord;
  targetSkillFile: string;
}

/**
 * 【2026-11-18 自进化 S4】回退结果。ok = 磁盘已恢复上一版（restoredSequence =
 * 被退掉的链序号）；skipped = 闸拦下（reason：无链/超 30 天窗口/无快照等），磁盘未动。
 *
 * 【2026-11-25 回退口径】ok 附带两个新字段：
 * - restoredVersion：回退后生效版本的标签（如 'v2'，与看板卡片外显的
 *   record.proposedVersion 同口径）⇒ 前端弹「已经回退至 V2.0 版本」；
 * - revoked：撤销语义 —— 这次进化被整体作废（首次进化）。create = 删除这次
 *   进化新建的技能，update = 恢复进化前内容 ⇒ 前端弹「已撤销这次进化」。
 *
 * 【2026-11-25 撤销确认（用户口径）】撤销路线（最后一个版本）两段式：首次请求
 * 不带 confirmRevoke 时遇到撤销场景返回 needsConfirm——磁盘与提案状态原封不动，
 * 前端弹确认框「当前已是最后一个版本」，用户确认后带 confirmRevoke: true
 * 重发才真执行。revokeKind 区分文案（create 删技能 / update 恢复进化前）。
 */
export interface SkillProposalRollbackResult {
  status: 'ok' | 'skipped' | 'needsConfirm';
  reason?: string;
  restoredSequence?: number;
  restoredVersion?: string;
  revoked?: boolean;
  revokeKind?: 'create' | 'update';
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
 * 引擎 schema 收 0-30，**允许小数**（2026-10-31 放宽，见下）。
 * 界面上给的天档是 1/3/7 天，另有 1/5/10 分钟的**测试档位**。
 */
export const SKILL_WORKSHOP_SCAN_INTERVAL_DAY_OPTIONS = [1, 3, 7] as const;

/**
 * 【2026-10-31】**1/5/10 分钟的测试档位**（需求方原话：「要写一个 3，5，10 分钟的测试扫描时间，
 * 用来测长时间技能开启关闭的功能」，随后又追加「把 3 分钟改成 1 分钟，我着急要」）。
 *
 * 它是一个一次性调试功能，将来会连同 `WorkshopView` 里那块调试面板一起删掉，
 * 所以**不加任何环境 / testMode 门槛**（需求方明确：「普通用户要能看到」）。
 *
 * 落地方式：仍然用**同一个** `skills.workshop.autonomous.historyScanIntervalDays` 字段，
 * 只是把分钟换算成**小数天**（1 分钟 = 1/1440 ≈ 0.000694 天）。为此引擎侧把
 * `historyScanIntervalDays` 从「整数天」放开成「0-30 之间的任意数」，并把 5 处
 * `< 1` / `Math.trunc` / `.int()` 的「不足一天 = 关闭」判定统一改成「只有 0 = 关闭」。
 *
 * ⚠️ 换算回来时**不能用 `Number.parseInt`**（`parseInt('0.000694')` = 0 = 关闭，
 * 且这个错位是无声的），必须 `Number()`。
 */
export const SKILL_WORKSHOP_SCAN_INTERVAL_MINUTE_OPTIONS = [1, 5, 10] as const;

/** 一天的分钟数。分钟档 ↔ 天档的唯一换算基数。 */
export const MINUTES_PER_DAY = 24 * 60;

/** 分钟 → 天数（写进 `historyScanIntervalDays` 的值）。 */
export const minutesToScanIntervalDays = (minutes: number): number => minutes / MINUTES_PER_DAY;

/**
 * 天数 → 分钟（只对分钟档有意义的取整；天档用不到）。
 * 用于界面判断「当前值是不是某个分钟档」以及调试面板的展示。
 */
export const scanIntervalDaysToMinutes = (days: number): number => Math.round(days * MINUTES_PER_DAY);

/**
 * 扫描周期（天）→ 界面文案。**天档原样、不足一天换成时/分**。
 *
 * ⚠️ 两点都踩过：
 *   · 不能 `days === 档位` 反查预置列表 —— 引擎侧合法范围是 0-30 的**任意数**，
 *     库里出现 0.5 / 2.5 这类值时反查会落成空串；
 *   · 分钟档是 `分钟数 / 1440`，`1 / 1440 * 1440` 在 IEEE754 下是 **0.9999999999999999**，
 *     必须 `Math.round`，否则界面上会冒出「2分钟」。
 *
 * 「10 分钟档」显示成 `10分钟`；若有人把值设成 0.5 天，显示 `12小时` 而不是 `720分钟`。
 */
export const formatScanIntervalDays = (days: number): string => {
  if (!Number.isFinite(days) || days <= 0) return '0天（不扫）';
  if (days >= 1) return `${days}天`;
  const minutes = Math.round(days * MINUTES_PER_DAY);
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