import { net } from 'electron';

import type { TurnSkillIndexEntry } from '../../../shared/skillRouting';
import { resolveClassifyFallbackModels } from './directCoworkClassify';
import {
  type SkillRouteAttempt,
  SkillRouteStage,
  SkillRouteStatus,
} from './skillRouteDiagnostics';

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
  /**
   * 只读观测回调（默认不传 = 行为与加此参数前**逐字节相同**）。
   *
   * 用于 Native Trace 记录每段的状态/失败原因/耗时。约束：
   *   - 只读：回调内不得修改任何路由状态；
   *   - 不抛：回调自身异常会被吞掉（观测失败不能把路由搞挂）；
   *   - 不改变返回值：传与不传，函数返回值必须完全一致。
   */
  onAttempt?: (attempt: SkillRouteAttempt) => void;
  /**
   * Stage2「空终选兜底」开关（2026-11-06 裁决：**默认关**）。
   *
   * 未传时读环境变量 `NEXTWORK_STAGE2_EMPTY_FALLBACK`（只有 `1` 为开）；显式传值
   * 优先于环境变量。默认关的理由：兜底会把 Stage2 的合法 none 改写成「shortlist
   * 第一名」，改变 native 臂的语义 —— 灰度对照（Laya 替 Stage2 终选、native 作
   * 超时/报错兜底）要求 native 臂恒为「原生 Stage2」，不能被它悄悄抬高技能触发率。
   * 需要复现 2026-11-03 P3 跑批行为的测试，显式传 `true` 即可。
   */
  stage2EmptyFallback?: boolean;
};

export type ShortlistTurnSkillsOptions = Omit<RouteTurnSkillOptions, 'candidates'> & {
  index: readonly TurnSkillIndexEntry[];
};

const DEFAULT_ROUTE_TIMEOUT_MS = 2_500;
const MAX_CANDIDATES = 3;
const MAX_DESCRIPTION_CHARS = 320;

/**
 * Stage2「空终选」的兜底来源标记（判别式，按仓库约定用 `as const` 常量）。
 *
 * Stage2 是终审：模型看过 ≤3 个候选后回 `{"skillId":null}` —— 这是**合法判决**，
 * 与「请求失败 / 超时 / 返不出 JSON」不是一回事（见 `requestRouterJsonOnce` 的
 * 注释）。但 2026-11-02 的 P3 全量跑（34 组 / 74 轮）里，「Stage1 召回到候选、
 * Stage2 却判空」的形态出现了两次：O08/T1（`["docx","pdf"]` → `[]`，Stage2
 * status=no_match）与 E04/T2（`["pptx"]` → `[]`，Stage2 实际是**超时**，属于
 * 「上游坏了」，不在本兜底的覆盖范围内）。终选为空时 adapter 会下发
 * `skillFilter: []`，Gateway 把它读成「本轮不要技能」，模型反而看到全量技能目录
 * —— 正是两段式路由想避免的形态。
 *
 * 触发条件只有一条：**Stage1 召回非空 + Stage2 合法回空**。请求失败 / 超时 /
 * JSON 不成形一律不兜底 —— 那是上游坏了，兜底会把「静默错误」变成「错误路由」，
 * 更难发现。
 */
export const TurnSkillRouteFallback = {
  Stage2Empty: 'stage2_empty',
} as const;
export type TurnSkillRouteFallback = typeof TurnSkillRouteFallback[keyof typeof TurnSkillRouteFallback];

/** 兜底接管时写进 trace 的 errorClass（status 仍是 `no_match`，两者合起来读）。 */
const STAGE2_EMPTY_FALLBACK_ERROR_CLASS = 'stage2_empty_fallback';

/** 兜底开关的环境变量名；只有精确值 `1` 才开。 */
export const STAGE2_EMPTY_FALLBACK_ENV = 'NEXTWORK_STAGE2_EMPTY_FALLBACK';

