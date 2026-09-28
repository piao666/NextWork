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

import {
  isAutoFailoverEnabled,
  normalizeModelIdForFailover,
  resolveNextAutoFailoverModel,
} from './coworkAutoFailover';

export type DirectComplexity = 'simple' | 'medium' | 'complex' | 'reasoning';

export type DirectClassification = {
  category: string;
  complexity: DirectComplexity;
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
   * instead of the window). */
  timeoutMs?: number;
};

const CLASSIFY_PROMPT = `你是模型路由系统的意图与复杂度分类器。只对「当前请求」输出 JSON，格式 {"category":"...","complexity":"..."}。

输入分两部分：「历史提问」仅供理解上下文，不是判定对象；「当前请求」才是判定对象。若当前请求是短指代（继续/那这个呢/改成这个呢/再X一次），按它指代的历史提问的真实任务定档；当前请求字面已足够时按它本身判。输入还可能带「会话环境」——说明本会话挂载了技能或数字员工。这只意味着任务可能涉及多步工具编排，是先验不是结论：复杂度仍以当前请求本身为准（挂了技能的会话里发“你好”依然是 simple；布置一个需要多步技能编排的任务则是 complex）。

category 枚举：qa:knowledge | code:generation | code:debugging | agent:multi_step_planning | writing:draft | summary:short | translation | reasoning:math | reasoning:analysis | chitchat
complexity 枚举：simple（一句话可答）| medium（需组织知识但不复杂）| complex（涉及代码/多步/技术深度）| reasoning（需逐步推理/权衡/证明）

注意：翻译/总结/润色/简化不是 simple——复杂度取决于被处理的内容（翻译技术文档、总结长报告应判 medium 或更高）。simple 只用于打招呼、简单事实问答、单个短句翻译。

判断「生成/制作/产出」类任务（做 PPT、写文档、做表格、生成报告、画图、做网页等）时，按「产出物的复杂度」定档，而不是按动作本身的轻重：一份完整的 PPT（多页、结构化、需排版）或一份正式文档/报告，默认 complex；只有产出物极其简单（一句话、一张图、一个极短片段）才可能降为 simple/medium。

禁止输出分析过程，直接输出 JSON。`;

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
 * doubao-seed-2-0-lite is the §三 measured runner-up: stable thinking
 * (~219 tokens), clean JSON, just slower (total 5.6s) — as the second leg
 * only its fast tail matters; the slow tail loses the race harmlessly.
 * Disable the second leg (single-model behavior) by setting
 * COWORK_DIRECT_CLASSIFY_FALLBACK_MODEL to an empty value.
 */
export const DIRECT_CLASSIFY_FALLBACK_MODEL = 'doubao-seed-2-0-lite';

