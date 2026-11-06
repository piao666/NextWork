/**
 * P6 Advisory 编排器：在首次 chat.send 之前完成「Laya 预取 + 高价值门控 + Preflight + Runtime 校验」。
 *
 * 时序（对应 P6 架构图）：
 *   Stage1 候选确定 → [Laya 预取 ∥ Stage2] → 有效分歧 + 高价值门控 → Preflight → Runtime 校验 →
 *   首次 chat.send 前确定 skillFilter。
 *
 * 关键约束（海总 P6 指示）：
 * - 只对「Native=none 且 Laya=合法候选」自动采纳；其余分歧保留 Native（`b2HighValueGate`）；
 * - 显式 Skill / Plan / Prewarm / Scheduled / 多格式任务一律跳过；
 * - Laya 非 ok、Preflight 超时/异常/畸形、Runtime 校验失败 → 全部 fail-open 保留 Native；
 * - 不在这里发 chat.send，只返回最终 skill 与可审计 trace。
 */
import {
  B2AdvisoryDecision,
  type B2CommitResult,
  type B2PreflightContext,
  type B2PreflightTrace,
  B2ReasonCode,
  parseB2PreflightResponse,
  resolveB2Commit,
  shouldInvokeB2Preflight,
} from './b2Advisory';
import { evaluateB2HighValueGate } from './b2HighValueGate';
import type { B2PreflightMessages } from './b2PreflightPrompt';
import { type B2PreflightCandidate, buildB2PreflightMessages } from './b2PreflightPrompt';

export interface B2LayaVerdict {
  status: 'ok' | 'timeout' | 'error';
  skill: string | null;
  latencyMs: number;
}

export interface B2PreflightCallResult {
  raw: string | null;
  latencyMs: number;
  error?: string;
  inputTokens?: number | null;
  outputTokens?: number | null;
  /** OpenAI 兼容 finish_reason；`length` 表示输出被截断（需与原错误区分）。 */
  finishReason?: string | null;
}

export interface B2AdvisoryDeps {
  isEnabled: () => boolean;
  callLaya: () => Promise<B2LayaVerdict>;
  callPreflight: (messages: B2PreflightMessages) => Promise<B2PreflightCallResult>;
  /** Preflight 总预算（毫秒）；超时直接保留 Native。 */
  preflightTimeoutMs: () => number;
  /** 可选：由任务内容/评测标注判断是否多格式任务。 */
  isMultiSkillRequired?: (task: string) => boolean;
  /** 可选：本轮 browser 工具是否可用（默认 true，仅影响提示词质量）。 */
  isBrowserToolAvailable?: () => boolean;
}

export interface B2AdvisoryInput {
  task: string;
  candidates: readonly B2PreflightCandidate[];
  /** Stage2 的结果；runner 会与 Laya 预取并行等待。 */
  nativeSkillPromise: Promise<string | null>;
  explicitSkillIds?: readonly string[];
  planMode?: boolean;
  prewarm?: boolean;
  scheduled?: boolean;
  /** 受控注入标记（仅测试）；原样写入 trace 的 controlled_injection。 */
  controlledInjection?: Record<string, unknown> | null;
}

export interface B2AdvisoryResult {
  enabled: boolean;
  /** undefined = 沿用 Native；null = 采纳「无技能」；string = 采纳该 Skill。 */
  finalSkill: string | undefined;
  trace: Record<string, unknown> | null;
}

const withTimeout = async <T>(promise: Promise<T>, timeoutMs: number, fallback: T): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeoutGate = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(fallback), timeoutMs);
  });
  try {
    return await Promise.race([promise, timeoutGate]);
  } finally {
    if (timer) clearTimeout(timer);
  }
};

