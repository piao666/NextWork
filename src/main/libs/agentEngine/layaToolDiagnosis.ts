/**
 * 形态 B：Laya 工具失败诊断（Tool Failure Diagnosis）。
 *
 * 设计依据：`E:\Nextwork\laya_in\tools\Laya接入工具调用链路_B形态详细设计.md`
 * （2026-11-12 三个前置问题已拍板：外发 `sanitized_authorized`、
 * 候选池走 `tools.effective`、每轮调用上限 3 只观测）。
 *
 * 职责边界（**只做 Laya 协议层**）：
 *   - 本模块**不接收也不返回工具名** —— 能力描述 → 真实工具名的映射由应用层
 *     用 `tools.effective` 的运行时清单完成（见设计文档 §4.2 改动 2b）。
 *     这样本模块保持纯函数、可离线单测，且与工具面增删解耦。
 *   - 本模块**不决定**是否要诊断（开关、阈值、一次性闸都在调用方）；只负责
 *     「给定失败摘要，问 Laya 两个 choice，严格解析」。
 *
 * 两条硬纪律（继承 `layaTierChain` / `layaActiveRouter` 的既有做法）：
 *   1. **严格解析**：任一 choice 缺失/空白/类型错误/越界 → `invalid`，
 *      绝不把非法值伪装成合法结论（回退交给调用方）；
 *   2. **never throws**：配置缺失 → `not_ready` 且**不发起任何请求**；
 *      网络/超时/坏 body 全部收敛成 status，不向上抛。
 *
 * 与 Stage2 三件套（`layaActiveRouter` / `skillActivePolicy` /
 * `skillRoutingTrace`）零 import、零共享 transport —— 与 `layaTierChain`
 * 的 R4 红线同一口径。只复用两处纯函数：
 *   - `getNativeTraceDir`（trace 落盘目录，与 native/ledger 同源）；
 *   - `sanitizeTaskText`（外发脱敏，是 `layaShadow` 的公开纯函数）。
 */
import { createHash } from 'node:crypto';
import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { getNativeTraceDir } from './layaNativeTrace';
import { sanitizeTaskText } from './layaShadow/shadowInputBuilder';

// ─────────────────────────────────────────────────────────────────────────
// 封闭集合（Laya 的 criteria 只能是常量表，不能是运行时工具名）
// ─────────────────────────────────────────────────────────────────────────

/**
 * 失败类别（B1）。六类 + `unknown` 兜底。
 *
 * 为什么是这六类：它们对应**不同的下一步动作**——参数错要回读 schema、
 * 前置缺失要先建资源、权限不足要换路径或如实报告、服务不可用要等待、
 * 工具不存在要换工具、偶发失败才值得重试。类别如果只用来「描述」而
 * 不改变建议，就没有接入价值。
 */
export const TOOL_FAILURE_CLASSES = [
  'invalid_arguments',
  'missing_prerequisite',
  'permission_denied',
  'service_unavailable',
  'tool_not_found',
  'transient',
  'unknown',
] as const;

export type ToolFailureClass = (typeof TOOL_FAILURE_CLASSES)[number];

export const TOOL_FAILURE_CLASS_CRITERIA: Readonly<Record<ToolFailureClass, string>> = {
  invalid_arguments:
    '参数格式错误、字段缺失、类型不符，或参数取值超出允许范围。',
  missing_prerequisite:
    '前置条件不满足：文件或目录不存在、依赖未安装、上游资源尚未创建。',
  permission_denied:
    '权限不足、被策略拒绝、沙箱阻止、需要授权但未授权。',
  service_unavailable:
    '外部服务不可用、网络超时、连接被拒、上游 5xx。',
  tool_not_found:
    '工具不存在、未在当前工具面中、或已被禁用。',
  transient:
    '偶发失败（未观察到确定性原因），重试有可能成功。',
  unknown:
    '失败内容不足以判断类别。',
};

export const TOOL_FAILURE_CLASS_INSTRUCTIONS =
  '判断这次工具失败最可能属于哪一类，必须从候选中选择且只能选择一类。'
  + '只依据给出的失败摘要判断，不臆测未提供的信息；摘要不足以判断时选 unknown。';