export function resolveClassifyFallbackModel(): string {
  const raw = process.env.COWORK_DIRECT_CLASSIFY_FALLBACK_MODEL;
  if (raw === undefined) return DIRECT_CLASSIFY_FALLBACK_MODEL;
  return raw.trim();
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
 * Dual-model classification race (0914 领导评审#2/#3): primary and fallback
 * classifiers fire CONCURRENTLY with the same window; the first VALID
 * verdict wins. Losing legs are left to their own timeout abort — the race
 * window bounds them, no cross-leg cancellation needed. Never rejects.
 *
 * 2026-09-17 failover chaining (leader follow-up to "auto 模式不能写死，
 * 需要有保底" — the classifier's two legs are no longer hard-wired):
 * - Catalog pre-check: a leg missing from the snapshot (retired server-side,
 *   the "后端把模型关了" case) is replaced by the next live candidate from
 *   the auto-failover default chain BEFORE the race fires — a dead leg
 *   would otherwise burn its HTTP-error path every single turn.
 * - Both legs null (429/overload double-hit or no snapshot) → exactly ONE
 *   more single-leg attempt on the next untried chain candidate. One, not
 *   the whole chain: each extra leg costs a full classify window (2.5s) of
 *   turn latency, and the null fallback (default tier + long-task shape
 *   upgrade) is already a designed-safe path — the chain keeps the
 *   CLASSIFIER alive, it must not buy that with user-visible latency.
 *   COWORK_AUTO_FAILOVER=0 disables the chaining (incident rollback, the
 *   same switch as the main-conversation failover).
 */
export async function classifyDirectComplexityRace(
  options: ClassifyDirectRaceOptions,
): Promise<ClassifyDirectRaceResult> {
  const fallbackModel = resolveClassifyFallbackModel();
  const availableModelIds = options.availableModelIds && options.availableModelIds.size > 0
    ? options.availableModelIds
    : null;
  const { legs, usedModels } = resolveRaceLegs(options.model, fallbackModel, availableModelIds);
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
 * as configured (a dead leg fails fast on its HTTP error and the other leg
 * covers; the post-race chain retry still applies). With a snapshot, a leg
 * absent from the catalog is replaced by the next live default-chain
 * candidate — the replacement, not the dead name, is what gets called.
 */
function resolveRaceLegs(
  primaryModel: string,
  fallbackModel: string,
  availableModelIds: ReadonlySet<string> | null,
): { legs: string[]; usedModels: string[] } {
  const dedupe = (models: string[]): string[] => [...new Set(models.filter(Boolean))];
  if (!availableModelIds) {
    const legs = dedupe([primaryModel, fallbackModel]);
    return { legs, usedModels: legs };
  }
  const inCatalog = (model: string): boolean =>
    availableModelIds.has(normalizeModelIdForFailover(model));
  const livePrimary = inCatalog(primaryModel)
    ? primaryModel
    : resolveNextAutoFailoverModel({
        tier: 'default',
        triedModels: [primaryModel],
        availableModelIds,
      }) ?? '';
  const liveFallback = fallbackModel && fallbackModel !== primaryModel
    ? (inCatalog(fallbackModel)
        ? fallbackModel
        : resolveNextAutoFailoverModel({
            tier: 'default',
            triedModels: [primaryModel, fallbackModel],
            availableModelIds,
          }) ?? '')
    : '';
  // usedModels feeds the post-race chain retry: every leg that actually
  // ran (or was about to) must be excluded, so the retry never re-selects
  // a known-dead model. The dead names stay in the list too — harmless
  // when a catalog filter exists, load-bearing when it does not.
  return {
    legs: dedupe([livePrimary, liveFallback]),
    usedModels: dedupe([primaryModel, fallbackModel, livePrimary, liveFallback]),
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

function buildClassifyUserMessage(options: ClassifyDirectComplexityOptions): string {
  const history = (options.historyUserMessages ?? [])
    .filter((h) => typeof h === 'string' && h.trim())
    .slice(-MAX_HISTORY);
  const hint = options.skillContextHint?.trim();
  // No hint and no history → the bare prompt (historical contract: plain
  // sessions see exactly the current request text).
  if (!hint && !history.length) return options.prompt;
  const blocks: string[] = [];
  if (hint) {
    blocks.push(`【会话环境】${hint}`);
  }
  if (history.length) {
    const lines = history.map((h, i) => `${i + 1}. ${h}`).join('\n');
    blocks.push(`以下是用户之前问过的问题（仅供理解上下文，不是判定对象）：\n${lines}`);
  }
  blocks.push(`当前请求：${options.prompt}`);
  return blocks.join('\n\n');
}

/**
 * Braces-balanced extraction of the first complete JSON object. The naive
 * first-`{`-to-last-`}` slice grabs a string that spans thinking text plus a
 * duplicated JSON body and fails to parse; see the measurement log.
 */
function extractFirstJsonObject(text: string): { category?: unknown; complexity?: unknown } | null {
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
        { role: 'user', content: buildClassifyUserMessage(options) },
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
          return toClassification(parsed);
        }
      }
    }
    const parsed = extractFirstJsonObject(text);
    diagLog(`stream end chunks=${chunkCount} chars=${text.length} parsed=${Boolean(parsed)}`);
    return parsed ? toClassification(parsed) : null;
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

function toClassification(parsed: { category?: unknown; complexity?: unknown }): DirectClassification | null {
  const complexity = parsed.complexity;
  const category = parsed.category;
  if (typeof complexity !== 'string' || !VALID_COMPLEXITIES.includes(complexity)) return null;
  if (typeof category !== 'string' || !category.trim()) return null;
  return { complexity: complexity as DirectComplexity, category: category.trim() };
}
