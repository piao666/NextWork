/**
 * Direct-channel complexity classifier.
 *
 * Runs one small LLM call through the OpenClaw token proxy (same loopback
 * channel the direct stream uses) to label the user's message with
 * {category, complexity}. Consumed by both routing steps: the direct channel
 * (Step 2, main.ts DirectStart) and the engine sessions.patch channel
 * (Step 3, openclawRuntimeAdapter runTurn) — complex/reasoning upgrades the
 * turn to the strong-tier model (resolveStrongTierModel, coworkAutoFailover.ts
 * — the strong chain head, no longer a frozen constant). Also stored on the
 * pending direct transcript by the renderer for observability.
 *
 * Design constraints (from docs/复杂度路由/问题统计与处置台账.md, measured):
 * - Thinking text arrives on the content channel with no marker and the JSON
 *   may be emitted twice → parse with brace balancing, take the first
 *   complete object, never the naive first-`{`-to-last-`}` slice.
 * - Thinking length is bimodal even at temperature=0 → a hard timeout race
 *   is mandatory; a slow or failed classification silently returns null.
 * - Once a balanced JSON object is seen the rest of the stream is waste →
 *   abort the request as soon as the object parses.
 */
import { net } from 'electron';

import type { TurnPluginIndexEntry } from '../../../shared/pluginRouting';
import {
  isAutoFailoverEnabled,
  resolveNextAutoFailoverModel,
} from './coworkAutoFailover';
import {
  isValidCategory,
  isValidComplexity,
  type L2FailureReason,
  pickL2Failure,
  type ValidComplexity,
} from './directCoworkClassifyContract';
import { CLASSIFY_PROMPT_V3 } from './directCoworkClassifyPrompt';
import { flushSseRest, splitSseFrames } from './sseFrames';

export type DirectComplexity = ValidComplexity;

/** F2：带插件索引时 `pluginIds` 字段的三种异常。合法空数组 `[]` 不在其中。 */
export const CLASSIFY_PLUGIN_ISSUES = ['missing', 'invalid-type', 'invalid-id'] as const;
export type ClassifyPluginIssue = typeof CLASSIFY_PLUGIN_ISSUES[number];

export type DirectClassification = {
  category: string;
  complexity: DirectComplexity;
  /* 2026-11-04 修复③（修复说明 §3.1）：分类器不再下发技能索引、也不再解析
   *  `skillId` —— 此前的 Phase 2 直选链路整体摘除（依据：Phase 2 一致率
   *  81.6% < 90% 未转正，详见《意图路由修复说明.md》§3）。two-stage 技能路由
   *  主轨不受影响。即使模型仍在输出里吐出 skillId 键，解析层也不再读取它
   *  （防守用例见 directCoworkClassify.test.ts）。历史兼容口径见
   *  routingLedger.skillId 的停写注释 —— 台账字段保留类型只为历史行反序列化。 */
  /**
   * Phase 4（2026-10-03 只读期 / 2026-10-04 进写入）：分类器直选的插件 id 列表。
   *  插件侧没有 Two-stage 对照组，`pluginFilter` 是唯一插件路由 —— 所以 2026-11-04
   *  摘技能索引时这条链路**逐字保留**（修复说明 §3.1 红线）。
   *
   * 纪律：
   *   - **是数组**：一轮任务可能跨插件域（「查一下天气再发钉钉」要两个），所以
   *     这里允许多选，去重后截到 `CLASSIFY_PLUGIN_MAX_IDS` 个；没选到 = `[]`。
   *   - **只在传了 `pluginIndex` 的调用里出现** —— `directCoworkClassify.test.ts`
   *     的整对象 `toEqual` 会忽略值为 `undefined` 的键、但**不会**忽略显式
   *     空数组，所以「无索引即无键」是它们继续全绿的前提。
   *
   * **消费**：adapter 把它下发给引擎的 `pluginFilter`，收窄本轮插件工具面 —— 但
   * **只有非空（点名）时才下发**；`[]`（分类器没选到）与 `undefined`（索引未下发）
   * 在消费端一律不下发，工具面保持原样（用户裁决 2026-10-04，理由见
   * openclawRuntimeAdapter chatSendParamsValue 处）。所以这个字段的 `[]` 与
   * `undefined` 在消费端**等价**，但在解析端刻意不同（区别见上面第二条）。
   */
  pluginIds?: string[];
  /**
   * F2：带插件索引时，模型的 `pluginIds` 缺键 / 类型错误 / 全是索引外 id —— 此时
   * **不带 `pluginIds`**（消费端不下发 pluginFilter，权限不扩大），category/complexity
   * 仍可用。它与「模型明确返回 `[]`」是两件事，竞速层据此让完整的腿优先胜出。
   * 只在异常时出现；正常结论里没有这个键。
   */
  pluginIssue?: ClassifyPluginIssue;
};