/**
 * 替代能力（B2）。五项 + `none` 兜底。
 *
 * **输出的是能力，不是工具名**：工具名会随插件安装/卸载、MCP 启停而变，
 * 而 capability 是稳定层。应用层再用 `tools.effective` 的运行时清单做一次
 * 词法匹配把它落成具体工具名（设计文档 §3.2.1）。
 *
 * 为什么是五项：这是工具面的一级能力划分（读/写/执行/检索网络/检索工具）。
 * 更细的粒度（例如区分 grep 与 read）会拉低 Laya 的判定准确率，而且细分
 * 本来就该由应用层的词法匹配决定。
 */
export const ALTERNATIVE_CAPABILITIES = [
  'read_file',
  'write_file',
  'run_command',
  'search_web',
  'search_tools',
  'none',
] as const;

export type AlternativeCapability = (typeof ALTERNATIVE_CAPABILITIES)[number];

export const ALTERNATIVE_CAPABILITY_CRITERIA: Readonly<Record<AlternativeCapability, string>> = {
  read_file: '读取文件或目录内容。',
  write_file: '写入、创建或修改文件。',
  run_command: '执行命令行程序。',
  search_web: '检索或抓取网络信息。',
  search_tools: '先重新搜索可用工具再决定。',
  none: '没有更合适的下一步能力。',
};

export const ALTERNATIVE_CAPABILITY_INSTRUCTIONS =
  '完成原任务最有希望的下一种能力是什么？只按任务本身的需要判断，'
  + '不要考虑当前是否真的装了对应工具。没有更合适的下一步时选 none。';

// ─────────────────────────────────────────────────────────────────────────
// 配置（R3：无硬编码默认；任一缺失即 not_ready，不外发任何数据）
// ─────────────────────────────────────────────────────────────────────────

const ENV_ENDPOINT = 'COWORK_TOOL_DIAGNOSIS_ENDPOINT';
const ENV_MODEL = 'COWORK_TOOL_DIAGNOSIS_MODEL';
const ENV_API_KEY = 'COWORK_TOOL_DIAGNOSIS_API_KEY';
const ENV_TIMEOUT = 'COWORK_TOOL_DIAGNOSIS_TIMEOUT_MS';
const ENV_ENABLED = 'COWORK_TOOL_DIAGNOSIS';
const ENV_EGRESS = 'COWORK_TOOL_DIAGNOSIS_EGRESS';

/** Stage2 的同一网关（缺省回退），与 `layaTierChain` 的 D6 三层读取同口径。 */
const STAGE2_ENDPOINT_ENV = 'NEXTWORK_LAYA_ACTIVE_ENDPOINT';
const STAGE2_MODEL_ENV = 'NEXTWORK_LAYA_ACTIVE_MODEL';
const STAGE2_API_KEY_ENV = 'NEXTWORK_LAYA_ACTIVE_API_KEY';

/**
 * 默认 1500ms：比 L2 路由的 2000ms 更紧。
 *
 * 这不是「主路径超时」，而是「steer 送达延迟预算」——诊断本身是
 * fire-and-forget，但它决定了判词什么时候能出现在模型面前。实测 P95 ≈
 * 384ms（Laya 900ms 预算下的基线），1500ms 留约 4 倍余量。
 */
export const DEFAULT_TOOL_DIAGNOSIS_TIMEOUT_MS = 1500;

/**
 * 单次外发的**整个 state** 字节上限（UTF-8）。
 *
 * 2026-11-16 审计修正：原实现按**字符**截断（`slice(0, 500)`）却按**字节**
 * 记 trace，而统计脚本的 `maxEgressBytesP95` 也是 500 字节。中文摘要下
 * 「500 字符」= 1500 字节，判据必然失败——是口径错误，不是真实风险。
 *
 * 现在统一按字节：state 总字节数 ≤ 本值。摘要的可用预算 = 本值 − 前缀字节数，
 * 由 `buildLayaToolDiagnosisState` 计算。
 *
 * ⚠️ 与 `scripts/perf/cr-tool-diagnosis-stats.cjs` 的 `maxEgressBytesP95`
 * 必须保持相等，否则报告与实现会各说各话。
 */
export const MAX_DIAGNOSIS_EGRESS_BYTES = 500;

/**
 * 按 UTF-8 字节截断，**不切断多字节字符**。
 *
 * 直接 `Buffer.subarray(0, n).toString()` 会在边界留下 U+FFFD 替换符；外发内容
 * 里出现一个莫名的 `�` 会让 Laya 的判定输入失真。
 */
export function truncateUtf8Bytes(text: string, maxBytes: number): string {
  if (maxBytes <= 0) return '';
  const buffer = Buffer.from(text, 'utf8');
  if (buffer.length <= maxBytes) return text;
  let end = maxBytes;
  // UTF-8 续字节形如 10xxxxxx；落在边界上说明该字符被切断，回退到它的首字节。
  while (end > 0 && (buffer[end]! & 0xc0) === 0x80) end -= 1;
  return buffer.subarray(0, end).toString('utf8');
}

