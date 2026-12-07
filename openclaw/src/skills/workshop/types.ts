// Workshop types define generated skill draft, policy, and config contracts.
import type { OpenClawConfig } from "../../config/types.openclaw.js";
import type { PluginHookSkillProposalEvaluationOutcome } from "../../plugins/hook-types.js";
import type { SkillScanFinding } from "../security/scanner.js";
import type { SkillCollectionReconcileContext } from "./collection-contracts.js";
import type { SkillProposalOptimizedDimensions } from "./rubric-compare-evaluator.js";

/** Schema id for persisted skill workshop proposal records. */
export const SKILL_WORKSHOP_SCHEMA = "openclaw.skill-workshop.proposal.v1" as const;
export const SKILL_WORKSHOP_MANIFEST_SCHEMA =
  "openclaw.skill-workshop.proposals-manifest.v1" as const;
export const SKILL_WORKSHOP_ROLLBACK_SCHEMA = "openclaw.skill-workshop.rollback.v1" as const;
export const MAX_SKILL_PROPOSAL_ORIGIN_RUN_IDS = 4096;

type SkillProposalKind = "create" | "update";
export type SkillProposalStatus = "pending" | "applied" | "rejected" | "quarantined" | "stale";
type SkillProposalScannerState = "pending" | "clean" | "failed" | "quarantined";
type SkillProposalSource = "skill-workshop" | "cli" | "gateway";
type SkillProposalEvaluationTrigger = "manual" | "apply";
export type SkillProposalEventType =
  | "created"
  | "revised"
  | "evaluation_completed"
  | "applied"
  | "rejected"
  | "quarantined"
  | "stale";

export type SkillProposalEvaluation = {
  id: string;
  proposedVersion: string;
  revisionHash: string;
  trigger: SkillProposalEvaluationTrigger;
  startedAt: string;
  completedAt: string;
  correlationId?: string;
  targetTreeSha256?: string;
  outcomes: PluginHookSkillProposalEvaluationOutcome[];
};

export type SkillProposalEventActor = {
  type: "agent" | "gateway" | "plugin" | "system";
  id?: string;
};

export type SkillProposalEvent = {
  sequence: number;
  eventId: string;
  proposalId: string;
  proposedVersion: string;
  revisionHash: string;
  type: SkillProposalEventType;
  occurredAt: string;
  actor: SkillProposalEventActor;
  correlationId?: string;
  payload?: Record<string, string | number | boolean | null>;
  evaluation?: SkillProposalEvaluation;
};

export type SkillProposalOrigin = {
  agentId?: string;
  sessionKey?: string;
  runId?: string;
  messageId?: string;
};

export type SkillWorkshopPreparedPatch = {
  skillFile: string;
  contentHash: string;
  oldString: string;
};

/** Run-scoped budget shared by every workshop tool instance created across runner retries. */
export type SkillWorkshopProposalMutationBudget = {
  remaining: number;
  /** Distinct proposal records successfully mutated by this run. */
  completed?: number;
  /** Successful persisted mutation calls, including repeated revisions. */
  successfulMutations?: number;
  /** Failed or incompletely checkpointed reservations in the current model run. */
  failedMutations?: number;
  /**
   * 2026-11-07：本 run 里被**模型自己就能改对**的校验拒掉的 mutation 次数。
   *
   * 历史扫描改成「只更新不新建」后，能进到写提案这一步的路径只剩 `update`（要先 read、
   * 不超读预算、且不能撞已有 pending）和 `revise`（要求有同名 pending），两条都带硬门槛。
   * 这些门槛拒绝（同名 pending 已存在 / revise 找不到待修订提案 / 修订没给字段 / patch
   * 引文对不上）都不需要人处理，模型换个动作、补个字段、重新 read 就能过。
   *
   * 把它们和「提案真的没能保存」（磁盘/数据库/配额）混在一档，就会出现
   * 「扫描未完成：有提案没能保存」这种整批白跑的假故障 —— 现场反馈的正是这条。
   * ⇒ 单独计数，不参与 `resolveSkillHistoryScanReviewOutcome` 的判死（只看 failedMutations）。
   */
  rejectedMutations?: number;
  /** Run-local identity set used to keep idea counts distinct. */
  mutatedProposalIds?: Set<string>;
  /** Content hash per live skill read this run; autonomous updates require a matching receipt. */
  readSkillHashes?: Map<string, string>;
  /** Single-use exact-span patch authority prepared from authoritative live content. */
  preparedSkillPatches?: Map<string, SkillWorkshopPreparedPatch>;
};

