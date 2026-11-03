/**
 * B2 Advisory protocol（P4）——纯协议/校验层，不接触 chat.send、不执行工具。
 *
 * 设计边界（与 P4 规格一致）：
 * 1. Native Two-Stage 仍然是唯一在关键路径上的路由；
 * 2. 只有当 Native 与 Laya 的结论**不一致**且满足确定性条件时，才请主 Agent 做
 *    一次轻量 Preflight（P4 用 Mock 响应，P5 才接真实主模型）；
 * 3. 主 Agent 只回答 ACCEPT_LAYA / KEEP_NATIVE / ABSTAIN；
 * 4. **Runtime 是最终安全校验者**：即使主 Agent 说 ACCEPT_LAYA，非法 id、越界选择、
 *    显式手选、Plan/Prewarm/Scheduled 门控、非法 reason_code 一律回落 Native；
 * 5. P4 只产出 mock commit（`applied:false`），任何调用方都不得据此改真实 filter。
 */

/** 主 Agent 的三种采纳决策（严格枚举，按仓库约定用 as const）。 */
export const B2AdvisoryDecision = {
  AcceptLaya: 'ACCEPT_LAYA',
  KeepNative: 'KEEP_NATIVE',
  Abstain: 'ABSTAIN',
} as const;
export type B2AdvisoryDecision = typeof B2AdvisoryDecision[keyof typeof B2AdvisoryDecision];

/** 决策理由码白名单：主 Agent 只能从这里选，Runtime 逐条校验。 */
export const B2ReasonCode = {
  NativeMissedValidCandidate: 'NATIVE_MISSED_VALID_CANDIDATE',
  NativeMoreRelevant: 'NATIVE_MORE_RELEVANT',
  RedundantSkillInjection: 'REDUNDANT_SKILL_INJECTION',
  InsufficientEvidence: 'INSUFFICIENT_EVIDENCE',
  NoValidCandidate: 'NO_VALID_CANDIDATE',
} as const;
export type B2ReasonCode = typeof B2ReasonCode[keyof typeof B2ReasonCode];
const REASON_CODES: ReadonlySet<string> = new Set(Object.values(B2ReasonCode));

/** Runtime 拒绝主 Agent 决定的原因（只用于 trace，不改变对外语义）。 */
export const B2RejectReason = {
  PreflightNotInvoked: 'preflight_not_invoked',
  LayaLegalIdViolation: 'laya_illegal_id',
  SelectionNotLayaRecommendation: 'selection_not_laya_recommendation',
  SelectionNotInCandidates: 'selection_not_in_candidates',
  ExplicitSkillGate: 'explicit_skill_gate',
  ModeGated: 'mode_gated',
  UnknownDecision: 'unknown_decision',
  UnknownReasonCode: 'unknown_reason_code',
  InconsistentSelection: 'inconsistent_selection',
  ReasonCodeMismatch: 'reason_code_mismatch',
  MalformedResponse: 'malformed_response',
  NoValidCandidate: 'no_valid_candidate',
  Timeout: 'preflight_timeout',
  ModelError: 'preflight_model_error',
} as const;
export type B2RejectReason = typeof B2RejectReason[keyof typeof B2RejectReason];

/** 一轮 B2 preflight 的确定性输入。 */
export interface B2PreflightContext {
  runId: string;
  /** Native 终选；null = 本轮 Native 判无技能。 */
  nativeSkill: string | null;
  /** Laya 原始选择；null = Laya 判无技能。 */
  layaSkill: string | null;
  /** Native Stage1 召回（= Laya 可见的候选集）。 */
  candidates: readonly string[];
  /** 用户在 UI 里显式手选的技能（非空时禁止 Laya 覆盖）。 */
  explicitSkillIds?: readonly string[];
  planMode?: boolean;
  prewarm?: boolean;
  scheduled?: boolean;
}

/** 门控结论：invoked=true 才值得请主 Agent。 */
export type B2PreflightGate =
  | { invoked: true }
  | { invoked: false; reason: B2RejectReason };

const isLegalLayaChoice = (context: B2PreflightContext): boolean => {
  if (context.layaSkill === null) {
    return true; // 「Laya 判无技能」是合法结论，可用于"冗余注入"场景
  }
  return context.candidates.includes(context.layaSkill);
};