/** 解析兜底开关：显式选项优先，其次环境变量；都没给 = 关（默认关）。 */
export function isStage2EmptyFallbackEnabled(
  explicit?: boolean,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (typeof explicit === 'boolean') return explicit;
  return (env[STAGE2_EMPTY_FALLBACK_ENV] ?? '').trim() === '1';
}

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
 */
type RouterAttempt = {
  parsed: Record<string, unknown> | null;
  /** 这一腿没给出有效判决，且值得换下一个模型再试。 */
  retryable: boolean;
  model: string;
  /** 诊断用：失败原因的粗分类，写进下面的 warn 日志。 */
  failure?: string;
  /** 只读观测：这一腿的传输层状态（成功解析出 JSON 时恒为 `ok`）。 */
  status: SkillRouteStatus;
  httpStatus: number | null;
  errorClass: string | null;
};

/**
 * 阶段 Schema 校验结果（F1）。
 *
 * 「能解析出 JSON 对象」≠「是本阶段约定的应答」：`{"foo":1}`、`{"skillId":{}}` 都能
 * 解析，但不是合法判决。把校验放进**换腿循环内部**，这类应答才有机会换备腿重问；
 * 放在循环外（旧形态）只能让这一轮空手而归，备腿永远轮不到。
 *
 * 纪律：
 *   - **有效 none 必须判 ok**（`candidateIds:[]` / `skillId:null`），不得重试 ——
 *     换腿重问只会得到同一个答案；
 *   - `status` / `errorClass` 在所有腿都失败后原样成为最终 trace 口径，所以取值要
 *     与旧形态在「单腿」下的 trace 一致（见各校验器注释）。
 */
type StageVerdict =
  | { ok: true }
  | { ok: false; status: SkillRouteStatus; errorClass: string; detail: string };
type StageValidator = (parsed: Record<string, unknown>) => StageVerdict;

const STAGE_OK: StageVerdict = { ok: true };

/**
 * Stage1（短名单）应答校验。
 *
 * 判为不合法（可换腿）：
 *   - `candidateIds` 不是数组（缺键 / 字符串 / 对象）→ invalid_json / `shape`；
 *   - 非空数组但一个字符串元素都没有（`[1,2]`）→ invalid_json / `shape`；
 *   - 非空数组、有字符串、但**全部**不在索引内（整批幻觉）→ invalid_choice /
 *     `all_ids_outside_index`（与旧形态单腿 trace 同口径）。
 * 判为合法：空数组（有效 none）；至少一个 id 命中索引 —— 混入的未知 id 与超出 3
 * 个的部分由调用方照旧过滤/截断（既有行为，不因 F1 收紧）。
 */
function validateShortlistReply(indexIds: ReadonlySet<string>): StageValidator {
  return (parsed) => {
    const ids = parsed.candidateIds;
    if (!Array.isArray(ids)) {
      return {
        ok: false,
        status: SkillRouteStatus.InvalidJson,
        errorClass: 'shape',
        detail: `candidateIds is ${ids === undefined ? 'missing' : typeof ids}`,
      };
    }
    if (ids.length === 0) return STAGE_OK;
    const strings = ids.filter((value): value is string => typeof value === 'string');
    if (strings.length === 0) {
      return {
        ok: false,
        status: SkillRouteStatus.InvalidJson,
        errorClass: 'shape',
        detail: 'candidateIds holds no string entries',
      };
    }
    if (!strings.some(value => indexIds.has(value))) {
      return {
        ok: false,
        status: SkillRouteStatus.InvalidChoice,
        errorClass: 'all_ids_outside_index',
        detail: 'every candidate id is outside the index',
      };
    }
    return STAGE_OK;
  };
}

/**
 * Stage2（终选）应答校验。
 *
 * 合法：`skillId` 键**存在**，且值是显式 `null`（有效 none）或本轮候选内的字符串。
 * 不合法（可换腿）：缺键 / 对象 / 数字 / 空串 → invalid_json / `shape`；字符串但
 * 不在候选内 → invalid_choice / `id_outside_candidates`（与旧形态 trace 同口径）。
 */