export type ClassifyDirectComplexityOptions = {
  prompt: string;
  /** Recent user-side questions (assistant replies stripped) for reference
   * resolution; at most the last 2 are used. */
  historyUserMessages?: string[];
  /** Session-level skill/agent context (2026-09-17 leader decision: skill /
   * digital-employee involvement must be JUDGED by the classifier, not
   * hard-forced to the strong tier). A short line describing what the
   * session carries; empty when the session has none. */
  skillContextHint?: string;
  port: number;
  model: string;
  /** Extra request-body fields (e.g. thinking-disable switches — the MaaS
   * gateway passes vendor params through; which one works is an experiment,
   * hence env-driven, see resolveClassifyExtraBody). */
  extraBody?: Record<string, unknown>;
  /** Hard ceiling for the whole classification call. Default 2500ms
   * (0914 领导评审#3: the 4s window felt too long — with the dual-model race
   * (§十#2) a short/medium prompt resolves well inside 2.5s, and a long
   * deliverable prompt that nulls is caught by the long-task fallback
   * instead of the window).
   * ⚠️ 带 `pluginIndex` 时调用方要显式传 `CLASSIFY_WITH_SKILLS_TIMEOUT_MS` ——
   * 索引把 prompt 撑大，2500ms 不够。（2026-11-04 修复③后技能索引不再下发，
   * 这条触发条件只剩插件索引 —— 修复说明 §3.2#14。） */
  timeoutMs?: number;
  /* 2026-11-04 修复③：Phase 2 的 `skillIndex` 字段已删除 —— 分类器不再下发
   *  技能索引、不解析 skillId。此处保留一条注释占位防止误加回来；插件索引见下。 */
  /**
   * Phase 4（2026-10-03 只读期 / 2026-10-04 进写入）：本轮可用的插件索引（只含
   * enabled 的插件，由 pluginManager.listPluginIndexSync 供给；形状见
   * TurnPluginIndexEntry）。
   *
   * 传了才把索引写进 user message、才解析 `pluginIds`；不传 = 这条链路完全不存在，
   * 输出与 Phase 4 之前逐字相同。direct 通道与 cron 出口不传。
   *
   * ⚠️ 与 `skillIndex` 不同，这里**没有对应的「门」** —— 插件侧没有
   * automaticPluginRoutingAllowed 可判（`pluginFilter` 只由分类器结果驱动），下发
   * 条件只能是「分类器本轮真的跑了 && 索引非空」。见 openclawRuntimeAdapter 插件段。
   */
  pluginIndex?: readonly TurnPluginIndexEntry[];
  /**
   * 2026-11-04 费用最小记账：请求 body 构建完成后把字节长度写进 `value`。
   * 由 race 层创建一个容器传给每条腿（腿间共享；竞速并发下各腿的 body 只差
   * model 名，取最大值即代表）。外部调用者不用传 —— 不传则不计量，行为与
   * 此前完全相同。
   */
  requestBytesOut?: { value: number };
  /** 2026-11-04 修复②（修复说明 §2.2）：跨腿取消信号。胜者 settle 时由 race
   * 对其余腿触发。外部调用者一般不用传 —— 传入后该腿会同时受此信号与自身
   * 窗口控制，先到者生效。 */
  abortSignal?: AbortSignal;
};

// B2：提示词全文在 directCoworkClassifyPrompt.ts（V3，含八条判定纪律与裁决④）。
const CLASSIFY_PROMPT = CLASSIFY_PROMPT_V3;

/**
 * 2026-09-28 算法侧补丁：新增「交付物重量」判据段（「判断『生成/制作/产出』类任务…」
 * 那一段）。此前四档定义全是句子层面的（「一句话可答」「需组织知识」），唯一一条纠偏
 * 只覆盖翻译/总结/润色/简化，漏掉「产出交付物」这一整类，于是「帮我做一个ppt」被判
 * writing:draft / simple（2026-09-26 05:52 台账，2373ms 正常返回，不是超时）→ 不满足
 * wantsStrongTier → 整个 PPT 跑在 qwen3.6-flash 上，产出质量崩。同一件事写成
 * 「…写一份报告，并生成一个ppt」就被判 complex 升档（09-21 台账）—— 判据是句子长短，
 * 不是任务重量。
 * 客户端侧的兜底（长任务形态与分类判决取并集，见 openclawRuntimeAdapter.ts）不能替代
 * 这里 —— 词表未扩，「出个周报」这类词表外的重活仍然不升档。
 * 交接文档：docs/复杂度路由/0928-意图分类器提示词问题交接.md
 */

/** Default classification window (ms) — callers re-export the resolved value
 * into the routing ledger so nullReason (timeout vs thinking-tail) is
 * derivable from the record alone. 2500ms since 2026-09-14 (§十#3): with the
 * dual-model race the first VALID verdict wins, so one model's slow/429 tail
 * no longer costs the whole window; a long deliverable prompt that still
 * nulls is handled by the long-task-shape fallback, not a wider window. */
export const DEFAULT_CLASSIFY_TIMEOUT_MS = 2500;
const MAX_HISTORY = 2;

/**
 * 带索引时的独立窗口：带 `pluginIndex` 时用它，2500ms 不够。
 *
 * 索引把 user message 从「一两行」撑成插件目录，模型要多读多判。这条窗口只影响
 * **带插件索引**的调用 —— 不带索引的调用（direct 通道 / 插件未启用 / 非 auto）
 * 仍走 DEFAULT。
 *
 * 2026-11-04 修复③：技能索引已摘除，此前的触发条件「带 skillIndex 或
 * pluginIndex」只剩插件索引（修复说明 §3.2#14）。今天测试环境 0 插件 →
 * 全部分类轮窗口回落 2500ms。
 *
 * ⚠️ 调用点必须把**实际用的窗口**再写回台账的 `tierClassifyTimeoutMs`：
 * `classifyNullReason` 拿它区分「timeout」与「thinking-tail」，写错就误判。
 */
export const CLASSIFY_WITH_SKILLS_TIMEOUT_MS = 3500;

/** Phase 4：插件索引的单条 description 截断长度与总量上限。
 *  与技能那两条是**独立**的（别想着复用）：插件数量少得多（用户装的一般个位数），
 *  描述也更短，所以总量闸给得比技能小 —— 但将来装到十几个插件时，同样的闸能保证
 *  prompt 不被撑爆。 */
const CLASSIFY_PLUGIN_DESC_CHARS = 160;
const CLASSIFY_PLUGIN_INDEX_CHARS = 4000;
/** Phase 4：分类器一轮最多直选几个插件。跨域任务（查天气 + 发钉钉）需要多个，
 *  但不能让模型把整个插件列表都勾上 —— 那等于没选。 */
const CLASSIFY_PLUGIN_MAX_IDS = 3;