/**
 * 何时值得调用主 Agent（对应规格第 4 节的确定性筛选表）。
 *
 * 关键约束：**必要性分数不参与这里的判断**（P3 实测 67.3% 正确、34.5% 自相矛盾，
 * 不适合当硬门控），只看结构性分歧与安全门控。
 */
export const shouldInvokeB2Preflight = (context: B2PreflightContext): B2PreflightGate => {
  if ((context.explicitSkillIds?.length ?? 0) > 0) {
    return { invoked: false, reason: B2RejectReason.ExplicitSkillGate };
  }
  if (context.planMode === true || context.prewarm === true || context.scheduled === true) {
    return { invoked: false, reason: B2RejectReason.ModeGated };
  }
  if (!isLegalLayaChoice(context)) {
    // Laya 返回非法 id / 不在候选集 → 直接保留 Native，不请主 Agent。
    return { invoked: false, reason: B2RejectReason.LayaLegalIdViolation };
  }
  if (context.candidates.length === 0) {
    return { invoked: false, reason: B2RejectReason.NoValidCandidate };
  }
  if (context.nativeSkill === context.layaSkill) {
    return { invoked: false, reason: B2RejectReason.PreflightNotInvoked };
  }
  return { invoked: true };
};

/** 主 Agent 的结构化响应（严格三字段）。 */
export interface B2PreflightResponse {
  decision: B2AdvisoryDecision;
  selectedSkillId: string | null;
  reasonCode: B2ReasonCode;
}

export type B2ParseResult =
  | { ok: true; response: B2PreflightResponse }
  | { ok: false; reason: B2RejectReason };

const DECISIONS: ReadonlySet<string> = new Set(Object.values(B2AdvisoryDecision));

/**
 * 决策与理由码的语义约束（P5 复核 #3）：
 * - ACCEPT_LAYA 只能因为「Native 漏掉了合法候选」或「Native 多注入了冗余 Skill」；
 * - KEEP_NATIVE 只能因为「Native 更相关」；
 * - ABSTAIN 只能因为「证据不足」。
 * 语义不一致（例如 KEEP 却报 REDUNDANT_SKILL_INJECTION）一律判 malformed，
 * 不让 Trace 与 Runtime 对同一条响应产生两种解释。
 */
const DECISION_REASON_CODES: Record<B2AdvisoryDecision, ReadonlySet<string>> = {
  [B2AdvisoryDecision.AcceptLaya]: new Set([
    B2ReasonCode.NativeMissedValidCandidate,
    B2ReasonCode.RedundantSkillInjection,
  ]),
  [B2AdvisoryDecision.KeepNative]: new Set([B2ReasonCode.NativeMoreRelevant]),
  [B2AdvisoryDecision.Abstain]: new Set([B2ReasonCode.InsufficientEvidence]),
};

/**
 * 解析主 Agent 原始输出（对象或 JSON 字符串）。
 *
 * 严格：只允许 decision / selected_skill_id / reason_code 三个字段；多一个字段、
 * 少一个字段、类型不对、枚举越界都判 malformed —— 结构化协议的价值就在这里，
 * 不能靠"猜模型意图"。
 */
export const parseB2PreflightResponse = (raw: unknown): B2ParseResult => {
  let value: unknown = raw;
  if (typeof raw === 'string') {
    try {
      value = JSON.parse(raw);
    } catch {
      return { ok: false, reason: B2RejectReason.MalformedResponse };
    }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return { ok: false, reason: B2RejectReason.MalformedResponse };
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record);
  if (keys.length !== 3 || !keys.every((key) => ['decision', 'selected_skill_id', 'reason_code'].includes(key))) {
    return { ok: false, reason: B2RejectReason.MalformedResponse };
  }
  const decision = record.decision;
  if (typeof decision !== 'string' || !DECISIONS.has(decision)) {
    return { ok: false, reason: B2RejectReason.UnknownDecision };
  }
  const reasonCode = record.reason_code;
  if (typeof reasonCode !== 'string' || !REASON_CODES.has(reasonCode)) {
    return { ok: false, reason: B2RejectReason.UnknownReasonCode };
  }
  const selected = record.selected_skill_id;
  if (selected !== null && typeof selected !== 'string') {
    return { ok: false, reason: B2RejectReason.MalformedResponse };
  }
  if (decision !== B2AdvisoryDecision.AcceptLaya && selected !== null) {
    // KEEP_NATIVE / ABSTAIN 不允许携带选择；否则 Runtime 与 Trace 会各按一种解释跑。
    return { ok: false, reason: B2RejectReason.InconsistentSelection };
  }
  if (!DECISION_REASON_CODES[decision as B2AdvisoryDecision].has(reasonCode)) {
    return { ok: false, reason: B2RejectReason.ReasonCodeMismatch };
  }
  return {
    ok: true,
    response: {
      decision: decision as B2AdvisoryDecision,
      selectedSkillId: selected as string | null,
      reasonCode: reasonCode as B2ReasonCode,
    },
  };
};

