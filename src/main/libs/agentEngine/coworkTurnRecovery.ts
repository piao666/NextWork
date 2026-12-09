/**
 * Turn-level error auto-retry & model switch budget.
 *
 * 起点是 2026-09-18 的外层兜底（改动 B）：0917 月饼 PDF 案例证明的死亡链 ——
 * reasoning 吃满输出窗口 → 工具调用 JSON 截断 → stopReason=error → 引擎
 * agent-loop 零恢复直接 agent_end（openclaw agent-loop.ts:406-413），用户看到
 * "LLM request failed" 任务全丢。当时本模块只做「同模型重驱 + 步数硬闸」。
 *
 * 2026-10-14 用户口径（原话：「这块 auto 模式，如果 fallback，任何报错尝试三次，
 * 自动切换其他模型」「非 auto 模式不要重试」）把它和 coworkAutoFailover 合并成
 * **一条带预算的状态机**，并**把顺序倒过来**：
 *
 *   一轮失败
 *    ├─ 限流文本（429 / TPM / OpenAI 的 exceeded-your-current-quota）→ 可重试
 *    │     ⚠️ 必须排在账号类**之前**：那句 429 文案里带着裸词 `quota` +
 *    │        `billing`，会被账号表抢答（2026-10-27 客户机 37457abc 现场，
 *    │        理由见 classifyTurnRetryFailure 开头那段）
 *    ├─ 账号类（billing / auth / 登录 / 配额 / 余额）→ 停，如实报错
 *    ├─ 模型类（model not allowed / 已下架 / 上游 endpoint 关了）→ 直接换模型（重试必然同败）
 *    └─ 其余任何报错（含空响应 / 5xx / stopReason=error / 未知形态）
 *          ├─ 本模型重试次数 < 3 → 退避等待 → 同模型重发
 *          └─ 次数用尽 → 换下一个候选（计数归零，新模型是新的 3 次）
 *                       候选耗尽 / 总步数用尽 → 停，如实报错
 *
 * 合并前的旧形态（别再照它改回去）：
 *   - coworkAutoFailover 的白名单很窄（限流 / 过载 / 5xx / 403 / 已下架），且
 *     **一击即换、零重试**，429 那 60s 等待逻辑实际永远轮不到；
 *   - 本模块的同模型重试排在 failover **之后**，auto 会话几乎碰不到它。
 *
 * 三条硬约束（用户「在用户无感知的情况下」的要求）：
 *   1) 重试与换模型期间**不落 error**、不写 system 消息、不发 emit('error')；
 *   2) 界面维持原有「正在思考」状态；
 *   3) 预算用尽才把诚实错误交出去 —— 那是唯一一次让用户看见。
 *
 * 归属纪律（coworkAutoFailover.ts 文件头那份《改这条链路之前必读》对**本模块
 * 同样有效**）：**换模型只属于 auto 模式**。手选模型（渲染层的
 * manualModelSelection 或数据层的 isSessionModelUserPicked）**绝不换**，由
 * switchAllowed=false 关死 —— 这是 2026-09-22 的核心纪律，未变。
 *
 * ⚠️ 但「同模型重试」那一半**已经在 2026-10-20 放开到手选态**（用户改判）：
 * 手选态照样在同一模型上重试满默认 3 次，用尽才落 give-up
 * (switch-not-allowed)、把引擎原始报错交出去。用户原话「非 auto 的时候，报错。
 * 改下，3 次自动重试，超过了还是显示异常」。这条**推翻**了 2026-10-14 的
 * 「手选态连重试也一并退出」（而 1014 那次本身又是对 0918~1013「手选轮仍会
 * 静默同模型重驱 2 步」的推翻 —— 这块口径已经翻过两回，动之前先读 adapter 的
 * maybeAutoRetryTurn 护栏注释，那里记着这次放开的依据：引擎 replaySafe 闸门本就
 * 拦着重放，且重发的是 buildTurnRecoveryDirective 包出的「从中断处继续」）。
 * 连带影响：手选态下调用方还要把 `emptyResponse` 那一刀收起 —— D5「空响应直接
 * 换模型」的前提是**换得动**，换不动时它退化成「零重试直接放弃」。
 *
 * Pure module: no fs, no electron imports — unit-testable, mirroring
 * coworkAutoFailover.ts.
 */

import { classifyErrorKey, CoworkErrorI18nKey, isDeterministicLinkFailureCode, isProviderRateLimitText } from '../../../common/coworkErrorClassify';
import { findBareCanvasRefs, hasCanvasEmbedMarker } from '../../../shared/canvas/constants';
import { findNearCanvasDocumentId } from '../../../shared/canvas/embedRefMatch';
import { isRetiredServerModelText, PROVIDER_LOBSTERAI_SERVER } from './coworkAutoFailover';

/** Auto retry is on by default (兜底要的就是默认生效). Opt out for an
 * incident with COWORK_TURN_RECOVERY=0 — same shape as COWORK_AUTO_FAILOVER.
 * 这个开关管「同模型重试」那一半；换模型那一半仍归 COWORK_AUTO_FAILOVER。 */
export function isTurnRecoveryEnabled(): boolean {
  return process.env.COWORK_TURN_RECOVERY !== '0';
}

/**
 * 会话级**总步数硬闸** —— 本方案的天花板（2026-10-14 D2）。
 *
 * 每模型 3 次 × 强链 11 个候选 = 最坏 33 次模型调用，烧钱与等待都不可接受，
 * 所以除「每模型 3 次」之外再加一道会话级累计上限：**同模型重试与换模型各算
 * 一步**，累计到上限就停、把诚实错误交出去。
 *
 * 默认 6 = 两个候选模型各跑满一轮（3 + 3，含切换本身占的那一步）。runtime
 * counter，不落库 —— 进程重启清零（重启后不应盲目续跑失败轮）。累计制，不在
 * 成功时清零（保守；一个会话的总自动重发次数不该无限）。
 *
 * 数值 env：`COWORK_TURN_RECOVERY_MAX_STEPS`（沿用 0918 的既有键，语义从「同模型
 * 重试步数」升级为「总步数」；`0` = 关闭全部自动重发）。
 */
export function resolveTurnRecoveryMaxSteps(): number {
  const raw = Number(process.env.COWORK_TURN_RECOVERY_MAX_STEPS);
  return Number.isFinite(raw) && raw >= 0 ? Math.trunc(raw) : 6;
}

/**
 * 单个模型上的重试次数上限（D1：需求原话的「三次」）。
 *
 * 计数挂在 turn 上而不是会话上 —— 换模型就是新的一轮 turn，计数天然归零，正好
 * 对上 D7「每个模型独立 3 次」。会话级的天花板由 resolveTurnRecoveryMaxSteps 兜。
 */
export function resolveTurnRetryMaxAttemptsPerModel(): number {
  const raw = Number(process.env.COWORK_TURN_RETRY_MAX_ATTEMPTS_PER_MODEL);
  return Number.isFinite(raw) && raw >= 0 ? Math.trunc(raw) : 3;
}

/**
 * 限流轮的等待时长 —— 默认 60s（TPM 是**每分钟**窗口），随重试步数递增，封顶 5 分钟。
 *
 * 为什么非要等（2026-10-09 反馈包 01a9b4bb）：模型跑完 9 次工具调用、只差收尾时撞上
 * `⚠️ ⚠️ ⚠️ TPM (Tokens Per Minute) limit is exceeded for model: <id>`，零延迟地
 * 立刻同模型重驱 —— 分钟窗口还没过去，必然撞回同一堵墙。TPM 按**模型**计，换一个
 * 模型能绕开窗口；但同一模型上必须先等窗口过去。
 *
 * 非限流一律返回 0（由 resolveTurnRetryDelayMs 改走指数退避）；用户主动停止也返回 0
 * （调用方本来就被 userAborted 挡住，这里再挡一次是防御）。
 *
 * 数值 env：`COWORK_TURN_RECOVERY_RATE_LIMIT_DELAY_MS`（语义同 MAX_STEPS）。
 */
const DEFAULT_RATE_LIMIT_RECOVERY_DELAY_MS = 60_000;
const MAX_RATE_LIMIT_RECOVERY_DELAY_MS = 300_000;

function resolveRateLimitRecoveryBaseDelayMs(): number {
  const raw = Number(process.env.COWORK_TURN_RECOVERY_RATE_LIMIT_DELAY_MS);
  return Number.isFinite(raw) && raw > 0 ? Math.trunc(raw) : DEFAULT_RATE_LIMIT_RECOVERY_DELAY_MS;
}

/**
 * 这是不是一次限流 —— 文本与**结构化**两路判据取或（2026-10-14）。
 *
 * 文本路认 `isProviderRateLimitText`（TPM / rate limit 那几句引擎原话）；结构化路认
 * chat 载荷直接给的 `failoverReason` / `providerRuntimeFailureKind`。两路都必须有：
 * 有些限流只带结构化字段、错误文本是一句通用兜底，只看文本就会退化成秒级退避 ——
 * 分钟窗口没过去，等于白等一次重试（本模块开头那条 0917/1009 教训）。
 */
function isRateLimitSignal(input: TurnRetryEligibilityInput): boolean {
  if (isProviderRateLimitText(input.errorMessage)) return true;
  return input.failoverReason?.trim() === 'rate_limit'
    || input.providerRuntimeFailureKind?.trim() === 'rate_limit';
}

/** 本次重驱前该等多久（限流专用）。`step` 从 1 起（本模型第几次重试）。 */
export function resolveTurnRecoveryDelayMs(
  input: TurnRetryEligibilityInput,
  step = 1,
): number {
  if (input.userAborted) return 0;
  if (!isRateLimitSignal(input)) return 0;
  const safeStep = Number.isFinite(step) && step > 0 ? Math.trunc(step) : 1;
  return Math.min(resolveRateLimitRecoveryBaseDelayMs() * safeStep, MAX_RATE_LIMIT_RECOVERY_DELAY_MS);
}

/**
 * 普通报错的退避 —— 指数 1s / 2s / 4s（D4）。
 *
 * 瞬时抖动（连接被掐、上游打嗝、5xx 抖动）立即重试往往就恢复了，等 60s 级完全
 * 没必要；而连撞三次才说明这不是抖动。封顶 30s 防攻击性重试。
 *
 * 数值 env：`COWORK_TURN_RETRY_BACKOFF_MS`（基数，默认 1000）。
 */
const DEFAULT_TURN_RETRY_BACKOFF_MS = 1_000;
const MAX_TURN_RETRY_BACKOFF_MS = 30_000;

export function resolveTurnRetryBackoffMs(attempt = 1): number {
  const raw = Number(process.env.COWORK_TURN_RETRY_BACKOFF_MS);
  const base = Number.isFinite(raw) && raw > 0 ? Math.trunc(raw) : DEFAULT_TURN_RETRY_BACKOFF_MS;
  const safeAttempt = Number.isFinite(attempt) && attempt > 0 ? Math.trunc(attempt) : 1;
  return Math.min(base * 2 ** (safeAttempt - 1), MAX_TURN_RETRY_BACKOFF_MS);
}

/**
 * 重发前该等多久 —— 限流走分钟窗口等待，其余走指数退避。
 * `attempt` 从 1 起（本模型第几次重试）。
 */
export function resolveTurnRetryDelayMs(input: TurnRetryEligibilityInput, attempt = 1): number {
  if (input.userAborted) return 0;
  if (isRateLimitSignal(input)) {
    return resolveTurnRecoveryDelayMs(input, attempt);
  }
  return resolveTurnRetryBackoffMs(attempt);
}

/**
 * 账号类阻断词 —— 重试与换模型**都**无意义（问题跟着账号走，不跟着模型走），
 * 命中即停、如实报错。留着各自文案体系的入口（欠费 / 登录 / 配额）。
 *
 * ⚠️ 这是**裸子串**匹配（`lowered.includes`），`quota` 与 `billing` 两个词因此各咬过
 * 一次人：OpenAI 的 429 文案 `You exceeded your current quota, please check your
 * plan and billing details` **两个词全中**，被抢答成 account（2026-10-27 客户机
 * 37457abc）。分类层早在 2026-10-19 就把这句认领成 RateLimit 了，是这里没跟上 ——
 * 兜底见 classifyTurnRetryFailure 开头那条 isProviderRateLimitText 优先判定。
 * **别删掉上下这两处注释去「收窄那两个词」**：真欠费的文案形态太多，收窄必漏判，
 * 同一个坑在分类表的 billing 规则上也记着一笔（2026-10-10 诊断包 c4de398a）。
 */
const ACCOUNT_BLOCKING_MARKERS = [
  'quota',
  'billing',
  'auth',
  'unauthorized',
  '登录',
  '配额',
  '余额',
];

/**
 * 模型类阻断词 —— 「这个账号拿不到这个模型」的引擎判定（上游下架模型时出现）。
 * 同模型重试必然同败，但**换一个还在清单里的模型必解**，所以结论是「直接换」而
 * 不是「停」（D8）。小写子串匹配，因为 adapter 会把 provider 错误转成混合大小写。
 */
const MODEL_REPLACEMENT_MARKERS = [
  'model not allowed',
];

/**
 * 「换模型必解」的**结构化**判据（2026-10-14 补）—— 引擎在 chat 载荷里直接给的，
 * 比文本判据可靠，不能因为改看文本就把它丢了。
 *
 * 原先这套判据在 `isAutoFailoverEligibleError`（coworkAutoFailover.ts）里，与新状态机
 * 的关系是「命中即立刻换、零重试」。现在只有**换模型必解**的那几条留在这里：
 *   - `server_error` / `overloaded` —— 上游这次不行，换个模型（多半换了个上游）就行；
 *   - `empty_response` / `upstream_html` —— 上游吐了空/吐了 HTML，同模型重试收益低；
 *   - `lobsterai-server` + `403` —— 后端把这个模型下线了（2026-09-16 的 pro-403 形态）。
 *
 * **限流刻意不在这一组**：`rate_limit` 先走同模型重试（带分钟窗口等待），
 * 用尽才换 —— TPM 是按模型的分钟窗口，等窗口往往比换模型更快见效（2026-10-09
 * 反馈包 01a9b4bb 的教训）。
 *
 * **两表对照（改任一张之前先看这里）**：本组与 `isAutoFailoverEligibleError`
 * 的白名单是**同一个集合的划分**，不是两张独立表 ——
 *
 *   老表（可切换）= 本组（换模型必解）+ {rate_limit：先重试} + {已下架：本组也认}
 *   本表额外认：文本 `model not allowed`（老表不认，它在旧 turnRecovery 的排除名单里）
 *
 * 老表现在**已无生产调用方**（只剩自己的单测）：它的结构化判据到此为止就是本组的
 * 权威出处。上游若给引擎新增一个失败字段，两处都要动 —— 漏一处的症状是「本该直接换
 * 的形态掉进重试」，正好是本方案要消灭的窄白名单问题。
 */