export type LayaToolDiagnosisConfig = {
  endpoint: string | null;
  model: string | null;
  apiKey: string | null;
};

/**
 * 开关：默认关。`COWORK_TOOL_DIAGNOSIS=laya` 才启用。
 *
 * 与 L2 链路的 `resolveL2ChainMode` 不同，这里**不做**「配置齐全就默认开」
 * 的自动判定：工具失败诊断是新链路，默认关是灰度纪律的一部分。
 */
export function isLayaToolDiagnosisEnabled(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return (env[ENV_ENABLED] ?? '').trim().toLowerCase() === 'laya';
}

/** 三层读取：`COWORK_TOOL_DIAGNOSIS_*` 优先，缺省回 Stage2 的 `NEXTWORK_LAYA_ACTIVE_*`。 */
export function readLayaToolDiagnosisConfig(
  env: Record<string, string | undefined> = process.env,
): LayaToolDiagnosisConfig {
  return {
    endpoint: env[ENV_ENDPOINT]?.trim() || env[STAGE2_ENDPOINT_ENV]?.trim() || null,
    model: env[ENV_MODEL]?.trim() || env[STAGE2_MODEL_ENV]?.trim() || null,
    apiKey: env[ENV_API_KEY]?.trim() || env[STAGE2_API_KEY_ENV]?.trim() || null,
  };
}

export function readLayaToolDiagnosisTimeoutMs(
  env: Record<string, string | undefined> = process.env,
): number {
  const raw = Number(env[ENV_TIMEOUT]);
  return Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_TOOL_DIAGNOSIS_TIMEOUT_MS;
}

// ─────────────────────────────────────────────────────────────────────────
// 外发脱敏（§5.3 / §5.4）
// ─────────────────────────────────────────────────────────────────────────

/**
 * 易变 token（与 `openclawRuntimeAdapter` 的 `VOLATILE_FAILURE_PATTERNS` 同源）。
 *
 * 为什么外发前也要清：同一句错误里的 UUID/时间戳每次不同，会让 Laya 把
 * 「同一个失败的第 5 次」看成五个不同的失败，直接毁掉它的判定输入。
 */
