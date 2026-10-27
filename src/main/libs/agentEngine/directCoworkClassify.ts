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

import type { TurnSkillIndexEntry } from '../../../shared/skillRouting';
import type { TurnPluginIndexEntry } from '../../../shared/pluginRouting';
import {
  isAutoFailoverEnabled,
  normalizeModelIdForFailover,
  resolveNextAutoFailoverModel,
} from './coworkAutoFailover';

export type DirectComplexity = 'simple' | 'medium' | 'complex' | 'reasoning';

export type DirectClassification = {
  category: string;
  complexity: DirectComplexity;
  /**
   * Phase 2 只读期（2026-10-02）：分类器直选的技能 id。
   *
   * ⚠️ **只在传了 `skillIndex` 的调用里出现** —— 没下发索引时整个键不出现。这不是
   * 洁癖：`directCoworkClassify.test.ts` 有 12 处 `toEqual` 是**整对象**断言，
   * `toEqual` 会忽略值为 `undefined` 的键，但**不会**忽略显式的 `null` —— 无索引时
   * 塞一个 `skillId: null` 会让那 12 条全挂。这条「无索引即无键」是它们继续全绿的
   * 前提，改这里先去看那 12 条。
   *
   * 有索引时：必须是索引里**逐字存在**的 id，越界一律记 `null`（详见
   * `toClassification` 的校验）—— 分类器幻觉出一个不存在的 id 会直接污染
   * skillFilter，这条硬约束是唯一防线。
   *
   * **只读阶段它不生效**：消费点目前只有日志与台账，本轮真正启用的技能仍来自
   * openclawRuntimeAdapter 的 two-stage。切换写入是 Phase 3a。
   */
  skillId?: string | null;
  /**
   * Phase 4（2026-10-03 只读期 / 2026-10-04 进写入）：分类器直选的插件 id 列表。
   *
   * 与 `skillId` 走完全相同的纪律，只有两点不同：
   *   - **是数组**：一轮任务可能跨插件域（「查一下天气再发钉钉」要两个），所以
   *     这里允许多选，去重后截到 `CLASSIFY_PLUGIN_MAX_IDS` 个；没选到 = `[]`，
   *     而不是 `skillId` 那样的 `null`（单值才需要 null 表达「没选」）。
   *   - 同样**只在传了 `pluginIndex` 的调用里出现** —— `directCoworkClassify.test.ts`
   *     那 12 处整对象 `toEqual` 会忽略值为 `undefined` 的键、但**不会**忽略显式
   *     空数组，所以「无索引即无键」同样是它们继续全绿的前提。
   *
   * **消费**：adapter 把它下发给引擎的 `pluginFilter`，收窄本轮插件工具面 —— 但
   * **只有非空（点名）时才下发**；`[]`（分类器没选到）与 `undefined`（索引未下发）
   * 在消费端一律不下发，工具面保持原样（用户裁决 2026-10-04，理由见
   * openclawRuntimeAdapter chatSendParamsValue 处）。所以这个字段的 `[]` 与
   * `undefined` 在消费端**等价**，但在解析端刻意不同（区别见上面第二条）。
   */
  pluginIds?: string[];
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
   * ⚠️ 带 `skillIndex` 时调用方要显式传 `CLASSIFY_WITH_SKILLS_TIMEOUT_MS` ——
   * 索引把 prompt 撑大，2500ms 不够。 */
  timeoutMs?: number;
  /**
   * Phase 2（2026-10-02）：本轮可路由的技能索引，与 two-stage 用**同一个池子**
   * （调用方已滤掉媒体技能，见 openclawRuntimeAdapter 的 routableSkillIndex）。
   *
   * 传了才把索引写进 user message、才解析 `skillId`；不传 = 这条链路完全不存在，
   * 输出与 Phase 2 之前逐字相同。direct 通道与 cron 出口不传。
   */
  skillIndex?: readonly TurnSkillIndexEntry[];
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
};