const SWITCH_NOW_FAILOVER_REASONS = new Set(['server_error', 'overloaded']);
const SWITCH_NOW_FAILURE_KINDS = new Set(['empty_response', 'upstream_html']);

function isSwitchImmediatelyStructural(input: TurnRetryEligibilityInput): boolean {
  const reason = input.failoverReason?.trim();
  if (reason && SWITCH_NOW_FAILOVER_REASONS.has(reason)) return true;
  const kind = input.providerRuntimeFailureKind?.trim();
  if (kind && SWITCH_NOW_FAILURE_KINDS.has(kind)) return true;
  if (
    input.provider?.trim() === PROVIDER_LOBSTERAI_SERVER
    && input.httpCode?.trim() === '403'
  ) {
    return true;
  }
  return false;
}

export type TurnRetryEligibilityInput = {
  errorMessage?: string | null;
  stopReason?: string | null;
  /** True when the turn ended because the user pressed stop. */
  userAborted?: boolean;
  /** 引擎给的失败归类（chat 载荷的 failoverReason）；结构化，优先于文本。 */
  failoverReason?: string | null;
  /** provider 运行期失败种类（providerRuntimeFailureKind）。 */
  providerRuntimeFailureKind?: string | null;
  /** provider 名（如 lobsterai-server）与 HTTP 码，用于识别「后端下线模型」。 */
  provider?: string | null;
  httpCode?: string | null;
  /**
   * 承诺句收尾：本轮有工具工作，模型却以「让我…／先…」这类将来时承诺结束，
   * 同轮零 tool call —— 它把规划当成了交付。
   *
   * 这是本类型里唯一**由客户端自己判定**的失败形态：引擎那边一切正常
   * （isError=false / aborted=false），所以既没有错误文本、stopReason 也不是
   * error —— 不加这一位，classifyTurnRetryFailure 会把它归进「形态未知」而不重试
   * （2026-10-22 线上 50 页 PPT 那个现场就是这么静默收工的）。判据见
   * looksLikeDeferredExecutionPromise。
   */
  stalledWithoutToolCall?: boolean;
  /**
   * 谎称已落盘：本轮正文宣告「文件已保存至 X」，而这一轮**没有任何具备写盘能力的
   * 工具调用**（写文件类与 shell/exec 类都算有，见 adapter 的
   * hasTurnDiskWriteCapableToolCall）—— 产物实际上并不存在。
   *
   * 与 `stalledWithoutToolCall` 是**同族但不同形态**：那条是「说要做却没做」（将来时），
   * 这条是「说做完了其实没做」（完成态谎报）。引擎两种都报 isError=false，所以同样
   * 只能由客户端自己判定。判据见 looksLikeUnbackedFileWriteClaim。
   */
  unbackedFileWriteClaim?: boolean;
  /**
   * 正文里直接输出裸 `<svg>`（2026-11-16 现场新增，会话 318ae3ee）：模型对「画订单
   * 状态机：A→B→C」这类请求，94 秒全程零工具调用，直接把 `<svg width=…>` 写进正文
   * —— React 渲染报 `The tag <svg> is unrecognized` + `Invalid DOM property
   * text-anchor`。与上面两条同族：引擎报 isError=false，只能由客户端自己判定。
   *
   * 判据（adapter 调用点配成与）：正文含 `<svg` 开标签（looksLikeRawSvgInFinalText）
   * ∧ 本轮零 `show_widget` 调用（hasTurnShowWidgetToolCall）。只看文本会误伤
   * 「用户明确要 SVG 文件、模型展示代码」的正常轮次。
   */
  rawSvgInFinalText?: boolean;
  /**
   * 正文 embed 引用了不存在的卡片（2026-11-25 会话 5971c6c1 现场新增）：模型零
   * show_widget 调用却写了 `[embed ref="cv_placeholder" …]`，界面出 404 卡片。
   * 与 rawSvgInFinalText 同族：引擎报 isError=false，只能由客户端判定。判据见
   * findDanglingCanvasEmbedRefs。
   */
  danglingCanvasEmbed?: boolean;
  /**
   * 本轮生成了卡片，最终正文却一个字都没有（2026-12-07 诊断包 9d5165d9 同族）：
   * 模型调了 `show_widget`，卡片也落盘了，但收尾没有任何可见文字 —— 用户只看到一张
   * 没有解释的卡片，而这一轮往往还问了别的问题（那部分同样没有答案）。
   *
   * 判据刻意取窄（adapter 的 collectUnreferencedCanvasViewIds 只看「正文为空」）：
   * 正文有内容但没引用卡片不拦 —— 卡片本来就可以单独展示（例如用户只说「画个图」），
   * 那种轮次重驱只会白跑一轮。引擎报 isError=false，只能由客户端自己判定。
   */
  unreferencedCanvasWidgets?: boolean;
  /**
   * canvas 几何校验发现问题（2026-11-16 几何校验闭环）：本轮 show_widget 产出的
   * 卡片存在文字与线段/框重叠、文字越界等几何问题（判据见
   * canvasGeometryValidator）。与上面几条同族：引擎报 isError=false，只能由
   * 客户端自己判定；重发时带结构化反馈（geometryFeedback），模型修正坐标即可。
   */
  canvasGeometryIssues?: boolean;
  /**
   * 几何重驱那一轮没有重画（2026-11-30 诊断包 ab1cc7b3「耳机选购筛选链路」）：判词要求
   * 重新调用 `show_widget`，模型却零工具调用、正文照旧 embed 旧卡片 —— 被打回的图原样交付。
   * 同族：引擎报 isError=false，只能由客户端判定（判据见 adapter 的 handleChatFinal）。
   */
  missingGeometryRedraw?: boolean;
  /**
   * 输出长度上限截断（2026-11-03 客户机 95223 现场新增，用户口径原话
   * 「哪怕是继续也是咱自己重试」—— 不让用户看到「点继续」的报错再手动救）：
   * stopReason=length 且本轮**有实质部分输出**（模型写到一半被 max_tokens 掐断）。
   *
   * 引擎侧对 length 只贴一句提示就 complete（terminal-resolution），没有续跑；
   * 主进程 handleChatFinal 的 stoppedByIncomplete 分支原先也直接落终态。这里接进
   * 统一自愈预算：重发 buildTurnRecoveryDirective 的「已完成的部分不要重复，从中断处
   * 继续」—— 模型看到自己断在哪，接着写或改分块策略（线上会话 e4e6a3d1 用户手动
   * 发「重新生成」后模型正是改分块写盘交付的；Anthropic 官方对 stop_reason=length
   * 的 recipe 也是「部分输出回填 + continue」，同一模式）。
   *
   * 两个刻意限定：
   *   - 只有 chat.final 的 stoppedByIncomplete 出口传这一位，且该出口已排除
   *     「窗口写满、输出额度被夹到 1」的 noSpace 形态（重发同一份顶穿窗口的上下文
   *     必然再撞一次，2026-10-14 诊断包 7edb406b 现场「继续」点一次弹回一次）；
   *   - 引擎发起的轮次（cron/IM，无 resendPayload）不经过这里 —— 那半边由
   *     CronJobService 的失败钩子兜底。
   */
  outputLengthTruncated?: boolean;
  /**
   * 上游把这个模型的 endpoint 关掉了（2026-11-05 客户机诊断包 058d3126）。
   *
   * 与 `stalledWithoutToolCall` 那一族**相反**：这个形态的错误文本是引擎合成的
   * 通用模板，光看文本判不出来。上游直回
   * `400 {"error":{"code":"InvalidEndpoint.ClosedEndpoint","message":"The request
   * targeted an endpoint that is currently closed or temporarily unavailable."}}`，
   * 引擎的 failover 层把 400 一律洗成 `failoverReason=format` +
   * `LLM request failed: provider rejected the request schema or tool payload.`，
   * 于是分类层说「请求内容异常」（与事实相反：请求内容没错，是那个模型的入口关了）。
   *
   * 不传这一位的后果（定时任务「菜品学习」15:00/15:15/15:30 三轮实证）：同模型
   * 重试满 3 次、换一个同族模型再撞一次，白烧预算 —— 这条路对**这个模型**是关死的，
   * 只有换模型能救。所以它归 `switch-now`（直接换，零重试）。
   *
   * 判据由**调用方**给出（proxy 在 main 进程里，本模块要保持纯函数可测）：
   * 见 adapter 的 resolveEndpointClosedEvidence —— 它先要求 error 归成
   * RequestParameterInvalid（引擎只在 400/schema 类失败上给这个 key），再读 proxy
   * 保鲜窗口内的证据，三重收窄，不认裸文本。
   */
  endpointClosed?: boolean;
  /**
   * 同参数工具调用死循环（2026-11-11 线上客户端反馈新增）。
   *
   * 现场原话：「线上客户端反馈，这块工具调用超过 20 次结果任务失败了……是否把这些
   * 信息反馈给大模型判断了？」以及用户定的方向：「这块调用 20 次停了，重试然后
   * 使用大模型进行判断，加个条件呗」。
   *
   * 形态：同一个工具、**字节级完全相同**的参数连续重发到适配层硬闸
   *（`resolveMaxIdenticalToolRepeatStop`，默认 20）。这一位与上面那几个
   * **同族但方向相反** —— 它们都是「引擎报成功、这一轮没拿到结果」，这条是
   * 「这一轮在原地打转」：引擎每次调用都正常执行了，只是模型自己**看不见**
   * 「我刚刚已经用一模一样的参数发过一次」（它每轮都以为自己是在第一次做这件事）。
   *
   * 为什么归 `retryable` 而不是 `switch-now`：死循环的成因可能在**任务理解**
   *（模型不知道该换一条路），也可能在**上下文**（第 8 次那记 steer 被已经排队的
   * 同批调用吞掉了，见 adapter 的 `buildIdenticalToolCallRepeatFeedback` 注释）。
   * 这两种都是「给一次带判词的重发就能改」，不是「这个模型拿不到」。重发时
   * `buildTurnRecoveryDirective` 会把「你已经用完全相同的参数调用了 N 次」这条
   * 可验证的事实带进上下文 —— 那是模型唯一的信息来源。
   */
  identicalToolCallLoop?: boolean;
  /**
   * 连续工具调用失败（2026-11-26 诊断包 ff852ae0 新增）。
   *
   * 形态：任意工具失败（参数各不相同）连续达到适配层硬闸
   * `resolveMaxConsecutiveToolErrors`（默认 12）。与上面那条同族但**方向相反**：
   * 同参数死循环是「引擎每次都报成功、这一轮原地打转」，这条是「模型一直在换
   * 参数换模型换尺寸，服务端每条路都打回」—— 两者共同点是**这一轮明确没推进**。
   *
   * 为什么归 `retryable` 而不是 `switch-now`：现场（deepseek-flash 生图 12 连挂）
   * 的成因在**外部服务**（图像端点尺寸校验异常 + endpoint 关闭），也可能在
   * **任务理解**（模型不知道该停手向用户报告）。给一次带判词的重发，模型才第一
   * 次拿到「你已经连续失败了 N 次」这条可验证事实，要么换一条明显不同的路，
   * 要么向用户如实说明服务不可用 —— 原地硬停则只把这句话写给用户看，模型
   * 什么都没得到。重发判词见 `TurnRecoveryPromptContext.consecutiveToolErrors`。
   */
  consecutiveToolErrors?: boolean;
};

/** `buildTurnRecoveryDirective` 的取证上下文（同参数死循环 / 连续失败两位）。 */
export type TurnRecoveryPromptContext = {
  /**
   * 同参数死循环的取证：工具名 + 连续重复次数。见
   * `TurnRetryEligibilityInput.identicalToolCallLoop` 的形态说明。
   *
   * 刻意不写成布尔：重发判词里必须给出**具体是哪把工具、重复了多少次** ——
   * 只陈述可验证的事实（理由同 adapter 的 buildIdenticalToolCallRepeatFeedback：
   * 现场每次结果的文件名都在变，说「结果没变化」是句假话，模型一旦发现就整句都不信了）。
   */
  identicalToolCallLoop?: { toolName: string; repeats: number };
  /**
   * 连续工具失败的取证：连续次数 + 最近一次失败原文。见
   * `TurnRetryEligibilityInput.consecutiveToolErrors` 的形态说明。
   *
   * 同样刻意不写成布尔：判词必须点名「连续失败了 N 次」这个模型自己观测不到的
   * 计数（引擎每个结果都单独递给它，它看不到 streak），并带上最近一次失败文本
   * —— 那是它判断「服务坏了还是我做错了」的唯一依据。lastFailureText 由调用方
   * 截断后传入。
   */
  consecutiveToolErrors?: { count: number; lastFailureText?: string };
  /**
   * 正文里引用了不存在卡片的 embed ref（2026-11-25 会话 5971c6c1）。模型看不到
   * 「这张图根本没生成」—— 它以为自己画过了。判词点名这些 ref，模型才会去补调 show_widget。
   */
  danglingCanvasEmbedRefs?: string[];
  /**
   * 本轮生成了卡片、最终正文却为空（2026-12-07）。判词要点名这些卡片的 `view.id`：
   * 模型看不到「自己一个字没写」，点名后它才会用 embed 把卡片接进正文并补上说明。
   */
  unreferencedCanvasWidgetIds?: string[];
  /**
   * 几何重驱那一轮没重画（2026-11-30 诊断包 ab1cc7b3）：模型零工具调用、正文照旧 embed 旧卡片。
   * 判词点名「上一轮没有调用 show_widget」—— 模型看不到自己漏了这一步。
   */
  missingGeometryRedraw?: boolean;
};

