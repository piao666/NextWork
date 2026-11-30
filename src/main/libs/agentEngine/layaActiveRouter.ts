/**
 * Laya Active 终选路由器（三件套之二）。
 *
 * 协议：《systemone 探测报告 §七/§八》（2026-11-09 实测，jev-1.1）——
 *   POST {model, state, questions}；questions.skill_choice 为 choice 型
 *   （type/instructions/criteria 对象，含 none 兜底项）；响应
 *   answers.skill_choice = {type, choice, confidence, probabilities, none_probability}。
 *
 * 回退纪律（实验 C P0，移植以 dualPathAdvisory 的修复形态为准）：
 *   Laya 缺失/空白/类型错误一律 invalid（触发 Stage2 回退），不允许伪装成合法
 *   none；回退轮**必须采用 Native Stage2 的真实结果**（含其真实 null），
 *   不得把 Laya 的空结果当最终 filter。
 *
 * 性能契约：900ms 预算下真实负载 P95 ≈ 384ms（2026-11-09 基线）；超时即回退。
 */
import { readSkillActivePolicy, resolveSkillActiveAssignment, SkillActivePolicy } from './skillActivePolicy';
import { appendSkillRoutingTraceLine, SkillRoutingTrace } from './skillRoutingTrace';

export type LayaActiveCandidate = {
  id: string;
  description: string;
};

export type LayaActiveDecisionStatus =
  | 'valid_skill'
  | 'valid_none'
  | 'invalid'
  | 'timeout'
  | 'http_error'
  | 'not_ready';

export type LayaActiveDecision = {
  status: LayaActiveDecisionStatus;
  /** valid_skill → 选中的 skill id；valid_none → null；其余 → null（不可当作合法 none）。 */
  skillId: string | null;
  /** 观测字段（判定只认 skillId/choice 字符串，概率字段不参与放行决策）。 */
  confidence: number | null;
  noneProbability: number | null;
  /**
   * 观测字段：**选中项与第二名的概率差**（margin = P1 − P2）。
   *
   * 为什么需要它：`confidence` 是绝对概率，受候选数压制——3 选 1 时均匀随机
   * 就是 0.333，模型再准也上不去（实测 17 例低置信度全部落在 0.058~0.324，
   * 没有一例 ≥ 0.35）。而「领先第二名多少」不受候选数影响，能区分两种情形：
   *   - docx 0.32 / pdf 0.30 → margin 0.02（**几乎平手，瞎选**）
   *   - docx 0.32 / pdf 0.05 → margin 0.27（**明显领先，可信**）
   * 两者 confidence 相同，但判断力天差地别。
   *
   * 取值语义：`null` = 协议未给 probabilities / 候选不足 2 个 / 解析失败；
   * `0` = 完全平手；越大越说明模型有明确偏好。
   *
   * **当前只做观测，不参与放行决策**（路线 A：先补数据，门限另定）。
   */
  margin: number | null;
  /** 原始概率分布（观测用；含 none 项）。协议未给时为 null。 */
  probabilities: Record<string, number> | null;
  /** 模型侧自报推理耗时；网络/网关开销耗时见 latencyMs。 */
  modelLatencyMs: number | null;
  latencyMs: number;
  inputTokens: number | null;
  errorDetail: string | null;
};

const ENV_ENDPOINT = 'NEXTWORK_LAYA_ACTIVE_ENDPOINT';
const ENV_MODEL = 'NEXTWORK_LAYA_ACTIVE_MODEL';
const ENV_API_KEY = 'NEXTWORK_LAYA_ACTIVE_API_KEY';

export type LayaActiveCallConfig = {
  endpoint: string | null;
  model: string | null;
  apiKey: string | null;
};

/** endpoint/model/apiKey 全部必填（R3：无硬编码默认，缺即 not_ready，不外发任何数据）。 */
export function readLayaActiveCallConfig(
  env: Record<string, string | undefined> = process.env,
): LayaActiveCallConfig {
  return {
    endpoint: env[ENV_ENDPOINT]?.trim() || null,
    model: env[ENV_MODEL]?.trim() || null,
    apiKey: env[ENV_API_KEY]?.trim() || null,
  };
}

/** 组装 systemone 请求体；criteria = 候选 + none 兜底（判 none_probability 的前提）。 */
export function buildLayaActivePayload(input: {
  model: string;
  taskText: string;
  candidates: readonly LayaActiveCandidate[];
}): { state: string; questions: Record<string, unknown> } {
  const criteria: Record<string, string> = {};
  for (const candidate of input.candidates) {
    criteria[candidate.id] = candidate.description || candidate.id;
  }
  criteria.none = '没有匹配技能';
  return {
    state: input.taskText,
    questions: {
      skill_choice: {
        type: 'choice',
        instructions: '仅从以下候选 Skill 中选择最适合本任务的；均不适用选 none。',
        criteria,
      },
    },
  };
}