/**
 * The strong-tier model is NO LONGER a constant here (2026-09-21): it is the
 * strong chain head in coworkAutoFailover.ts (`resolveStrongTierModel`, now
 * glm-5.3 by product call), so a reorder of that chain actually changes
 * which model complex turns run on. The measured-pick history that used to
 * live in this comment — deepseek-v4-pro-0813 ttft 2.71s vs rejected
 * qwen3.7-max 8.99s / glm-5 14.83s (0911 probe, token proxy,
 * max_tokens=256), domestic-only per the 0914 red line — moved to
 * coworkAutoFailover.ts alongside the chain.
 */

/**
 * FIXED classifier model. The classifier is routing infrastructure, not part
 * of the user's conversation: deriving it from the agent modelRef made the
 * classifier drift with agent model swaps (2026-09-13 ledger line 22: agent
 * moved to qwen3.6-flash → classify also on qwen3.6 → guaranteed timeout —
 * the Step 0 rejected pick, long English thinking vs the 2.5s window).
 *
 * 2026-11-04 算法侧决策（用户转述）：分类器**全线不再写死具体模型**，统一绑
 * NewAPI 映射键 —— 此前的 `deepseek-v4-flash-0731` 是写死的具体模型名，它一旦
 * 被后端下线，two-stage 技能路由（turnSkillRouter，也走 resolveClassifyModel）
 * 整条炸掉且客户端无能为力；绑映射键后后端换目标零发版（与两把竞速备腿同一
 * 思路）。值取第一把键 `ic-model`（与 DIRECT_CLASSIFY_FALLBACK_MODEL 同键：
 * 同一个键在竞速里既是「主腿名」也是「第一备腿」，重合由 resolveRaceLegs 的
 * 去重吸收，不会双发）。
 *
 * Override for experiments: COWORK_DIRECT_CLASSIFY_MODEL.
 */
export const DIRECT_CLASSIFY_MODEL = 'ic-model';

/** Classifier model with the env override applied (empty env → default). */
export function resolveClassifyModel(): string {
  return (process.env.COWORK_DIRECT_CLASSIFY_MODEL || '').trim()
    || DIRECT_CLASSIFY_MODEL;
}

/**
 * Second leg of the dual-model race (0914 领导评审#2: a fixed single
 * classifier is a single point of failure — a 429 on it inverts the fix).
 *
 * 2026-10-27: the previous pick, doubao-seed-2-0-lite (§三 measured runner-up:
 * stable thinking ~219 tokens, clean JSON, slower at 5.6s — as the second leg
 * only its fast tail mattered), went down with the doubao line. The backend
 * now hands us a MAPPING KEY instead: NewAPI resolves `ic-model` to whatever
 * concrete classifier it currently points at, so a model swap on their side
 * needs no client release — the client binds a key, not a model.
 *
 * Disable every fallback leg (single-leg behavior) by setting
 * COWORK_DIRECT_CLASSIFY_FALLBACK_MODEL to an empty value.
 */
export const DIRECT_CLASSIFY_FALLBACK_MODEL = 'ic-model';

/**
 * Third leg (2026-10-27 佳彤要求「加两个保底」): one mapping key is still a
 * single point — if the backend retires that key, or its mapping target goes
 * down wholesale, the leg is simply gone. Two keys can cover for each other.
 * Same contract as the first: the client binds a key, never a model.
 */
export const DIRECT_CLASSIFY_FALLBACK_MODEL_BK = 'ic-model-bk';

/**
 * The fallback legs that actually fire (env overrides applied, in order).
 *
 * env semantics — the 0917 one-shot rollback is preserved:
 * - `COWORK_DIRECT_CLASSIFY_FALLBACK_MODEL` unset → the default first key;
 * - set to empty/blank → **every** fallback leg is disabled (back to a
 *   single-leg race; the incident rollback);
 * - set to anything else → overrides the first key (experiments only).
 * The second key is overridden on its own by
 * `COWORK_DIRECT_CLASSIFY_FALLBACK_MODEL_BK` (empty → drops just that one).
 */
export function resolveClassifyFallbackModels(): string[] {
  const rawPrimary = process.env.COWORK_DIRECT_CLASSIFY_FALLBACK_MODEL;
  if (rawPrimary !== undefined && !rawPrimary.trim()) return [];
  const secondary =
    (process.env.COWORK_DIRECT_CLASSIFY_FALLBACK_MODEL_BK ?? DIRECT_CLASSIFY_FALLBACK_MODEL_BK).trim();
  return [rawPrimary?.trim() || DIRECT_CLASSIFY_FALLBACK_MODEL, secondary].filter(Boolean);
}

/**
 * 2026-11-04 修复①（依据《意图路由分析_skill.md》§六结论 4）+ 算法侧追补：
 * 竞速**恒为两腿**（ic-model / ic-model-bk），不做 env 可配置——
 * - 旧固定主腿 `deepseek-v4-flash-0731` 在 11-03 全天 125 轮只赢 5 轮（4%），
 *   纯陪跑烧钱，已退役；
 * - 同日算法侧决策：`resolveClassifyModel()` 的兜底也换成映射键 `ic-model`
 *   （分类器全线不写死具体模型）—— 主腿名与第一备腿同键，重合由
 *   resolveRaceLegs 的去重吸收，竞速自然两腿；
 * - 要临时加腿做实验用 `COWORK_DIRECT_CLASSIFY_MODEL` / FALLBACK 两个 env
 *   注入（它们是测试注入通道，不是形态开关）。
 *
 * 影响面说清楚：
 * - 全灭后的链上补跑（resolveNextAutoFailoverModel）不受影响 —— 走 default
 *   链，补跑候选与改动前完全相同；usedModels 仍含主腿名，tried 排除语义不变；
 * - 主腿目录预检（不在目录 → 换链候选）随写死主腿一起退役：两把映射键本就
 *   豁免预检（不在平台目录是常态，见 race docblock），主腿=键后预检只会
 *   把活腿错换成链候选。
 * - two-stage 技能路由不受影响（它走 resolveSkillRouteLegs，主腿与兜底腿
 *   同样去重）。
 */