const VOLATILE_PATTERNS: readonly RegExp[] = [
  /\d{4}-\d{2}-\d{2}[t ]\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:z|[+-]\d{2}:\d{2})?/giu,
  /\d{1,2}:\d{2}:\d{2}(?:\.\d{1,6})?/gu,
  /\b(?:attempt|retry)\b[\s#:=]*\d+/giu,
  /\b\d+(?:\.\d+)?\s?(?:ns|us|ms|seconds?|minutes?|hours?|s)\b/giu,
  /\b(?:pid|ppid)\b[\s#:=]*\d+/giu,
  /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/giu,
];

export type DiagnosisEgress = {
  /** 实际外发的 **state 总**字节数（UTF-8），含 `工具：/连续失败次数：/失败摘要：` 前缀。 */
  bytes: number;
  /** 外发内容的 sha256 前 16 位；**不是明文**，用于事后回溯同一份输入。 */
  digest: string;
  text: string;
};

/**
 * 外发策略（2026-11-16 审计 D12 补）。
 *
 * 与 `layaShadow` 的 `ShadowEgressPolicy` **同形但独立**——本模块不 import 引擎
 * （纪律见文件头），所以这里重新声明一份，由适配器负责把 shadow 的策略传进来。
 * 两个值的语义：
 *   - `sanitized_authorized`（默认）：发脱敏后的摘要；
 *   - `digest_only`：**只发 sha256 摘要，不发任何原文**。
 *
 * 为什么需要它：诊断外发的是**工具结果文本**，属于 shadow 头部红线里的
 * 「工具结果」——那份红线要求「绝不发送工具结果」。灰度期允许外发是产品决策
 * （`sanitized_authorized`），但**必须留一个运行时可切回只发摘要的降级阀**，
 * 否则出问题时唯一手段是整体关闭诊断。
 */
export type LayaToolDiagnosisEgressMode = 'sanitized_authorized' | 'digest_only';

/**
 * 读取诊断自己的外发策略。
 *
 * 优先级（2026-11-16 审计 D12）：
 *   1. `COWORK_TOOL_DIAGNOSIS_EGRESS` 显式设置 → 用它；
 *   2. 否则继承 shadow 的 `LAYA_SHADOW_EGRESS_POLICY`——运维把 shadow 切到
 *      `digest_only` 时，诊断**必须一起降级**，不能让「已经降级了」变成错觉；
 *   3. 都没设 → `sanitized_authorized`（产品决策，见 HANDOFF §十 决策 1）。
 *
 * 注意 `synthetic_only` 的语义是「只有合成输入才发原文」，而工具失败文本
 * 永远不是合成输入，所以它**等价于 `digest_only`**。这不是偷懒：按字面执行
 * 会让诊断在所有真实流量上只剩摘要，与直接降级无差别。
 */
export function resolveLayaToolDiagnosisEgressMode(
  env: Record<string, string | undefined> = process.env,
): LayaToolDiagnosisEgressMode {
  const own = (env[ENV_EGRESS] ?? '').trim();
  const shadow = (env.LAYA_SHADOW_EGRESS_POLICY ?? '').trim();
  const effective = own || shadow;
  if (effective === 'digest_only' || effective === 'synthetic_only') return 'digest_only';
  return 'sanitized_authorized';
}

/**
 * state 的固定前缀（摘要之前的部分）。
 *
 * 单独抽出来是为了让「摘要可用预算」可算：`MAX_DIAGNOSIS_EGRESS_BYTES − 前缀字节`
 * 才是摘要能占的字节数。前缀与载荷拼接必须共用同一个函数，否则两处一旦漂移，
 * 截断预算就会算错。
 */
export function buildLayaToolDiagnosisStatePrefix(input: {
  toolName: string;
  repeats: number;
}): string {
  return [
    `工具：${input.toolName}`,
    `连续失败次数：${input.repeats}`,
    '失败摘要：',
  ].join('\n');
}

/**
 * 生成外发摘要：易变 token 清空 → 敏感信息脱敏 → 按字节截断。
 *
 * 截断预算（2026-11-16 审计修正）：`maxBytes` 是**整条 state** 的上限，
 * `reservedBytes` 是前缀已占用的字节数，摘要实际可用 `maxBytes − reservedBytes`。
 * 这样 trace 里的 `egress_bytes` 与统计脚本的 `maxEgressBytesP95` 才是同一口径。
 *
 * 残留风险（设计文档 §5.4 已记录）：`sanitizeTaskText` 是「最小必要」脱敏，
 * **不承诺**识别业务主键（订单号）、自定义错误码、内部接口 JSON 片段。
 * 因此 trace 只落 `digest` 与 `bytes`，不落明文。
 *
 * `mode = 'digest_only'` 时**不发任何原文**：`text` 是占位符而不是空串
 * （空摘要会让 Laya 当成格式错误），`digest` 仍按真实摘要算（供事后回溯），
 * `bytes` 记实际外发的占位符字节数。
 */
export function prepareDiagnosisEgress(
  rawFailureText: string,
  options?: {
    reservedBytes?: number;
    maxBytes?: number;
    mode?: LayaToolDiagnosisEgressMode;
  },
): DiagnosisEgress {
  let shaped = rawFailureText.replace(/\s+/g, ' ').trim();
  for (const pattern of VOLATILE_PATTERNS) {
    shaped = shaped.replace(pattern, '#');
  }
  const sanitized = sanitizeTaskText(shaped).replace(/\s+/g, ' ').trim();

  const maxBytes = options?.maxBytes ?? MAX_DIAGNOSIS_EGRESS_BYTES;
  const reservedBytes = options?.reservedBytes ?? 0;
  const mode = options?.mode ?? 'sanitized_authorized';

  if (mode === 'digest_only') {
    // 摘要本身仍是「原文的指纹」，所以先算它再丢弃明文——这样 trace 的
    // `egress_preview_digest` 仍可回溯，而 Laya 只收到占位符。
    const digest = createHash('sha256').update(sanitized).digest('hex').slice(0, 16);
    return {
      text: DIGEST_ONLY_PLACEHOLDER,
      bytes: reservedBytes + Buffer.byteLength(DIGEST_ONLY_PLACEHOLDER, 'utf8'),
      digest,
    };
  }

  const summary = truncateUtf8Bytes(sanitized, maxBytes - reservedBytes);
  // state 总字节 = 前缀 + 摘要；摘要为空时载荷用「（空）」占位，这里按它计。
  const bytes = reservedBytes + Buffer.byteLength(summary || '（空）', 'utf8');
  return {
    text: summary,
    bytes,
    digest: createHash('sha256').update(summary).digest('hex').slice(0, 16),
  };
}

/**
 * `digest_only` 模式下发进 state 的占位符。
 *
 * 为什么不是空串：`state` 里「失败摘要：」后面空着，Laya 会把这次调用当成
 * 格式错误（`invalid`），而我们要的是「按契约降级、仍给出一个判定」。占位符
 * 明确告诉模型「摘要被策略隐去」，`unknown` 才是预期答案。
 */
export const DIGEST_ONLY_PLACEHOLDER = '（摘要按外发策略隐去）';

// ─────────────────────────────────────────────────────────────────────────
// Payload / Parser / Transport
// ─────────────────────────────────────────────────────────────────────────

/** 组装 systemone 请求体：一次调用同时问 B1 与 B2（多问题映射零额外延迟）。 */
export function buildLayaToolDiagnosisPayload(input: {
  model: string;
  toolName: string;
  repeats: number;
  failureSummary: string;
}): { model: string; state: string; questions: Record<string, unknown> } {
  const prefix = buildLayaToolDiagnosisStatePrefix({
    toolName: input.toolName,
    repeats: input.repeats,
  });
  return {
    model: input.model,
    // 前缀拼接必须共用 `buildLayaToolDiagnosisStatePrefix`：截断预算按它算，
    // 两处一旦漂移，`egress_bytes` 就会与真实 state 不符。
    state: `${prefix}${input.failureSummary || '（空）'}`,
    questions: {
      failure_class: {
        type: 'choice',
        instructions: TOOL_FAILURE_CLASS_INSTRUCTIONS,
        criteria: TOOL_FAILURE_CLASS_CRITERIA,
      },
      alternative_capability: {
        type: 'choice',
        instructions: ALTERNATIVE_CAPABILITY_INSTRUCTIONS,
        criteria: ALTERNATIVE_CAPABILITY_CRITERIA,
      },
    },
  };
}

export type LayaToolDiagnosisStatus =
  | 'valid'
  | 'invalid'
  | 'timeout'
  | 'http_error'
  | 'not_ready';

export type LayaToolDiagnosis = {
  status: LayaToolDiagnosisStatus;
  /** valid 时是六类之一；其余一律 null（不伪造成合法结论）。 */
  failureClass: ToolFailureClass | null;
  /** valid 时是六项能力之一（含 `none`）；其余一律 null。 */
  alternativeCapability: AlternativeCapability | null;
  confidence: number | null;
  /** fetch 端到端耗时（含网络/网关）。 */
  latencyMs: number;
  /** 模型自报 latency_ms；非法为 null。 */
  modelLatencyMs: number | null;
  inputTokens: number | null;
  errorDetail: string | null;
};

type RawAnswers = {
  answers?: Record<string, unknown>;
  usage?: { input_tokens?: unknown };
  latency_ms?: unknown;
};

function isFailureClass(value: string): value is ToolFailureClass {
  return (TOOL_FAILURE_CLASSES as readonly string[]).includes(value);
}

function isAlternativeCapability(value: string): value is AlternativeCapability {
  return (ALTERNATIVE_CAPABILITIES as readonly string[]).includes(value);
}

function readChoice(answer: unknown): string | null {
  if (!answer || typeof answer !== 'object' || Array.isArray(answer)) return null;
  const choice = (answer as { choice?: unknown }).choice;
  if (typeof choice !== 'string') return null;
  const trimmed = choice.trim();
  return trimmed || null;
}

/**
 * 严格解析：**两个** choice 都必须在各自封闭集合内，否则整体 `invalid`。
 *
 * 为什么不允许「一个合法一个非法就采用合法的那个」：两个问题共享同一份
 * state，一个越界说明模型这次输出不可信；部分采信会把不确定的判定当成
 * 确定的诊断递给模型，比直接回退模板更危险。
 */
export function parseLayaToolDiagnosis(
  raw: unknown,
): Omit<LayaToolDiagnosis, 'latencyMs' | 'errorDetail'> {
  const invalid = (): Omit<LayaToolDiagnosis, 'latencyMs' | 'errorDetail'> => ({
    status: 'invalid',
    failureClass: null,
    alternativeCapability: null,
    confidence: null,
    modelLatencyMs: null,
    inputTokens: null,
  });
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return invalid();
  const body = raw as RawAnswers;
  if (!body.answers || typeof body.answers !== 'object' || Array.isArray(body.answers)) {
    return invalid();
  }

  const failureClass = readChoice(body.answers.failure_class);
  if (!failureClass || !isFailureClass(failureClass)) return invalid();

  const alternativeCapability = readChoice(body.answers.alternative_capability);
  if (!alternativeCapability || !isAlternativeCapability(alternativeCapability)) {
    return invalid();
  }

  const rawConfidence = (body.answers.failure_class as { confidence?: unknown }).confidence;
  const modelLatency = body.latency_ms;
  const inputTokens = body.usage?.input_tokens;
  return {
    status: 'valid',
    failureClass,
    alternativeCapability,
    confidence: typeof rawConfidence === 'number' ? rawConfidence : null,
    modelLatencyMs: typeof modelLatency === 'number' ? modelLatency : null,
    inputTokens: typeof inputTokens === 'number' ? inputTokens : null,
  };
}

/**
 * 一次 Laya systemone 诊断调用（fetch 可注入以便离线测试）。
 *
 * **never throws**：所有失败路径都收敛成 status。调用方据此决定回退。
 */
export async function callLayaToolDiagnosis(input: {
  toolName: string;
  repeats: number;
  failureSummary: string;
  config: LayaToolDiagnosisConfig;
  timeoutMs: number;
  fetchImpl?: typeof fetch;
}): Promise<LayaToolDiagnosis> {
  const fail = (
    status: LayaToolDiagnosisStatus,
    detail: string,
    latencyMs = 0,
  ): LayaToolDiagnosis => ({
    status,
    failureClass: null,
    alternativeCapability: null,
    confidence: null,
    latencyMs,
    modelLatencyMs: null,
    inputTokens: null,
    errorDetail: detail,
  });

  // R3：任一缺失即 not_ready，不发起请求（连 DNS 都不碰）。
  if (!input.config.endpoint || !input.config.model || !input.config.apiKey) {
    return fail('not_ready', 'endpoint/model/apiKey missing (all required; no default)');
  }

  const started = Date.now();
  const doFetch = input.fetchImpl ?? fetch;
  const controller = new AbortController();
  // 双保险：AbortController 关 socket，硬 deadline 防「忽略 signal 的 fetch 实现」。
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeoutGate = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new Error('__laya_tool_diagnosis_timeout__'));
    }, input.timeoutMs);
  });

  try {
    const res = await Promise.race([
      doFetch(input.config.endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Authorization: `Bearer ${input.config.apiKey}`,
        },
        body: JSON.stringify(
          buildLayaToolDiagnosisPayload({
            model: input.config.model,
            toolName: input.toolName,
            repeats: input.repeats,
            failureSummary: input.failureSummary,
          }),
        ),
        signal: controller.signal,
      }),
      timeoutGate,
    ]);
    const latencyMs = Date.now() - started;

    if (!res.ok) {
      return fail('http_error', `http ${res.status}`, latencyMs);
    }

    let body: unknown;
    try {
      body = await Promise.race([res.json(), timeoutGate]);
    } catch (error) {
      if (controller.signal.aborted) return fail('timeout', 'body read timed out', latencyMs);
      return fail(
        'invalid',
        error instanceof Error ? error.message : String(error),
        Date.now() - started,
      );
    }

    return { ...parseLayaToolDiagnosis(body), latencyMs: Date.now() - started, errorDetail: null };
  } catch (error) {
    const elapsed = Date.now() - started;
    const aborted =
      error instanceof Error &&
      (error.name === 'TimeoutError' ||
        error.name === 'AbortError' ||
        error.message === '__laya_tool_diagnosis_timeout__');
    return fail(
      aborted ? 'timeout' : 'invalid',
      error instanceof Error ? error.message : String(error),
      elapsed,
    );
  } finally {
    if (timer) clearTimeout(timer);
  }
}