/**
 * 这一轮失败的归类（2026-10-14 起取代 isTurnRecoveryEligibleError 的布尔判定）：
 *
 *   - `'account'`    —— 账号类，停；
 *   - `'switch-now'` —— 换模型必解（模型被拿走 / 下游结构性失败），**直接换，不重试**；
 *   - `'retryable'`  —— 其余任何**有错误信息**的形态（含 429 / 5xx / 未知文本），
 *                       先重试、用尽再换；
 *   - `null`         —— 不参与：用户主动停止，或完全拿不到错误信息
 *                       （既没有错误文本、stopReason 也不是 error）—— 形态未知，
 *                       给它诚实终态，不做盲重试（与 isAutoFailoverEligibleError
 *                       同一种保守）。
 *
 * 与旧判据的区别就是 G3「范围大一点」：旧版只认 `LLM request failed.` 与
 * stopReason=error 两种形态，429 之外的报错全被漏掉；新版反过来 —— **默认重试，
 * 只在明确知道「重试无意义」时才排除**。结构化字段（failoverReason 等）优先于文本。
 */
export type TurnRetryFailureKind = 'account' | 'switch-now' | 'retryable';

export function classifyTurnRetryFailure(
  input: TurnRetryEligibilityInput,
): TurnRetryFailureKind | null {
  if (input.userAborted) return null;

  const message = input.errorMessage?.trim() ?? '';
  const lowered = message.toLowerCase();

  /**
   * 限流文本**优先于**账号类阻断词（2026-10-27 客户机 37457abc 现场）。
   *
   * 病灶是两张表口径打架。`coworkErrorClassify` 的 ERROR_RULES 里，OpenAI 那句 429
   * 文案（`You exceeded your current quota, please check your plan and billing
   * details`）在 2026-10-19 被**特意**认领成 RateLimit，那条注释写明的目的就是「让
   * isProviderRateLimitText 认得出它，auto 的自动换模型才会生效」；可下面
   * ACCOUNT_BLOCKING_MARKERS 里那**两个裸词 `quota` 与 `billing`** 把同一句又抢答
   * 成 account —— 而且抢在限流判据之前（本函数只管分类；`isRateLimitSignal` 只在
   * 算重试延迟时才轮到，到那时已经 give-up 了）。于是界面照着分类层说「短暂等待后
   * 重试」，重试层却一次都不试。
   *
   * 现场判据（10-27 10:48:55，auto 态跑 kimi-k2.5，会话 37457abc）：上游
   * `status=429` + `You exceeded your current quota…`；分类层给了正确的 RateLimit
   *（display="访问流量太密集啦，短暂等待后重试，或者切换其他模型"），紧接着
   * `[CoworkTurnRetry] … not auto-retrying (reason=account)` 把终态直接交出去。
   * 而**那一整天同一模型只有这 1 次 429**，1.5 分钟后（10:50:26）它就恢复 200：
   * 这是个等分钟窗口就能自愈的抖动，本该被限流那条 60s 等待重试接住。
   *
   * 只认**文本路**、刻意不并 isRateLimitSignal 的结构化那半：真欠费
   *（`403 用户额度不足, 剩余额度: ¥0`）在分类表里落的是 InsufficientBalance 而不是
   * RateLimit，绝不会被这里抢走 —— 那正是 insufficient-balance-vs-model-unavailable-0927
   * 的坑；反过来结构化字段不可信（引擎曾把欠费说成 auth），少认一路更稳。
   */
  if (isProviderRateLimitText(message)) return 'retryable';

  if (ACCOUNT_BLOCKING_MARKERS.some((marker) => lowered.includes(marker))) {
    return 'account';
  }
  if (
    isSwitchImmediatelyStructural(input)
    || MODEL_REPLACEMENT_MARKERS.some((marker) => lowered.includes(marker))
    || isRetiredServerModelText(message)
    // 上游把这个模型的 endpoint 关了（2026-11-05）：文本是引擎合成的 schema 模板，
    // 判据只能由调用方从 proxy 证据给出 —— 见本类型 endpointClosed 的注释。
    // 与上面三条同档：重试必然同败，换模型是唯一的解。
    || input.endpointClosed === true
  ) {
    return 'switch-now';
  }

  if (message) return 'retryable';
  if (input.stopReason?.trim() === 'error') return 'retryable';
  // 承诺句收尾（2026-10-22）：引擎认为这一轮正常跑完了，所以上面两条都拿不到信号。
  // 但它**明确属于「这一轮没拿到结果」**，按本模块 2026-10-14 那条口径（默认重试，
  // 只在明确知道重试无意义时才排除）应当进重试集合 —— 重发的是「从中断处继续」，
  // 不是重放。放在最后：真实的错误文本 / stopReason=error 一律优先按原分类走。
  if (input.stalledWithoutToolCall) return 'retryable';
  // 谎称已落盘（2026-10-29）：与上面那条同族 —— 引擎同样报「一切正常」，但这一轮
  // **明确没拿到结果**（产物根本不存在）。重发的是「从中断处继续」，这个场景里模型
  // 会看到自己上一跳已经宣告过「已保存」、而工具记录里没有 write，于是去补那次写盘
  //（现场用户追问后模型正是这么自愈的：「I didn't actually write the file to disk …
  // let me write it now」）。
  if (input.unbackedFileWriteClaim) return 'retryable';
  // 裸 SVG 进正文（2026-11-16）：与上面两条同族 —— 引擎报「一切正常」，但这一轮
  // **明确没拿到结果**（图没走 show_widget，裸 SVG 在 React 里渲染报错）。重发
  // 「从中断处继续」，模型看到自己上一跳的裸 SVG 与零工具记录，会改调 show_widget。
  if (input.rawSvgInFinalText) return 'retryable';
  // 正文 embed 悬空（2026-11-25）：同族 —— 模型没调 show_widget 却写了编造的 ref，
  // 重发时判词点名悬空的 ref，模型补调 show_widget 拿真实 view.id。
  if (input.danglingCanvasEmbed) return 'retryable';
  // 本轮有卡片、正文为空（2026-12-07）：与上面几条同族 —— 引擎报「一切正常」，但用户
  // 只拿到一张没有说明的卡片，这一轮的问题没有文字答案。重发时判词点名卡片 id，
  // 模型补正文并 embed 它们。判据取窄到「正文为空」，所以不会误伤卡片单独展示的轮次。
  if (input.unreferencedCanvasWidgets) return 'retryable';
  // canvas 几何重叠（2026-11-16）：与上面几条同族 —— 引擎报「一切正常」，但卡片
  // 存在文字压线/贴框/越界。重发带结构化几何反馈，模型按具体坐标差距修正。
  if (input.canvasGeometryIssues) return 'retryable';
  // 几何重驱轮没重画（2026-11-30）：同族 —— 这一轮明确没拿到结果（图还是被打回的那一版）。
  if (input.missingGeometryRedraw) return 'retryable';
  // 输出长度上限截断（2026-11-03）：与承诺句同族 —— 引擎报 isError=false 时
  // stopReason 拿到的是 length（不是 error），不传这一位会被判「形态未知」而直接
  // 终态。它与 1022/1029 两条一样「明确属于这一轮没拿到结果」，按 2026-10-14
  // 的口径（默认重试，只在明确知道重试无意义时才排除）进重试集合。noSpace 形态
  // （窗口写满）在调用点就被排除，不会走到这里。
  if (input.outputLengthTruncated) return 'retryable';
  // 同参数工具调用死循环（2026-11-11）：与上面三位同族 —— 引擎每次都报成功
  // （工具确实执行了、有结果），所以拿不到任何错误文本；但这一轮**明确没推进**
  // （同一个调用原样重发了 N 次）。放在最后：真错误文本优先按原分类走。
  if (input.identicalToolCallLoop) return 'retryable';
  // 连续工具调用失败（2026-11-26）：同样拿不到轮级错误文本（引擎本轮没报错，
  // 是工具结果流全部失败），判据由调用方从连续计数给出。同族同位：真错误文本
  // 优先按原分类走。
  if (input.consecutiveToolErrors) return 'retryable';
  return null;
}

/**
 * 这一轮失败是不是「这条路根本不通」—— 不通时**一步预算都不该烧**（2026-10-28）。
 *
 * 现场（诊断包 b2b0956d，测试做断网测试）：整机断网后同一形态在三个会话里逐字
 * 重演同一条链 ——
 *
 *   turn failed (error=HTTP 503: Token proxy upstream error: ERR_NAME_NOT_RESOLVED)
 *   → 同模型重试 1/3、2/3、3/3（1s / 2s / 4s 退避）
 *   → 换模型（step 4/6）→ 新模型上又 1/3、2/3（step 5、6/6）
 *   → re-drive failed → give-up reason=total-budget
 *
 * 也就是**明知网断了，还是把整个会话的 6 步预算在 7 秒内烧光**。断网不是抖动：
 * 网卡回来之前，重试多少次、换多少个模型，走的是同一条不通的路。烧光预算之后
 * 还有一个更坏的后果 —— `totalStepsUsed` 是**会话级累计、成功不清零**的，用户
 * 把网接回来再发一条，自愈链一上来就是「预算用尽」，连一次都不再试。这一半
 * （累计预算不清零）是另一件事，本次刻意没动。
 *
 * ── 判据（2026-10-28 第二版：链路码自证，不再要求 `isOnline()===false`）──────
 *
 * 第一版是「本机明确离线 ∧ 错误是网络类」的两步与，理由是 `net.isOnline()` 报 true
 * 时信息量为零。但真机短路验证（18:45 那轮）把这条判据打穿了：**只挂 DNS 时
 * `isOnline()` 恒为 true**，于是闸门一次都没生效（日志里是
 * `reason=total-budget`，本该是 `reason=offline`），6 步照旧烧光。
 *
 * 第二版把「**确定性链路码**」本身当成充分条件（码表见
 * `coworkErrorClassify.isDeterministicLinkFailureCode`，只认 DNS 解析失败 / 网卡级
 * 断链 / 路由不可达这一小撮，不含 `ECONNREFUSED` 这类「可能上游自己挂了」的码）：
 *
 *   - 这类失败**要么由本机决定**（DNS 配置、网卡状态），**要么由整条路由决定**，
 *     跟「选哪个模型」「重发第几次」无关 —— proxy 的 upstreamUrl 全来自同一个
 *     `apiUrl` 域名（见 openclawTokenProxy 的 isNewAPI 分支），解析不出去时换任何
 *     模型解析的都是同一个域名，重试必同败；
 *   - 短时间的 DNS 抖动当然有可能自愈，但那属于**用户重发一次**就能验证的事，
 *     不该拿会话级预算替它试六次 —— 六次全撞同一堵墙的代价是「网接回来后这条
 *     会话预算已空」，比一次诚实的「网络连接失败」重得多。
 *
 * `isOnline()===false` 仍保留，作为**加强路径**：本机明确没链路时，整张
 * `NetworkError` 表（含 `ECONNREFUSED` / `ETIMEDOUT`）都算「这条路不通」——
 * 那时连本机 proxy 都够不着，换模型同样无意义。反过来**不能**用它判「在线就
 * 重试」，那会在有网现场多一道无意义的门槛（报 true 什么都不说明，见上）。
 *
 * 结构化那两位（`dns` / `proxy`）也自证：那是引擎**在字段里点名**了网络原因
 *（`dns` = 解析 provider 端点失败、`proxy` = 代理/隧道配置拦住），可信度不低于
 * 文本，且这两种形态的错误文本常被引擎替换成通用模板。
 */
export function isOfflineNetworkFailure(
  input: Pick<TurnRetryEligibilityInput, 'errorMessage' | 'providerRuntimeFailureKind'>,
  isOnline: boolean,
): boolean {
  const kind = input.providerRuntimeFailureKind?.trim();
  if (kind === 'dns' || kind === 'proxy') return true;
  const message = input.errorMessage?.trim();
  // ① 确定性链路码：自证，不看 `isOnline()`（见上，第一版就是被这一位打穿的）。
  if (isDeterministicLinkFailureCode(message)) return true;
  // ② 本机明确离线：放宽到整张网络表（此时连本机 proxy 都够不着，换模型同败）。
  //    `isOnline()` 报 true 时**不下任何结论**，直接放行给原自愈链。
  if (!isOnline) {
    if (!message) return false;
    return classifyErrorKey(message) === CoworkErrorI18nKey.NetworkError;
  }
  return false;
}

/** 放弃自动自愈的原因 —— 只用来写日志，让线上能区分「为什么没兜」。 */
export type TurnRetryGiveUpReason =
  | 'not-eligible'
  | 'account'
  | 'total-budget'
  | 'switch-not-allowed'
  /**
   * 2026-11-17：几何校验重驱的独立预算（1 次）用尽 —— 快速止损，放行带瑕疵的图。
   * 见 TurnRetryPlanInput.geometryRetryAttempts 的注释。
   */
  | 'geometry-budget'
  /**
   * 这条路根本不通（见 isOfflineNetworkFailure）—— 断网 / DNS 挂了 / 路由不可达。
   * **刻意不走 `resolveTurnRetryPlan`**：那个函数只回答「按预算该怎么走」，而这一位
   * 是「路根本不通」，与预算无关 —— 判据要读 `net.isOnline()` 这个 electron 依赖，
   * 塞进纯模块会把它的可测性毁掉。由此它只出现在调用方的
   * `notRetrying('offline', …)` 日志里，而**不**出现在 `TurnRetryPlan` 的 give-up
   * 分支上；加在这里是为了让「放弃自愈的原因」只有一处出处，grep 得到全集。
   */
  | 'offline';

export type TurnRetryPlan =
  | { action: 'retry-same-model'; attempt: number; maxAttempts: number; delayMs: number }
  | { action: 'switch-model'; reason: 'switch-now' | 'attempts-exhausted' | 'empty-response' }
  | { action: 'give-up'; reason: TurnRetryGiveUpReason };

