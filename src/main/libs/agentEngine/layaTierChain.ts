/**
 * L2 链路 B（layaChain）：把 L1 → L2 → L3 主链路里的 L2 双模型竞速替换为
 * 「Laya 推理 + 单 LLM 兜底」，与现行 race 链做影子对照（L2-chain）。
 *
 * 纪律来源：《L2改造修订计划v2_20261110》v2.1 §一～§九（P0–P5 拍板落定）：
 *  - P4 `COWORK_L3_MODE=strict`（本文件不直接消费，但整个实验依赖此前提）；
 *  - P5 `COWORK_ROUTING_CHAIN=next`（旧 L1/L3 shadow 摘除，本轴是台账上唯一
 *    分歧字段）；
 *  - D1 B 臂 `classification` 恒 null（直接绕开 category → `classifyDimension`
 *    走恒等链，与现行「分类失败」路径一致）；
 *  - D7 `resolveL2ChainMode` 默认 `laya` + ready 判定（endpoint/model/apiKey
 *    任一缺失 → 自动回 `race`，防单腿化退化）；
 *  - D6 `COWORK_L2_LAYA_ENDPOINT/_MODEL/_API_KEY` 优先，缺省回
 *    `NEXTWORK_LAYA_ACTIVE_*`（与 Stage2 同网关、同 model）；
 *  - C3 race 影子 fire-and-forget 在主路径 settle 后由**调用方**负责有界等待
 *    并入台账；本模块只负责并发火 off，不阻塞主路径。
 *
 * 红线（R4）：**不 import** `layaActiveRouter.ts / skillActivePolicy.ts /
 *  skillRoutingTrace.ts`（Stage2 三件套零改动、零共享 transport）。
 *
 * Criteria：按裁决⑫（`d49b663a`）执行负载主判改写，与 race 现行的
 *  `CLASSIFY_PROMPT_V3` 同源——后续任何 race prompt 调整必须同步评估这里
 *  （风险 R9），判分歧超阈时先核 criteria 是否落后。
 */

import type { L2FailureReason, ValidComplexity } from './directCoworkClassifyContract';
import { isValidComplexity } from './directCoworkClassifyContract';

// ─────────────────────────────────────────────────────────────────────────
// 链路形态开关（D7：默认 laya + ready 判定）
// ─────────────────────────────────────────────────────────────────────────

export const L2_CHAIN_MODES = ['race', 'laya'] as const;
export type L2ChainMode = (typeof L2_CHAIN_MODES)[number];

export const L2_CHAIN_ENV = 'COWORK_L2_CHAIN' as const;
export const L2_SHADOW_RACE_ENV = 'COWORK_L2_SHADOW_RACE' as const;

export const L2_LAYA_ENDPOINT_ENV = 'COWORK_L2_LAYA_ENDPOINT' as const;
export const L2_LAYA_MODEL_ENV = 'COWORK_L2_LAYA_MODEL' as const;
export const L2_LAYA_API_KEY_ENV = 'COWORK_L2_LAYA_API_KEY' as const;
export const L2_LAYA_FALLBACK_MODEL_ENV = 'COWORK_L2_LAYA_FALLBACK_MODEL' as const;
export const L2_CHAIN_POLICY_VERSION = 'l2-chain-v1' as const;

export const L2_LAYA_TIMEOUT_ENV = 'COWORK_L2_LAYA_TIMEOUT_MS' as const;

/** Stage2 端点（D6 缺省回退）—— 只读使用，不改写。 */
const STAGE2_ENDPOINT_ENV = 'NEXTWORK_LAYA_ACTIVE_ENDPOINT' as const;
const STAGE2_MODEL_ENV = 'NEXTWORK_LAYA_ACTIVE_MODEL' as const;
const STAGE2_API_KEY_ENV = 'NEXTWORK_LAYA_ACTIVE_API_KEY' as const;

export const DEFAULT_L2_LAYA_TIMEOUT_MS = 2000;
export const DEFAULT_L2_LAYA_FALLBACK_MODEL = 'ic-model';

export type L2LayaCallConfig = {
  endpoint: string | null;
  model: string | null;
  apiKey: string | null;
};

/**
 * D6 三层读取：`COWORK_L2_LAYA_*` 优先，缺省回 `NEXTWORK_LAYA_ACTIVE_*`。
 * 任一为空 → 调用方走 `race`（见 resolveL2ChainMode ready 判定）。
 */
export function readL2LayaCallConfig(
  env: Record<string, string | undefined> = process.env,
): L2LayaCallConfig {
  return {
    endpoint: env[L2_LAYA_ENDPOINT_ENV]?.trim() || env[STAGE2_ENDPOINT_ENV]?.trim() || null,
    model: env[L2_LAYA_MODEL_ENV]?.trim() || env[STAGE2_MODEL_ENV]?.trim() || null,
    apiKey: env[L2_LAYA_API_KEY_ENV]?.trim() || env[STAGE2_API_KEY_ENV]?.trim() || null,
  };
}