const CLASSIFY_PROMPT = `你是模型路由系统的意图与复杂度分类器。只对「当前请求」输出 JSON，格式 {"category":"...","complexity":"...","skillId":"..."或null,"pluginIds":["..."]或[]}。

输入分两部分：「历史提问」仅供理解上下文，不是判定对象；「当前请求」才是判定对象。若当前请求是短指代（继续/那这个呢/改成这个呢/再X一次），按它指代的历史提问的真实任务定档；当前请求字面已足够时按它本身判。输入还可能带「会话环境」——说明本会话挂载了技能或数字员工。这只意味着任务可能涉及多步工具编排，是先验不是结论：复杂度仍以当前请求本身为准（挂了技能的会话里发“你好”依然是 simple；布置一个需要多步技能编排的任务则是 complex）。

category 枚举：qa:knowledge | code:generation | code:debugging | agent:multi_step_planning | writing:draft | summary:short | translation | reasoning:math | reasoning:analysis | chitchat
complexity 枚举：simple（一句话可答）| medium（需组织知识但不复杂）| complex（涉及代码/多步/技术深度）| reasoning（需逐步推理/权衡/证明）

注意：翻译/总结/润色/简化不是 simple——复杂度取决于被处理的内容（翻译技术文档、总结长报告应判 medium 或更高）。simple 只用于打招呼、简单事实问答、单个短句翻译。

判断「生成/制作/产出」类任务（做 PPT、写文档、做表格、生成报告、画图、做网页等）时，按「产出物的复杂度」定档，而不是按动作本身的轻重：一份完整的 PPT（多页、结构化、需排版）或一份正式文档/报告，默认 complex；只有产出物极其简单（一句话、一张图、一个极短片段）才可能降为 simple/medium。

skillId 是技能直选：输入带「可用技能」时，从中选出最能执行当前请求的一个 id（短指代「继续/再来一次」按它指代的那件事选）。只要候选名称或简介能够执行用户要求的任务就必须选它；不要因为执行模型当前还没有工具而拒绝（选中技能后才会加载工具与完整说明）。用户没说技能名称、语气随意、要求检查或分析附件，都不是拒绝理由。遵守简介里的排除条件（如「不要用于…」）。只有这些情况输出 null：普通对话与闲聊、不需要任何技能的知识问答、在询问技能本身、或所有候选都与请求无关。**输入没带「可用技能」时一律 null。skillId 必须逐字等于候选 id，绝不编造**；拿不准也用 null。

pluginIds 是插件直选：输入带「可用插件」时，列出**执行当前请求真正需要**的插件 id（最多 3 个，按需要程度排序）。判据与 skillId 一致 —— 只要候选描述说明它能干这件事就算需要，不要因为模型当前还没加载它而拒绝；遵守描述里的排除条件。只有这些情况输出 []（空数组）：输入没带「可用插件」、普通对话与闲聊、不需要任何插件能力的知识问答、或所有候选都与请求无关。**id 必须逐字等于候选，绝不编造**；拿不准就少选或不选，宁缺勿滥。

禁止输出分析过程，直接输出 JSON。`;

/**
 * Phase 2 直选纪律的来历（2026-10-02）：上面那段 skillId 规则是从
 * turnSkillRouter.ts 的 ROUTER_PROMPT 搬过来的 —— 那边是 two-stage 的第二段，
 * 实测「弱模型每轮先搜再选」导致时有时无，所以措辞里「必须选它」「不是拒绝理由」
 * 这些强推句是踩过坑的原文，别在压缩 prompt 时删掉。只读期（本轮）它只写日志与
 * 台账，two-stage 照跑，两边结果可逐轮对照。
 */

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

const VALID_COMPLEXITIES: readonly string[] = ['simple', 'medium', 'complex', 'reasoning'];
/** Default classification window (ms) — callers re-export the resolved value
 * into the routing ledger so nullReason (timeout vs thinking-tail) is
 * derivable from the record alone. 2500ms since 2026-09-14 (§十#3): with the
 * dual-model race the first VALID verdict wins, so one model's slow/429 tail
 * no longer costs the whole window; a long deliverable prompt that still
 * nulls is handled by the long-task-shape fallback, not a wider window. */