// ─────────────────────────────────────────────────────────────────────────
// 话术合成（应用层职责：Laya 只判定，措辞必须可审、可测）
// ─────────────────────────────────────────────────────────────────────────

/**
 * 六类失败 → 下一步建议。
 *
 * **为什么必须是穷尽映射**：`Readonly<Record<ToolFailureClass, string>>` 让
 * TypeScript 在 `TOOL_FAILURE_CLASSES` 增删时**编译期报错**。如果写成
 * `Partial<Record<...>>` 或 `Record<string, string>`，新增类别会静默落到
 * `undefined`，判词里少一句建议而没人发现。
 *
 * 措辞纪律：用「likely / probably」而非断言。Laya 的判定基于脱敏摘要，
 * 可能不准；把猜测说成事实会让模型照着走错方向（设计文档 R6）。
 */
export const FAILURE_CLASS_PLAYBOOK: Readonly<Record<ToolFailureClass, string>> = {
  invalid_arguments:
    'The arguments are likely malformed: a field is missing, has the wrong type, or is out of range.',
  missing_prerequisite:
    'A prerequisite is probably missing: the file, directory, dependency, or upstream resource does not exist yet.',
  permission_denied:
    'The operation is likely not permitted: permission, policy, sandbox, or an approval gate blocked it.',
  service_unavailable:
    'The upstream service is likely unavailable: the network timed out, the connection was refused, or the server returned 5xx.',
  tool_not_found:
    'That tool is probably not available in this session: it may be disabled or not part of the current tool surface.',
  transient:
    'This failure looks transient — no deterministic cause was found. One retry with the same arguments is acceptable.',
  unknown:
    'The failure text does not identify a category. diagnose it from the error itself before retrying.',
};