/**
 * Env-injected extra request-body fields for the classifier (§十#3
 * experiment hook: which thinking-disable parameter the MaaS gateway
 * honors has to be measured, e.g.
 * COWORK_DIRECT_CLASSIFY_EXTRA_BODY='{"enable_thinking":false}').
 * Malformed JSON is ignored (empty object) — the classifier must never
 * die on an experiment knob.
 */
export function resolveClassifyExtraBody(): Record<string, unknown> {
  const raw = (process.env.COWORK_DIRECT_CLASSIFY_EXTRA_BODY || '').trim();
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : {};
  } catch {
    return {};
  }
}

/** Outcome of the dual-model race: the winning classification plus WHICH
 * model produced it (the ledger's model field records the classifier
 * actually used). */
export type ClassifyDirectRaceResult = {
  classification: DirectClassification | null;
  /** Winning leg's model ('' when every leg failed). */
  model: string;
  /** 2026-11-04 费用最小记账（分析文档 §2.4 成本盲区）：本轮竞速实际发出的
   *  腿数。三腿都计费、败腿 token 照付，但系统内原本零记账 —— 这个字段让
   *  「每轮付几条腿的钱」从服务商账单问题变成台账可观测问题。缺省 = 调用方
   *  没走 race（规则层 hit 等 0ms 路径）。 */
  legCount?: number;
  /** 同上：单腿请求 body 的字节数（腿与腿之间只差 model 名，量一条即代表
   *  全部）。`requestBytesOut` 容器由 race 层创建并注入每条腿 —— 胜腿先到时
   *  败腿可能还没构建完 body，这里记的是**已构建过**的最大值，仍够对账用。 */
  bodyBytes?: number;
  /** 2026-11-27（L2 三层降级链）：竞速全灭后**是否真的发起了 default 链补跑**。
   *
   *  为什么不复用 `legCount` 判断：legCount 是「实际发出腿数」，而竞速腿数本身
   *  可变（primary 与备腿去重后可能是 2 条，也可能因 `COWORK_DIRECT_CLASSIFY_MODEL`
   *  与备腿不同而变 3 条）。补跑时 legCount = legs.length + 1，所以「legCount >= 3」
   *  在 3 腿竞速下会把「没有补跑」误判成「补跑过」—— 这正是 2026-11-27 首轮
   *  真机验证暴露的 stage 误标。`chained` 是唯一可靠信号。
   *
   *  缺省（undefined）= 没走到补跑判定（早期返回 / 调用方未走 race）。 */
  chained?: boolean;
  /** B2/B5：分类器没给出可用判决时的失败原因（台账 `l2Status` 的来源）。
   *  有判决（含插件字段降级）时为 null；缺省 = 没走 race。 */
  failure?: L2FailureReason | null;
};

/** Race options: the single-leg options plus the live model-catalog
 * snapshot for leg pre-check and chain-candidate filtering. */
export type ClassifyDirectRaceOptions = ClassifyDirectComplexityOptions & {
  /** Live server-model catalog snapshot (short ids) from main.ts; a leg or
   * chain candidate missing from it is treated as retired server-side.
   * null / undefined / EMPTY SET = no snapshot (legs and chain run as-is —
   * an empty set is a transient fetch state, not "everything retired"). */
  availableModelIds?: ReadonlySet<string> | null;
};

/**
 * Classifier race (0914 领导评审#2/#3): the primary and every fallback leg
 * fire CONCURRENTLY with the same window; the first VALID verdict wins, and
 * the moment it settles the losing legs are aborted (2026-11-04 修复② —
 * before that they were left to their own timeout abort; see runRaceLegs).
 * Never rejects.
 *
 * 2026-09-17 failover chaining (leader follow-up to "auto 模式不能写死，
 * 需要有保底" — the classifier's legs are no longer hard-wired):
 * - Both legs null (429/overload double-hit or no snapshot) → exactly ONE
 *   more single-leg attempt on the next untried chain candidate. One, not
 *   the whole chain: each extra leg costs a full classify window (2.5s) of
 *   turn latency, and the null fallback (default tier + long-task shape
 *   upgrade) is already a designed-safe path — the chain keeps the
 *   CLASSIFIER alive, it must not buy that with user-visible latency.
 *   COWORK_AUTO_FAILOVER=0 disables the chaining (incident rollback, the
 *   same switch as the main-conversation failover).
 *
 * 2026-10-27 — from the doubao retirement: fallback legs became backend
 * MAPPING KEYS (ic-model / ic-model-bk). Being absent from the platform
 * model list is their NORMAL state, not evidence of retirement — measured
 * that day the gateway answered `ic-model` with HTTP 200 while the list
 * carried no such id.
 *
 * 2026-11-04 修复① — the catalog pre-check is RETIRED along with the
 * hard-wired primary (deepseek-v4-flash-0731): every leg is now a mapping
 * key (the primary name is resolveClassifyModel()'s default = the first
 * key), all exempt from the pre-check. `availableModelIds` survives only
 * as the chain-retry candidate filter. Two legs, no env shape switch
 * (user decision 2026-11-04); experimental legs go through
 * COWORK_DIRECT_CLASSIFY_MODEL / FALLBACK.
 */