export function readL2LayaFallbackModel(
  env: Record<string, string | undefined> = process.env,
): string {
  const raw = env[L2_LAYA_FALLBACK_MODEL_ENV]?.trim();
  return raw || DEFAULT_L2_LAYA_FALLBACK_MODEL;
}

export function readL2LayaTimeoutMs(
  env: Record<string, string | undefined> = process.env,
): number {
  const raw = Number(env[L2_LAYA_TIMEOUT_ENV]);
  return Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_L2_LAYA_TIMEOUT_MS;
}

/**
 * D7：解析 `COWORK_L2_CHAIN`。
 *  - 'race' / 'laya' 显式：直接返回；
 *  - 缺省 / 非法值：默认 'laya'，但**仅当 Laya endpoint/model/apiKey 全配齐**
 *    才生效——任一缺失自动回 'race'（防单腿化退化）；
 *  - 显式 'laya' 但配置不齐 → 仍回 'race'（与缺省同口径，不留隐式单腿窗口）。
 */
export function resolveL2ChainMode(
  env: Record<string, string | undefined> = process.env,
): L2ChainMode {
  const raw = env[L2_CHAIN_ENV]?.trim().toLowerCase();
  if (raw === 'race') return 'race';
  const config = readL2LayaCallConfig(env);
  const layaReady = !!(config.endpoint && config.model && config.apiKey);
  if (raw === 'laya') return layaReady ? 'laya' : 'race';
  return layaReady ? 'laya' : 'race';
}

export function isL2ShadowRaceEnabled(
  env: Record<string, string | undefined> = process.env,
): boolean {
  const raw = env[L2_SHADOW_RACE_ENV]?.trim().toLowerCase();
  if (raw === '0' || raw === 'false') return false;
  return true;
}

// ─────────────────────────────────────────────────────────────────────────
// L2-tier criteria（裁决⑫ workload 主判；与 race 现行 CLASSIFY_PROMPT_V3 同源）
// ─────────────────────────────────────────────────────────────────────────

export const L2_LAYA_CRITERIA_INSTRUCTIONS =
  '仅按本任务的实际执行负载判断对模型复杂度的要求，从三档中选最贴近的一档；不凭任务名称、交付物字面、文件数量升档或降档。' as const;

export const L2_LAYA_CRITERIA = {
  simple:
    '日常问答、闲聊、一句话可答的定义或事实查询；改措辞级别的轻任务。仅询问、讨论、口头回答而不产出成果的对话。',
  medium:
    '1-3 步推理或单次工具/写作调用：常规写作、总结、翻译、简单代码、简单排错；轻量转写与版式转换（把已有内容原样转成文档、调整排版、插入小表格）；自拟虚构内容的演示性轻交付（如虚构数据的小表格）。',
  complex:
    '要求真实读取并整理材料（附件或对话给出的内容）、组织产出完整结构化成果的——正式会议纪要、合同要点摘要、成文报告、成型多表结构、可运行并验证的代码交付——即使仅单个文件也判 complex；长链路多步推理/产出（深度报告、成体系演示）；跨多系统/多文件的综合实现；浏览器多步自动化操作；需大量检索并逐条核验来源的任务；确有复杂数学推导或严密证明的（归 complex 档处理）。',
} as const;

// ─────────────────────────────────────────────────────────────────────────
// Payload / Parser / Transport（复制自 layaActiveRouter.ts 骨架，零 import）
// ─────────────────────────────────────────────────────────────────────────

export function buildL2LayaPayload(input: {
  model: string;
  taskText: string;
}): { model: string; state: string; questions: Record<string, unknown> } {
  return {
    model: input.model,
    state: `任务：${input.taskText}`,
    questions: {
      complexity_choice: {
        type: 'choice',
        instructions: L2_LAYA_CRITERIA_INSTRUCTIONS,
        criteria: L2_LAYA_CRITERIA,
      },
    },
  };
}

export type L2LayaDecisionStatus =
  | 'valid'
  | 'invalid'
  | 'timeout'
  | 'http_error'
  | 'not_ready';

export type L2LayaDecision = {
  status: L2LayaDecisionStatus;
  /** valid 时填三档之一；其余一律 null（不伪造成合法结论）。 */
  complexity: ValidComplexity | null;
  confidence: number | null;
  noneProbability: number | null;
  /** fetch 总耗时（含网络/网关），独立于模型自报 latency_ms。 */
  latencyMs: number;
  /** 模型自报 latency_ms（字段名与 systemone 协议一致）；非法为 null。 */
  modelLatencyMs: number | null;
  /** input tokens（usage.input_tokens）；非法为 null。 */
  inputTokens: number | null;
  errorDetail: string | null;
};