/**
 * 已通过严格校验的诊断。
 *
 * 用**类型**而不是「调用方记得先判 status」来保证：`buildLayaToolFailureFeedback`
 * 只接受这个类型，而它只能由 `toValidDiagnosis` 产出。这样「status 不是 valid
 * 却拿去拼话术」在编译期就过不去。
 */
export type ValidLayaToolDiagnosis = LayaToolDiagnosis & {
  status: 'valid';
  failureClass: ToolFailureClass;
  alternativeCapability: AlternativeCapability;
};

/**
 * 收窄为「已校验」诊断。`status !== 'valid'` 或任一字段越界 → `null`。
 *
 * 这是**第二道校验**（第一道在 `parseLayaToolDiagnosis`）：即便有人构造了
 * 一个 `status: 'valid'` 但字段为 null 的对象，这里也会拦下。
 */
export function toValidDiagnosis(diagnosis: LayaToolDiagnosis | null | undefined): ValidLayaToolDiagnosis | null {
  if (!diagnosis || diagnosis.status !== 'valid') return null;
  const { failureClass, alternativeCapability } = diagnosis;
  if (!failureClass || !isFailureClass(failureClass)) return null;
  if (!alternativeCapability || !isAlternativeCapability(alternativeCapability)) return null;
  return diagnosis as ValidLayaToolDiagnosis;
}