export async function classifyDirectComplexityRace(
  options: ClassifyDirectRaceOptions,
): Promise<ClassifyDirectRaceResult> {
  const fallbackModels = resolveClassifyFallbackModels();
  const availableModelIds = options.availableModelIds && options.availableModelIds.size > 0
    ? options.availableModelIds
    : null;
  // 2026-11-04 修复①：竞速恒两腿 —— 主腿名（resolveClassifyModel 的兜底）
  // 与第一映射键同键，重合由 resolveRaceLegs 去重吸收（依据与取舍见其 docblock）。
  const { legs, usedModels } = resolveRaceLegs(options.model, fallbackModels);
  // Both legs retired with no live replacement on the chain: nothing to
  // fire. Return the honest all-null shape (callers fall to the default
  // tier) instead of hanging on an empty race.
  if (!legs.length) {
    return { classification: null, model: '', failure: 'transport-error' };
  }
  // 费用记账容器：腿内构建 body 后回写长度，race 出口带进结果。
  const requestBytesOut: { value: number } = { value: 0 };
  const result = await runRaceLegs(legs, { ...options, requestBytesOut });
  const raceTelemetry: Pick<ClassifyDirectRaceResult, 'legCount' | 'bodyBytes' | 'chained'> = {
    legCount: legs.length,
    bodyBytes: requestBytesOut.value,
    // 未发起补跑（命中 / 开关关 / 父级取消 / 无候选）都记 false。
    chained: false,
  };
  if (result.classification || !isAutoFailoverEnabled()) {
    return { ...result, ...raceTelemetry };
  }
  // F3：父级已取消（用户停止 / 上游失败）时不再开链补 —— 那是白白多付一条腿的钱，
  // 而且结果也没人要了。
  if (options.abortSignal?.aborted) {
    return { ...result, ...raceTelemetry };
  }
  const chainedModel = resolveNextAutoFailoverModel({
    tier: 'default',
    triedModels: usedModels,
    availableModelIds,
  });
  if (!chainedModel) {
    return { ...result, ...raceTelemetry };
  }
  const chained = await classifyDirectComplexityOutcome({ ...options, model: chainedModel, requestBytesOut });
  // 补跑腿也是计费请求：legCount +1，bodyBytes 取容器现值（补跑与竞速同 body 尺寸）。
  const chainedTelemetry: Pick<ClassifyDirectRaceResult, 'legCount' | 'bodyBytes' | 'chained'> = {
    legCount: legs.length + 1,
    bodyBytes: requestBytesOut.value,
    chained: true,
  };
  if (chained.classification) {
    return { classification: chained.classification, model: chainedModel, failure: null, ...chainedTelemetry };
  }
  // 补跑也没判出来：原因取两轮里信息量最大的那条。
  return {
    ...result,
    failure: pickL2Failure([result.failure, chained.failure]),
    ...chainedTelemetry,
  };
}

/**
 * Resolve the legs the race actually fires.
 *
 * 2026-11-04 修复①后的形态：主腿名默认是 `resolveClassifyModel()` 的兜底
 * （映射键 `ic-model`），与第一备腿同键 —— 去重后竞速恒为两腿。**没有 env
 * 形态开关**（两腿/三腿不可配置，用户裁决 2026-11-04）；实验加腿走
 * COWORK_DIRECT_CLASSIFY_MODEL / FALLBACK 注入。
 *
 * 目录预检已随写死主腿一起退役：主腿=映射键后不在平台目录是常态（见 race
 * docblock 的豁免由来），预检只会把活腿错换成 default 链候选。`availableModelIds`
 * 仍然喂给全灭后的链补（resolveNextAutoFailoverModel）做候选过滤 —— 那是它的
 * 剩余职责。
 *
 * `usedModels` 喂链补的 tried 排除：每条真发过（或将要发）的腿必须被排除。
 * 主腿名即使与备腿重合也留在列表里 —— 重合无害（Set 去重），语义上「主腿
 * 参与 tried」与三腿时代一致。
 */
function resolveRaceLegs(
  primaryModel: string,
  fallbackModels: readonly string[],
): { legs: string[]; usedModels: string[] } {
  const dedupe = (models: string[]): string[] => [...new Set(models.filter(Boolean))];
  // Drop blanks and any fallback that merely repeats the primary.
  const fallbacks = dedupe(fallbackModels.filter(model => model !== primaryModel));
  const legs = dedupe([primaryModel, ...fallbacks]);
  return { legs, usedModels: legs };
}

/** The concurrent race itself (0914 评审#2 mechanics). Leg count is decided
 * by the caller (2026-11-04 修复①起恒两腿 —— 主腿=映射键与第一备腿重合，
 * 见 resolveRaceLegs 的 docblock；实验加腿走 env 注入，无形态开关)。
 *
 * 2026-11-04 修复②（修复说明 §2.2）：胜者出、败腿即停 —— 每腿一个
 * AbortController，第一条合法判决 settle 时立即 abort 其余腿（此前败腿只能
 * 等自己的窗口或自身 JSON 完成）。 */