type RawAnswers = {
  answers?: Record<string, unknown>;
  model?: unknown;
  usage?: { input_tokens?: unknown };
  latency_ms?: unknown;
};

/**
 * strict parser：只接受 `simple/medium/complex` 三档 + 容错 `'reasoning'`→`'complex'`
 * （针对网关侧潜在枚举漂移，独立回归用例见 layaTierChain.test.ts）。
 * 缺失/空白/类型错误/越界一律 `invalid`，绝不伪造成合法结论。
 */
export function parseL2LayaTierDecision(
  raw: unknown,
): Omit<L2LayaDecision, 'latencyMs' | 'errorDetail'> {
  const invalid = (
    status: L2LayaDecisionStatus,
  ): Omit<L2LayaDecision, 'latencyMs' | 'errorDetail'> => ({
    status,
    complexity: null,
    confidence: null,
    noneProbability: null,
    modelLatencyMs: null,
    inputTokens: null,
  });
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return invalid('invalid');
  }
  const body = raw as RawAnswers;
  const answer = body.answers?.complexity_choice;
  if (!answer || typeof answer !== 'object' || Array.isArray(answer)) {
    return invalid('invalid');
  }
  const choice = (answer as { choice?: unknown }).choice;
  if (typeof choice !== 'string' || !choice.trim()) {
    return invalid('invalid');
  }
  // 严格相等（与 Stage2 `parseLayaActiveDecision` 同口径）：criteria 三档是
  // 常量，网关协作本来就该返回原 case；不做 toLowerCase 宽容（一致 P1 修复，
  // 2026-11-10 双轴口径对齐）。仅做 trim + 'reasoning' → 'complex' 容错（裁决⑫，
  // 独立回归用例见 layaTierChain.test.ts）。
  let value = choice.trim();
  // 容错：网关若返回 'reasoning'（criteria 之外），按 D 拍板映射 'complex'。
  if (value === 'reasoning') value = 'complex';
  if (!isValidComplexity(value) || value === 'reasoning') {
    return invalid('invalid');
  }
  const confidence = (answer as { confidence?: unknown }).confidence;
  const noneProbability = (answer as { none_probability?: unknown }).none_probability;
  const usageInput = body.usage?.input_tokens;
  const modelLatency = body.latency_ms;
  return {
    status: 'valid',
    complexity: value as Exclude<ValidComplexity, 'reasoning'>,
    confidence: typeof confidence === 'number' ? confidence : null,
    noneProbability: typeof noneProbability === 'number' ? noneProbability : null,
    modelLatencyMs: typeof modelLatency === 'number' ? modelLatency : null,
    inputTokens: typeof usageInput === 'number' ? usageInput : null,
  };
}

/**
 * 一次 L2-tier Laya systemone 调用（fetch 可注入便于离线测试）。
 * 骨架复制自 `layaActiveRouter.callLayaActiveDecision`，保持 Bearer +
 * AbortController + status check + JSON parse 同形状，但**不 import** Stage2 模块。
 */
export async function callL2LayaTierClassification(input: {
  taskText: string;
  config: L2LayaCallConfig;
  timeoutMs: number;
  fetchImpl?: typeof fetch;
}): Promise<L2LayaDecision> {
  const fail = (status: L2LayaDecisionStatus, detail: string): L2LayaDecision => ({
    status,
    complexity: null,
    confidence: null,
    noneProbability: null,
    modelLatencyMs: null,
    latencyMs: 0,
    inputTokens: null,
    errorDetail: detail,
  });
  if (!input.config.endpoint || !input.config.model || !input.config.apiKey) {
    return fail('not_ready', 'endpoint/model/apiKey missing (all required; no default)');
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
      body: JSON.stringify(
        buildL2LayaPayload({ model: input.config.model, taskText: input.taskText }),
      ),
      signal: AbortSignal.timeout(input.timeoutMs),
    });
    const parsed = parseL2LayaTierDecision(await res.json());
    const base = { ...parsed, latencyMs: Date.now() - started };
    if (!res.ok) {
      return { ...base, status: 'http_error', complexity: null, errorDetail: `http ${res.status}` };
    }
    return { ...base, errorDetail: null };
  } catch (error) {
    const elapsed = Date.now() - started;
    const aborted =
      error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
    return {
      status: aborted ? 'timeout' : 'invalid',
      complexity: null,
      confidence: null,
      noneProbability: null,
      modelLatencyMs: null,
      latencyMs: elapsed,
      inputTokens: null,
      errorDetail: error instanceof Error ? error.message : String(error),
    };
  }
}