/**
 * 校验应用层解析出的替代工具名。
 *
 * 三条拒绝规则：
 *   1. 非字符串 / 空白 → null（未命中）
 *   2. 与失败工具相同（大小写不敏感）→ null（推荐它自己等于让模型重发）
 *   3. 含控制字符 → null（防止把不可见字符拼进判词）
 */
export function normalizeAlternativeToolName(
  candidate: unknown,
  failedToolName: string,
): string | null {
  if (typeof candidate !== 'string') return null;
  const trimmed = candidate.trim();
  if (!trimmed) return null;
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) return null;
  if (trimmed.toLowerCase() === failedToolName.trim().toLowerCase()) return null;
  return trimmed;
}

export type ToolFailureFeedbackInput = {
  toolName: string;
  repeats: number;
  identicalCallRepeats: number;
  failureText: string;
};

/**
 * 合成最终 steer 判词。
 *
 * **事实陈述部分与 `buildRepeatedToolFailureFeedback` 逐字一致**——即使 Laya
 * 上线后又被关掉，模型看到的语义也连续，不会出现「同一句话突然换了说法」。
 * 增量只有两行：类别 playbook、替代工具名。
 *
 * 严格校验（本函数是最后一个能拦住脏数据的地方）：
 *   - `repeats` 必须是正整数，否则用 1（不让 0/NaN 拼出「连续 0 次」）；
 *   - `alternativeToolName` 走 `normalizeAlternativeToolName` 再校验一次；
 *   - `failureText` 截断到 300 字符（与既有模板一致）。
 */