async function runRaceLegs(
  models: string[],
  options: ClassifyDirectComplexityOptions,
): Promise<ClassifyDirectRaceResult> {
  const controllers = models.map(() => new AbortController());
  // F3：父级（外部）取消要贯通到每一腿。每腿传的是自己的 controller 信号，
  // 会覆盖 options.abortSignal，用户停止 / 上游失败时竞速仍会跑完。
  const parent = options.abortSignal;
  const abortAllLegs = (): void => {
    controllers.forEach(c => c.abort());
  };
  if (parent) {
    if (parent.aborted) abortAllLegs();
    else parent.addEventListener('abort', abortAllLegs, { once: true });
  }
  const legs = models.map((model, i) =>
    classifyDirectComplexityOutcome({ ...options, model, abortSignal: controllers[i].signal })
      .then(({ classification, failure }) => ({ classification, failure, model })),
  );
  return new Promise<ClassifyDirectRaceResult>((resolveRace) => {
    // 竞速结束（胜出 / 全灭）后拆除父级监听，避免长寿命父信号累积监听器。
    const resolve = (value: ClassifyDirectRaceResult): void => {
      parent?.removeEventListener('abort', abortAllLegs);
      resolveRace(value);
    };
    let pending = legs.length;
    let settled = false;
    // F2 严格胜者：插件字段异常的腿只是「降级候选」，不立即胜出；有完整的腿就让
    // 完整的赢，全员都降级才取最先到的那条（保留合法 category/complexity，
    // 不带 pluginIds）。等待上限仍是各腿自己的共享窗口，不新增超时。
    let degraded: { classification: DirectClassification; model: string } | null = null;
    // B2/B5：败腿的失败原因。败腿被胜者 abort 时记的是 cancelled，但那种情形
    // 竞速已经有胜者，根本不会读到它；全灭时才用 pickL2Failure 选一条汇报。
    const failures: Array<L2FailureReason | null> = [];
    legs.forEach((leg, i) => {
      void leg.then(({ classification, failure, model }) => {
        if (settled) return;
        if (classification && !classification.pluginIssue) {
          settled = true;
          // ★ 修复②：胜者 settle，其余腿立即取消（胜者自己的 controller 不需要再动）。
          controllers.forEach((c, j) => { if (j !== i) c.abort(); });
          resolve({ classification, model, failure: null });
          return;
        }
        if (classification && !degraded) degraded = { classification, model };
        failures.push(failure);
        if (--pending === 0) {
          settled = true;
          resolve(degraded
            ? { ...degraded, failure: null }
            : { classification: null, model: '', failure: pickL2Failure(failures) });
        }
      });
    });
  });
}

/**
 * Engine-side tier routing is ON by default in production (0913 review
 * decision ①). Opt out explicitly with COWORK_ENGINE_ROUTE_TIER=0. The
 * literal '1' keeps working (verification symmetry with the direct-channel
 * flags, which stay opt-in — decision ① leaves those default-off).
 */
export function isEngineRouteTierEnabled(): boolean {
  return process.env.COWORK_ENGINE_ROUTE_TIER !== '0';
}

/**
 * Builds the session-environment line fed to the classifier (2026-09-17
 * leader decision: skills / digital employees must be judged, not
 * hard-forced). Empty string when the session carries nothing — the hint is
 * then omitted entirely so plain sessions see the same prompt as before.
 */
export function buildSkillContextHint(input: {
  skillIds?: string[];
  kitIds?: string[];
  agentName?: string;
  agentSkillIds?: string[];
}): string {
  const parts: string[] = [];
  const messageSkillIds = (input.skillIds ?? []).filter(id => id?.trim());
  const agentSkillIds = (input.agentSkillIds ?? []).filter(id => id?.trim());
  const kitIds = (input.kitIds ?? []).filter(id => id?.trim());
  const carried = [...new Set([...messageSkillIds, ...agentSkillIds, ...kitIds])];
  if (carried.length) {
    parts.push(`技能：${carried.slice(0, 12).join('、')}`);
  }
  if (input.agentName?.trim()) {
    parts.push(`数字员工：${input.agentName.trim()}`);
  }
  return parts.length ? `本会话挂载了 ${parts.join('；')}` : '';
}

/**
 * Phase 4：把插件索引压成一段给分类器的文本，同时返回**实际下发出去**的 id 集合。
 *
 * （2026-11-04 修复③：同构的 buildSkillCatalog 已随技能索引一起删除——
 * 修复说明 §3.2#10；此函数保留，插件链路是 §3.1 红线。）
 *
 * 插件条目只有 {id, description}（没有 name，理由见 TurnPluginIndexEntry 的
 * 注释），所以行格式是 `- id — 描述`；总量上限独立。
 *
 * `ids` 必须是「模型真看到的那批」—— 被总量上限截掉的插件模型没见过，
 * 它若吐出那个 id 只能是瞎猜，该丢掉。
 */
function buildPluginCatalog(index: readonly TurnPluginIndexEntry[]): {
  text: string;
  ids: Set<string>;
} {
  const lines: string[] = [];
  const ids = new Set<string>();
  let used = 0;
  for (const entry of index) {
    const id = typeof entry?.id === 'string' ? entry.id.trim() : '';
    if (!id || ids.has(id)) continue;
    const description = typeof entry?.description === 'string'
      ? entry.description.replace(/\s+/g, ' ').trim().slice(0, CLASSIFY_PLUGIN_DESC_CHARS)
      : '';
    // id — 简介。描述缺失时只留 id（插件目录里没有 manifest 的那类）。
    const line = `- ${id}${description ? ` — ${description}` : ''}`;
    if (used + line.length + 1 > CLASSIFY_PLUGIN_INDEX_CHARS) break;
    used += line.length + 1;
    lines.push(line);
    ids.add(id);
  }
  return { text: lines.length ? `【可用插件】\n${lines.join('\n')}` : '', ids };
}

function buildClassifyUserMessage(
  options: ClassifyDirectComplexityOptions,
  pluginCatalogText: string,
): string {
  const history = (options.historyUserMessages ?? [])
    .filter((h) => typeof h === 'string' && h.trim())
    .slice(-MAX_HISTORY);
  const hint = options.skillContextHint?.trim();
  // No hint and no history and no plugin catalog → the bare prompt (historical
  // contract: plain sessions see exactly the current request text).
  // （2026-11-04 修复③：此前的 skillCatalogText 分支已随技能索引摘除。）
  if (!hint && !history.length && !pluginCatalogText) return options.prompt;
  const blocks: string[] = [];
  if (hint) {
    blocks.push(`【会话环境】${hint}`);
  }
  if (history.length) {
    const lines = history.map((h, i) => `${i + 1}. ${h}`).join('\n');
    blocks.push(`以下是用户之前问过的问题（仅供理解上下文，不是判定对象）：\n${lines}`);
  }
  blocks.push(`当前请求：${options.prompt}`);
  // 索引放最后：它是「可选的资源清单」，夹在判定对象和历史之间会干扰阅读。
  if (pluginCatalogText) {
    blocks.push(pluginCatalogText);
  }
  return blocks.join('\n\n');
}