/** Mock commit 结果：P4 永远 applied=false。 */
export interface B2CommitResult {
  decision: B2AdvisoryDecision;
  /** 主 Agent 给出的 reason_code（被 Runtime 拒绝时仍保留，便于 trace 归因）。 */
  advisoryReasonCode?: B2ReasonCode;
  /** Runtime 校验后真正采用的技能（null = 无技能 → filter []）。 */
  finalSkill: string | null;
  /** 模拟的 tri-state filter：null=省略下发、[]=明确无技能、[id]=限定一个技能。 */
  simulatedFilter: string[] | null;
  accepted: boolean;
  rejectReason?: B2RejectReason;
  mode: 'mock';
  applied: false;
}

const toFilter = (skill: string | null): string[] | null => (skill === null ? [] : [skill]);

/**
 * Runtime 最终校验：把主 Agent 的「建议」变成「是否采纳」。
 *
 * 只要有任何一项不满足就回落 Native，并把原因写进 `rejectReason`——这是最外层
 * 安全阀，优先级高于主 Agent 的结论。
 */
export const resolveB2Commit = (
  context: B2PreflightContext,
  response: B2PreflightResponse,
): B2CommitResult => {
  const gate = shouldInvokeB2Preflight(context);
  if (gate.invoked === false) {
    return {
      decision: B2AdvisoryDecision.KeepNative,
      finalSkill: context.nativeSkill,
      simulatedFilter: toFilter(context.nativeSkill),
      accepted: false,
      rejectReason: gate.reason,
      mode: 'mock',
      applied: false,
    };
  }
  if (response.decision !== B2AdvisoryDecision.AcceptLaya) {
    return {
      decision: response.decision,
      advisoryReasonCode: response.reasonCode,
      finalSkill: context.nativeSkill,
      simulatedFilter: toFilter(context.nativeSkill),
      accepted: false,
      mode: 'mock',
      applied: false,
    };
  }
  // ACCEPT_LAYA 的安全校验链（顺序即优先级）。
  if ((context.explicitSkillIds?.length ?? 0) > 0) {
    return keepNative(response, context, B2RejectReason.ExplicitSkillGate);
  }
  if (context.planMode === true || context.prewarm === true || context.scheduled === true) {
    return keepNative(response, context, B2RejectReason.ModeGated);
  }
  if (!isLegalLayaChoice(context)) {
    return keepNative(response, context, B2RejectReason.LayaLegalIdViolation);
  }
  if (response.reasonCode === B2ReasonCode.RedundantSkillInjection && response.selectedSkillId !== null) {
    // 「冗余注入」的语义是采纳"无技能"，不能同时选一个 Skill。
    return keepNative(response, context, B2RejectReason.ReasonCodeMismatch);
  }
  if (response.selectedSkillId !== context.layaSkill) {
    // 主 Agent 不能临时编造第三个 Skill，也不能把 Laya 的 none 改成某个 id。
    return keepNative(response, context, B2RejectReason.SelectionNotLayaRecommendation);
  }
  if (response.selectedSkillId !== null && !context.candidates.includes(response.selectedSkillId)) {
    return keepNative(response, context, B2RejectReason.SelectionNotInCandidates);
  }
  return {
    decision: response.decision,
    advisoryReasonCode: response.reasonCode,
    finalSkill: response.selectedSkillId,
    simulatedFilter: toFilter(response.selectedSkillId),
    accepted: response.selectedSkillId !== context.nativeSkill,
    mode: 'mock',
    applied: false,
  };
};