export type SkillWorkshopProposalReviewProgress = {
  proposalIds: string[];
  remaining: number;
  successfulMutations: number;
};

/** Shared completion latch for proposal-only reviewers that require a durable final checkpoint. */
export type SkillWorkshopProposalReviewCompletion = {
  activeMutations?: Set<Promise<void>>;
  completed: boolean;
  complete: () => Promise<void>;
  phase?: "open" | "completing" | "completed";
  recordProgress?: (progress: SkillWorkshopProposalReviewProgress) => Promise<void>;
};

/** Exact proposal revision an operator reviewed before requesting an agent-authored revision. */
export type SkillWorkshopProposalRevisionConstraint = {
  readonly agentId: string;
  readonly workspaceDir: string;
  readonly proposalId: string;
  readonly expectedRevisionHash: string;
};

export type SkillWorkshopRunOptions = {
  env?: NodeJS.ProcessEnv;
  proposalOnly?: boolean;
  updateProposals?: boolean;
  /** 2026-10-30：这条 run 只做更新、不做新建（历史扫描专用，见 resolveProposalOnlyActions）。 */
  denyCreate?: boolean;
  autonomousCapture?: boolean;
  origin?: SkillProposalOrigin;
  proposalMutationBudget?: SkillWorkshopProposalMutationBudget;
  proposalReviewCompletion?: SkillWorkshopProposalReviewCompletion;
  collectionReconcile?: SkillCollectionReconcileContext;
  proposalRevision?: SkillWorkshopProposalRevisionConstraint;
};

export type SkillProposalScan = {
  state: SkillProposalScannerState;
  scannedAt: string;
  critical: number;
  warn: number;
  info: number;
  findings: SkillScanFinding[];
};

type SkillProposalTarget = {
  skillName: string;
  skillKey: string;
  skillDir: string;
  skillFile: string;
  source?: string;
  currentContentHash?: string;
};

export type SkillProposalSupportFile = {
  path: string;
  sizeBytes: number;
  hash: string;
  targetExisted?: boolean;
  targetContentHash?: string;
};

export type PreparedSkillProposalSupportFile = SkillProposalSupportFile & { content: string };

export type SkillProposalDraftFile = "PROPOSAL.md" | `generations/${string}/PROPOSAL.md`;

export type SkillProposalRecord = {
  schema: typeof SKILL_WORKSHOP_SCHEMA;
  id: string;
  kind: SkillProposalKind;
  status: SkillProposalStatus;
  title: string;
  description: string;
  createdAt: string;
  updatedAt: string;
  createdBy: SkillProposalSource;
  /** True only for proposals created by autonomous correction or experience capture. */
  autonomousCapture?: true;
  origin?: SkillProposalOrigin;
  /** Immutable run attribution used to recover interrupted proposal-only reviews. */
  originRunIds?: string[];
  /** Durable mutation counts keyed by run id for bounded interrupted-run recovery. */
  originRunMutationCounts?: Record<string, number>;
  proposedVersion: string;
  draftFile: SkillProposalDraftFile;
  draftHash: string;
  supportFiles?: SkillProposalSupportFile[];
  target: SkillProposalTarget;
  scan: SkillProposalScan;
  evaluation?: SkillProposalEvaluation;
  goal?: string;
  evidence?: string;
  /**
   * 【2026-12-04 算法定案】「本次已优化 N 个维度」的数据来源：提案写入时对
   * 「提案正文」与「磁盘上当前的 SKILL.md」各跑一次 8 维静态评分，取前后分数有变化的
   * 维度个数（一个都没变则为 3）。算不出来时不带这个字段（create 型没有 baseline / 评分降级）。
   * 计算见 rubric-compare-evaluator 的 computeOptimizedDimensionsForProposal。
   */
  optimizedDimensions?: SkillProposalOptimizedDimensions;
  appliedAt?: string;
  rejectedAt?: string;
  quarantinedAt?: string;
  staleAt?: string;
  statusReason?: string;
};

