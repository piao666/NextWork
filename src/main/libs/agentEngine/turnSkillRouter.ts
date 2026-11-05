import { net } from 'electron';

import type { TurnSkillIndexEntry } from '../../../shared/skillRouting';
import { resolveClassifyFallbackModels } from './directCoworkClassify';

export type { TurnSkillIndexEntry } from '../../../shared/skillRouting';

export type RouteTurnSkillOptions = {
  prompt: string;
  candidates: TurnSkillIndexEntry[];
  port: number;
  /**
   * 主腿模型。生产恒为 `resolveClassifyModel()` —— 2026-11-04 起其兜底是
   * NewAPI 映射键 `ic-model`（算法侧决策：分类器全线不写死具体模型，写死的
   * deepseek-v4-flash-0731 下线会让这条链路整条炸）。
   *
   * ⚠️ 这只是**第一条腿**，不是「唯一的腿」—— 主腿被网关拒绝时还会按
   * `fallbackModels` 顺序继续试（见 resolveSkillRouteLegs）。主腿与第一兜底腿
   * 同键时由 resolveSkillRouteLegs 的去重吸收，不会双发。
   */
  model: string;
  /**
   * 主腿不可用时的兜底腿，顺序尝试。
   *
   * 不传 = `resolveClassifyFallbackModels()`：生产是 `ic-model` /
   * `ic-model-bk` 两个 NewAPI 映射键，与档位分类器**共用同一对键、同一个
   * env 开关**（`COWORK_DIRECT_CLASSIFY_FALLBACK_MODEL` 置空 = 全部兜底腿关闭，
   * 技能路由随之退回单腿）。客户端绑的是键不是模型，后端换映射目标不需要发版。
   *
   * 为什么技能路由也要这两把伞（2026-10-28）：本模块原先零兜底，主腿一下线
   * 就走 requestRouterJson 的 catch → null → 空候选，**自动技能选择全场静默
   * 失效**，日志只剩 `Candidates none.`，与「模型真的判无匹配」长得一模一样。
   */
  fallbackModels?: readonly string[];
  extraBody?: Record<string, unknown>;
  timeoutMs?: number;
  fetchFn?: typeof net.fetch;
};

export type ShortlistTurnSkillsOptions = Omit<RouteTurnSkillOptions, 'candidates'> & {
  index: readonly TurnSkillIndexEntry[];
};

const DEFAULT_ROUTE_TIMEOUT_MS = 2_500;
const MAX_CANDIDATES = 3;
const MAX_DESCRIPTION_CHARS = 320;

/**
 * 兜底腿的最小剩余预算。低于它就不再开下一腿。
 *
 * 为什么是「剩余预算」而不是「每腿各给 timeoutMs」：单段预算
 * SKILL_ROUTE_STAGE_TIMEOUT_MS = 2000 是整段的上限（两段合计 = 错开 300 +
 * 2000 + 2000，见 openclawRuntimeAdapter 的时序注释）。如果每腿各自 2000ms，
 * 三腿最坏就是 6000ms 一段、6300ms 两段，直接破掉那个已经算过的吸收窗口。
 *
 * 所以腿之间**共享同一个截止时间**，只在「主腿快速失败」时才真的换腿：
 *   - 主腿 4xx（模型下线 / 403）→ 约 100ms 返回，剩余预算充足 → 兜底腿真跑；
 *   - 主腿超时 → 预算已耗尽 → 不再开新腿（换腿也只会立刻被 abort，白烧一条
 *     请求，还多一条误导性的日志）。
 * 也就是说这层兜底**不会让任何一轮变慢**，它只在本来就要失败的那些轮次里
 * 换一个模型再试一次。
 */
const MIN_LEG_BUDGET_MS = 300;

/**
 * 要依次尝试的腿：主腿在前，兜底腿按配置顺序，去空白去重。
 *
 * 生产环境不传 `fallbackModels` 时取 `resolveClassifyFallbackModels()` ——
 * 与档位分类器**共用同一对 NewAPI 映射键**（`ic-model` / `ic-model-bk`）和
 * 同一个 env 开关（`COWORK_DIRECT_CLASSIFY_FALLBACK_MODEL` 置空 = 全部兜底
 * 腿关闭）。刻意复用而不另立一套：后端维护的键只有这一组，两处绑同一组键，
 * 后端换映射目标时两边一起生效，不会出现「档位有兜底、技能没有」的错位。
 */
export function resolveSkillRouteLegs(options: {
  model: string;
  fallbackModels?: readonly string[];
}): string[] {
  const fallbacks = options.fallbackModels ?? resolveClassifyFallbackModels();
  return [...new Set(
    [options.model, ...fallbacks]
      .map(model => model?.trim())
      .filter((model): model is string => Boolean(model)),
  )];
}