const keepNative = (
  response: B2PreflightResponse,
  context: B2PreflightContext,
  rejectReason: B2RejectReason,
): B2CommitResult => ({
  decision: response.decision,
  advisoryReasonCode: response.reasonCode,
  finalSkill: context.nativeSkill,
  simulatedFilter: toFilter(context.nativeSkill),
  accepted: false,
  rejectReason,
  mode: 'mock',
  applied: false,
});

/** Preflight 失败（超时/模型异常）时的统一回落：保留 Native，原因入 trace。 */
export const keepNativeOnPreflightFailure = (
  context: B2PreflightContext,
  reason: B2RejectReason,
): B2CommitResult => ({
  decision: B2AdvisoryDecision.KeepNative,
  finalSkill: context.nativeSkill,
  simulatedFilter: toFilter(context.nativeSkill),
  accepted: false,
  rejectReason: reason,
  mode: 'mock',
  applied: false,
});

/** P4 trace 记录（与规格第 6 节字段对齐；latency/tokens 由调用方填 Mock 占位）。 */
export interface B2PreflightTrace {
  run_id: string;
  native_skill: string | null;
  laya_skill: string | null;
  preflight: {
    invoked: boolean;
    model: string | null;
    decision: B2AdvisoryDecision | null;
    reason_code: string | null;
    latency_ms: number | null;
    input_tokens: number | null;
    output_tokens: number | null;
    reject_reason?: B2RejectReason;
  };
  commit: {
    mode: 'mock';
    final_skill: string | null;
    applied: false;
  };
  simulated_filter: string[] | null;
  native_filter: string[] | null;
}

export const buildB2PreflightTrace = (
  context: B2PreflightContext,
  gate: B2PreflightGate,
  commit: B2CommitResult,
  options: {
    model?: string;
    latencyMs?: number | null;
    inputTokens?: number | null;
    outputTokens?: number | null;
  } = {},
): B2PreflightTrace => {
  // invoked 必须直接来自 Gate 结果 —— 不能用 commit.rejectReason 反推：
  // 非 Preflight 轮次的原因码（no_valid_candidate / explicit_skill_gate / mode_gated）
  // 也都不是 `preflight_not_invoked`，反推会把它们误记成"调用过 Preflight"，
  // 直接污染 P5 的调用次数、Token 与延迟统计。
  const invoked = gate.invoked === true;
  return {
    run_id: context.runId,
    native_skill: context.nativeSkill,
    laya_skill: context.layaSkill,
    preflight: {
      invoked,
      model: invoked ? options.model ?? 'mock-main-agent' : null,
      decision: invoked ? commit.decision : null,
      reason_code: invoked ? commit.advisoryReasonCode ?? null : null,
      latency_ms: invoked ? options.latencyMs ?? 0 : null,
      input_tokens: invoked ? options.inputTokens ?? null : null,
      output_tokens: invoked ? options.outputTokens ?? null : null,
      ...commit.rejectReason ? { reject_reason: commit.rejectReason } : {},
    },
    commit: { mode: 'mock', final_skill: commit.finalSkill, applied: false },
    simulated_filter: commit.simulatedFilter,
    native_filter: toFilter(context.nativeSkill),
  };
};

/** Net Improvement 的单轮输入。 */
export interface B2ComparableRow {
  comparable: boolean;
  nativeCorrect: boolean;
  finalCorrect: boolean;
}

export interface B2NetImprovement {
  comparable: number;
  corrected: number;
  broken: number;
  unchanged: number;
  netImprovement: number | null;
}

/**
 * Net Improvement =（纠正 Native 错误的轮数 − 破坏 Native 正确结果的轮数）/ 可比较轮数。
 * Native 已 97.3%，这个指标比"采纳率"更贴近"Laya 到底有没有用"。
 */
export const computeNetImprovement = (rows: readonly B2ComparableRow[]): B2NetImprovement => {
  let comparable = 0;
  let corrected = 0;
  let broken = 0;
  let unchanged = 0;
  for (const row of rows) {
    if (!row.comparable) continue;
    comparable += 1;
    if (!row.nativeCorrect && row.finalCorrect) corrected += 1;
    else if (row.nativeCorrect && !row.finalCorrect) broken += 1;
    else unchanged += 1;
  }
  return {
    comparable,
    corrected,
    broken,
    unchanged,
    netImprovement: comparable === 0 ? null : (corrected - broken) / comparable,
  };
};