type RawAnswers = {
  answers?: Record<string, unknown>;
  model?: unknown;
  usage?: { input_tokens?: unknown };
  latency_ms?: unknown;
};

/**
 * 从概率分布里算 margin（第一 − 第二）。
 *
 * **优先排除 none**：none 的竞争关系由 `none_probability` 单独表达，若把它算进
 * 「第二名」，margin 会被 none 项污染（模型可能对技能排序很确定、但 none 概率
 * 也高，导致 margin 被压小）。
 *
 * **单候选回退**（2026-11-11 实测发现的 bug）：Stage1 只召回 1 个候选时，
 * 排除 none 后只剩 1 项、算不出「第二名」。但此时 **none 就是唯一对手**——
 * 例如 c101 的 `docx=0.882 / none=0.118`，模型其实非常确定（margin 0.764）。
 * 所以排除 none 后不足 2 项时，自动回退到「含 none」的比较，绝不让单候选
 * 场景恒为 null。
 *
 * 返回 null 的情形（均表示「无从判断」，门控侧当作不门控）：
 *   - probabilities 缺失 / 非对象；
 *   - 有效项 < 2（含 none 后仍不足，说明协议异常）；
 *   - 所有概率都是 0。
 */
export function computeMargin(
  probabilities: unknown,
  excludeNone = true,
): { margin: number | null; normalized: Record<string, number> | null } {
  if (!probabilities || typeof probabilities !== 'object' || Array.isArray(probabilities)) {
    return { margin: null, normalized: null };
  }
  const normalized: Record<string, number> = {};
  for (const [key, value] of Object.entries(probabilities as Record<string, unknown>)) {
    if (typeof value === 'number' && Number.isFinite(value) && value > 0) normalized[key] = value;
  }
  const rank = (exclude: boolean): number[] => Object.entries(normalized)
    .filter(([key]) => !exclude || key !== 'none')
    .map(([, value]) => value)
    .sort((a, b) => b - a);

  let values = rank(excludeNone);
  // 单候选回退：排除 none 后不足 2 项 → 用 none 作为对手再比一次。
  if (values.length < 2 && excludeNone) values = rank(false);
  if (values.length < 2) return { margin: null, normalized };
  return { margin: +(values[0] - values[1]).toFixed(4), normalized };
}

/** strict parser：缺失/空白/类型错误/越界一律 invalid（绝不伪装成合法 none）。 */
export function parseLayaActiveDecision(
  raw: unknown,
  candidateIds: readonly string[],
): Pick<LayaActiveDecision, 'status' | 'skillId' | 'confidence' | 'noneProbability' | 'margin' | 'probabilities' | 'inputTokens' | 'modelLatencyMs'> {
  const invalid = (): Pick<LayaActiveDecision, 'status' | 'skillId' | 'confidence' | 'noneProbability' | 'margin' | 'probabilities' | 'inputTokens' | 'modelLatencyMs'> => ({
    status: 'invalid',
    skillId: null,
    confidence: null,
    noneProbability: null,
    margin: null,
    probabilities: null,
    inputTokens: null,
    modelLatencyMs: null,
  });
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return invalid();
  const body = raw as RawAnswers;
  const answer = body.answers?.skill_choice;
  if (!answer || typeof answer !== 'object' || Array.isArray(answer)) return invalid();
  const choice = (answer as { choice?: unknown }).choice;
  if (typeof choice !== 'string' || !choice.trim()) return invalid();
  const value = choice.trim();
  const confidence = (answer as { confidence?: unknown }).confidence;
  const noneProbability = (answer as { none_probability?: unknown }).none_probability;
  // 路线 A（2026-11-11）：保留完整分布并算 margin —— 只观测，不参与放行决策。
  const { margin, normalized } = computeMargin(
    (answer as { probabilities?: unknown }).probabilities,
  );
  const usageInput = body.usage?.input_tokens;
  const modelLatency = body.latency_ms;
  const observed = {
    confidence: typeof confidence === 'number' ? confidence : null,
    noneProbability: typeof noneProbability === 'number' ? noneProbability : null,
    margin,
    probabilities: normalized,
    inputTokens: typeof usageInput === 'number' ? usageInput : null,
    modelLatencyMs: typeof modelLatency === 'number' ? modelLatency : null,
  };
  if (value === 'none') {
    return { status: 'valid_none', skillId: null, ...observed };
  }
  if (!candidateIds.includes(value)) return invalid();
  return { status: 'valid_skill', skillId: value, ...observed };
}