const SHORTLIST_PROMPT = `You shortlist Skills for a later conservative routing decision.
Read only the supplied lightweight Skill index. Each entry contains id, name, and description.
Return the 1-3 most relevant candidate ids for the current user request.
Return an empty list for ordinary questions, general chat, requests merely asking about Skills, or when no Skill clearly matches.
Match across languages by meaning, not only exact words. Respect exclusions such as "do not use" in descriptions.
Output JSON only: {"candidateIds":["id"]} or {"candidateIds":[]}.`;

const ROUTER_PROMPT = `你是 Skill 路由器。You are a Skill router.
候选 Skill 来自已启用技能索引。只要候选名称或简介能够执行用户要求的任务，就必须选择它。
If a candidate name or description can perform the requested task, you MUST select it.
不要因为执行模型当前还没有工具而拒绝，因为选中 Skill 后才会加载工具和完整说明。
Do not reject because tools are not currently visible; selecting the Skill loads them.
用户没有说出 Skill 名称、语气随意、要求检查或分析附件，都不是拒绝理由。
Only return null for ordinary conversation, a knowledge question needing no candidate, a question about Skills, or when every candidate is unrelated.
遵守简介中的排除条件。Respect exclusions such as "do not use" in descriptions.
不要回答用户的任务。Do not answer the user task.
严格只输出 JSON：{"skillId":"candidate-id"} 或 {"skillId":null}。Output JSON only.`;

function extractFirstJsonObject(text: string): Record<string, unknown> | null {
  const start = text.indexOf('{');
  if (start < 0) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = start; index < text.length; index++) {
    const character = text[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (character === '\\') escaped = true;
      else if (character === '"') inString = false;
      continue;
    }
    if (character === '"') inString = true;
    else if (character === '{') depth++;
    else if (character === '}' && --depth === 0) {
      try {
        return JSON.parse(text.slice(start, index + 1)) as Record<string, unknown>;
      } catch {
        return null;
      }
    }
  }
  return null;
}

/**
 * 单腿一次请求的结果。
 *
 * `parsed` 非 null 就代表「这一腿给出了有效判决」——**哪怕判定是空**
 * （`{"candidateIds":[]}` / `{"skillId":null}`）。空判决必须与「这腿哑了」区分开：
 * 前者是模型看过索引后的正常回答，换腿重问只会得到同一个答案；后者才值得换腿。
 *
 * 2026-11-05 v3 F1：新增第三种情况——**JSON 合法但阶段 Schema 无效**（例：回复
 * `{ "foo": 1 }`，能 parse 出对象但既不是 Stage1 的 candidateIds 形状也不是
 * Stage2 的 skillId 形状）。旧实现把这种情况当「有效判决」（retryable:false），
 * 直接阻断备腿且被下游解释成空候选。现在由调用方传入的 stageValidator 判定：
 * 不合法 → retryable:true（在剩余预算内换腿）；合法（含合法空）→ retryable:false。
 */
type RouterAttempt = {
  parsed: Record<string, unknown> | null;
  /** 这一腿没给出有效判决，且值得换下一个模型再试。 */
  retryable: boolean;
  model: string;
  /** 诊断用：失败原因的粗分类，写进下面的 warn 日志。 */
  failure?: string;
};

/** 单腿请求。超时预算由调用方传入（剩余预算，不是每腿都全额）。
 * stageValidator（2026-11-05 v3 F1）：解析出 JSON 对象后、返回前的阶段形状
 * 校验。返回 true = 这个对象符合本阶段协议（含合法空判决，如 candidateIds:[]）；
 * false = 形状不对（缺键/类型错/未知形态），这腿应换备腿重试。 */
