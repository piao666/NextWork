/**
 * Shadow module type definitions. These describe the read-only snapshot of
 * a Native routing decision — never the mutable routing state itself.
 */
export interface ShadowPluginCandidate {
  id: string;
  description?: string;
}

export interface ShadowSkillCandidate {
  id: string;
  description: string;
}

export interface ShadowRoutingSnapshot {
  runId: string;
  sessionKey: string;
  agentId: string;
  /** User's task text (effectivePrompt) — never system context or history. */
  taskText: string;
  /** Native's plugin picks (frozen). undefined = index not sent; [] = none picked. */
  classifyPluginIds: string[] | undefined;
  /** All plugin candidates given to the classifier this turn (readonly OK). */
  pluginCandidatePool: readonly ShadowPluginCandidate[];
  /** Native's two-stage skill final. */
  turnSkillIds: string[] | undefined;
  /** Native's skill shortlist (≤3, carry-out from skillRouteOutcome). */
  skillRouteShortlistIds: string[] | undefined;
  /** Full skill index given to the router this turn (readonly OK). */
  skillIndex: readonly ShadowSkillCandidate[];
  /** Skip/sampling tags for multi-leg runs and non-standard turns. */
  tags: {
    isPrewarmTurn: boolean;
    sessionIsScheduledTask: boolean;
    failoverLeg: string | null;
    promptOrigin: string;
  };
}

export type ShadowCallStatus = 'ok' | 'timeout' | 'http_error' | 'invalid_response' | 'skipped';

export interface ShadowM1Answer {
  type: 'noul' | 'choice' | 'score' | string;
  score?: number;
  /** noul 题的数值答案（0–1）。 */
  noul?: number;
  choice?: string | null;
  probabilities?: Record<string, number>;
  [key: string]: unknown;
}

export interface ShadowM1CallResult {
  status: ShadowCallStatus;
  errorClass: string | null;
  httpStatus: number | null;
  latencyMs: number;
  answers: Record<string, ShadowM1Answer> | null;
  model: string | null;
  /** 请求体字节数（用于外发体积审计）。 */
  requestBytes?: number;
}

/** 外发策略（P2 §3.3-172）。 */
export type ShadowEgressPolicy = 'digest_only' | 'synthetic_only' | 'sanitized_authorized';
export type ShadowInputClass = 'synthetic' | 'sanitized' | 'real';

/** 本轮实际外发的文本形态。 */
export interface ShadowEgressDecision {
  policy: ShadowEgressPolicy;
  inputClass: ShadowInputClass;
  taskTextIncluded: boolean;
  taskTextMode: 'raw' | 'sanitized' | 'digest';
}

export interface ShadowInputs {
  state: string;
  questions: Record<string, unknown>;
  pluginKeyMap: Record<string, string>;
  egress: ShadowEgressDecision;
}

/** M1 单选结果的强校验分类：合法技能 / 合法 none / 非法。 */
export type ShadowChoiceStatus = 'valid_skill' | 'none' | 'invalid' | 'not_asked';
export type ShadowNecessityVerdict = 'yes' | 'no' | 'unknown';

export interface ShadowLedgerRecord {
  at: string;
  run_id: string;
  session_key: string;
  agent_id: string;
  snapshot_digest: string;
  native: {
    classify_plugin_ids: string[];
    turn_skill_ids: string[];
    skill_shortlist_ids: string[];
  };
  m1: {
    status: ShadowCallStatus;
    error_class: string | null;
    http_status: number | null;
    plugin_answers: Record<string, number> | null;
    recommended_set: string[] | null;
    skill_choice: string | null;
    /** 强校验：choice 是否属于本轮 criteria（含 none）。 */
    skill_valid: boolean | null;
    skill_choice_status: ShadowChoiceStatus;
    /** 必要性判断（独立于 shortlist）。 */
    skill_needed: ShadowNecessityVerdict;
    skill_needed_score: number | null;
    latency_ms: number;
    model: string | null;
    request_bytes: number | null;
  };
  egress: ShadowEgressDecision;
  tags: ShadowRoutingSnapshot['tags'];
}

/** Shadow 运行时计数（缺行语义靠它区分：丢弃 / 跳过 / 写失败）。 */
export interface ShadowStats {
  enqueueCount: number;
  droppedCount: number;
  skippedCount: number;
  ledgerWriteErrorCount: number;
  m1CallCount: number;
  traceWriteErrorCount: number;
}