/** 一次 Laya systemone 调用（fetch 可注入以便离线测试）。 */
export async function callLayaActiveDecision(input: {
  taskText: string;
  candidates: readonly LayaActiveCandidate[];
  config: LayaActiveCallConfig;
  timeoutMs: number;
  fetchImpl?: typeof fetch;
}): Promise<LayaActiveDecision> {
  const fail = (status: LayaActiveDecisionStatus, detail: string): LayaActiveDecision => ({
    status, skillId: null, confidence: null, noneProbability: null,
    margin: null, probabilities: null,
    modelLatencyMs: null, latencyMs: 0, inputTokens: null, errorDetail: detail,
  });
  if (!input.config.endpoint || !input.config.model || !input.config.apiKey) {
    return fail('not_ready', 'endpoint/model/apiKey missing (all are required; no default)');
  }
  const started = Date.now();
  const doFetch = input.fetchImpl ?? fetch;
  try {
    const res = await doFetch(input.config.endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${input.config.apiKey}`,
      },
      body: JSON.stringify({
        model: input.config.model,
        ...buildLayaActivePayload({
          model: input.config.model,
          taskText: input.taskText,
          candidates: input.candidates,
        }),
      }),
      signal: AbortSignal.timeout(input.timeoutMs),
    });
    const parsed = parseLayaActiveDecision(await res.json(), input.candidates.map((c) => c.id));
    const base = {
      ...parsed,
      latencyMs: Date.now() - started,
    };
    if (!res.ok) {
      return { ...base, status: 'http_error', skillId: null, errorDetail: `http ${res.status}` };
    }
    return { ...base, errorDetail: null };
  } catch (error) {
    const elapsed = Date.now() - started;
    const aborted = error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
    return {
      ...fail(aborted ? 'timeout' : 'invalid', error instanceof Error ? error.message : String(error)),
      latencyMs: elapsed,
    };
  }
}

export type ActiveSkillOutcome = {
  /** false → 调用方保持原 Native Stage2 主路径（实验代码原样）。 */
  handled: boolean;
  selectedSkillId: string | null;
  trace: SkillRoutingTrace | null;
};

/**
 * gate 预判（给挂载点做条件分流用）：本轮是否分到 active / native_control 臂。
 * 与 selectActiveSkillAfterShortlist 内部判定同一套规则（幂等重判，轻量纯读）；
 * off / killed / mode_native / not_whitelisted 一律 false → 调用方走原路径。
 */
export function isLayaActiveArm(
  input: { sessionId: string; candidateIds: readonly string[]; taskText: string; planMode?: boolean },
  env?: Record<string, string | undefined>,
): boolean {
  const gate = resolveSkillActiveAssignment(readSkillActivePolicy(env), input).gate;
  return gate === 'active' || gate === 'native_control';
}

/**
 * 协调器（挂载点唯一入口）：Stage1 出候选后判定资格 →
 * - active 臂：调 Laya；valid_skill/valid_none 采纳（Native Stage2 不启动）；
 *   invalid/timeout/http_error/not_ready → **回退取 runNativeStage2() 的真实结果**；
 * - native_control 臂：直接 Native Stage2（对照），等价原路径行为；
 * - off/killed/mode_native/not_whitelisted → handled=false（走原路径）。
 */
export async function selectActiveSkillAfterShortlist(input: {
  /** runId 在本调用点之后才声明（TDZ），须延迟求值（同 advisory 的闭包模式）。 */
  resolveRunId: () => string;
  sessionId: string;
  taskText: string;
  /** F09：Plan Mode 轮禁止调用 Laya（未批准落盘/执行），整路保持原生。 */
  planMode?: boolean;
  candidates: readonly LayaActiveCandidate[];
  policy?: SkillActivePolicy;
  env?: Record<string, string | undefined>;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  runNativeStage2: () => Promise<string | null>;
}): Promise<ActiveSkillOutcome> {
  const policy = input.policy ?? readSkillActivePolicy(input.env);
  const assignment = resolveSkillActiveAssignment(policy, {
    sessionId: input.sessionId,
    candidateIds: input.candidates.map((c) => c.id),
    taskText: input.taskText,
    planMode: input.planMode,
  });
  const unhandled = (): ActiveSkillOutcome => ({ handled: false, selectedSkillId: null, trace: null });
  if (assignment.gate === 'off' || assignment.gate === 'killed'
    || assignment.gate === 'mode_native' || assignment.gate === 'not_whitelisted'
    || assignment.gate === 'plan_mode') {
    return unhandled();
  }

  const candidateIds = input.candidates.map((c) => c.id);
  // F13：Native 回退本身失败（异常）时不得吞掉——标 double_failure、给 null，
  // 绝不伪称成功或注入越界 id。
  const runNativeSafely = async (): Promise<{ ok: boolean; skillId: string | null; ms: number }> => {
    const started = Date.now();
    try {
      const skillId = await input.runNativeStage2();
      return { ok: true, skillId, ms: Date.now() - started };
    } catch (error) {
      console.warn('[LayaActive] native stage2 fallback failed; keeping no skill.', error);
      return { ok: false, skillId: null, ms: Date.now() - started };
    }
  };
  const baseTrace: SkillRoutingTrace = {
    run_id: input.resolveRunId(),
    ts: new Date().toISOString(),
    whitelist_version: policy.whitelistVersion,
    arm: assignment.gate,
    arm_bucket: assignment.armBucket,
    candidates: candidateIds,
    laya: { called: false, status: null, selected: null, confidence: null, none_probability: null, margin: null, probabilities: null, ms: null, fallback_reason: null },
    native_stage2: { called: false, reason: assignment.gate === 'native_control' ? 'control_arm' : null, selected: null, ms: null },
    final_filter: null,
    double_failure: false,
  };

  if (assignment.gate === 'native_control') {
    const native = await runNativeSafely();
    const trace: SkillRoutingTrace = {
      ...baseTrace,
      native_stage2: { called: true, reason: native.ok ? 'control_arm' : 'native_failed', selected: native.skillId, ms: native.ms },
      final_filter: native.skillId ? [native.skillId] : [],
      double_failure: !native.ok,
    };
    appendSkillRoutingTraceLine(trace);
    return { handled: true, selectedSkillId: native.skillId, trace };
  }

  // active 臂
  const config = readLayaActiveCallConfig(input.env);
  const decision = await callLayaActiveDecision({
    taskText: input.taskText,
    candidates: input.candidates,
    config,
    timeoutMs: input.timeoutMs ?? policy.timeoutMs,
    fetchImpl: input.fetchImpl,
  });
  const adopted = decision.status === 'valid_skill' || decision.status === 'valid_none';
  // margin 回退门（2026-11-11 海总拍板：改用 margin 取代 confidence 作主门控）。
  // 为什么不是 confidence：3 选 1 时均匀随机就是 0.333，绝对概率天然上不去；
  // margin（第一 - 第二）不受候选数影响，能区分「几乎平手」（c150 margin 0.029）
  // 与「明显领先」（c152 margin 0.276）。margin 缺失(null)不门控（协议抖动不误伤）。
  const lowMargin = adopted
    && policy.minMargin > 0
    && decision.margin !== null
    && decision.margin < policy.minMargin;
  // 兼容：minConfidence 仍可叠加（默认 0 = 关闭），保留给需要双门的场景。
  const lowConfidence = adopted
    && policy.minConfidence > 0
    && decision.confidence !== null
    && decision.confidence < policy.minConfidence;
  const lowVerdict = lowMargin || lowConfidence;
  let selectedSkillId: string | null = null;
  let native: SkillRoutingTrace['native_stage2'] = { ...baseTrace.native_stage2 };
  if (adopted && !lowVerdict) {
    selectedSkillId = decision.skillId;
  } else {
    // 回退纪律：采用 Native Stage2 的真实结果（其 null 即真实 null）。
    const fallback = await runNativeSafely();
    selectedSkillId = fallback.skillId;
    native = { called: true, reason: fallback.ok ? (lowConfidence ? 'low_confidence' : decision.status) : 'native_failed', selected: fallback.skillId, ms: fallback.ms };
  }
  const trace: SkillRoutingTrace = {
    ...baseTrace,
    laya: {
      called: true,
      status: decision.status,
      selected: decision.skillId,
      confidence: decision.confidence,
      none_probability: decision.noneProbability,
      // 路线 A：只观测，不参与放行决策（门控仍看 confidence < minConfidence）。
      margin: decision.margin,
      probabilities: decision.probabilities,
      ms: decision.latencyMs,
      fallback_reason: (adopted && !lowVerdict) ? null : (lowVerdict ? (lowMargin ? 'low_margin' : 'low_confidence') : decision.status),
    },
    native_stage2: native,
    final_filter: selectedSkillId ? [selectedSkillId] : [],
    // F13：Laya 不可用 + Native 回退也失败 = 双重失败，显式记账。
    double_failure: !adopted && native.reason === 'native_failed',
  };
  appendSkillRoutingTraceLine(trace);
  return { handled: true, selectedSkillId, trace };
}