async function requestRouterJsonOnce(
  options: Omit<RouteTurnSkillOptions, 'candidates'>,
  model: string,
  budgetMs: number,
  systemPrompt: string,
  input: Record<string, unknown>,
  stageValidator: (parsed: Record<string, unknown>) => boolean,
): Promise<RouterAttempt> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), budgetMs);
  try {
    const response = await (options.fetchFn ?? net.fetch)(
      `http://127.0.0.1:${options.port}/v1/chat/completions`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model,
          ...(options.extraBody ?? {}),
          enable_thinking: false,
          stream: false,
          temperature: 0,
          max_tokens: 128,
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: JSON.stringify(input) },
          ],
        }),
        signal: controller.signal,
      },
    );
    if (!response.ok) {
      // 非 2xx 与「模型判无匹配」原本都走 return null → 调用方落成空候选，日志里
      // 只剩一句 `Candidates none.`，分不清是路由坏了还是真没匹配（见下面 catch
      // 块注释）。2026-10-28 起这里还有第二个用途：**网关拒绝这个模型**（下线 /
      // 无权 / 限流）是换兜底腿的最强信号，所以要标 retryable。
      console.warn('[SkillRouter] router request returned', response.status, '; treating as no match.', `model=${model}`);
      return { parsed: null, retryable: true, model, failure: `http-${response.status}` };
    }
    const payload = await response.json() as {
      choices?: Array<{ message?: { content?: unknown; reasoning_content?: unknown } }>;
    };
    const message = payload.choices?.[0]?.message;
    const content = [message?.content, message?.reasoning_content]
      .filter((value): value is string => typeof value === 'string')
      .join('\n');
    const parsed = extractFirstJsonObject(content);
    // 200 但捞不出 JSON：模型活着，是这腿答得不成形。换腿有实际收益（另一个
    // 模型往往能吐干净 JSON），所以也标 retryable —— 仍然受剩余预算约束。
    if (parsed) {
      // 2026-11-05 v3 F1：JSON 对象存在 ≠ 阶段协议合法。{ "foo": 1 } 这类
      // 「能 parse 但形状不对」的回复此前直接当有效判决（阻断备腿、被下游
      // 解释成空候选）—— 现在交 stageValidator 判形状，不合法走换腿。
      if (!stageValidator(parsed)) {
        console.warn(
          '[SkillRouter] router reply parsed as JSON but failed the stage schema; trying next leg.',
          `model=${model} keys=${Object.keys(parsed).join(',')}`,
        );
        return { parsed: null, retryable: true, model, failure: 'invalid-stage-schema' };
      }
      return { parsed, retryable: false, model };
    }
    return {
      parsed: null,
      retryable: true,
      model,
      failure: `no-json content=${JSON.stringify(content).slice(0, 200)}`,
    };
  } catch (error) {
    // ⚠️ 这里必须留痕。2026-10-21 查「我是谁？我有企业管理权限吗？」答不出来时，
    // 主日志只有 `[SkillRouter] routing completed. Candidates none. Selected none.`
    // —— 超时 / 连接失败 / JSON 解析失败全都被这个 catch 吞成 null，而
    // shortlistTurnSkills 又把 null 映射成 []，于是「路由调用挂了」与「模型确实
    // 判无匹配」在日志里长得一模一样，只能靠 Elapsed 反推（那次 1636ms = 300ms
    // 错开 + 约 1.3s 短名单，远在 2000ms 预算内 → 排除超时）。返回值保持 null
    // （调用方 fail-open，不因路由失败阻断本轮），只是把原因沉到日志里。
    //
    // 2026-10-28 换腿改造：超时 / 连接失败**不**标 retryable —— 它们要么已经吃光
    // 剩余预算（换腿也只会被立刻 abort），要么是整条上游不通（换哪个模型都一样），
    // 两种情况都只能白烧一条请求。
    console.warn('[SkillRouter] router request failed; treating as no match.', `model=${model}`, error);
    return { parsed: null, retryable: false, model, failure: 'threw' };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 按腿依次请求，返回第一个给出有效判决的结果。
 *
 * 三条纪律（改动前先读）：
 * 1. **共用截止时间**，不是每腿各给全额预算 —— 理由见 MIN_LEG_BUDGET_MS 注释。
 *    这保证了换腿兜底**不会让任何一轮变慢**。
 * 2. **只换腿、不并发**：与档位分类器的三腿 race 刻意不同。分类是升档的唯一判据，
 *    所以那边并发抢时间；技能判定的兜底只是「这轮不选技能」，让路语义，串行足够，
 *    并发反而会把三条请求同时压到网关（技能路由本来就与分类器抢上游）。
 * 3. **有效判决立即返回**（含空判决），不因「结果为空」继续换腿。
 *
 * 2026-11-05 v3 F1：stageValidator 由调用方按阶段传入（Stage1 = candidateIds
 * 数组形状，Stage2 = skillId 明确 null 或单字符串），在 requestRouterJsonOnce
 * 里对每条解析成功的腿做形状校验。
 */
async function requestRouterJson(
  options: Omit<RouteTurnSkillOptions, 'candidates'>,
  systemPrompt: string,
  input: Record<string, unknown>,
  stageValidator: (parsed: Record<string, unknown>) => boolean,
): Promise<Record<string, unknown> | null> {
  const deadline = Date.now() + (options.timeoutMs ?? DEFAULT_ROUTE_TIMEOUT_MS);
  const legs = resolveSkillRouteLegs(options);
  for (const [index, model] of legs.entries()) {
    const remaining = deadline - Date.now();
    // 第一腿无论如何都要发（remaining <= 0 只可能是调用方给了个荒谬的
    // timeoutMs，那种情况交给下面的 timer 立刻 abort，行为与改造前一致）。
    if (index > 0 && remaining < MIN_LEG_BUDGET_MS) {
      console.warn(
        '[SkillRouter] classify legs exhausted their shared budget; skipping remaining fallback legs.',
        `tried=${legs.slice(0, index).join(',')} remaining=${remaining}ms`,
      );
      return null;
    }
    const attempt = await requestRouterJsonOnce(
      options,
      model,
      index === 0 ? Math.max(remaining, 0) : remaining,
      systemPrompt,
      input,
      stageValidator,
    );
    if (attempt.parsed) return attempt.parsed;
    if (!attempt.retryable) return null;
    if (index < legs.length - 1) {
      console.warn(
        '[SkillRouter] leg failed; trying the next classifier leg.',
        `model=${attempt.model} failure=${attempt.failure ?? 'unknown'} next=${legs[index + 1]}`,
      );
    }
  }
  return null;
}

export async function shortlistTurnSkills(
  options: ShortlistTurnSkillsOptions,
): Promise<TurnSkillIndexEntry[]> {
  if (!options.prompt.trim() || options.index.length === 0 || !options.port || !options.model.trim()) {
    return [];
  }
  const index = options.index.map(entry => ({
    id: entry.id,
    name: entry.name.replace(/\s+/g, ' ').trim(),
    description: entry.description.replace(/\s+/g, ' ').trim().slice(0, MAX_DESCRIPTION_CHARS),
  }));
  // 2026-11-05 v3 F1（Stage1 形状）：candidateIds 必须是数组。空数组是合法
  // 「无匹配」判决（不换腿）；缺键 / 非数组 / 元素非字符串 = 协议不合法 → 换腿。
  // 下游对元素本身的白名单校验（未知 id 剔除）保持原位不动——这里只管「形状」，
  // 不管「内容对不对」，两层职责分开。
  const stage1Validator = (parsed: Record<string, unknown>): boolean =>
    Array.isArray(parsed.candidateIds)
    && (parsed.candidateIds as unknown[]).every(v => typeof v === 'string');
  const parsed = await requestRouterJson(options, SHORTLIST_PROMPT, {
    request: options.prompt,
    skills: index,
  }, stage1Validator);
  // 空列表是「模型判无匹配」的唯一合法形态，必须与上面几种失败区分开：只有走到
  // 这里、且 parsed 非 null，才说明短名单真的看过索引后回了空。
  if (!Array.isArray(parsed?.candidateIds)) {
    console.warn(
      '[SkillRouter] shortlist reply carried no candidateIds array; treating as no candidates.',
      parsed === null ? '(no JSON parsed)' : JSON.stringify(parsed).slice(0, 200),
    );
    return [];
  }

  const indexById = new Map(index.map(entry => [entry.id, entry]));
  const seen = new Set<string>();
  const candidates: TurnSkillIndexEntry[] = [];
  for (const value of parsed.candidateIds) {
    if (typeof value !== 'string' || seen.has(value)) continue;
    const entry = indexById.get(value);
    if (!entry) continue;
    seen.add(value);
    candidates.push(entry);
    if (candidates.length === MAX_CANDIDATES) break;
  }
  return candidates;
}

function validateSelection(
  parsed: { skillId?: unknown } | null,
  candidates: readonly TurnSkillIndexEntry[],
): string | null {
  if (!parsed || parsed.skillId === null) return null;
  if (typeof parsed.skillId !== 'string') return null;
  return candidates.some(candidate => candidate.id === parsed.skillId) ? parsed.skillId : null;
}

export async function routeTurnSkill(options: RouteTurnSkillOptions): Promise<string | null> {
  const candidates = options.candidates.slice(0, MAX_CANDIDATES);
  if (!options.prompt.trim() || candidates.length === 0 || !options.port || !options.model.trim()) {
    return null;
  }

  // 2026-11-05 v3 F1（Stage2 形状）：skillId 必须是明确的 null（合法空）或单个
  // 字符串。缺键 / 对象 / 数组 = 协议不合法 → 换腿。字符串是否真在 shortlist 里
  // 由 validateSelection 照旧负责（两层职责分开，见 stage1Validator 注释）。
  const stage2Validator = (parsed: Record<string, unknown>): boolean =>
    parsed.skillId === null || typeof parsed.skillId === 'string';
  const parsed = await requestRouterJson(options, ROUTER_PROMPT, {
    request: options.prompt,
    candidates,
  }, stage2Validator);
  return validateSelection(parsed, candidates);
}