function validateRouteReply(candidateIds: ReadonlySet<string>): StageValidator {
  return (parsed) => {
    if (!Object.prototype.hasOwnProperty.call(parsed, 'skillId')) {
      return {
        ok: false,
        status: SkillRouteStatus.InvalidJson,
        errorClass: 'shape',
        detail: 'skillId key is missing',
      };
    }
    const value = parsed.skillId;
    if (value === null) return STAGE_OK;
    if (typeof value !== 'string' || !value.trim()) {
      return {
        ok: false,
        status: SkillRouteStatus.InvalidJson,
        errorClass: 'shape',
        detail: `skillId is ${typeof value === 'string' ? 'blank' : typeof value}`,
      };
    }
    if (!candidateIds.has(value)) {
      return {
        ok: false,
        status: SkillRouteStatus.InvalidChoice,
        errorClass: 'id_outside_candidates',
        detail: 'skillId is outside the candidates',
      };
    }
    return STAGE_OK;
  };
}

/** 单腿请求。超时预算由调用方传入（剩余预算，不是每腿都全额）。 */
async function requestRouterJsonOnce(
  options: Omit<RouteTurnSkillOptions, 'candidates'>,
  model: string,
  budgetMs: number,
  systemPrompt: string,
  input: Record<string, unknown>,
  validate?: StageValidator,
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
      return {
        parsed: null,
        retryable: true,
        model,
        failure: `http-${response.status}`,
        status: SkillRouteStatus.RequestError,
        httpStatus: response.status,
        errorClass: `http_${response.status}`,
      };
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
    if (!parsed) {
      return {
        parsed: null,
        retryable: true,
        model,
        failure: `no-json content=${JSON.stringify(content).slice(0, 200)}`,
        status: SkillRouteStatus.InvalidJson,
        httpStatus: response.status,
        errorClass: 'no_json',
      };
    }
    // F1：能解析出 JSON 对象 ≠ 是本阶段约定的应答。校验器放在这里（换腿循环内部），
    // Schema 不合法才有机会换备腿；有效 none 判 ok、不重试。不合法时 `parsed` 置
    // null —— 最终 trace 的 status/errorClass 由校验器给出，与旧形态单腿口径一致。
    const verdict = validate?.(parsed) ?? STAGE_OK;
    if (verdict.ok) {
      return {
        parsed,
        retryable: false,
        model,
        status: SkillRouteStatus.Ok,
        httpStatus: response.status,
        errorClass: null,
      };
    }
    // 本项目 tsconfig 未开 strict：判别联合在 `??` 产物上不做流窄化 —— 用 Extract
    // 锁定 false 成员，取值行为与窄化等价。
    const rejected = verdict as Extract<StageVerdict, { ok: false }>;
    console.warn(
      '[SkillRouter] router reply failed stage schema validation.',
      `model=${model} reason=${rejected.detail}`,
      `reply=${JSON.stringify(parsed).slice(0, 200)}`,
    );
    return {
      parsed: null,
      retryable: true,
      model,
      failure: `schema ${rejected.detail}`,
      status: rejected.status,
      httpStatus: response.status,
      errorClass: rejected.errorClass,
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
    const aborted = error instanceof Error
      && (error.name === 'AbortError' || /abort/i.test(error.message));
    return {
      parsed: null,
      retryable: false,
      model,
      failure: 'threw',
      status: aborted ? SkillRouteStatus.Timeout : SkillRouteStatus.RequestError,
      httpStatus: null,
      errorClass: aborted ? 'timeout' : 'network',
    };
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
 */
type RouterOutcome = {
  parsed: Record<string, unknown> | null;
  /** 没有拿到有效判决时，最后一次失败属于哪一类（供 trace 区分异常）。 */
  status: SkillRouteStatus;
  httpStatus: number | null;
  errorClass: string | null;
};

/** 观测回调出口。回调异常永远不能影响路由（吞掉、不计数）。 */
function emitAttempt(
  options: { onAttempt?: (attempt: SkillRouteAttempt) => void },
  attempt: SkillRouteAttempt,
): void {
  try {
    options.onAttempt?.(attempt);
  } catch {
    // 只读观测失败不是路由失败。
  }
}

async function requestRouterJson(
  options: Omit<RouteTurnSkillOptions, 'candidates'>,
  systemPrompt: string,
  input: Record<string, unknown>,
  validate?: StageValidator,
): Promise<RouterOutcome> {
  const deadline = Date.now() + (options.timeoutMs ?? DEFAULT_ROUTE_TIMEOUT_MS);
  const legs = resolveSkillRouteLegs(options);
  let last: RouterAttempt | null = null;
  for (const [index, model] of legs.entries()) {
    const remaining = deadline - Date.now();
    // 第一腿无论如何都要发（remaining <= 0 只可能是调用方给了个荒谬的
    // timeoutMs，那种情况交给下面的 timer 立刻 abort，行为与改造前一致）。
    if (index > 0 && remaining < MIN_LEG_BUDGET_MS) {
      console.warn(
        '[SkillRouter] classify legs exhausted their shared budget; skipping remaining fallback legs.',
        `tried=${legs.slice(0, index).join(',')} remaining=${remaining}ms`,
      );
      break;
    }
    const attempt = await requestRouterJsonOnce(
      options,
      model,
      index === 0 ? Math.max(remaining, 0) : remaining,
      systemPrompt,
      input,
      validate,
    );
    last = attempt;
    if (attempt.parsed) {
      return {
        parsed: attempt.parsed,
        status: SkillRouteStatus.Ok,
        httpStatus: attempt.httpStatus,
        errorClass: attempt.errorClass,
      };
    }
    if (!attempt.retryable) break;
    if (index < legs.length - 1) {
      console.warn(
        '[SkillRouter] leg failed; trying the next classifier leg.',
        `model=${attempt.model} failure=${attempt.failure ?? 'unknown'} next=${legs[index + 1]}`,
      );
    }
  }
  return {
    parsed: null,
    status: last?.status ?? SkillRouteStatus.RequestError,
    httpStatus: last?.httpStatus ?? null,
    errorClass: last?.errorClass ?? 'no_leg',
  };
}

export async function shortlistTurnSkills(
  options: ShortlistTurnSkillsOptions,
): Promise<TurnSkillIndexEntry[]> {
  const startedAtMs = Date.now();
  if (!options.prompt.trim() || options.index.length === 0 || !options.port || !options.model.trim()) {
    const emptyPool = options.index.length === 0;
    emitAttempt(options, {
      stage: SkillRouteStage.Shortlist,
      status: emptyPool ? SkillRouteStatus.EmptyPool : SkillRouteStatus.GateSkipped,
      httpStatus: null,
      errorClass: emptyPool ? 'pool_empty' : 'gate:input',
      candidateIds: [],
      latencyMs: Date.now() - startedAtMs,
      model: options.model,
    });
    return [];
  }
  const index = options.index.map(entry => ({
    id: entry.id,
    name: entry.name.replace(/\s+/g, ' ').trim(),
    description: entry.description.replace(/\s+/g, ' ').trim().slice(0, MAX_DESCRIPTION_CHARS),
  }));
  const outcome = await requestRouterJson(options, SHORTLIST_PROMPT, {
    request: options.prompt,
    skills: index,
  }, validateShortlistReply(new Set(index.map(entry => entry.id))));
  // 空列表是「模型判无匹配」的唯一合法形态，必须与上面几种失败区分开：只有走到
  // 这里、且解析出了对象，才说明短名单真的看过索引后回了空。
  if (!Array.isArray(outcome.parsed?.candidateIds)) {
    console.warn(
      '[SkillRouter] shortlist reply carried no candidateIds array; treating as no candidates.',
      // F1 后 parsed=null 有两种来源：没解析出 JSON（no_json）vs 解析出但被校验器
      // 拒（shape / all_ids_outside_index）——errorClass 才是真实死因，别再笼统说
      // "no JSON parsed"（会把 schema 误差读成传输失败）。
      outcome.parsed === null
        ? `(reply rejected: ${outcome.errorClass ?? outcome.status})`
        : JSON.stringify(outcome.parsed).slice(0, 200),
    );
    emitAttempt(options, {
      stage: SkillRouteStage.Shortlist,
      status: outcome.parsed === null ? outcome.status : SkillRouteStatus.InvalidJson,
      httpStatus: outcome.httpStatus,
      errorClass: outcome.parsed === null ? outcome.errorClass : 'shape',
      candidateIds: [],
      latencyMs: Date.now() - startedAtMs,
      model: options.model,
    });
    return [];
  }

  const indexById = new Map(index.map(entry => [entry.id, entry]));
  const seen = new Set<string>();
  const candidates: TurnSkillIndexEntry[] = [];
  for (const value of outcome.parsed.candidateIds) {
    if (typeof value !== 'string' || seen.has(value)) continue;
    const entry = indexById.get(value);
    if (!entry) continue;
    seen.add(value);
    candidates.push(entry);
    if (candidates.length === MAX_CANDIDATES) break;
  }
  emitAttempt(options, {
    stage: SkillRouteStage.Shortlist,
    status: candidates.length > 0
      ? SkillRouteStatus.Ok
      : (outcome.parsed.candidateIds.length > 0 ? SkillRouteStatus.InvalidChoice : SkillRouteStatus.NoMatch),
    httpStatus: outcome.httpStatus,
    errorClass: candidates.length > 0
      ? null
      : (outcome.parsed.candidateIds.length > 0 ? 'all_ids_outside_index' : null),
    candidateIds: candidates.map(candidate => candidate.id),
    latencyMs: Date.now() - startedAtMs,
    model: options.model,
  });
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

/** Stage2 空终选兜底时参与「主格式」判定的 Office 格式技能键。 */
const FALLBACK_FORMAT_SKILL_IDS = ['docx', 'pdf', 'pptx', 'xlsx'] as const;
type FallbackFormatSkillId = typeof FALLBACK_FORMAT_SKILL_IDS[number];
const FALLBACK_FORMAT_SKILL_ID_SET: ReadonlySet<string> = new Set(FALLBACK_FORMAT_SKILL_IDS);

/**
 * 题目里点名各格式的常见说法。
 *
 * 只用来给**已经在 shortlist 里**的候选排序：既不参与召回，也不会把没进候选的
 * 格式塞进来。刻意**不**收 `文档` / `表格` 这类泛称 —— 「把表格里的数据做成 PDF」
 * 里的「表格」说的是输入介质，收进来会把兜底引向 xlsx，比不兜底更糟。只认无歧义
 * 的写法：扩展名、英文格式名、以及中文里格式专属的词（演示文稿 / 幻灯片 /
 * 工作簿 / 电子表格）。
 */
const FALLBACK_FORMAT_PROMPT_PATTERNS: Record<FallbackFormatSkillId, RegExp> = {
  docx: /(?:\.docx\b|docx\b|\bword\b)/i,
  pdf: /(?:\.pdf\b|pdf\b)/i,
  pptx: /(?:\.pptx?\b|pptx?\b|\bpowerpoint\b|演示文稿|幻灯片)/i,
  xlsx: /(?:\.xlsx?\b|xlsx?\b|\bexcel\b|工作簿|电子表格)/i,
};

function toFallbackFormat(skillId: string): FallbackFormatSkillId | null {
  const normalized = skillId.trim().toLowerCase();
  return FALLBACK_FORMAT_SKILL_ID_SET.has(normalized)
    ? normalized as FallbackFormatSkillId
    : null;
}

/**
 * 题目里点名到的格式，按**首次出现位置**排序（只返回真的点名了的格式）。
 *
 * 位置相同（都命中同一 index）时按固定表顺序稳定排序，保证同一输入永远得到同一
 * 个答案（兜底必须可复现，否则 trace 对不上）。
 */
function formatsMentionedInPrompt(prompt: string): FallbackFormatSkillId[] {
  return FALLBACK_FORMAT_SKILL_IDS
    .map((format, position) => ({
      format,
      position,
      at: prompt.search(FALLBACK_FORMAT_PROMPT_PATTERNS[format]),
    }))
    .filter(entry => entry.at >= 0)
    .sort((left, right) => (
      left.at === right.at ? left.position - right.position : (left.at < right.at ? -1 : 1)
    ))
    .map(entry => entry.format);
}

/**
 * Stage2 空终选时的兜底候选。纯函数、不抛。
 *
 * 规则（与 task-3 对齐）：
 * 1. 默认取 shortlist **第一项** —— Stage1 的输出已按相关性排序；
 * 2. shortlist 里含两种以上 Office 格式（docx / pdf / pptx / xlsx）时，改按
 *    「题目主格式顺序」取第一个：prompt 里先点到的格式优先（例如
 *    「同时产出 Word 和 PDF 两个文件」→ docx）；
 * 3. prompt 一个格式都没点名、或点到的格式不在候选里 → 退回规则 1。
 *
 * 形状异常的条目（id 非字符串 / 空白）直接跳过：兜底本身绝不能把这一轮打挂
 * （fail-open 优先于兜底成功）。
 */
export function selectStage2EmptyFallbackCandidate(
  candidates: readonly TurnSkillIndexEntry[],
  prompt: string,
): TurnSkillIndexEntry | null {
  const usable = candidates.filter(candidate => (
    typeof candidate?.id === 'string' && candidate.id.trim() !== ''
  ));
  if (usable.length === 0) return null;
  const first = usable[0];
  const officeCandidates = usable.filter(candidate => toFallbackFormat(candidate.id) !== null);
  const formats = new Set(officeCandidates.map(candidate => toFallbackFormat(candidate.id)));
  // 单格式（或没有 Office 格式）时不存在「主格式」之争，按 Stage1 相关性取第一项。
  if (formats.size < 2) return first;
  // 多格式且题面点名了格式：按题面顺序取第一个命中的候选；一个都没点名 / 点到的
  // 不在候选里 → 退回 Stage1 的相关性第一项。
  for (const format of formatsMentionedInPrompt(prompt)) {
    const hit = officeCandidates.find(candidate => toFallbackFormat(candidate.id) === format);
    if (hit) return hit;
  }
  return first;
}

/**
 * Stage2 终选结果（`routeTurnSkill` 的诊断版）。
 *
 * 为什么另开一个导出、而不是把 `routeTurnSkill` 的返回类型改成对象：调用方
 * （`openclawRuntimeAdapter` 的 `selectedSkillId = await routeTurnSkill(...)`）与
 * 既有的 trace / 不变性测试都按 `string | null` 消费。只为了多一个兜底标记就把
 * 「加兜底」升级成跨模块签名改造，代价和风险都不值得。所以两者并存：
 *   - `routeTurnSkill` → `string | null`，**语义与改造前完全一致**（兜底结果也走
 *     这条返回值，所以调用方不改也能拿到兜底后的 skillId）；
 *   - `routeTurnSkillDecision` → 本对象，额外带兜底来源，供 trace / 日志 / 测试用。
 * 兜底只影响「选中哪个 id」，不改变任何既有字段的含义。
 */
export type TurnSkillRouteDecision = {
  skillId: string | null;
  /** 空终选兜底的来源标记；只有 Stage2 合法回空且被兜底接管时出现。 */
  fallback?: TurnSkillRouteFallback;
  /** 同上，布尔形态：本次结果是否由 Stage2 空终选兜底产生。 */
  stage2Empty?: boolean;
};

export async function routeTurnSkillDecision(
  options: RouteTurnSkillOptions,
): Promise<TurnSkillRouteDecision> {
  const startedAtMs = Date.now();
  const candidates = options.candidates.slice(0, MAX_CANDIDATES);
  if (!options.prompt.trim() || candidates.length === 0 || !options.port || !options.model.trim()) {
    const emptyPool = candidates.length === 0;
    emitAttempt(options, {
      stage: SkillRouteStage.Final,
      status: emptyPool ? SkillRouteStatus.EmptyPool : SkillRouteStatus.GateSkipped,
      httpStatus: null,
      errorClass: emptyPool ? 'pool_empty' : 'gate:input',
      selectedId: null,
      latencyMs: Date.now() - startedAtMs,
      model: options.model,
    });
    return { skillId: null };
  }

  const outcome = await requestRouterJson(options, ROUTER_PROMPT, {
    request: options.prompt,
    candidates,
  }, validateRouteReply(new Set(candidates.map(candidate => candidate.id))));
  const selected = validateSelection(outcome.parsed, candidates);
  let status: SkillRouteStatus;
  let errorClass: string | null = null;
  if (outcome.parsed === null) {
    status = outcome.status;
    errorClass = outcome.errorClass;
  } else if (outcome.parsed.skillId === null) {
    status = SkillRouteStatus.NoMatch;
  } else if (selected === null) {
    status = SkillRouteStatus.InvalidChoice;
    errorClass = 'id_outside_candidates';
  } else {
    status = SkillRouteStatus.Ok;
  }
  let decision: TurnSkillRouteDecision = { skillId: selected };
  // ── Stage2 空终选兜底 ──────────────────────────────────────────────────
  // 触发条件**只有一种**：Stage2 拿到了合法判决，判决是空，而 Stage1 已经召回了
  // 非空候选。请求失败 / 超时 / JSON 不成形（`outcome.parsed === null`）一律不
  // 兜底：那是上游坏了，这里兜底等于把「静默错误」变成「错误路由」。
  // 越界 id（invalid_choice）同样不兜底：模型给了明确但非法的目标，说明它没糊涂
  // 到「判空」，兜底反而会覆盖一个可诊断的错误。
  if (
    isStage2EmptyFallbackEnabled(options.stage2EmptyFallback)
    && outcome.parsed !== null
    && outcome.parsed.skillId === null
  ) {
    const fallbackCandidate = selectStage2EmptyFallbackCandidate(candidates, options.prompt);
    if (fallbackCandidate) {
      decision = {
        skillId: fallbackCandidate.id,
        fallback: TurnSkillRouteFallback.Stage2Empty,
        stage2Empty: true,
      };
      // trace 侧的来源标注：status 保持 `no_match`（模型确实判了空），errorClass
      // 说明这个 filter 是兜底来的 —— 别把这一轮读成「模型选中了它」。
      errorClass = STAGE2_EMPTY_FALLBACK_ERROR_CLASS;
      console.warn(
        '[SkillRouter] stage2 returned no selection; falling back to a shortlisted candidate.',
        `fallback=${TurnSkillRouteFallback.Stage2Empty}`,
        `selected=${fallbackCandidate.id}`,
        `candidates=${candidates.map(candidate => candidate.id).join(',')}`,
      );
    }
  }
  emitAttempt(options, {
    stage: SkillRouteStage.Final,
    status,
    httpStatus: outcome.httpStatus,
    errorClass,
    selectedId: decision.skillId,
    latencyMs: Date.now() - startedAtMs,
    model: options.model,
  });
  return decision;
}

/**
 * 兼容入口：终选结果只取 id。
 *
 * 返回值语义与加兜底前逐字节一致（`string | null`），只是「Stage1 有候选 +
 * Stage2 合法回空」这一格现在会给出兜底 id 而不是 null。需要看兜底来源的调用方
 * 用 `routeTurnSkillDecision`。
 */
export async function routeTurnSkill(options: RouteTurnSkillOptions): Promise<string | null> {
  const decision = await routeTurnSkillDecision(options);
  return decision.skillId;
}