export const DEFAULT_CLASSIFY_TIMEOUT_MS = 2500;
const MAX_HISTORY = 2;

/**
 * Phase 2 的独立窗口：带 `skillIndex` 时用它，2500ms 不够。
 *
 * 索引把 user message 从「一两行」撑成「30~80 条技能目录」（见下面的
 * compaction 上限），模型要多读多判再吐三个字段。这条窗口只影响**带索引**的调用
 * —— 不带索引的调用（direct 通道 / 技能门未开 / 非 auto）仍走 DEFAULT。
 *
 * ⚠️ 调用点必须把**实际用的窗口**再写回台账的 `tierClassifyTimeoutMs`：
 * `classifyNullReason` 拿它区分「timeout」与「thinking-tail」，写错就误判。
 */
export const CLASSIFY_WITH_SKILLS_TIMEOUT_MS = 3500;

/** 分类器索引里单条 description 的截断长度。
 *  与 turnSkillRouter 的 320 是**两套**：那边是 shortlist 的输入、测试锁死 320，
 *  改这里不动那边。这里截得更短是因为分类器还要同时干档位与类别两件事，索引只是
 *  附带信息，不占预算。 */
const CLASSIFY_SKILL_DESC_CHARS = 160;
/** 索引总量上限（字符）。超出的技能本轮不参与直选 —— 宁可少给，也不把分类器
 *  的 prompt 撑到影响它回答主问题。真实索引 30~80 条 × ≤160 字，正常都在限内。 */
const CLASSIFY_SKILL_INDEX_CHARS = 12000;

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
 * deepseek-v4-flash-0731 is the measured primary (§三 Step 0). Override for
 * experiments: COWORK_DIRECT_CLASSIFY_MODEL.
 */