export function buildLayaToolFailureFeedback(
  input: ToolFailureFeedbackInput,
  diagnosis: ValidLayaToolDiagnosis,
  alternativeToolName?: string | null,
): string {
  const repeats = Number.isInteger(input.repeats) && input.repeats > 0 ? input.repeats : 1;
  const identical = Number.isInteger(input.identicalCallRepeats) && input.identicalCallRepeats > 0
    ? input.identicalCallRepeats
    : 0;
  const preview = (input.failureText ?? '').replace(/\s+/g, ' ').trim().slice(0, 300);

  const playbook = FAILURE_CLASS_PLAYBOOK[diagnosis.failureClass];
  const alternativeName = normalizeAlternativeToolName(alternativeToolName, input.toolName);
  const alternative = alternativeName ? `A likely alternative is \`${alternativeName}\`.` : '';

  return [
    `[system] The tool \`${input.toolName}\` has now returned the same failure ${repeats} times in a row in this turn.`,
    identical >= 2
      ? `The last ${identical} of those calls used byte-identical arguments, so repeating the call cannot help.`
      : 'Those calls differ in their arguments, so the problem is not the exact call but something it depends on.',
    playbook,
    alternative,
    'Decide explicitly how to proceed: retry with different arguments, switch to another tool, or report this step as failed and say why.',
    'Do not issue that same call again — it will produce this same error.',
    preview ? `Failure: ${preview}` : '',
  ]
    .filter(Boolean)
    .join('\n');
}

// ─────────────────────────────────────────────────────────────────────────
// 观测落盘（§6.3：上限 3 只观测）
// ─────────────────────────────────────────────────────────────────────────

export const TOOL_DIAGNOSIS_TRACE_FILE_NAME = 'laya-tool-diagnosis.jsonl';

export const TOOL_DIAGNOSIS_TRACE_FILE_ENV = 'COWORK_TOOL_DIAGNOSIS_TRACE_FILE' as const;

/**
 * 为什么被跳过（只观测，不据此拦截）。
 *
 * 2026-11-16 审计 D6：原枚举还有 `signature_steered` 与 `gate_off`，但两者
 * **从未被写入 trace**——
 *   - `gate_off`：开关关闭时 `resolveToolFailureFeedback` 在写 trace 之前
 *     就 `return fallback()`，设计上就是「零 trace 写入」；
 *   - `signature_steered`：一次性闸在 `recordToolFailure` 里更早返回，
 *     根本走不到诊断方法。
 * 留着它们会让「跳过原因」分布永远只有一类，读报告的人以为实现漏了一半。
 * 真要观测这两条，应该用计数器而不是 trace 行（每 turn 会刷几十条）。
 */
export type ToolDiagnosisSkippedReason = 'none' | 'turn_call_cap';

export type ToolDiagnosisTrace = {
  /** 与 routing ledger / native-trace 同源的关联键。 */
  run_id: string;
  ts: string;
  session_id: string;
  tool_name: string;
  /** 本 turn 第几次诊断调用（1,2,3,4…）。 */
  turn_call_index: number;
  /** 失败签名的重复次数（宽轨计数）。 */
  repeats: number;
  status: LayaToolDiagnosisStatus | 'skipped';
  skipped_reason: ToolDiagnosisSkippedReason;
  failure_class: string | null;
  alternative_capability: string | null;
  /** 应用层由 capability 解析出的真实工具名；null = 未命中。 */
  alternative_tool_resolved: string | null;
  /**
   * 解析出的工具的得分（2026-11-16 审计 D8）。
   *
   * 之前只落 `alternative_tool_resolved`，于是「命中率低」无法区分两种根因：
   * **清单里没有像的工具**（`score = 0`，该补词表）还是**有候选但分数不够**
   * （`score > 0` 且 `rejectedBelowThreshold`，该调阈值）。两者处置完全相反。
   */
  alternative_tool_score: number | null;
  /** 是否因「有候选但低于阈值」而未命中（与「无候选」区分开）。 */
  alternative_tool_rejected_below_threshold: boolean | null;
  latency_ms: number;
  /** 外发 state 的字节数（不含明文）。 */
  egress_bytes: number;
  /** 外发 state 的 sha256 前 16 位（不含明文）。 */
  egress_preview_digest: string;
};

export function resolveToolDiagnosisTraceFile(
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  const explicit = (env[TOOL_DIAGNOSIS_TRACE_FILE_ENV] ?? '').trim();
  if (explicit) return explicit;
  const dir = getNativeTraceDir();
  return dir ? join(dir, TOOL_DIAGNOSIS_TRACE_FILE_NAME) : null;
}

/** fire-and-forget：写失败只告警，绝不影响工具失败处理主路径。 */
export function appendToolDiagnosisTraceLine(
  trace: ToolDiagnosisTrace,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const file = resolveToolDiagnosisTraceFile(env);
  if (!file) return false;
  try {
    mkdirSync(dirname(file), { recursive: true });
    appendFileSync(file, `${JSON.stringify(trace)}\n`, 'utf8');
    return true;
  } catch {
    return false;
  }
}