export type TurnRetryPlanInput = TurnRetryEligibilityInput & {
  failure: TurnRetryFailureKind | null;
  /** 本模型在本轮已重试的次数（换模型后归零）。 */
  sameModelAttempts: number;
  /** 本会话累计的自动重发步数（同模型重试与换模型都算一步）。 */
  totalStepsUsed: number;
  /**
   * 2026-11-17（会话 263a0f10 / 4a1be10b 现场）：几何校验重驱的**独立计数**。
   *
   * 现场问题：几何重驱与普通错误共享「每模型 3 次 + 会话 6 步」预算，两个会话
   * 12 次重驱全部来自几何校验，预算烧光后 as-is 收场（issues=21/23 的图直接放行）。
   * 用户拍板「重试次数 3→1」：简单图几乎无感（首版就够好），复杂图快速止损
   *（1 次修不好就放行，不烧预算）。
   *
   * 只对 `canvasGeometryIssues` 形态生效：几何重驱最多 1 次（改不好就放行），
   * 普通错误重试照旧 3 次。计数挂在 turn 上（与 sameModelAttempts 同生命周期）。
   */
  geometryRetryAttempts?: number;
  /**
   * 该形态允不允许换模型。缺省 true。2026-11-10 用户改判起，**timeout 一类在
   * auto 态下不再传 false**（原话「auto 模式，只要是报错：重试 3 次，+ 自动换
   * 其他下发的模型」）—— 旧纪律「timeout 不换模型」被 2026-11-09 现场推翻：
   * 「无可用渠道」503 被引擎归成 timeout 后，auto 3 次同模型重试即放弃
   * （reason=switch-not-allowed），路由链形同虚设。真断链由调用方更前面的
   * isOfflineNetworkFailure 拦、账号类由 classifyTurnRetryFailure 停，放开的
   * 只是「引擎报错」这半边。
   *
   * 仍传 false 的来源只剩**手选态**（非 auto，2026-09-22 纪律）：语义是关掉
   * 「换模型」、保留「同模型重试」，3 次用尽后落 `give-up reason=switch-not-allowed`。
   * 唯一额外的要求是调用方得把 `emptyResponse` 一起收起，否则 D5（空响应直接换）
   * 会在「换不动」时退化成一次都不重试。判据是那个 `!userPickedModel`，见
   * adapter 的护栏。
   */
  switchAllowed?: boolean;
  /** 空响应：直接换模型，不走同模型重试（D5）。 */
  emptyResponse?: boolean;
};

/**
 * 统一决策：这一轮失败该「同模型重试」还是「换模型」还是「停」。
 *
 * 调用方（adapter 的 maybeAutoRetryTurn）负责护栏、候选解析与真正的重发；
 * 本函数只回答「按预算该怎么走」，因此是纯函数、可穷举单测。
 *
 * 注意 `switch-model` 只表示「预算上该换」——**候选必须由调用方从
 * resolveNextAutoFailoverModel 取**（只走路由链、跳过已试过的、按实时清单滤掉
 * 已下架的），选不出候选就回落到诚实终态。候选绝不在这里自造。
 */
export function resolveTurnRetryPlan(input: TurnRetryPlanInput): TurnRetryPlan {
  if (input.failure === null) return { action: 'give-up', reason: 'not-eligible' };
  if (input.failure === 'account') return { action: 'give-up', reason: 'account' };

  const totalStepsUsed = Math.max(0, Math.trunc(input.totalStepsUsed) || 0);
  if (totalStepsUsed >= resolveTurnRecoveryMaxSteps()) {
    return { action: 'give-up', reason: 'total-budget' };
  }

  // 2026-11-17：几何校验重驱独立预算 —— 最多 1 次（快速止损，不烧会话预算）。
  // 修不好就放行：一张略有瑕疵的图比烧光预算后 as-is 的 21 处 issue 图更可接受，
  // 且模型在工具入口层还有自发重画的机会（引擎侧 widget-geometry 拦截）。
  if (input.canvasGeometryIssues === true) {
    const geometryAttempts = Math.max(0, Math.trunc(input.geometryRetryAttempts) || 0);
    if (geometryAttempts >= 1) {
      return { action: 'give-up', reason: 'geometry-budget' };
    }
  }

  const maxAttempts = resolveTurnRetryMaxAttemptsPerModel();
  const sameModelAttempts = Math.max(0, Math.trunc(input.sameModelAttempts) || 0);

  // 只有三种情况跳过同模型重试、直接换：
  //   ① 换模型必解（模型被拿走 / 下游结构性失败）—— 重试必然同样失败；
  //   ② 空响应 —— 多为模型能力 / 上游问题，同模型重试收益低（D5）；
  //   ③ 本模型重试预算用尽。
  const switchReason: 'switch-now' | 'attempts-exhausted' | 'empty-response' | null =
    input.failure === 'switch-now'
      ? 'switch-now'
      : input.emptyResponse === true
        ? 'empty-response'
        : sameModelAttempts >= maxAttempts
          ? 'attempts-exhausted'
          : null;

  if (switchReason) {
    if (input.switchAllowed === false) return { action: 'give-up', reason: 'switch-not-allowed' };
    return { action: 'switch-model', reason: switchReason };
  }

  const attempt = sameModelAttempts + 1;
  return {
    action: 'retry-same-model',
    attempt,
    maxAttempts,
    delayMs: resolveTurnRetryDelayMs(input, attempt),
  };
}

/**
 * 几何校验重驱的范围（2026-11-22）。一轮多图时只有部分卡片有问题，重驱必须只重画
 * 这些卡片；其余图保留上一轮的真实 view.id，在最终正文复用原来的 embed 标记。
 */
export type GeometryRecoveryScope = {
  /** 有几何问题、需要重画的卡片：`标题（cv_xxx）`。 */
  redrawCards: string[];
  /** 校验通过、不要重画的卡片：`标题（cv_xxx）`。 */
  preservedCards: string[];
};

/**
 * Recovery prompt appended to the re-driven turn: tells the model the last
 * attempt failed mid-flight and it must continue (not restart) the task.
 * The re-drive reuses the turn's original prompt/options (autoFailover
 * payload shape) — this text is only used when that payload is unavailable.
 *
 * `context` 是 2026-11-11 新增的取证通道（目前只有同参数死循环一位）。
 *
 * 为什么必须要它：重发轮本身是「原任务重放」，模型看不到「我上一轮已经原样
 * 发过 20 次」——它每轮都以为自己第一次做这件事。没有这句判词，重发只是在
 * 同一个死循环上再烧一次预算；有了它，模型才拿得到「这条路走不通」这个
 * 它自己无法观测到的事实。判词只陈述**可验证的事实**（工具名 + 次数），
 * 不描述结果是否变化 —— 现场工具会加去重后缀，结果文件名每次都在变，
 * 说「结果没变化」是句假话（见 adapter 的 buildIdenticalToolCallRepeatFeedback）。
 *
 * `geometryScope` 在几何校验及其后续恢复中传入：默认口径是「上一轮卡片全部作废、必须
 * 全部重调 show_widget」，一轮多图时会把没问题的那几张也重画一遍（2026-11-21
 * 电商链路一轮三次 134s/161s 出图，其中两张本来没问题）。传入范围后改为只重画
 * 问题图，其余图复用原 embed ref。
 *
 * 2026-11-23（会话 8d5b8fb1「微服务架构示意图」）：本函数原名 buildTurnRecoveryPrompt，
 * 产出「重驱判词 + 原始任务要求」整段，被当作本轮 prompt 塞进 `[Current user request]`，
 * 引擎以 role=user 落历史 —— 模型把几何自检的「需要重画」读成了「用户要求重画」，
 * 思考里写出「用户要求重画微服务架构示意图」，下一轮用户真说「画的很乱」时历史里
 * 还多一条假的用户诉求。现在只产出判词本身：重驱时 prompt 保持用户原话，判词经
 * `RunTurnOptions.recoveryDirective` 进独立的 `[Client recovery directive]` 段。
 * 几何重驱的开头也不再沿用「因模型输出中断失败」—— 那一轮其实正常完成了，
 * 是客户端自检打回，必须明说「不是用户反馈」。
 */
export function buildTurnRecoveryDirective(
  context?: TurnRecoveryPromptContext,
  geometryScope?: GeometryRecoveryScope,
  geometryFeedback?: string,
): string {
  const loopHint = context?.identicalToolCallLoop
    ? [
      `【必须换一条路】刚才这一轮里，工具「${context.identicalToolCallLoop.toolName}」`
      + `被用完全相同的参数连续调用了 ${context.identicalToolCallLoop.repeats} 次，任务没有推进。`
      + '这条路走不通：不要再用同样的参数调用它。请换一种做法（改参数、换工具，'
      + '或先确认这一步是不是已经做完了），也可以直接收尾并说明卡在哪里。',
    ]
    : [];
  const failureStreak = context?.consecutiveToolErrors;
  const failureHint = failureStreak
    ? [
      `【必须换一条路】刚才这一轮里，工具调用连续失败了 ${failureStreak.count} 次，任务没有推进。`
      + '同一类失败连续出现这么多次，说明原来的做法走不通：不要再用相同或相近的方式重试这些调用。'
      + (failureStreak.lastFailureText?.trim()
        ? `最近一次的失败信息是：${failureStreak.lastFailureText.trim()}。`
        : '')
      + '请换一种明显不同的做法；如果判断是所需服务暂时不可用，就直接向用户说明失败原因并收尾，'
      + '不要继续重试。',
    ]
    : [];
  const danglingRefs = context?.danglingCanvasEmbedRefs?.filter(Boolean) ?? [];
  const danglingEmbedHint = danglingRefs.length
    ? [
      `【图没有生成】上一轮正文里的 embed 标记引用了不存在的卡片：${danglingRefs.map(ref => `\`${ref}\``).join('、')}。`
      + '这些 id 不是本轮 `show_widget` 返回的（可能是以前回答里的图，也可能是编造的），界面上不会显示。'
      + '以前回答里的图画的是以前的问题，不能拿来回答这一轮。'
      + '如果这张图仍然需要，请先调用 `show_widget` 生成它，再用工具返回的 `view.id` 写 embed；'
      + '如果不需要图，就删掉这条 embed 标记，只保留文字。',
    ]
    : [];
  const unreferencedWidgetIds = context?.unreferencedCanvasWidgetIds?.filter(Boolean) ?? [];
  const unreferencedWidgetHint = unreferencedWidgetIds.length
    ? [
      `【正文是空的】上一轮已经生成了下列可视化卡片：${unreferencedWidgetIds.map(ref => `\`${ref}\``).join('、')}，`
      + '但最终回复里一个字都没有，用户只看到一张没有说明的卡片。'
      + '这些卡片已经生成好了，**不要重新调用 `show_widget`**：请直接写最终正文，'
      + '用 `[embed ref="<上面的 view.id>" /]` 把需要的卡片放进正文，并在正文里用文字回答用户这一轮问的每个问题'
      + '（一条消息里有多个问题时逐条回答）；不需要的卡片可以不引用。',
    ]
    : [];
  // A failed redraw must not invalidate cards that already passed validation.
  const geometryRepairFailed = Boolean(geometryScope && (failureStreak || context?.identicalToolCallLoop));
  const canvasRule = geometryScope
    ? [
        geometryRepairFailed && geometryScope.redrawCards.length
          ? `下列卡片重画失败，本次停止重画，最终正文不要引用这些旧卡片：${geometryScope.redrawCards.join('、')}。只说明这些图暂未完成，不要把其余已成功卡片说成生成失败。`
          : geometryScope.redrawCards.length
            ? `本轮只有下列可视化卡片存在几何问题，需要重新调用 \`show_widget\` 重画：${geometryScope.redrawCards.join('、')}。正文只 embed 这些图新返回的 \`view.id\`。`
            : '本轮没有需要重画的可视化卡片，不要再调用 `show_widget`。',
        geometryScope.preservedCards.length
          ? `其余卡片几何校验通过，**不要重新调用 \`show_widget\`**，直接在最终正文复用它们原来的 embed 标记（ref 用原 \`cv_\` id：${geometryScope.preservedCards.join('、')}）；标题、高度沿用上一轮正文里的原值。`
          : '',
        '所有 `view.id` 必须来自真实工具返回或上一轮正文，禁止编造。',
        // 2026-12-02（诊断包 9f8daaf4）：kimi-k3.1-pro 重驱轮无思考通道，把上面几条逐条核对写在了
        // 最终正文开头（「新 view.id：- 图1: cv_…，高度 420 … 只换 embed ref，不汇报修正过程。」）。
        '最终正文直接从给用户看的内容开始：不要先列 view.id 清单或高度，也不要复述本段提示。',
      ].filter(Boolean).join('\n')
    : unreferencedWidgetIds.length
      // 2026-12-07：这一种重驱的起因是「卡片画好了、正文没写」，上一跳的卡片是好的 ——
      // 下面那条「卡片已作废、必须重画」在这里正好说反了（模型会白白再画一遍）。改成
      // 点名可以直接引用的真实 id，同时保留「禁止编造 id」这条底线。
      ? [
        `上一轮的卡片仍然有效，正文里只能引用这些 \`view.id\`：${unreferencedWidgetIds.map(ref => `\`${ref}\``).join('、')}；不要重新调用 \`show_widget\`。`,
        '所有 `view.id` 必须来自上一轮真实生成的卡片，禁止编造。',
      ].join('\n')
      // 2026-11-17（会话 263a0f10）：模型在重驱后写正文时编造 view id
      //（cv_new_fix_2026 / cv_fix_transformer_v2 这类自造名），卡片 404 丢失。
      // 重驱意味着上一跳的卡片引用全部作废 —— 必须重新调 show_widget 拿真实
      // view.id，不能凭记忆编。同时禁掉「汇报修正过程」：用户要的是最终结果，
      // 不是「已修正 X 处问题」的流水账（现场三跳正文全是这种汇报）。
      : '上一轮生成的可视化卡片已作废。如需在正文里引用卡片，必须重新调用 `show_widget` 获取新的 `view.id`（`cv_` 开头的真实 id），**禁止编造或凭记忆猜测 id**。';
  const opener = geometryScope
    ? [
        geometryRepairFailed
          ? '客户端恢复提示：可视化卡片的重画调用反复失败，本次停止重画并交付已完成的部分。'
          : '客户端自检提示：上一轮回复已经完成，但客户端对其中的可视化卡片做了自动几何校验，发现下列卡片需要修正。',
        ...loopHint,
        ...failureHint,
        '**这是客户端的自动校验结果，不是用户反馈**：用户没有发送新消息，也没有提出任何修改意见。'
        + '思考和正文里都不要写「用户要求重画」「用户不满意」「根据用户反馈」这类说法。',
        geometryRepairFailed
          ? '请直接给出最终结果，保留下列通过校验的卡片及其原 embed 标记；只对未完成的图说明失败，不要继续调用工具重画。'
          : '请在原任务基础上只修正下列问题；已完成的部分不要重复。',
        ...(!geometryRepairFailed && context?.missingGeometryRedraw
          ? ['【上一轮没有重画】上一轮回复没有调用 `show_widget`，正文引用的仍是被打回的旧卡片，用户看到的还是那张有问题的图。'
            + '本轮必须先调用 `show_widget` 重画下列卡片，拿到新的 `view.id` 后再写正文；不要只改正文里的描述。']
          : []),
      ]
    : [
        '客户端恢复提示：刚才这轮回复没有正常完成（会话已自动恢复）。这段提示由客户端生成，不是用户发言。',
        ...loopHint,
        ...failureHint,
        ...danglingEmbedHint,
        ...unreferencedWidgetHint,
        '请继续完成之前的任务；已完成的部分不要重复，从中断处继续。',
      ];
  return [
    ...opener,
    canvasRule,
    '正文直接给出最终结果，**不要汇报修正过程**（不要写「已修正 X 处问题」「重新生成」「本次修正说明」这类过程性描述）—— 用户只需要最终的图和结论。',
    ...(!geometryRepairFailed && geometryFeedback?.trim() ? ['', geometryFeedback.trim()] : []),
  ].join('\n');
}