export const DIRECT_CLASSIFY_MODEL = 'deepseek-v4-flash-0731';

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
 * fire CONCURRENTLY with the same window; the first VALID verdict wins.
 * Losing legs are left to their own timeout abort — the race window bounds
 * them, no cross-leg cancellation needed. Never rejects.
 *
 * 2026-09-17 failover chaining (leader follow-up to "auto 模式不能写死，
 * 需要有保底" — the classifier's legs are no longer hard-wired):
 * - Catalog pre-check: the PRIMARY leg missing from the snapshot (retired
 *   server-side, the "后端把模型关了" case) is replaced by the next live
 *   candidate from the auto-failover default chain BEFORE the race fires —
 *   a dead leg would otherwise burn its HTTP-error path every single turn.
 * - Both legs null (429/overload double-hit or no snapshot) → exactly ONE
 *   more single-leg attempt on the next untried chain candidate. One, not
 *   the whole chain: each extra leg costs a full classify window (2.5s) of
 *   turn latency, and the null fallback (default tier + long-task shape
 *   upgrade) is already a designed-safe path — the chain keeps the
 *   CLASSIFIER alive, it must not buy that with user-visible latency.
 *   COWORK_AUTO_FAILOVER=0 disables the chaining (incident rollback, the
 *   same switch as the main-conversation failover).
 *
 * 2026-10-27 — two changes, both from the doubao retirement:
 * - THREE legs: primary + two backend mapping keys (see the constants above).
 * - Fallback legs are EXEMPT from the catalog pre-check. They are keys the
 *   backend maintains; being absent from the platform model list is their
 *   NORMAL state, not evidence of retirement. Measured that day: the gateway
 *   answered `ic-model` with HTTP 200 (mapping to qwen3.5-flash) while the
 *   list carried no such id — the pre-check was silently swapping a live leg
 *   for a default-chain candidate, so the key never got used at all. Only the
 *   PRIMARY leg is still pre-checked.
 */
export async function classifyDirectComplexityRace(
  options: ClassifyDirectRaceOptions,
): Promise<ClassifyDirectRaceResult> {
  const fallbackModels = resolveClassifyFallbackModels();
  const availableModelIds = options.availableModelIds && options.availableModelIds.size > 0
    ? options.availableModelIds
    : null;
  const { legs, usedModels } = resolveRaceLegs(options.model, fallbackModels, availableModelIds);
  // Both legs retired with no live replacement on the chain: nothing to
  // fire. Return the honest all-null shape (callers fall to the default
  // tier) instead of hanging on an empty race.
  if (!legs.length) {
    return { classification: null, model: '' };
  }
  const result = await runRaceLegs(legs, options);
  if (result.classification || !isAutoFailoverEnabled()) {
    return result;
  }
  const chainedModel = resolveNextAutoFailoverModel({
    tier: 'default',
    triedModels: usedModels,
    availableModelIds,
  });
  if (!chainedModel) {
    return result;
  }
  const chained = await classifyDirectComplexity({ ...options, model: chainedModel });
  return chained ? { classification: chained, model: chainedModel } : result;
}

/**
 * Resolve the legs the race actually fires. Without a snapshot the legs run
 * as configured (a dead leg fails fast on its HTTP error and the others
 * cover; the post-race chain retry still applies). With a snapshot, the
 * PRIMARY leg absent from the catalog is replaced by the next live
 * default-chain candidate — the replacement, not the dead name, is what gets
 * called. Fallback legs are never pre-checked: they are backend mapping keys,
 * absent from the platform list by design (see the race docblock above).
 */
function resolveRaceLegs(
  primaryModel: string,
  fallbackModels: readonly string[],
  availableModelIds: ReadonlySet<string> | null,
): { legs: string[]; usedModels: string[] } {
  const dedupe = (models: string[]): string[] => [...new Set(models.filter(Boolean))];
  // Drop blanks and any fallback that merely repeats the primary.
  const fallbacks = dedupe(fallbackModels.filter(model => model !== primaryModel));
  if (!availableModelIds) {
    const legs = dedupe([primaryModel, ...fallbacks]);
    return { legs, usedModels: legs };
  }
  const inCatalog = (model: string): boolean =>
    availableModelIds.has(normalizeModelIdForFailover(model));
  const livePrimary = inCatalog(primaryModel)
    ? primaryModel
    : resolveNextAutoFailoverModel({
        tier: 'default',
        triedModels: [primaryModel, ...fallbackModels],
        availableModelIds,
      }) ?? '';
  // usedModels feeds the post-race chain retry: every leg that actually
  // ran (or was about to) must be excluded, so the retry never re-selects
  // a known-dead model. The dead names stay in the list too — harmless
  // when a catalog filter exists, load-bearing when it does not.
  return {
    legs: dedupe([livePrimary, ...fallbacks]),
    usedModels: dedupe([primaryModel, ...fallbackModels, livePrimary]),
  };
}

/** The concurrent two-leg race itself (0914 评审#2 mechanics, unchanged). */
async function runRaceLegs(
  models: string[],
  options: ClassifyDirectComplexityOptions,
): Promise<ClassifyDirectRaceResult> {
  const legs = models.map(model =>
    classifyDirectComplexity({ ...options, model })
      .then(classification => ({ classification, model })),
  );
  return new Promise<ClassifyDirectRaceResult>((resolve) => {
    let pending = legs.length;
    let settled = false;
    for (const leg of legs) {
      void leg.then(({ classification, model }) => {
        if (settled) return;
        if (classification) {
          settled = true;
          resolve({ classification, model });
        } else if (--pending === 0) {
          settled = true;
          resolve({ classification: null, model: '' });
        }
      });
    }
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
 * Phase 2：把技能索引压成一段给分类器的文本，同时返回**实际下发出去**的 id 集合。
 *
 * 两个返回值缺一不可：`text` 进 user message，`ids` 是 `skillId` 的校验白名单。
 * 校验必须用「模型真看到的那批」而不是完整索引 —— 被总量上限截掉的技能模型没
 * 见过，它若吐出那个 id 只能是瞎猜，该判 null。
 */
function buildSkillCatalog(index: readonly TurnSkillIndexEntry[]): {
  text: string;
  ids: Set<string>;
} {
  const lines: string[] = [];
  const ids = new Set<string>();
  let used = 0;
  for (const entry of index) {
    const id = typeof entry?.id === 'string' ? entry.id.trim() : '';
    if (!id || ids.has(id)) continue;
    const name = typeof entry?.name === 'string' ? entry.name.replace(/\s+/g, ' ').trim() : '';
    const description = typeof entry?.description === 'string'
      ? entry.description.replace(/\s+/g, ' ').trim().slice(0, CLASSIFY_SKILL_DESC_CHARS)
      : '';
    // id：名称 — 简介。名称/简介缺失时任一段自动省略，不留下空壳符号。
    const line = `- ${id}${name ? `：${name}` : ''}${description ? ` — ${description}` : ''}`;
    if (used + line.length + 1 > CLASSIFY_SKILL_INDEX_CHARS) break;
    used += line.length + 1;
    lines.push(line);
    ids.add(id);
  }
  return { text: lines.length ? `【可用技能】\n${lines.join('\n')}` : '', ids };
}

/**
 * Phase 4：把插件索引压成一段给分类器的文本，同时返回**实际下发出去**的 id 集合。
 *
 * 与 buildSkillCatalog 同构，两处差别：插件条目只有 {id, description}（没有 name，
 * 理由见 TurnPluginIndexEntry 的注释），所以行格式是 `- id — 描述`；总量上限更小。
 *
 * 与技能同理，`ids` 必须是「模型真看到的那批」—— 被总量上限截掉的插件模型没见过，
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
  skillCatalogText: string,
  pluginCatalogText: string,
): string {
  const history = (options.historyUserMessages ?? [])
    .filter((h) => typeof h === 'string' && h.trim())
    .slice(-MAX_HISTORY);
  const hint = options.skillContextHint?.trim();
  // No hint and no history and no skill catalog → the bare prompt (historical
  // contract: plain sessions see exactly the current request text). Phase 2
  // 的索引块同样走「没有就别拼」的路子，不带索引的调用与改动前逐字相同。
  if (!hint && !history.length && !skillCatalogText && !pluginCatalogText) return options.prompt;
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
  if (skillCatalogText) {
    blocks.push(skillCatalogText);
  }
  // 插件索引紧随技能索引 —— 两块都是「可选资源清单」，放一起才不会打断对判定
  // 对象的阅读（这条顺序纪律见上一段的注释）。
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
): { category?: unknown; complexity?: unknown; skillId?: unknown; pluginIds?: unknown } | null {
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
  const timeoutMs = options.timeoutMs ?? DEFAULT_CLASSIFY_TIMEOUT_MS;
  // Phase 2：索引只在本轮传了 `skillIndex` 时存在。`text` 空 = 没索引，后面既不
  // 拼进 user message、也不解析 skillId，输出与改动前逐字相同。
  const skillCatalog = buildSkillCatalog(options.skillIndex ?? []);
  const skillIds = skillCatalog.text ? skillCatalog.ids : null;
  // Phase 4：同一套纪律 —— 没传 pluginIndex 就没有 catalog text，后面既不拼进
  // user message、也不解析 pluginIds，输出与改动前逐字相同。两条链互不依赖：
  // 只下发技能索引是合法状态（插件侧还没有门，见 pluginIndex 的注释）。
  const pluginCatalog = buildPluginCatalog(options.pluginIndex ?? []);
  const pluginIds = pluginCatalog.text ? pluginCatalog.ids : null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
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
        { role: 'user', content: buildClassifyUserMessage(options, skillCatalog.text, pluginCatalog.text) },
      ],
    });
    const response = await net.fetch(`http://127.0.0.1:${options.port}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
      body,
      signal: controller.signal,
    });
    if (!response.ok || !response.body) {
      diagLog(`headers status=${response.status} ok=${response.ok} body=${Boolean(response.body)} → bail`);
      return null;
    }
    diagLog(`headers status=${response.status}`);
    const reader = response.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let buffer = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (chunkCount === 0) diagLog(`first read done=${done} bytes=${value?.length ?? 0}`);
      chunkCount++;
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let boundary = buffer.indexOf('\n\n');
      while (boundary >= 0) {
        const frame = buffer.slice(0, boundary).replace(/^\s+/, '').replace(/\r$/, '');
        buffer = buffer.slice(boundary + 2);
        consumeFrame(frame);
        boundary = buffer.indexOf('\n\n');
      }
      // Stop as soon as a complete JSON object has been seen: everything
      // after it (duplicate JSON, trailing thinking) is waste.
      if (text.includes('}')) {
        const parsed = extractFirstJsonObject(text);
        if (parsed) {
          diagLog(`balanced JSON found chunks=${chunkCount} chars=${text.length} → abort`);
          controller.abort();
          return toClassification(parsed, skillIds, pluginIds);
        }
      }
    }
    const parsed = extractFirstJsonObject(text);
    diagLog(`stream end chunks=${chunkCount} chars=${text.length} parsed=${Boolean(parsed)}`);
    return parsed ? toClassification(parsed, skillIds, pluginIds) : null;
  } catch (err) {
    diagLog(`abort/err chunks=${chunkCount} chars=${text.length} name=${(err as { name?: string })?.name ?? 'unknown'}`);
    return null; // timeout / network / stream error → silent fallback
  } finally {
    clearTimeout(timer);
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
 * 解析结果 → 分类结论。`skillIds` / `pluginIds` 是两条**独立**的校验白名单，
 * 各自可以为 `null`（= 本轮没下发那一类索引）：
 * - `null` = **整个键不出现**（既有 12 处整对象 `toEqual` 继续全绿的前提，
 *   见 DirectClassification 里 skillId / pluginIds 各自的注释）；
 * - 传了集合 = 本轮下发了索引 → 值必须是集合里**逐字存在**的 id，越界（幻觉 /
 *   拼错 / 大小写偏差）一律剔除。这是防幻觉 id 污染 skillFilter / 插件工具面的
 *   唯一防线，放宽它等于把校验交给模型。
 *
 * ⚠️ 两条链**不得互相短路**：只下发技能索引是合法状态（插件侧还没有门，见
 * pluginIndex 的注释），所以不能照早先 `if (!skillIds) return classification;`
 * 那种写法照抄一份 —— 那会让「有技能索引、没插件索引」的轮次里 pluginIds 永远不
 * 被处理。改成两个独立 if。
 */
function toClassification(
  parsed: {
    category?: unknown;
    complexity?: unknown;
    skillId?: unknown;
    pluginIds?: unknown;
  },
  skillIds: ReadonlySet<string> | null,
  pluginIds: ReadonlySet<string> | null,
): DirectClassification | null {
  const complexity = parsed.complexity;
  const category = parsed.category;
  if (typeof complexity !== 'string' || !VALID_COMPLEXITIES.includes(complexity)) return null;
  if (typeof category !== 'string' || !category.trim()) return null;
  const classification: DirectClassification = {
    complexity: complexity as DirectComplexity,
    category: category.trim(),
  };
  if (skillIds) {
    const rawSkillId = typeof parsed.skillId === 'string' ? parsed.skillId.trim() : '';
    classification.skillId = rawSkillId && skillIds.has(rawSkillId) ? rawSkillId : null;
  }
  if (pluginIds) {
    // 非数组（模型吐了 null / 字符串 / 缺键）一律当「没选到」—— 与 skillId 越界
    // 同一种处理：宁可空，不给一个没校验过的值。
    const raw = Array.isArray(parsed.pluginIds) ? parsed.pluginIds : [];
    const picked: string[] = [];
    for (const entry of raw) {
      const id = typeof entry === 'string' ? entry.trim() : '';
      if (!id || !pluginIds.has(id) || picked.includes(id)) continue;
      picked.push(id);
      if (picked.length >= CLASSIFY_PLUGIN_MAX_IDS) break;
    }
    classification.pluginIds = picked;
  }
  return classification;
}