/**
 * Braces-balanced extraction of the first complete JSON object. The naive
 * first-`{`-to-last-`}` slice grabs a string that spans thinking text plus a
 * duplicated JSON body and fails to parse; see the measurement log.
 */
function extractFirstJsonObject(
  text: string,
): { category?: unknown; complexity?: unknown; pluginIds?: unknown } | null {
  const start = text.indexOf('{');
  if (start < 0) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) {
        try {
          return JSON.parse(text.slice(start, i + 1));
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

/**
 * Classify one direct message. Resolves to null on timeout, HTTP error,
 * unparsable output or invalid enum — callers fall back to the default
 * behavior. Never rejects.
 */
export async function classifyDirectComplexity(
  options: ClassifyDirectComplexityOptions,
): Promise<DirectClassification | null> {
  const outcome = await classifyDirectComplexityOutcome(options);
  return outcome.classification;
}

/**
 * B2/B5：带失败原因的单腿入口。竞速用它把「为什么没判出来」汇总进台账
 * （`l2Status`），普通调用方仍用上面的薄包装。
 */
export async function classifyDirectComplexityOutcome(
  options: ClassifyDirectComplexityOptions,
): Promise<{ classification: DirectClassification | null; failure: L2FailureReason | null }> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_CLASSIFY_TIMEOUT_MS;
  // Phase 4：没传 pluginIndex 就没有 catalog text，后面既不拼进 user message、
  // 也不解析 pluginIds，输出与改动前逐字相同。
  // （2026-11-04 修复③：Phase 2 的 skillCatalog/skillIds 已随技能索引摘除。）
  const pluginCatalog = buildPluginCatalog(options.pluginIndex ?? []);
  const pluginIds = pluginCatalog.text ? pluginCatalog.ids : null;
  const controller = new AbortController();
  // 2026-11-04 修复②：外部跨腿取消信号联到本腿 controller（先于任何 I/O）。
  // abort 后 reader.read()/fetch 抛错 → 既有 catch → return null，无需新错误路径。
  // F3：监听改为具名函数并在 finally 拆除 —— 父信号可能比本腿活得久
  // （一次请求的父信号被多轮复用），匿名箭头会让监听器只增不减。
  const onParentAbort = (): void => controller.abort();
  if (options.abortSignal) {
    if (options.abortSignal.aborted) controller.abort();
    else options.abortSignal.addEventListener('abort', onParentAbort, { once: true });
  }
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  // Diag switch: turn on with CR_CLASSIFY_DIAG=1 to see where time goes
  // (headers / first chunk / chunk count / abort reason).
  const diag = process.env.CR_CLASSIFY_DIAG === '1';
  const t0 = Date.now();
  let chunkCount = 0;
  const diagLog = (stage: string): void => {
    if (diag) console.log(`[CoworkDirect][classify-diag] ${stage} at +${Date.now() - t0}ms`);
  };
  let text = '';
  const collect = (delta: string, reasoning: string): void => {
    // Thinking rides the content channel; reasoning_content exists on some
    // models only. Accumulate both so a JSON inside either is found.
    if (delta) text += delta;
    if (reasoning) text += reasoning;
  };
  try {
    const body = JSON.stringify({
      model: options.model,
      stream: true,
      temperature: 0,
      max_tokens: 1024,
      // 2026-09-28 关思考：classify 只等一个 ~60 token 的 JSON，可两条腿都是思考
      // 模型、思考文本还走 content 通道 —— 实测主腿 deepseek-v4-flash-0731 的完整
      // JSON 要 8.8~12.1s（首 delta 只要 1.1s，探针按首 delta 记 latency，才显得
      // 「1.1s 很快」）。2500ms 窗口必然在 JSON 到达前 abort → 每次 result=null →
      // 升档其实全靠 null-fallback 兜着。加本字段后实测 1.0~1.6s。
      // 认不出该字段的网关会静默忽略（doubao 两条腿实测如此，未报 400），行为退回
      // 改动前，不倒退。要观测思考原文可用 env COWORK_DIRECT_CLASSIFY_EXTRA_BODY
      // 传 enable_thinking:true 覆盖（env 在后展开，优先级更高）。
      enable_thinking: false,
      ...(options.extraBody ?? {}),
      messages: [
        { role: 'system', content: CLASSIFY_PROMPT },
        { role: 'user', content: buildClassifyUserMessage(options, pluginCatalog.text) },
      ],
    });
    // 2026-11-04 费用记账：并发竞速下各腿共用容器，取 max（胜腿先到时败腿可能
    // 尚未构建完 body，覆盖写会把值写小）。腿间 body 只差 model 名，量一条即代表。
    if (options.requestBytesOut) {
      options.requestBytesOut.value = Math.max(options.requestBytesOut.value, body.length);
    }
    const response = await net.fetch(`http://127.0.0.1:${options.port}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
      body,
      signal: controller.signal,
    });
    if (!response.ok || !response.body) {
      diagLog(`headers status=${response.status} ok=${response.ok} body=${Boolean(response.body)} → bail`);
      return { classification: null, failure: 'transport-error' };
    }
    diagLog(`headers status=${response.status}`);
    const reader = response.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let rest = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (chunkCount === 0) diagLog(`first read done=${done} bytes=${value?.length ?? 0}`);
      chunkCount++;
      if (done) break;
      const out = splitSseFrames(rest + decoder.decode(value, { stream: true }));
      rest = out.rest;
      for (const frame of out.frames) consumeFrame(frame.replace(/^\s+/, ''));
      // Stop as soon as a complete JSON object has been seen: everything
      // after it (duplicate JSON, trailing thinking) is waste.
      if (text.includes('}')) {
        const parsed = extractFirstJsonObject(text);
        if (parsed) {
          diagLog(`balanced JSON found chunks=${chunkCount} chars=${text.length} → abort`);
          controller.abort();
          return classifyParsed(parsed, pluginIds);
        }
      }
    }
    const tail = flushSseRest(rest);
    if (tail) consumeFrame(tail);
    const parsed = extractFirstJsonObject(text);
    diagLog(`stream end chunks=${chunkCount} chars=${text.length} parsed=${Boolean(parsed)}`);
    if (!parsed) return { classification: null, failure: 'no-verdict' };
    return classifyParsed(parsed, pluginIds);
  } catch (err) {
    diagLog(`abort/err chunks=${chunkCount} chars=${text.length} name=${(err as { name?: string })?.name ?? 'unknown'}`);
    // 父级取消（用户停止 / 上游失败）与窗口超时必须分开：前者不是分类器慢，
    // 台账里混在一起会让「窗口不够」的结论站不住。
    if (options.abortSignal?.aborted) return { classification: null, failure: 'cancelled' };
    if (timedOut) return { classification: null, failure: 'timeout' };
    return { classification: null, failure: 'transport-error' };
  } finally {
    clearTimeout(timer);
    options.abortSignal?.removeEventListener('abort', onParentAbort);
  }

  function consumeFrame(frame: string): void {
    if (!frame.startsWith('data:')) return;
    const data = frame.slice(5).trim();
    if (data === '[DONE]') return;
    try {
      const parsed = JSON.parse(data);
      const delta = parsed.choices?.[0]?.delta;
      if (!delta) return;
      const content = typeof delta.content === 'string' ? delta.content : '';
      const reasoning = typeof delta.reasoning_content === 'string' ? delta.reasoning_content : '';
      if (content || reasoning) collect(content, reasoning);
    } catch {
      // Ignore non-JSON frames (comments/keepalives).
    }
  }
}

/**
 * 解析结果 → 分类结论。`pluginIds` 是插件直选的校验白名单：
 * - `null` = **整个键不出现**（本轮没下发插件索引 —— 整对象 `toEqual` 断言
 *   继续全绿的前提，见 DirectClassification 里 pluginIds 的注释）；
 * - 传了集合 = 本轮下发了索引 → 值必须是集合里**逐字存在**的 id，越界（幻觉 /
 *   拼错 / 大小写偏差）一律剔除。这是防幻觉 id 污染 pluginFilter 的唯一防线，
 *   放宽它等于把校验交给模型。
 *
 * 2026-11-04 修复③：`skillIds` 参数与 skillId 分支已删除 —— 模型即使仍在输出里
 * 吐出 `skillId` 键也不解析、不透传（防守用例见 test）。插件链路逐字保留
 * （修复说明 §3.1 红线：插件侧没有 Two-stage 对照组）。
 */
/**
 * 解析结果 → 分类结论 + 失败原因。与 `toClassification` 的区别只在诊断：
 * 枚举越界时告诉台账是 category 还是 complexity 坏了（此前一律 null）。
 */
function classifyParsed(
  parsed: {
    category?: unknown;
    complexity?: unknown;
    pluginIds?: unknown;
  },
  pluginIds: ReadonlySet<string> | null,
): { classification: DirectClassification | null; failure: L2FailureReason | null } {
  const classification = toClassification(parsed, pluginIds);
  if (classification) return { classification, failure: null };
  if (!isValidComplexity(parsed.complexity)) return { classification: null, failure: 'invalid-complexity' };
  return { classification: null, failure: 'invalid-category' };
}

function toClassification(
  parsed: {
    category?: unknown;
    complexity?: unknown;
    pluginIds?: unknown;
  },
  pluginIds: ReadonlySet<string> | null,
): DirectClassification | null {
  const complexity = parsed.complexity;
  const category = typeof parsed.category === 'string' ? parsed.category.trim() : parsed.category;
  if (!isValidComplexity(complexity)) return null;
  // B2：category 带首尾空白 → trim 后对表（合并自 feat/11-30 分支的加固：
  // 模型吐 " chitchat " 这类带空白回包，trim 前后语义相同，不该判 invalid）。
  if (!isValidCategory(category)) return null;
  const classification: DirectClassification = {
    complexity,
    category,
  };
  if (pluginIds) {
    const verdict = readPluginIds(parsed.pluginIds, pluginIds);
    if (verdict.issue) classification.pluginIssue = verdict.issue;
    else classification.pluginIds = verdict.picked;
  }
  return classification;
}

/**
 * F2 插件字段双层校验：
 * - 结构层：缺键 → `missing`；非数组 / 含非字符串元素（含 null）→ `invalid-type`。
 *   这三种都不是「模型明确不需要插件」，不能当 `[]`。
 * - 内容层：id 须逐字命中本轮索引，去重、最多 3 个；非空数组但**一个都没命中**
 *   → `invalid-id`（整体幻觉）。部分命中时与 Stage1 口径一致：剔除越界、保留命中。
 * - 模型明确返回 `[]` 是合法空，原样 `picked: []`。
 */
function readPluginIds(
  raw: unknown,
  index: ReadonlySet<string>,
): { picked: string[]; issue: ClassifyPluginIssue | null } {
  if (raw === undefined) return { picked: [], issue: 'missing' };
  if (!Array.isArray(raw) || raw.some(entry => typeof entry !== 'string')) {
    return { picked: [], issue: 'invalid-type' };
  }
  const picked: string[] = [];
  let sawCandidate = false;
  for (const entry of raw as string[]) {
    const id = entry.trim();
    if (!id) continue;
    sawCandidate = true;
    if (!index.has(id) || picked.includes(id)) continue;
    picked.push(id);
    if (picked.length >= CLASSIFY_PLUGIN_MAX_IDS) break;
  }
  if (sawCandidate && picked.length === 0) return { picked: [], issue: 'invalid-id' };
  return { picked, issue: null };
}