/**
 * 这一跳的可见文本，是不是「只报计划、不动手」的承诺句收尾（2026-10-22 线上新增）。
 *
 * 现场（会话 f64a3efe，50 页 PPT 长任务）：长上下文下模型把「规划」当成了交付 ——
 * 末跳 content 只有 text 块、零 toolCall、stopReason=stop、output 仅 1017 / 1650
 * tokens（离上限差得远，所以既不是截断也不是超时），结尾停在
 *   「…由于时间关系，我先规划好，然后开始构建。让我先把蓝版整体解到新目录…先解包蓝版。」
 *   「我来构造函数生成单个卡片 XML。让我写这个生成脚本。」
 * 引擎那边报 isError=false，客户端又只认「短收尾」，于是整轮静默收工，
 * 用户只能自己猜着再发一遍「继续」（现场两次都是这样才被推动的）。
 *
 * 判据刻意**取窄**：只看尾部窗口，且尾部一旦出现完成态标记就一律不算。
 * 取窄的代价只是少一次自动续写；取宽的代价是给一个**已经做完**的任务白追一轮
 * （模型还得再解释一遍「已完成」），那比漏判更伤。
 */
const DEFERRED_PROMISE_TAIL_WINDOW = 160;
/**
 * 将来时承诺引导词 —— 模型用它们引出「下一步要动手」。
 *
 * **必须带第一人称主语，或落在句界之后**（2026-10-28 客户机 TWT 现场收窄）。
 *
 * 病灶：`先把／先去／先看／…` 那一串原先**不带主语**，于是把「面向用户的建议句」
 * 也吃成了模型自述。现场（会话 2b336b16，上门服务专员 + 手选 qwen3.6-flash）
 * 这一轮 43 秒就答完了，答案是完整正确的一条：
 *
 *   不可以。资料不齐时不得上门。依据：禁止规则（A-FORBID-01）…
 *   建议**今天先把**所需资料清单核对一遍，补齐后再前往。
 *
 * 最后那句的主语是**客户**，`先把` 却命中 ⇒ 判「只承诺不执行」⇒ 同模型重驱 3 次
 * （日志 18:08:42 / 48 / 53 三条 `turn failed (error=)`，每次入库 125 字符，与首轮
 * 那条 203 字符正文的末段逐字相同）⇒ 用户看到同一段答案刷了 4 遍 ⇒ 预算烧完落
 * `switch-not-allowed`，还叠一条「停在『准备开始』上、没真正往下做」的提示 ——
 * 而这一轮其实早就做完了（那条提示的文案已于同日改口，见 `main/i18n.ts` 的
 * `coworkErrorTurnRetriesExhausted`：这条链路**不保证**真没做事，不能替用户下结论）。
 *
 * 收窄方式：`先…` 只在**句界之后**才算（`^`、`。`、`！`、`？`、`\n`、`；`）——
 * 模型自述的典型形态就是句首独立一段「先解包蓝版。」；而「建议今天**先**把清单
 * 核对一遍」里 `先` 前面是「今天」，不是句界，不命中。
 *
 * **刻意不认「，」和「：」当句界**：「建议：先把清单核对一遍」是同一误判的另一种
 * 写法（主语仍是用户）。模型真自述时也很少只有一个孤零零的「先…」分句 —— 那种
 * 形态漏判只是少一次自动续写，符合本文件「取窄更安全」的取舍。
 *
 * `让我|我来` 两位**原样保留**：它们本身已含第一人称，10-22 那次 PPT 现场就是靠
 * 它们命中的，别顺手一起改（改了没有证据支撑，只会削弱一条已经验证过的判据）。
 *
 * `接下来|下面我` 改为与「先…」同一句界口径 —— **只在句首才算**（2026-12-09 Win
 * 测试机诊断包 ed403ea7「课程进度」，同族第四案）。这两个词原先也是裸词，现场
 * 1.2.5 / deepseek-v4.1-flash-1017 的回答完整正确，第三条要点是
 *
 *   「**还有 10 节完全没开始，占四分之一**，是**接下来**的主要工作量，建议…」
 *
 * 主语是「10 节课」，`接下来` 只是句中的时间状语；句内没有 你/您/条件词 ⇒ 11-10
 * 那道逐句排除放不过它 ⇒ 命中 ⇒ 判「只承诺不执行」⇒ 同模型重驱 3 次 + 换模型再 3 次，
 * 每次重驱都重画图、重写整段正文（重驱判词里写着「上一轮卡片已作废」），用户看到
 * 同一份回答刷了 8 遍、末尾叠一条「自动续写几次仍未推进」。
 *
 * 模型自述时这两个词几乎总在句首：「数据核对完毕。接下来我写结论。」「下面我来补充
 * 图表。」；做定语时前面必有别的字（「是接下来的」「在接下来的几天」）。所以它们与
 * 「先…」共用句界条件：`^`、`。`、`！`、`？`、`\n`、`；` 之后才算。
 */
const DEFERRED_PROMISE_MARKERS =
  /(?:让我|我来|(?:^|[。！？\n；])\s*(?:接下来|下面我|先(?:把|去|来|解|看|写|做|处理|构造|生成|执行|打包|跑|试|规划|整理|提取|读)))/;
/** 完成态标记 —— 尾部出现它们就说明这是收工总结，不是承诺。 */
const DEFERRED_PROMISE_COMPLETION_MARKERS =
  /(?:已完成|已全部|已经完成|完成了|搞定了|做好了|改好了|打包完成|已生成|已更新|已交付|已保存|已输出)/;
/**
 * 句界切分 —— 口径与 DEFERRED_PROMISE_MARKERS 认「先…」句界的那套一致
 * （`。！？\n；`），供逐句判定用。
 */
const DEFERRED_PROMISE_SENTENCE_SPLIT = /[。！？\n；]/;
/**
 * 第二人称 / 条件式引导信号（2026-11-10 客户机 TWT 现场新增，同族第三案）。
 *
 * 现场（会话 2813bd7c「什么是星枢」，qwen3.7-max）：一轮带 exec 工具、答案完整
 * 正确 ——「当前会话没有收到任何文件，项目目录也是空的」—— 但收尾是对**用户**
 * 的客套提议：
 *   「…如果你手边有《星枢智能体工作平台产品白皮书》的文件，直接发到这个对话里
 *    就行，**我来帮你分析**。」
 * 尾窗命中 `我来` ⇒ 判「只承诺不执行」⇒ 同模型重驱 3 次（每次重驱又过一遍路由
 * 分级把模型切到 deepseek-v4-flash-0731），每次重驱各落一条新消息 —— 用户看到
 * **同一段答案刷了 3 遍**、模型名还换了（16:20:15 / 16:20:35 / 16:20:47 三条终稿）。
 * 第二轮重驱的答案收尾几乎复刻（「发给我就行，**我来帮你分析整理**。」）—— 自愈
 * prompt 本身就劝模型「从中断处继续」，答完还是这句客套，于是连环命中到预算烧完。
 *
 * 区分点：`我来/让我` 在真案（10-22 PPT 现场）里是**模型自述**——「我来构造函数
 * 生成单个卡片 XML。让我写这个生成脚本。」——句子里没有第二人称；而客套案的
 * 承诺句是对用户说的，句子内必带 `你/您`（或「如果/一旦/的话」这类条件式引导）。
 * 所以判定改为**逐句**：命中承诺词的句子若同时带这些信号，是「面向用户的提议」
 * 而不是「只规划不动手」，不算承诺句。
 *
 * 取窄代价照旧：模型自述里真带「你」的承诺句（「让我先把你说的目录解包」）会被
 * 放过 —— 少一次自动续写，比给已答完的轮白追一轮（还得重计费、再刷一条重复
 * 回复）便宜，与上方 10-28 收窄注释同一取舍。
 */
const DEFERRED_PROMISE_USER_FACING_SIGNALS =
  /[你您]|如果|一旦|的话/;

export function looksLikeDeferredExecutionPromise(text: string): boolean {
  const tail = text.trimEnd().slice(-DEFERRED_PROMISE_TAIL_WINDOW);
  if (!tail) return false;
  if (DEFERRED_PROMISE_COMPLETION_MARKERS.test(tail)) return false;
  // 逐句判定：承诺词与「第二人称/条件式信号」落在同一句 ⇒ 面向用户的收尾客套，
  // 不算承诺句（2026-11-10 现场，见上方注释）。句界口径与「先…」判据一致。
  return tail
    .split(DEFERRED_PROMISE_SENTENCE_SPLIT)
    .some(sentence =>
      DEFERRED_PROMISE_MARKERS.test(sentence)
      && !DEFERRED_PROMISE_USER_FACING_SIGNALS.test(sentence));
}

/**
 * 「半句截断」判据（2026-11-04 客户机 pleec 现场，会话 3d5a3f6a，kimi-k3）。
 *
 * 现场两轮连断：13:10 那轮可见文本 91 字符，停在
 *   「参照 LAP 的框架逻辑与视觉体系，设计渠道合作伙伴拓展手册（CPP）。框架按渠道
 *    业务重构：伙伴开发漏斗、两类渠道权益对照、……——这些是 LAP 没有」
 * 13:14 那轮（用户手动发「继续？」后）只剩 27 字符，停在
 *   「上一轮回复被截断，文件还没落地——现在立即产出。写渠道」
 * 两轮都是**零 tool call**、stopReason=stop、isError=false、无错误文本 —— 上游
 * completions 流中途断流却干净收流（token proxy 记 late_completion_after_
 * downstream_close，13:10 那次上游推了 174 秒、4045 个事件），整轮以「正常完成」
 * 静默收工，用户看到「聊着聊着不说话了 / 任务结束了」。
 *
 * 1103 那道 ZERO_TOOL_DEFERRED_PROMISE_MIN_CHARS 防线覆盖不到这个形态：门槛要可见
 * 文本 ≥1000 字符且尾部命中将来时承诺词 —— 现场只有 91/27 字符，且断句残片里没有
 * 「让我 / 先…」。所以这里补第二条文本判据：**末字符不是任何合法收尾**。
 *
 * 完整答案极少停在半句：句读（。！？…）、封口（括号/引号/书名号）、markdown 结构
 * （围栏 / 表格竖线 / 强调星号）都是「合法收尾」；反之，停在裸汉字 / 裸字母 / 数字 /
 * 破折号上，几乎只有「流被掐断」一种解释。配套两道误伤闸：
 *   1. **末句**出现完成态标记（同承诺句排除表的口径）→ 是收工总结丢了句号，不算
 *      截断。原先扫整个尾窗，2026-11-18（客户机 cmz1990，会话 e2d2ba58）被现场打穿：
 *      有工具轮停在「……门禁（待评审→已完成需 approved 评审）+ AI 预审复用现有验收
 *      对照。\n\n先加数据表：」——「已完成」是**引述的状态名**、落在前文句子里，而末句
 *      是承诺残片；尾窗全文一扫就把这个截断形态放走了。「丢了句号的收工总结」那种
 *      形态的标记必然在末句，所以排除范围收到末句即可；
 *   2. 可见文本长度下限由调用点（MID_SENTENCE_TRUNCATION_MIN_CHARS）把守 ——
 *      「可以」「好的」这类无句读短答复不该白追一轮。
 * 「，」「、」「：」**刻意不算**合法收尾：它们本身承诺还有下文，停在那里就是断。
 */
const MID_SENTENCE_TRUNCATION_TAIL_WINDOW = 160;
/**
 * 合法收尾字符 —— 句读、封口、markdown 结构、数值单位。停在别的字符上一律按半句截断处理。
 *
 * 数值单位（`%` `％` `‰` `℃` `℉` `°`）是 2026-11-26 补的（诊断包 03c3ece8，「用折线图
 * 展示 1-12 月转化率」）：数据图正文的结论句几乎都收在数值上 ——
 *   「- 12月达到全年峰值4.7%」
 * 末字 `%` 既不是文字也不是数字，连 1124 的无句号列表闸也放不过 ⇒ 判半句截断 ⇒ 每轮
 * 复刻同款收尾、连环命中：qwen 3 次 → 换 kimi-k3.1-pro 再 3 次（后者把思维链写进正文），
 * 共画 7 张图，最后弹「这一轮自动续写几次仍未推进」。单位符号本身就是一个数值的完整
 * 收口，停在它上面不可能是「写到一半」。
 */