// ─────────────────────────────────────────────────────────────────────────
// 主链 entry（骨架，Step 3 在 main.ts / adapter 才接 wire）
// ─────────────────────────────────────────────────────────────────────────

export type L2LayaChainSource = 'laya' | 'llm_fallback';

export type L2ChainResult = {
  /** 链路 B 恒为 null（D1），调用方据此绕开 classification 路径。 */
  classification: null;
  /** 生效 complexity（Laya valid → laya 给的；fallback → 兜底腿给的）。 */
  complexity: ValidComplexity | null;
  /** 兜底是否被触发。 */
  fallbackApplied: boolean;
  /** 兜底腿给的 complexity（fallbackApplied=true 时与 complexity 相同）。 */
  fallbackComplexity: ValidComplexity | null;
  /** 生效模型名：laya → 'xjyh-jev-1.1'；fallback → 'ic-model'。 */
  model: string;
  /** 主路径来源（用于 trace/台账区分）。 */
  source: L2LayaChainSource;
  /** Laya 主路径的失败原因（兜底腿的真实失败原因见 fallbackFailure）。 */
  failure: L2FailureReason | null;
  /** Laya 真实延迟（ms）；race arm 不适用。 */
  latencyMs: number;
  /** Laya 自报 model latency（ms）；race arm 不适用。 */
  modelLatencyMs: number | null;
  /** 影子 race 字段（C3）：调用方 fire-and-forget 起跑后由台账入口处回填。 */
  shadowRaceComplexity?: ValidComplexity | null;
  shadowRaceLatencyMs?: number | null;
  shadowRaceLegCount?: number | null;
};

/** 失败 Laya 决策 → driver 内部 L2FailureReason。 */
function toL2Failure(status: L2LayaDecisionStatus): L2FailureReason {
  switch (status) {
    case 'timeout':
      return 'timeout';
    case 'http_error':
      return 'transport-error';
    case 'not_ready':
      return 'no-verdict';
    case 'invalid':
    default:
      return 'no-verdict';
  }
}

/**
 * 链路 B 主入口（**本 Step 不导出给通道**；Step 3 由 main.ts / adapter 调用）。
 *
 * 不负责触发 race 影子——race 影子由调用方在自己 tick 内独立 fire-and-forget
 * 并发跑，本函数只确保主路径不被影子阻塞。
 *
 * @param deps.runLlmFallback 单腿兜底（默认调用方注入 `classifyDirectComplexityOutcome`）
 */
export async function classifyDirectByLayaChain(input: {
  taskText: string;
  config?: L2LayaCallConfig;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  env?: Record<string, string | undefined>;
  deps: {
    runLlmFallback: () => Promise<{
      classification: { complexity: ValidComplexity } | null;
      failure: L2FailureReason | null;
      model: string;
      latencyMs: number;
    }>;
  };
}): Promise<L2ChainResult> {
  const env = input.env ?? process.env;
  const config = input.config ?? readL2LayaCallConfig(env);
  const timeoutMs = input.timeoutMs ?? readL2LayaTimeoutMs(env);

  const decision = await callL2LayaTierClassification({
    taskText: input.taskText,
    config,
    timeoutMs,
    fetchImpl: input.fetchImpl,
  });

  if (decision.status === 'valid' && decision.complexity) {
    const model = (config.model ?? 'laya').trim() || 'laya';
    return {
      classification: null,
      complexity: decision.complexity,
      fallbackApplied: false,
      fallbackComplexity: null,
      model,
      source: 'laya',
      failure: null,
      latencyMs: decision.latencyMs,
      modelLatencyMs: decision.modelLatencyMs,
    };
  }

  // Laya invalid/timeout/http_error/not_ready → 单腿兜底，不走 race。
  const fb = await input.deps.runLlmFallback();
  // P0 修正（2026-11-10 拍板）：双挂时 `failure` 记**Laya 的原始失败态**——
  // 由 Laya 决策的 status 推（toL2Failure），不取 fb.failure。
  // 理由：本字段是 L2 分类器在台账 `l2Status` 上的唯一签名，若记兜底腿的
  // outcome.failure（transport-error 居多），laya 的真因（timeout 居多）就
  // 完全被覆盖，复盘无法分辨「Laya 不响应」与「Laya 响应但兜底腿挂」。
  // 兜底腿自己的 failure 已通过其延迟 / 是否给出 classification 在
  // fallbackApplied / fallbackComplexity / complexity 三字段联合表达。
  return {
    classification: null,
    complexity: fb.classification?.complexity ?? null,
    fallbackApplied: true,
    fallbackComplexity: fb.classification?.complexity ?? null,
    model: fb.model,
    source: 'llm_fallback',
    failure: fb.classification ? null : toL2Failure(decision.status),
    latencyMs: decision.latencyMs,
    modelLatencyMs: decision.modelLatencyMs,
  };
}