export type SkillProposalManifestEntry = {
  id: string;
  kind: SkillProposalKind;
  status: SkillProposalStatus;
  title: string;
  description: string;
  skillName: string;
  skillKey: string;
  createdAt: string;
  updatedAt: string;
  scanState: SkillProposalScannerState;
  /** The proposal remains bound to an earlier workspace for this agent. */
  workspaceMismatch?: true;
  /** The durable proposal body is unavailable; metadata remains inspectable in list output. */
  degradedState?: "draft-missing";
};

export type SkillProposalManifest = {
  schema: typeof SKILL_WORKSHOP_MANIFEST_SCHEMA;
  updatedAt: string;
  proposals: SkillProposalManifestEntry[];
};

export type SkillProposalRollback = {
  schema: typeof SKILL_WORKSHOP_ROLLBACK_SCHEMA;
  proposalId: string;
  writtenAt: string;
  targetSkillFile: string;
  action: "create" | "update";
  previousContentHash?: string;
  previousContent?: string;
  supportFiles?: Array<{
    path: string;
    existed: boolean;
    previousContentHash?: string;
    previousContent?: string;
  }>;
};

export type SkillProposalSupportFileInput = {
  path: string;
  content: string;
};

export type SkillProposalCreateInput = {
  workspaceDir: string;
  agentId?: string;
  eventActor?: SkillProposalEventActor;
  config?: OpenClawConfig;
  env?: NodeJS.ProcessEnv;
  name: string;
  description: string;
  content: string;
  supportFiles?: SkillProposalSupportFileInput[];
  createdBy?: SkillProposalSource;
  autonomousCapture?: boolean;
  origin?: SkillProposalOrigin;
  goal?: string;
  evidence?: string;
};

export type SkillProposalUpdateInput = {
  workspaceDir: string;
  agentId?: string;
  eventActor?: SkillProposalEventActor;
  config?: OpenClawConfig;
  env?: NodeJS.ProcessEnv;
  skillName: string;
  description?: string;
  /** Complete replacement body. Exactly one of content or composePatch is required. */
  content?: string;
  /**
   * Targeted find-and-replace composed onto the live body inside the same read that
   * hash-binds the proposal. An empty oldString appends newString to the end.
   */
  composePatch?: { oldString: string; newString: string };
  /** Refuse composition when the service's own read hashes differently (reviewer receipt). */
  expectedCurrentContentHash?: string;
  supportFiles?: SkillProposalSupportFileInput[];
  createdBy?: SkillProposalSource;
  autonomousCapture?: boolean;
  origin?: SkillProposalOrigin;
  goal?: string;
  evidence?: string;
};

export type SkillProposalReviseInput = {
  workspaceDir: string;
  agentId?: string;
  eventActor?: SkillProposalEventActor;
  config?: OpenClawConfig;
  env?: NodeJS.ProcessEnv;
  proposalId: string;
  expectedRevisionHash?: string;
  correlationId?: string;
  content?: string;
  supportFiles?: SkillProposalSupportFileInput[];
  description?: string;
  origin?: SkillProposalOrigin;
  goal?: string;
  evidence?: string;
};

export type SkillProposalActionInput = {
  workspaceDir: string;
  agentId?: string;
  eventActor?: SkillProposalEventActor;
  config?: OpenClawConfig;
  env?: NodeJS.ProcessEnv;
  proposalId: string;
  expectedRevisionHash?: string;
  correlationId?: string;
  reason?: string;
};

export type SkillProposalEvaluateInput = {
  workspaceDir: string;
  agentId?: string;
  eventActor?: SkillProposalEventActor;
  env?: NodeJS.ProcessEnv;
  proposalId: string;
  expectedRevisionHash?: string;
  correlationId?: string;
  trigger?: SkillProposalEvaluationTrigger;
};

export type SkillProposalEventsListInput = {
  workspaceDir?: string;
  agentId?: string;
  env?: NodeJS.ProcessEnv;
  proposalId?: string;
  afterSequence?: number;
  limit?: number;
};

export type SkillProposalEventsListResult = {
  events: SkillProposalEvent[];
  nextSequence?: number;
};