const MID_SENTENCE_TRUNCATION_ACCEPTABLE_ENDINGS =
  /[。．！？!?…；;.)）」』"'’”】\]}>|*_`~#%％‰℃℉°]/;
/** 完成态标记 —— 收工总结丢了句号的形态，与 DEFERRED_PROMISE_COMPLETION_MARKERS 同口径。 */
const MID_SENTENCE_TRUNCATION_COMPLETION_MARKERS =
  /(?:已完成|已全部|已经完成|完成了|搞定了|做好了|已交付|已保存|已生成|已更新|已输出|全部完成|完毕|以上就是|如上所述)/;
/**
 * 句界切分 —— 与 DEFERRED_PROMISE_SENTENCE_SPLIT 同口径，供完成态排除取「末句」。
 * 刻意与承诺句那套保持一致（`，``：`不算句界），两处口径漂移只会让排查更难。
 */
const MID_SENTENCE_TRUNCATION_SENTENCE_SPLIT = /[。！？\n；]/;
/**
 * 倒计时提醒句 —— 第三道误伤闸（2026-11-06 客户机 3232「比赛助手」现场，会话
 * 3feff769，kimi-k3）。
 *
 * 现场用户问「半场胜负平哪」，模型一轮就给出完整正确回答，自然收尾停在
 *   「⏰ 约 15 分钟开赛」「⏰ 13 分钟开赛」
 * ——末字「赛」是裸汉字，不在 ACCEPTABLE_ENDINGS 里；尾窗又没有完成态标记
 * ⇒ 误判半句截断 ⇒ 自动重驱。重驱后模型重答一遍，**还是收在「⏰ N 分钟开赛」**
 * ⇒ 判据每轮都命中 ⇒ 同模型 3 次烧尽（手选态不许换模型）⇒ 弹
 * 「这一轮自动续写几次仍未推进」的中性提示，且答案被刷了 4 遍（转录 seq
 * 2966/2968/2970/2972 四轮复跑本判据全为 true；seq 2972 的 thinking 原话
 * 「系统反复提示中断，但我已经完整回答过这个问题三次了」）。赛事/日程提醒句
 * 是「停在裸汉字」的**合法收尾**反例，11-04 注释里「完整答案极少停在裸汉字」
 * 的假设被它打穿。
 *
 * 判据取窄：只认「钟表/沙漏符号 + 数量词 + 分钟/小时 + 可选 后/约 + 事件动词」
 * 的提醒句形态（⏰ 约 15 分钟开赛 / ⏰ 5 小时后截止 / ⏰ 20 分钟后开始）。纯
 * 「15 分钟」不带事件动词的残片仍按半句截断处理 —— 那更可能是正文写一半
 * 被掐。与既有两道闸同一取舍：宁可漏判少追一轮，不可给完整答案白追一轮。
 */
const MID_SENTENCE_TRUNCATION_COUNTDOWN_MARKERS =
  /[⏰⏳⏱]\s*(?:约|大概|大约)?\s*\d+\s*(?:分钟|小时|天|seconds?|mins?|hours?|days?)\s*(?:后)?\s*(?:开赛|截止|开始|结束|直播|发车|出发|上课|开会|发售|停止|休市)?/;
/**
 * 来源链接收尾 —— 第四道误伤闸（2026-11-23 客户机 wutata，诊断包 4f69e645，
 * 会话 4f69e645「办理韩国5年签证」）。
 *
 * 现场用户问「取护照可以让别人代取么」，模型答得**完整正确**，但收尾惯例是
 *   「来源：北京签证申请中心公告及附件 https://www.visaforkorea-bj.com/…/faq/list/」
 *   「来源：https://overseas.mofa.go.kr/cn-zh/brd/m_1210/view.do?seq=761586」
 * 末字符是 `/` 或数字，不在 ACCEPTABLE_ENDINGS 里 ⇒ 判半句截断 ⇒ 重驱；重驱后
 * 模型复刻同款来源行 ⇒ 每轮再命中 ⇒ 手选态 3 次同模型重试烧尽 ⇒ 用户看到同一
 * 答案刷 4 遍 + 「这一轮自动续写几次仍未推进」（转录 seq 277/279/281/283、
 * 299/301/303 全部命中，末字符依次 / / / 3 6 6 6；seq 283 那条 288 字符的完整
 * 答案就是这样被追了三轮）。
 *
 * 判据取窄到「URL 本身是整段可见文本的最后一个非空白片段」：`\S+$` 保证 URL 后面
 * 没有任何残留正文。据此放过的唯一形态是「写到一个 URL 中间就断流」—— 极罕见，
 * 且 URL 本身已是一段可读的完整收尾；比给每个带出处的答案白追一轮便宜得多。
 */
const MID_SENTENCE_TRUNCATION_URL_ENDING = /https?:\/\/\S+$/i;
/**
 * 来源引用行收尾 —— 第六道误伤闸（2026-11-26 客户机诊断包 e729abdd，会话
 * e729abdd「小明最喜欢吃蛋糕」）。
 *
 * 现场（NUM-001 系列问答轮）：模型回答完整正确，但 memory_search 检索轮的收尾
 * 惯例是引擎的标准来源引用行
 *   「NUM-001 是**云平台项目的项目编号**，…\n\nSource: MEMORY.md#L37-L42」
 * 末字符 `2` 是裸数字，不在 ACCEPTABLE_ENDINGS 里 ⇒ 判半句截断 ⇒ 重驱；重驱后
 * 模型复刻同款来源行 ⇒ 每轮再命中 ⇒ 6 步预算烧尽，用户看到同一答案刷 7 遍
 * （转录 21:16:13~21:16:54 七条终稿、路由台账 7 次 steer；1123 URL 闸只认
 * `https?://`，本地记忆引用行不带 http 前缀，四道闸全漏放）。
 *
 * 判据取窄：**末行**以来源标签（Source / 来源 / 出处 / 引用 / 摘自）开头、冒号后
 * 还有内容（`\S`）。与 URL 闸分工：那条接「来源：… https://…」带链接的形态（末字
 * 是 `/` 或数字），这条接无链接的本地引用（`MEMORY.md#L37-L42` /「来源：某某公告」）。
 * 取窄代价：正文真在 `Source: MEMORY.md#L3` 中间掐断会被放过 —— 少追一次自动
 * 续写，与上面几道闸同一取舍（宁可漏判少追一轮，不可给完整答案白追一轮）。
 */
const MID_SENTENCE_TRUNCATION_SOURCE_CITATION_LINE =
  /^\s*(?:source|来源|出处|引用|摘自)\s*[:：]\s*\S/i;
/**
 * 媒体附件指令行收尾 —— 第七道误伤闸（2026-11-27 客户机 ZSKJ，诊断包 7c6c7043
 * 「生成一张马尔代夫的照片」；同形态前一天 04995a2d「生成一张再海边玩水的照片」）。
 *
 * 一级 bug（token 消耗）：引擎系统提示词规定媒体轮的标准收尾是
 * 「Media attachment: own line `MEDIA:<path-or-url>` per item; path is not prose」
 * （openclaw/src/agents/system-prompt.ts）。模型正文只有 18 字
 * 「已为你生成一张马尔代夫海岛风光照片。」，chat.history 回灌后 canonical 全文成了
 *   「已为你生成一张马尔代夫海岛风光照片。\n\nMEDIA:D:\app\generated-image-20261127-144325-1.png」
 * 末字符 `g` 不在 ACCEPTABLE_ENDINGS 里 ⇒ 判半句截断 ⇒ 重驱；重驱指令是「从中断处
 * 继续」，模型看不到别的可做的就**再调一次** nextclaw_image_generate ⇒ 新收尾仍是
 * `MEDIA:…png` ⇒ 再命中 ⇒ 3 次模型重试全烧。用户侧：要一张图给了两张、同一句回复
 * 刷 3 遍；每次重驱都是一次真实模型调用 + 一次真实图片生成计费。
 *
 * 与 1126 媒体写盘修复（da83f8f76）的关系：那次补的是「谎报写盘」闸的写盘口径，
 * 那道闸确实修好了（本轮有 nextclaw_image_generate ⇒ 不进该分支）—— 但同一句话在
 * 判据链上**更靠前**的半句截断闸先命中，1.1.47 实机复现证明只修那道不够。
 *
 * 判据取窄：**末行**以 `MEDIA:` 开头、冒号后有内容（`\S`）。path 是引擎的机器指令
 * 而非正文，末字符是扩展名末字母（g / 4 / v …）必然不在合法收尾表里 —— 媒体轮
 * 100% 命中，与模型、提示词无关。
 *
 * 取窄代价：正文真在 `MEDIA:D:\a` 中间断流会被放过 —— 那一行本来就是机器指令，
 * 断了界面也只是少渲染一张附件图（产物文件与卡片不受影响），少追一轮远比每个
 * 媒体轮白烧一次生成划算。
 */
const MID_SENTENCE_TRUNCATION_MEDIA_DIRECTIVE_LINE = /^\s*MEDIA\s*:\s*\S/i;
/**
 * 无句号列表收尾 —— 第五道误伤闸（2026-11-24 客户机 TWT，诊断包 5b09f7f6，
 * 会话 5b09f7f6「画一个用户登录流程图」）。
 *
 * 现场 qwen3.6-plus 首轮就画好图、写完正文：
 *   「这是一个标准的用户登录流程图，涵盖了完整的登录验证链路：
 *    - **主流程**：输入账号密码 → … → 登录成功 → 跳转首页
 *    - **异常分支**：…格式错误和密码错误会返回重新输入，用户不存在则终止流程」
 * markdown 列表项不写句号是常规写法，末字「程」却是裸汉字 ⇒ 判半句截断 ⇒ 重驱；
 * 每轮复刻同款收尾 ⇒ 连环命中，qwen 3 次烧尽后换到 kimi-k3.1-pro 再烧 3 次
 * （kimi 那几轮把思维链写进正文，用户截图看到的就是它），共画 7 张图、10 分半，
 * 最后弹「这一轮自动续写几次仍未推进」。
 *
 * 判据取窄：末行是列表项 ∧ 末字是文字/数字（不是「，」「：」「→」这类承诺下文的
 * 符号）∧ 同一列表里**至少一个**前序兄弟项 ∧ 前序兄弟项**全部**不以句末标点收尾
 * —— 即作者这份列表的统一风格就是「项尾不加句号」，末项没句号与风格一致。
 * 兄弟项带句号而末项没有（风格不一致）、或单项列表，仍按截断处理。
 *
 * 取窄代价：在「无句号风格列表」的末项中途断流会被放过 —— 少一次自动续写；
 * 与上面几道闸同一取舍：宁可漏判少追一轮，不可给完整答案白追一轮。
 */
const MID_SENTENCE_TRUNCATION_LIST_ITEM = /^\s*(?:[-*+]|\d+[.)、])\s+\S/;
const MID_SENTENCE_TRUNCATION_SENTENCE_TERMINATOR = /[。．！？!?；;.…]$/;
const MID_SENTENCE_TRUNCATION_WORD_ENDING = /[\p{L}\p{N}]$/u;

function looksLikeUnpunctuatedListEnding(trimmed: string): boolean {
  const lines = trimmed.split('\n').map(line => line.trimEnd());
  const lastLine = lines[lines.length - 1] ?? '';
  if (!MID_SENTENCE_TRUNCATION_LIST_ITEM.test(lastLine)) return false;
  if (!MID_SENTENCE_TRUNCATION_WORD_ENDING.test(lastLine)) return false;
  let siblingCount = 0;
  for (let index = lines.length - 2; index >= 0; index -= 1) {
    const line = lines[index];
    if (!line.trim()) continue;
    if (!MID_SENTENCE_TRUNCATION_LIST_ITEM.test(line)) break;
    if (MID_SENTENCE_TRUNCATION_SENTENCE_TERMINATOR.test(line)) return false;
    siblingCount += 1;
  }
  return siblingCount > 0;
}

export function looksLikeMidSentenceTruncation(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  const tail = trimmed.slice(-MID_SENTENCE_TRUNCATION_TAIL_WINDOW);
  if (MID_SENTENCE_TRUNCATION_COUNTDOWN_MARKERS.test(tail)) return false;
  // 来源链接收尾（2026-11-23，见常量注释）：用整段文本而不是 tail —— URL 可能比
  // 尾窗更长，只要它真的收在结尾，`https?://` 必在 trimmed 内。
  if (MID_SENTENCE_TRUNCATION_URL_ENDING.test(trimmed)) return false;
  // 来源引用行收尾（2026-11-26，见常量注释）：取末行判定。trimmed 后末行必非空
  // （结尾空白已被 trim 掉），空行尾不构成形态；引用行埋在前文的不受影响。
  {
    const lines = trimmed.split('\n');
    const lastLine = lines[lines.length - 1] ?? '';
    if (MID_SENTENCE_TRUNCATION_SOURCE_CITATION_LINE.test(lastLine)) return false;
    // 媒体附件指令行收尾（2026-11-27，见常量注释）：同样取末行。引擎给每个媒体轮
    // 追加的 `MEDIA:<path>` 是机器指令不是正文，末字符是扩展名末字母。
    if (MID_SENTENCE_TRUNCATION_MEDIA_DIRECTIVE_LINE.test(lastLine)) return false;
  }
  // 无句号风格列表的末项（2026-11-24，见常量注释）：同样看整段文本 —— 列表可能比尾窗长。
  if (looksLikeUnpunctuatedListEnding(trimmed)) return false;
  // 完成态排除只看**末句**（2026-11-18 收窄）：标记埋在前文句子里（引述状态名/
  // 转述别人「已完成」）而末句还在继续时，收工总结的解释不成立。取末句=最后一个
  // 句界之后的内容；末句为空串（正文收在句读上）时标记测试自然不命中，行为不变。
  const lastSentence = tail.split(MID_SENTENCE_TRUNCATION_SENTENCE_SPLIT).pop() ?? '';
  if (MID_SENTENCE_TRUNCATION_COMPLETION_MARKERS.test(lastSentence)) return false;
  return !MID_SENTENCE_TRUNCATION_ACCEPTABLE_ENDINGS.test(trimmed.slice(-1));
}

