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

import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';

import type { ClassifyDirectRaceResult } from './directCoworkClassify';
import type { L2FailureReason, ValidComplexity } from './directCoworkClassifyContract';
import { isValidComplexity } from './directCoworkClassifyContract';
import { getNativeTraceDir } from './layaNativeTrace';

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
// L2-tier criteria v3.3（2026-11-10 终版，取代裁决⑫口径）
// ─────────────────────────────────────────────────────────────────────────

export const L2_LAYA_CRITERIA_INSTRUCTIONS =
  '仅按任务描述的实际执行负载从三档选最贴近的一档。基准：①区分询问/讨论/计划咨询与要求实际执行，只产生口头或文字结论的不升档；②挂载技能、插件或数字员工不代表任务复杂；③只依据明确写出的信息判断，不假设未提供的附件、工具或隐藏工作量，不凭任务名称或交付物字面升档。' as const;

export const L2_LAYA_CRITERIA = {
  simple:
    '闲聊问候、事实查询、概念解释、短句翻译、改措辞；仅询问「如何做」的计划咨询与只讨论不执行的对话。不产出成果物。',
  medium:
    '需要 1-3 步推理或单次写作/工具调用：常规写作、总结、翻译、局部代码或调试——解释、修改单个函数等局部任务按本档起判；轻量转写与版式转换（原样转文档、改排版、插小表格）；单张示意图或流程图的图形生成（如 SVG）；自拟虚构内容的数据/文档类轻交付（虚构数据小表格、公式化短文——不要求真实可运行的场景）。',
  complex:
    '要求实际执行的重负载，满足其一即本档：①真实读取并整理材料、产出完整结构化成果（正式纪要、报告、成型多表）——即使仅单个文件；②要求实际写出可运行的代码交付——完整网页、应用或脚本的实现，判据是要求生成文件并实际运行验证（即使单文件、即使演示用途；仅制作示意图或图形排版不在此列）；③实际访问网页、提取多项信息、核验来源、保存结果等真实工具操作——不因答案简短降档、不要求多步；④完整成体系的大型结构化交付（多模块系统并测试、成体系多页演示）；⑤跨多系统多文件综合、需大量检索并逐条核验来源的合成；⑥确有复杂数学推导或严密逻辑论证的（不单设推理档）。',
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
// L2 影子 race trace（C3-radical 解：独立 trace 落盘，零 bounded-await）
// ─────────────────────────────────────────────────────────────────────────

/**
 * 2026-11-10 终案（取代 bounded-await C3）：影子 race 不在台账写入处做
 * 「~500ms 有界等待」——那个等待实际串行在 turn 路径上（并发下既等不满、
 * 又白等），复盘口径里 shadow 字段大面积 null 是机制本身造成的。
 * 改为：race promise settle 后（race 自带 2500ms 窗口，promise 永远 settle）
 * fire-and-forget 追加到独立 trace 文件，主 turn 路径零等待、零影子开销；
 * race 的真实端到端时延=fire→settle 全量，60/60 组都有 race 判档。
 * 台账侧 shadowRace* 只保留可选快照直填（Step 3 已写），不再做 bounded-await。
 */
export const L2_SHADOW_TRACE_FILE_NAME = 'l2-shadow-race.jsonl';

export const L2_SHADOW_TRACE_FILE_ENV = 'COWORK_L2_SHADOW_TRACE_FILE' as const;

export type L2ShadowRaceTrace = {
  /** 关联键（与 routing ledger `run_id`、native-trace `native_run_id`、
   *  skill-routing-trace `run_id` 同值；direct 通道没有 runId 概念时退化
   *  为 sessionId+ts 派生键——调用方负责生成并一致传入）。 */
  run_id: string;
  ts: string;
  sessionId: string;
  channel: 'direct' | 'engine';
  /** 影子 race 的真实端到端时延（fire→settle 全量，不被任何观察窗截断）。 */
  settleMs: number;
  /** 影子 race 腿数（ClassifyDirectRaceResult.legCount → 计费可观测）。 */
  legCount: number | null;
  /** 影子 race 胜腿 model（race.model）；全灭为空串。 */
  model: string;
  /** 影子 race 判定的 complexity（null = 全灭/null 轮）。 */
  complexity: ValidComplexity | null;
  /** 影子 race 失败原因（race.failure；null = 成功）。 */
  failure: L2FailureReason | null;
};

export function resolveL2ShadowTraceFile(env: NodeJS.ProcessEnv = process.env): string | null {
  const explicit = (env[L2_SHADOW_TRACE_FILE_ENV] ?? '').trim();
  if (explicit) return explicit;
  const dir = getNativeTraceDir();
  return dir ? join(dir, L2_SHADOW_TRACE_FILE_NAME) : null;
}

/** fire-and-forget：trace 写失败只告警，绝不影响路由主路径。 */
export function appendL2ShadowRaceTraceLine(trace: L2ShadowRaceTrace): boolean {
  const file = resolveL2ShadowTraceFile();
  if (!file) return false;
  try {
    mkdirSync(dirname(file), { recursive: true });
    appendFileSync(file, `${JSON.stringify(trace)}\n`, 'utf8');
    return true;
  } catch {
    return false;
  }
}

/**
 * 调用方在影子 race fire-and-forget 起跑后把 promise 交给本函数：
 * 注册 settle 回调、把 race 结果以完整 settleMs 落 trace。**永不阻塞、永不
 * throw**——race 原本就「fire 即忘」；返回 void，调用方不需要 await。
 *
 * 命名纪律（防把 trace 写当成「关了又开」）：
 *   - 输入 promise 一定不能是已经在别处 .then(...修改原值的；那是 twoplaces
 *     竞争同一 promise；
 *   - 失败由 race.{failure} 报告或上层 catch(then null)——本函数两种都能写。
 */
export function settleShadowRaceTrace(input: {
  promise: Promise<ClassifyDirectRaceResult | null>;
  runId: string;
  sessionId: string;
  channel: 'direct' | 'engine';
  startedAtMs: number;
}): void {
  input.promise
    .then((result) => {
      appendL2ShadowRaceTraceLine({
        run_id: input.runId,
        ts: new Date().toISOString(),
        sessionId: input.sessionId,
        channel: input.channel,
        settleMs: Date.now() - input.startedAtMs,
        legCount: result?.legCount ?? null,
        model: result?.model ?? '',
        complexity: result?.classification?.complexity ?? null,
        failure: result?.failure ?? null,
      });
    })
    .catch(() => {
      // race 异常路径已被调用方 .catch(() => null) 兜住——这里只负责最后一层
      // 兜底吞掉（fire-and-forget 纪律：绝不 throw 到路由主路径）。
    });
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