export const runB2Advisory = async (
  deps: B2AdvisoryDeps,
  input: B2AdvisoryInput,
): Promise<B2AdvisoryResult> => {
  if (!deps.isEnabled()) {
    return { enabled: false, finalSkill: undefined, trace: null };
  }
  const startedAt = Date.now();
  // Laya 预取与 Stage2 并行：先发起，等 Native 结果时再收口。
  const layaPromise = deps.callLaya().catch((): B2LayaVerdict => ({ status: 'error', skill: null, latencyMs: 0 }));
  const stage2StartedAt = Date.now();
  const nativeSkill = await input.nativeSkillPromise;
  // 关键口径：total 含等待 Native Stage2 的时间，B2 真实增量是 overhead_ms。
  const stage2WaitMs = Date.now() - stage2StartedAt;
  const laya = await layaPromise;
  const context: B2PreflightContext = {
    runId: '',
    nativeSkill,
    layaSkill: laya.skill,
    candidates: input.candidates.map((candidate) => candidate.id),
    explicitSkillIds: input.explicitSkillIds,
    planMode: input.planMode,
    prewarm: input.prewarm,
    scheduled: input.scheduled,
  };
  const gate = shouldInvokeB2Preflight(context);
  const highValue = evaluateB2HighValueGate({
    nativeSkill,
    layaSkill: laya.skill,
    candidates: context.candidates,
    explicitSkillIds: input.explicitSkillIds,
    planMode: input.planMode,
    prewarm: input.prewarm,
    scheduled: input.scheduled,
    multiSkillRequired: deps.isMultiSkillRequired?.(input.task) === true,
  });
  const trace: Record<string, unknown> = {
    enabled: true,
    schema: 'nextwork-b2-advisory-v1',
    native_skill: nativeSkill,
    laya: { ...laya },
    gate: { invoked: gate.invoked, ...(gate.invoked === false ? { reason: gate.reason } : {}) },
    high_value: highValue,
    timing_ms: { laya: laya.latencyMs, stage2_wait_ms: 0, overhead_ms: 0, total: 0 },
  };
  const settle = (finalSkill: string | undefined): B2AdvisoryResult => {
    const total = Date.now() - startedAt;
    trace.timing_ms = {
      ...(trace.timing_ms as object),
      stage2_wait_ms: stage2WaitMs,
      overhead_ms: Math.max(0, total - stage2WaitMs),
      total,
    };
    if (input.controlledInjection) {
      trace.controlled_injection = input.controlledInjection;
    }
    return { enabled: true, finalSkill, trace };
  };

  if (laya.status !== 'ok') {
    trace.outcome = 'keep_native';
    trace.skip_reason = 'laya_not_ok';
    return settle(undefined);
  }
  if (gate.invoked === false) {
    trace.outcome = 'keep_native';
    return settle(undefined);
  }
  if (highValue.adopt === false) {
    trace.outcome = 'keep_native';
    trace.skip_reason = highValue.reason;
    return settle(undefined);
  }

  const messages = buildB2PreflightMessages({
    task: input.task,
    candidates: input.candidates,
    nativeSkill,
    layaSkill: laya.skill,
    browserToolAvailable: deps.isBrowserToolAvailable?.() ?? true,
  });
  const preflight = await withTimeout<B2PreflightCallResult>(
    deps.callPreflight(messages).catch((error: unknown): B2PreflightCallResult => ({
      raw: null,
      latencyMs: 0,
      error: error instanceof Error ? error.message : String(error),
    })),
    deps.preflightTimeoutMs(),
    { raw: null, latencyMs: deps.preflightTimeoutMs(), error: 'preflight_timeout' },
  );
  const parsed = preflight.raw === null ? null : parseB2PreflightResponse(preflight.raw);
  let commit: B2CommitResult;
  if (parsed === null) {
    commit = {
      decision: B2AdvisoryDecision.KeepNative,
      finalSkill: nativeSkill,
      simulatedFilter: nativeSkill === null ? [] : [nativeSkill],
      accepted: false,
      mode: 'mock',
      applied: false,
    };
    trace.preflight_error = preflight.error ?? 'no_response';
  } else if (parsed.ok === false) {
    commit = {
      decision: B2AdvisoryDecision.KeepNative,
      finalSkill: nativeSkill,
      simulatedFilter: nativeSkill === null ? [] : [nativeSkill],
      accepted: false,
      rejectReason: parsed.reason,
      mode: 'mock',
      applied: false,
    };
    trace.parse_reject = parsed.reason;
  } else {
    commit = resolveB2Commit(context, parsed.response);
    if (commit.rejectReason) {
      trace.runtime_reject = commit.rejectReason;
    }
  }
  trace.advisory = {
    decision: commit.decision,
    accepted: commit.accepted,
    final_skill: commit.finalSkill,
    reject_reason: commit.rejectReason ?? null,
    reason_code: commit.advisoryReasonCode ?? null,
    preflight_latency_ms: preflight.latencyMs,
    input_tokens: preflight.inputTokens ?? null,
    output_tokens: preflight.outputTokens ?? null,
    finish_reason: preflight.finishReason ?? null,
    ...(preflight.finishReason === 'length' ? { truncated: true } : {}),
  };
  trace.timing_ms = { ...(trace.timing_ms as object), preflight: preflight.latencyMs };
  trace.outcome = commit.accepted ? (commit.finalSkill === null ? 'adopt_none' : 'adopt_laya') : 'keep_native';
  return settle(commit.accepted ? commit.finalSkill : undefined);
};

// 保持类型引用，供调用方构造 B2PreflightContext 时复用 reason code 语义。
export const B2_ADVISORY_REASON = B2ReasonCode;
export type { B2PreflightTrace };