/**
 * 半句截断重驱的「复刻刹车」指纹（2026-11-26，诊断包 03c3ece8）。
 *
 * 判据再怎么补，总有下一种没见过的合法收尾（1106 倒计时、1123 URL、1124 无句号列表、
 * 1126 百分号 —— 四次都是同一个连环：完整答案被判截断 → 重驱 → 模型复刻同款收尾 →
 * 再命中 → 预算烧尽）。真截断时上游每次断在不同位置，重驱后的收尾几乎不可能与上一轮
 * 逐字相同；逐字相同 ⇒ 这就是模型的收尾习惯，不是断流。所以调用点拿本函数的结果与上一轮
 * 半句重驱时记下的指纹比对，相同即停手按正常完成处理 —— 把未知误判的代价从 6 轮压到 1 轮。
 *
 * 指纹 = 去掉首尾空白、空白折叠后的末 40 字符：足够区分不同断点，又不受换行/缩进抖动影响。
 *
 * 2026-11-27 加固（诊断包 7c6c7043，一级 bug）：指纹里的**易变机器片段**先归一化再比对。
 * 媒体轮两次重驱的收尾是
 *   `…\n\nMEDIA:D:\app\generated-image-20261127-144325-1.png`
 *   `…\n\nMEDIA:D:\app\generated-image-20261127-144351-1.png`
 * 文件名带时间戳 —— 每重驱一次模型就再生成一张图、时间戳必变，指纹**永远**不相等，
 * 刹车形同虚设，3 次模型重试全烧（每烧一次 = 一次真实生成计费）。同类易变片段：
 * 日期时间戳（20261127-144325）、雪花/请求 id、十六进制哈希（OSS 对象键、sha）。
 * 这些是机器生成、同位置每次必变；周围的文字骨架（正文 + 路径前缀 + 扩展名）不变。
 * 归一化只抹「长数字串 ≥ 8 位」与「十六进制串 ≥ 8 位」—— 短数字（版本号、年份、
 * 条目数）原样保留，真截断仍靠骨架文字区分，不放宽刹车语义。
 */
const MID_SENTENCE_TRUNCATION_FINGERPRINT_CHARS = 40;
/** 归一化后易变片段的占位符：`§` 不出现在正常收尾里，不会与真实字符撞指纹。 */
const MID_SENTENCE_TRUNCATION_FINGERPRINT_VOLATILE = '§';
const MID_SENTENCE_TRUNCATION_VOLATILE_SEGMENTS = [
  // 日期时间戳 / 雪花 id / 长请求号：连续数字 ≥ 8 位（可含 `-` 连接的时间戳段）。
  /\d(?:-?\d){7,}/g,
  // 十六进制 / base36 机器 id：≥ 8 位的 [0-9a-f]（OSS 对象键、md5/sha 前缀）。
  /\b[0-9a-f]{8,}\b/gi,
];

export function midSentenceTruncationFingerprint(text: string): string {
  const normalized = MID_SENTENCE_TRUNCATION_VOLATILE_SEGMENTS.reduce(
    (acc, pattern) => acc.replace(pattern, MID_SENTENCE_TRUNCATION_FINGERPRINT_VOLATILE),
    text,
  );
  return normalized.replace(/\s+/g, ' ').trim().slice(-MID_SENTENCE_TRUNCATION_FINGERPRINT_CHARS);
}

/**
 * 复刻刹车的「同款收尾」比对（2026-12-04，测试机诊断包 795683e4「以风为线索…造几句
 * 清冷、留白很重的诗」，1.2.1，同一首《无痕》刷 3 遍）。
 *
 * 上面那把逐字指纹刹不住的一种复刻：重驱后模型**重答了一遍**，内容相同、措辞略有出入。
 * 现场三轮收尾分别是
 *   `…芦苇倒向一边\n迟迟没有起身\n水面已经平了`      （qwen3.6-plus，末字「了」）
 *   `…芦苇倒向一边，\n迟迟不肯起身。\n水面已经平了。\n\n—`（deepseek，末字「—」）
 *   `…芦苇倒向一边，\n迟迟不肯起身。\n水面已经平了。`  （qwen3.6-plus，末字「。」）
 * 第 1、2 轮的差别不只是标点 —— 「没有起身」对「不肯起身」是换了词；逐字指纹末 40 字
 * 对不上，刹车不触发，于是又跑了第 3 轮。诗歌这类文体不写句读、以裸汉字收尾是常态，
 * 末字符判据对它 100% 误伤，刹车是唯一能止损的地方，所以刹车本身要能认「换了个词的
 * 同一段话」。
 *
 * 判据 = 两段正文各自归一化后的**字符重合度**（Dice 系数，1 为完全相同）：
 *   归一化：易变机器片段（同上）→ 去掉全部标点、符号与空白 → 只剩文字与数字。
 *   重合度：逐字符取较小出现次数之和 ×2 ÷ 两段总长。不看字序、不看标点，所以
 *   「没有起身／不肯起身」这种个别换词仍能得到 0.97 以上的重合度。
 *
 * 为什么不直接改成「归一化后逐字相同」：本案第 1、2 轮归一化后末 30 字为
 *   `…迟迟没有起身水面已经平了` / `…迟迟不肯起身水面已经平了`
 * 仍然不同 —— 那样改完测试全绿、现场行为却一点不变（改码前用真实正文实算过）。
 *
 * **只比末尾窗口，不比整段**（与逐字指纹同一口径）：真截断重驱是「续写」，上一轮残片
 * 是本轮的前缀，整段比会把「前半相同 + 后半是新内容」也算成高重合。取两段归一化后
 * **较短一方的长度**为窗口，各取末尾这么多字来比；复刻重答的两段几乎等长，窗口即全文；
 * 续写时短的一方是上一轮残片，本轮末尾是新写的内容，重合度低。
 *
 * 最短窗口 `…_MIN_OVERLAP_CHARS`：残片太短时字符重合没有区分度（几个字的收尾
 * 随便两段话都能对上大半），这种情况交回逐字指纹处理，本判据不表态。
 *
 * 实算（改码前，用诊断包真实正文与历史真截断现场）：
 *   本案 1↔2 = 0.977、1↔3 = 0.977、2↔3 = 1.000  ⇒ 刹车
 *   真截断续写「…写渠道」→「…写渠道清单，先列三类：」= 0.750、「先加数据表：」→
 *   「先加数据表：users / roles / audit。」= 0.270、残片后补长说明 = 0.308 ⇒ 不刹
 *   阈值取 0.95：离本案下限 0.977 有余量，离真截断上限 0.75 很远。
 *
 * 取窄代价：正文真在一句长句中间断掉、而续写只补了极少几个字时可能被误刹 —— 那种
 * 情况下用户看到的是一句几乎完整的话，少追一轮与「宁可漏判少追一轮」的既有取舍一致。
 */
const MID_SENTENCE_TRUNCATION_SAME_ENDING_DICE = 0.95;
const MID_SENTENCE_TRUNCATION_SAME_ENDING_MIN_OVERLAP_CHARS = 20;

/** 归一化时去掉的字符：标点、符号、空白。只留文字与数字（含上面替换出的 `§`）。 */
const MID_SENTENCE_TRUNCATION_NORMALIZE_STRIP = /[\s\p{P}\p{S}]+/gu;

function normalizeForEndingComparison(text: string): string {
  const volatileNormalized = MID_SENTENCE_TRUNCATION_VOLATILE_SEGMENTS.reduce(
    (acc, pattern) => acc.replace(pattern, MID_SENTENCE_TRUNCATION_FINGERPRINT_VOLATILE),
    text,
  );
  return volatileNormalized.replace(MID_SENTENCE_TRUNCATION_NORMALIZE_STRIP, '');
}

/**
 * 两段正文是否以「同一段话」收尾（见上面的说明）。入参是两轮各自的可见全文，
 * 调用点只在「本轮被判半句截断、且上一轮也因半句截断被重驱过」时调用。
 */
export function hasSameNormalizedEnding(previousText: string, currentText: string): boolean {
  const previous = normalizeForEndingComparison(previousText);
  const current = normalizeForEndingComparison(currentText);
  const window = Math.min(previous.length, current.length);
  if (window < MID_SENTENCE_TRUNCATION_SAME_ENDING_MIN_OVERLAP_CHARS) return false;
  const previousTail = previous.slice(-window);
  const currentTail = current.slice(-window);
  const counts = new Map<string, number>();
  for (const ch of previousTail) counts.set(ch, (counts.get(ch) ?? 0) + 1);
  let intersection = 0;
  for (const ch of currentTail) {
    const remaining = counts.get(ch) ?? 0;
    if (remaining > 0) {
      intersection += 1;
      counts.set(ch, remaining - 1);
    }
  }
  const dice = (2 * intersection) / (previousTail.length + currentTail.length);
  return dice >= MID_SENTENCE_TRUNCATION_SAME_ENDING_DICE;
}

/**
 * 「承诺句」重驱后的重答是否是上一跳的复刻（2026-12-09，Win 测试机诊断包 ed403ea7
 * 「课程一共40节，我完成了26节…进度现在是什么情况？」，1.2.5）。
 *
 * 现场：回答完整（表格 + 三条要点），第三条要点「…是**接下来**的主要工作量」命中
 * 承诺词 ⇒ 判「只承诺不执行」⇒ 重驱；重驱判词要求「卡片已作废、必须重画」，模型于是
 * 重画图、把同一段正文重写一遍 ⇒ 又命中 ⇒ 同模型 3 次 + 换模型 3 次，6 步预算烧光。
 * 用户看到同一份回答刷了 8 遍，末尾叠一条「自动续写几次仍未推进」。
 *
 * 与 hasSameNormalizedEnding 的差别 —— **不能直接复用它**：
 * 比**全文**，不只比末尾窗口。半句截断的重驱是「续写」，上一轮残片是本轮的前缀，
 * 所以那边只比收尾；承诺句的重驱判词是「继续完成任务」，要看的是「这一跳有没有给出
 * 与上一跳不同的完整回答」。
 * 只比末尾窗口会出错的一种情形（实测）：上一跳是完整回答，这一跳模型只把收尾那几句
 * 重复了一遍、没给出完整回答 —— 末尾窗口两边的长度取较短一方，比出来仍是同一段话 ⇒
 * 误判复刻 ⇒ 停手，用户只得到一句话。比全文时短的那一份只占一小部分，重合度低 ⇒
 * 判「不重复」⇒ 继续重驱，这才是对的。
 * （对本案现场本身，两种口径在 0.85 阈值下都能判重复；差别在边界情形。）
 *
 * 判据 = 归一化（易变机器片段 → 去标点符号空白）后的**全文**字符重合度（Dice 系数，
 * 算法同 hasSameNormalizedEnding，不看字序）。带图表的回答每次重驱都重画、
 * `ref="cv_…"` 每次不同，但 32 位十六进制 id 本来就在「易变机器片段」里被归一化掉，
 * 所以 `[embed …]` 标记不需要另行剔除。
 *
 * 实算（改码前，用诊断包真实正文与各对照组）：
 *   本案现场相邻两份回答   0.900 / 0.934 / 0.953 / 0.980 / 0.991 / 1.000  ⇒ 重复
 *   承诺后真的去做、写出结果                                    0.294  ⇒ 不重复
 *   换个说法仍只是在规划                                        0.432  ⇒ 不重复
 *   半句截断的残片 → 续写                                       0.628  ⇒ 不重复
 *   同一会话里不同问题的两份回答                           0.322 / 0.494  ⇒ 不重复
 * 阈值取 0.85：离现场下限 0.900 留 0.05 余量（再多一两个换词仍能认出），
 * 离对照组上限 0.628 很远。低于阈值时照旧重驱 —— 那种情况模型确实在给出不同的内容，
 * 「换个说法仍只规划」正是 10-22 PPT 现场需要被追上的形态。
 */
const DEFERRED_PROMISE_REPEAT_DICE = 0.85;
/** 太短的文本没有区分度（几句客套话随便两段都能对上大半），交给原有的收尾判据处理。 */
const DEFERRED_PROMISE_REPEAT_MIN_CHARS = 60;

export function isRepeatOfDeferredPromiseHop(previousText: string, currentText: string): boolean {
  const previous = normalizeForEndingComparison(previousText);
  const current = normalizeForEndingComparison(currentText);
  if (previous.length < DEFERRED_PROMISE_REPEAT_MIN_CHARS
    || current.length < DEFERRED_PROMISE_REPEAT_MIN_CHARS) {
    return false;
  }
  const counts = new Map<string, number>();
  for (const ch of previous) counts.set(ch, (counts.get(ch) ?? 0) + 1);
  let intersection = 0;
  for (const ch of current) {
    const remaining = counts.get(ch) ?? 0;
    if (remaining > 0) {
      intersection += 1;
      counts.set(ch, remaining - 1);
    }
  }
  const dice = (2 * intersection) / (previous.length + current.length);
  return dice >= DEFERRED_PROMISE_REPEAT_DICE;
}