/**
 * 1127：回退链摘要（详情接口附带）。前端点「回退上一版」前据此判断
 * 「有没有上一版、上一版是哪个版本」，口径与 rollbackSkillVersion **完全同一套**：
 * 活跃版本 = 链上最后一条未回退的行；有上一版 = 活跃版本不是链上第一条。
 *
 * 为什么要引擎给：前端此前拿界面清单推断（同技能有没有更早的已采纳提案），
 * 但清单在渲染层做过 dedupeProposals —— 每个技能只留最新一条已采纳提案，
 * 旧版本（v3）被滤掉。结果是「前端说没有上一版、引擎的链里明明有」，
 * 点回退直接绕过确认窗把版本退掉（1127 现场）。
 */
export type SkillProposalRollbackChainSummary = {
  /** 整条链，按 sequence 升序（旧 → 新）。 */
  entries: Array<{
    sequence: number;
    proposalId: string;
    /** 对应提案的 proposedVersion（提案记录缺失时省略）。 */
    version?: string;
    appliedAt: string | null;
    rolledBackAt: string | null;
  }>;
  /** 当前活跃版本（最后一条未回退的）；整条链都已回退时省略。 */
  active?: { sequence: number; proposalId: string; version?: string };
  /** 活跃版本在链上的前一条；活跃版本已是第一条时省略。 */
  previous?: { sequence: number; proposalId: string; version?: string };
  /**
   * 1128（产品口径）：能不能退。判定条件逐条照抄 rollbackSkillVersion 里 return ok
   * 之前的闸（有活跃版本 / 在 30 天窗口内 / 有快照）——
   * **前端只认这一个字段**：true ⇒ 弹确认窗；false ⇒ 弹「该技能暂无可回退的版本」。
   * 不允许出现「不弹窗、直接回退」。
   */
  canRollback: boolean;
  /**
   * 退回去的是哪一版（canRollback=true 时才有），给确认窗文案用：
   * - 链上前面有记录 ⇒ 前一条的版本（version 为真实存储的 proposedVersion）；
   * - 活跃版本是链上第一条但有快照（市场自带技能的首次进化）⇒ 退回采纳前的
   *   初始内容，没有提案版本号 ⇒ isInitial=true、不带 version。
   */
  target?: { sequence: number; proposalId: string; version?: string; isInitial: boolean };
};

/**
 * 【2026-12-07 产品口径】详情接口附带的「技能当前状态」。
 *
 * 回退只恢复磁盘上的 SKILL.md，**不改提案记录**（状态仍是 applied、版本号与草稿原文不变）。
 * 回退后界面如果继续照提案记录显示，会与回退前一字不差，用户无从判断回退是否生效
 * （现场：pptx 回退后详情仍显示 v2 的提案全文）。
 *
 * 这三个字段回答的是「技能**现在**是什么」，与回退链摘要同一口径（同一个链、同一个
 * 活跃版本判定），所以：
 * - 没有链记录（从未采纳过）、或链读取失败时整个对象省略，界面按原样显示提案内容；
 * - `rolledBack` 只说明「这条提案对应的那一版是否已被回退」，不是提案状态。
 */
export type SkillProposalCurrentSkillState = {
  /** 这条提案对应的那一版是否已被回退。 */
  rolledBack: boolean;
  /** 磁盘上当前的 SKILL.md 内容（技能文件不存在时省略）。 */
  currentContent?: string;
  /** 当前生效版本的版本号；退回初始内容（没有提案版本号）或整条链都已回退时省略。 */
  activeVersion?: string;
};

export type SkillProposalReadResult = {
  record: SkillProposalRecord;
  revisionHash: string;
  content: string;
  supportFiles?: PreparedSkillProposalSupportFile[];
  /** 1127：该技能的回退链摘要；链表读不到 / 没有链记录时省略。 */
  rollbackChain?: SkillProposalRollbackChainSummary;
  /** 【2026-12-07】技能当前状态（已回退与否 / 磁盘内容 / 生效版本）；没有链记录时省略。 */
  currentSkill?: SkillProposalCurrentSkillState;
};

export type SkillProposalApplyResult = {
  record: SkillProposalRecord;
  targetSkillFile: string;
};

export type SkillProposalEvaluateResult = {
  record: SkillProposalRecord;
  evaluation: SkillProposalEvaluation;
};