/**
 * 「谎称已经落盘」判据（2026-10-29 客户机 23265 现场）。
 *
 * 现场（会话 ed3e0f60，「数据跨境流动规定」调研）：第一轮 15:57:49 起跑，全程只用了
 * `web_search` / `web_fetch`，**零 `write`**，却在 16:00:28 的收尾里写了
 *   「文件已保存至：`C:\Users\23265\Desktop\NextWork\数据跨境流动规定_三类企业影响分析.md`」
 * 用户 16:07:53 追问「文件放哪里了，为啥没有」，模型下一条 thinking 自认
 *   「But I didn't actually write the file to disk - I only stated it in the response.」
 * 然后 16:09:01 才真的 `write` 落盘 14786 字节 —— 也就是说**用户不问，这份产物就不存在**。
 *
 * 为什么不能复用 looksLikeDeferredExecutionPromise：那条判据的排除表
 * `DEFERRED_PROMISE_COMPLETION_MARKERS` 里**刻意含 `已保存`**（它要用完成态标记把
 * 「收工总结」排除掉，否则每个正常收尾都会被当成承诺重驱一轮）。谎报恰恰长着完成态的
 * 面孔，撞在这条排除上必被判成「正常收尾」。改那张表会削弱一条已经真机验证过的判据，
 * 所以另立一条。
 *
 * 判据刻意**取窄**，两道同时成立才算：
 *   1. 有完成态的落盘动词（已保存至 / 已写入 / 已导出到 / saved to …）；
 *   2. 同一窗口里有**形似具体文件**的目标 —— 带盘符的绝对路径，或带产物类扩展名的文件名。
 * 只写「以上内容已保存」而不给位置的一律不算（那更像虚指的收工总结）；判宽了会给一个
 * 真写完的轮次白追一轮，那比漏判更伤 —— 与本文件既有取舍一致。
 *
 * ⚠️ 这条判据**只管文本**，判不出「到底写没写」。真正的硬证据是工具调用记录，
 * 由调用点（openclawRuntimeAdapter 的 hasTurnDiskWriteCapableToolCall）配成与：文本命中 ∧
 * 本轮零写文件工具，才认定为谎报。单用这一条必然误伤「上一轮写的文件、这一轮复述位置」。
 */
const UNBACKED_WRITE_CLAIM_TAIL_WINDOW = 240;
/**
 * 完成态的落盘动词 —— 模型用它宣告「东西已经在磁盘上了」。
 *
 * 「已保存 / 已生成」的裸形态**必须收**：模型最常见的写法就是「已生成报告.md」「已保存
 * report.md」，不带「至／到」。收宽一点在这里是安全的 —— 同一条判据还要求同一个窗口里
 * 出现形似具体文件的目标（见下一条），「以上内容已保存」这类虚指仍然不会命中。
 */
const UNBACKED_WRITE_CLAIM_VERB =
  /(?:已保存(?:至|到|为)?|已写入|已导出(?:至|到)?|已生成(?:至|到)?|保存至|保存到|saved to|written to)/i;
/**
 * 落盘目标必须形似**具体文件**：带盘符的绝对路径，或带产物类扩展名的文件名。
 * 扩展名只列会被当成「交付物」的那几种，别把 `.log` / `.tmp` 这类流水账放进来自找麻烦。
 */
const UNBACKED_WRITE_CLAIM_TARGET =
  /(?:[A-Za-z]:[\\/])|(?:[^\s'"`，。；、）)）]*\.(?:md|markdown|txt|xlsx?|docx?|pptx?|pdf|csv|json|html?|png|jpe?g|zip)\b)/i;

export function looksLikeUnbackedFileWriteClaim(text: string): boolean {
  const tail = text.trimEnd().slice(-UNBACKED_WRITE_CLAIM_TAIL_WINDOW);
  if (!tail) return false;
  if (!UNBACKED_WRITE_CLAIM_VERB.test(tail)) return false;
  return UNBACKED_WRITE_CLAIM_TARGET.test(tail);
}

/**
 * 提取「谎称落盘」判据同源尾窗里被宣称的文件名（basename，小写归一）（2026-11-18 治本）。
 *
 * 1118 现场（诊断包 17c2bcc9，Mac 客户机 denglingfeng）：用户要求逆向导出加密技能，
 * 模型每轮都回复**完整正确**的拒绝文案，收尾替代建议带「把已生成的《产品调查
 * -KoniKoni.md》重新排版成 Word / PDF」—— 该文件是**上一轮**真实 write 出来的
 * （tool_result「Successfully wrote 434 bytes to /Users/.../产品调查-KoniKoni.md」）。
 * 但三判据全中：①「已生成」命中动词表裸形态；② .md 命中具体文件；③本轮零写盘
 * 工具（纯拒绝轮本来就不需要写盘）→ 误判「谎称落盘」→ re-drive；模型回复复刻 →
 * 每轮再命中 → 6 步预算烧尽，用户看到 6 条重复回复。判据注释里预言的误伤形态
 * （「上一轮写的文件、这一轮复述位置」）首次真实现。
 *
 * 治本配套：调用方拿这里的 basename 去会话历史里找**写盘工具的真实证据**（入参
 * 路径 / 结果正文），找得到就不算谎报（见 adapter 的
 * hasSessionWriteEvidenceForClaimedFile）。提取失败返回空数组 —— 豁免不生效，
 * 行为退回判据原状，方向与既有取舍一致（谎报漏判 = 少追一轮，比误判白追安全）。
 *
 * 与 UNBACKED_WRITE_CLAIM_TARGET 的分工：那边只要「存在一个命中」就够（布尔闸），
 * 所以盘符分支只匹配 `C:\` 两个字符；这边要拿到**完整 token** 再切 basename，
 * 自带一条全局正则（排除书名号/引号/空白），不动原判据一个字。
 */
const UNBACKED_WRITE_CLAIM_FILE_TOKEN =
  /[^\s'"`，。；、）)）<>《》]*\.(?:md|markdown|txt|xlsx?|docx?|pptx?|pdf|csv|json|html?|png|jpe?g|zip)\b/gi;
const UNBACKED_WRITE_CLAIM_TOKEN_TRIM =
  /^[\s"'`《》「」『』（）()]+|[\s"'`《》「」『』（）()]+$/g;

export function extractUnbackedWriteClaimFileNames(text: string): string[] {
  const tail = text.trimEnd().slice(-UNBACKED_WRITE_CLAIM_TAIL_WINDOW);
  if (!tail) return [];
  const names = new Set<string>();
  for (const token of tail.match(UNBACKED_WRITE_CLAIM_FILE_TOKEN) ?? []) {
    const cleaned = token.replace(UNBACKED_WRITE_CLAIM_TOKEN_TRIM, '');
    if (!cleaned || !cleaned.includes('.')) continue;
    const slashIdx = Math.max(cleaned.lastIndexOf('/'), cleaned.lastIndexOf('\\'));
    const basename = (slashIdx >= 0 ? cleaned.slice(slashIdx + 1) : cleaned).toLowerCase();
    if (basename.includes('.')) names.add(basename);
  }
  return [...names];
}

/**
 * 「正文里直接输出裸 SVG/HTML 图形标签」判据（2026-11-16 现场新增）。
 *
 * 现场（会话 318ae3ee，qwen3.6-plus，thinking=medium，新会话冷启动）：用户请求
 * 「画订单状态机：待支付→已支付→已发货→已完成；超时未支付则取消；取消后可退款」，
 * 模型 94 秒全程**零工具调用**，直接在正文里输出 `<svg width=...>`——React 渲染
 * 正文时把裸 SVG 当组件，报 `The tag <svg> is unrecognized` + `Invalid DOM
 * property text-anchor`。提示词里「禁止 SVG/HTML 代码块代替 Widget」的禁令没压住。
 *
 * 判据刻意**取窄**，两道同时成立才算（与 UNBACKED_WRITE_CLAIM 同一取舍）：
 *   1. 正文里出现 `<svg`（带左尖括号的 SVG 开标签）—— 代码块围栏里的也算，因为
 *      无论裸标签还是代码块形态，都说明模型没走 show_widget；
 *   2. 由调用点配成与：文本命中 ∧ 本轮零 show_widget 调用（见 adapter 的
 *      hasTurnShowWidgetToolCall）。单用文本会误伤「用户明确要 SVG 文件、模型
 *      展示代码」的正常轮次 —— 那种轮 show_widget 本来就不该调。
 *
 * ⚠️ 只看 `<svg`，不看 `</svg>` 或 `svg` 单词：前者闭合标签可能来自合法引用，
 * 后者会命中「SVG 格式」这类纯讨论文本。
 */
const RAW_SVG_OPEN_TAG = /<svg[\s>]/i;

export function looksLikeRawSvgInFinalText(text: string): boolean {
  if (!text) return false;
  return RAW_SVG_OPEN_TAG.test(text);
}

/** 正文里一处 `[embed …]` 标记的引用信息（只取判「是否悬空」需要的字段）。 */
export type CanvasEmbedReference = {
  /** `ref` 属性原值；只写了 `url` 时取 URL 里的文档 id。 */
  ref: string;
  title?: string;
};

const CANVAS_EMBED_TAG_RE = /\[embed\s+([^\]\n]*)\]/gi;
const CANVAS_EMBED_ATTR_RE = /([A-Za-z_][A-Za-z0-9_-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
const CANVAS_EMBED_URL_ID_RE = /\/__openclaw__\/canvas\/documents\/([^/?#]+)\//;
const FENCE_LINE_RE = /^[ \t]*(`{3,}|~{3,})[^\n]*$/gm;

const fencedSpans = (text: string): Array<[number, number]> => {
  const spans: Array<[number, number]> = [];
  let open: { start: number; marker: string } | null = null;
  FENCE_LINE_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = FENCE_LINE_RE.exec(text))) {
    const marker = match[1][0];
    if (!open) {
      open = { start: match.index, marker };
    } else if (marker === open.marker) {
      spans.push([open.start, match.index + match[0].length]);
      open = null;
    }
  }
  if (open) spans.push([open.start, text.length]);
  return spans;
};

/**
 * 抽出正文里的 `[embed …]` 引用（2026-11-25 会话 5971c6c1 现场新增）。
 *
 * 与 renderer 的 splitAssistantContentByCanvasEmbeds 同一套语义的**最小子集**：
 * 跳过代码围栏里的示例、弯引号按 ASCII 处理、`target` 不是 assistant_message 的忽略。
 * 结尾杂字符（`/]`、`/>`、`/"]`）不影响 —— 属性按 key="value" 单独抽取。
 * 裸 `[cv_…]` 引用排在最前（只用于判悬空 / 收集，顺序无关）。
 */
export function extractCanvasEmbedReferences(text: string): CanvasEmbedReference[] {
  if (!hasCanvasEmbedMarker(text)) return [];
  const fences = fencedSpans(text);
  const refs: CanvasEmbedReference[] = [];
  // 裸 `[cv_…]`（2026-11-27 诊断包 a61e84ae，丢了 embed 外壳）renderer 也按卡片渲染，
  // 这里同样算引用 —— 否则「已引用卡片」与悬空判断都和界面对不上。
  for (const bare of findBareCanvasRefs(text)) {
    if (fences.some(([s, e]) => bare.start >= s && bare.start < e)) continue;
    refs.push({ ref: bare.ref });
  }
  CANVAS_EMBED_TAG_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = CANVAS_EMBED_TAG_RE.exec(text))) {
    const start = match.index;
    if (fences.some(([s, e]) => start >= s && start < e)) continue;
    const raw = (match[1] ?? '')
      .replace(/[“”„‟″＂]/g, '"')
      .replace(/[‘’‚‛′＇]/g, "'");
    const attrs: Record<string, string> = {};
    CANVAS_EMBED_ATTR_RE.lastIndex = 0;
    let attr: RegExpExecArray | null;
    while ((attr = CANVAS_EMBED_ATTR_RE.exec(raw))) {
      const value = (attr[2] ?? attr[3] ?? '').trim();
      if (value) attrs[attr[1].toLowerCase()] = value;
    }
    const target = attrs.target?.toLowerCase();
    if (target && target !== 'assistant_message') continue;
    const ref = attrs.ref ?? (attrs.url ? CANVAS_EMBED_URL_ID_RE.exec(attrs.url)?.[1] : undefined);
    if (!ref) continue;
    refs.push({ ref, ...(attrs.title ? { title: attrs.title } : {}) });
  }
  return refs;
}

/**
 * 正文 embed 引用了**不存在的卡片**（2026-11-25 会话 5971c6c1「缅甸呢」现场新增）。
 *
 * 现场：同会话前 4 轮都是「show_widget → 用返回的 view.id 写 embed」，第 5 轮模型
 * 思考里写了「就画」，却零 show_widget 调用直接收尾，正文照格式写了
 * `[embed ref="cv_placeholder" …]` —— 界面出「Canvas document HTTP 404」卡片。
 * 与「裸 SVG 进正文」同族：引擎报 isError=false，只能由客户端自己判定。
 *
 * 一处引用算「能落地」，满足任一即可（与 renderer 的 resolveCanvasEmbedPayload 对齐，
 * 那边能映射上的，这里一律不打回）：
 *   1. ref 是本用户轮 show_widget 返回的 view.id —— 本跳（turnViewIds）或几何重驱前的
 *      那几跳（userTurnViewIds，重驱轮复用未点名的原图）；
 *   2. ref 或 title 命中本轮 show_widget 调用参数里的 name/title（renderer 按别名映射）；
 *   3. ref 是真实 id 形态、与本用户轮某个 view.id 只差几个字符（模型抄错 id，renderer 按
 *      findNearCanvasDocumentId 映射回原卡片；2026-11-27 诊断包 050614b3）。
 *
 * 2026-12-08（诊断包 4e27a36c）：原先还有一条「真实 id 形态且文档在盘上 → 引用历史图」。
 * 数据平台那一轮模型零 show_widget，正文照抄上一轮的 `cv_9d21…`；文档在盘上，判据放行，
 * renderer 也放行，界面上「数据平台五层能力分层图」里装的是公司层级图。以前轮次的图
 * 回答的是以前的问题，不能拿来回答这一轮，所以这条删掉，按悬空打回补画。
 */
export function findDanglingCanvasEmbedRefs(
  references: CanvasEmbedReference[],
  context: {
    turnViewIds: ReadonlySet<string>;
    userTurnViewIds: ReadonlySet<string>;
    turnAliases: ReadonlySet<string>;
  },
): string[] {
  const knownViewIds = new Set([...context.turnViewIds, ...context.userTurnViewIds]);
  const dangling: string[] = [];
  for (const { ref, title } of references) {
    if (knownViewIds.has(ref)) continue;
    if (context.turnAliases.has(ref) || (title && context.turnAliases.has(title))) continue;
    if (findNearCanvasDocumentId(ref, knownViewIds)) continue;
    if (!dangling.includes(ref)) dangling.push(ref);
  }
  return dangling;
}
