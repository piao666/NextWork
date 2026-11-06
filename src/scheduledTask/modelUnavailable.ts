import { classifyErrorKey, CoworkErrorI18nKey, isLobsterAIQuotaExhaustedError } from '../common/coworkErrorClassify';

// OpenClaw cron 拒绝 payload.model 的报错原文（引擎侧
// openclaw/src/cron/isolated-agent/model-selection.ts -> formatCronPayloadModelRejection）：
// 引擎的 agents.defaults.models 名单落后于服务端模型目录，或任务引用的模型
// 已被停用/回收，自动执行的定时任务会因此连续失败。
//
// ⚠️ 引擎换过一次文案，必须两种都认（2026-09-22 实测）：
//   旧：cron payload.model "x" rejected by agents.defaults.models allowlist: x is not in [...]
//   新：automation model override 'x' rejected by agents.defaults.models: x is not in [...]
// 只按旧文案匹配会整条失配 —— 报错漏翻中文（详情块/运行历史透出英文原文），
// main 侧自动重试也跟着哑掉（它与展示侧共用本函数）。所以判定不锚定措辞，
// 只认「谁被拒 + 拒绝理由」两段：前缀（旧/新两种）→ rejected → 名单类理由。
// 引擎再改文案时，只要理由还是"不在名单里"，仍然命中。
//
// 不命中的形态（也不该命中）：`automation model override 'openai/' rejected:
// invalid model: openai/` 是 ref 格式写错，换模型救不了，属于配置错误。
const CRON_MODEL_OVERRIDE_REJECTION_RE =
  /(?:cron payload\.model|automation model override)[\s\S]{0,300}?\brejected\b[\s\S]{0,300}?(?:is not in \[|model not allowed|allowlist)/i;

/**
 * proxy 侧握着、`lastError` 文本里**读不出来**的那份证据。
 *
 * 为什么需要它（2026-10-13 客户机，定时任务「娱乐新闻」Job `69e0512b`）：引擎有两条
 * 出口把同一次上游 403 送到 app，一条保留原文、一条把它洗成 `LLM request failed.`
 * （完整根因见 docs/error/2026-10-13-定时任务余额不足两面文案不一致.md）。洗过的那一轮
 * `job.state.lastError` 里两个金额一个字都不剩，光看文本判不出面别 —— 于是相邻两轮
 * 里，拿到原文的那轮自动换了便宜模型并跑通，另一轮直接失败。而 token proxy 在两次
 * 都见过上游原文，它手里的面别是唯一能把这一轮救回来的东西。
 *
 * 只有 main 进程拿得到（proxy 在 main 里）；renderer 侧那几个调用点不传即可，
 * 行为与从前完全一致。
 */
export type ScheduledTaskQuotaEvidence = {
  /** 见 openclawTokenProxy 的 OpenClawTokenProxyQuotaError.preDeductionShortOfBalance。 */
  preDeductionShortOfBalance?: boolean;
  /**
   * 上游把这个模型的 endpoint 关掉了（2026-11-05）。
   *
   * 与上面那条同一个理由：`lastError` 里读不出来。上游直回
   * `400 InvalidEndpoint.ClosedEndpoint`，引擎的 failover 层把 400 一律洗成
   * `LLM request failed: provider rejected the request schema or tool payload.`
   * 再落到 RequestParameterInvalid —— 与「请求体写错了」同形，光看文本无解。
   * 只有 token proxy 见过上游原文，见
   * peekFreshOpenClawTokenProxyEndpointClosedError。
   *
   * 语义上与「模型被拿走」完全等价：这个模型的这条路已经不通（同账号其它模型
   * 正常），重跑同一个必然同败，能救的只有换模型。所以它同时放行
   * isScheduledTaskModelUnavailableError（换模型闸）与 isUpstreamModelRejectionError
   * （跳过 retry-current）—— 只放行前一个的话，兜底会判成「刷新目录再拿同一个模型
   * 重跑」，白跑一轮再撞同一个 400。
   */
  endpointClosed?: boolean;
};

/**
 * 是否为“任务模型不可用”类失败：目录/allowlist stale、模型被下架或访问
 * 被收回。main 侧用它触发自动重试，renderer 侧用它归类 UI 文案。
 *
 * 宽判据，不区分「谁拒的」。要区分时用下面的 isUpstreamModelMissingError
 * （兜底决议需要知道是引擎 allowlist 拒的，还是上游网关说没有）。
 */
export function isScheduledTaskModelUnavailableError(
  lastError: string | null | undefined,
  evidence?: ScheduledTaskQuotaEvidence,
): boolean {
  if (!lastError) return false;
  if (CRON_MODEL_OVERRIDE_REJECTION_RE.test(lastError)) return true;
  // 欠费优先于「模型不可用」。上游对余额耗尽常回带 forbidden / 无权访问 字样的
  // 403（NewAPI 实测：`403 用户额度不足, 剩余额度: ¥0.000000`，引擎还会把它归一成
  // failoverReason=auth、文案只剩 `LLM request failed.`），会被下面的权限规则抢答成
  // ModelAccessDenied。界面于是把「该充值」说成「该重新选择模型」—— 换哪个模型都没钱；
  // main 侧还会据此真的改掉 payload.model 重跑并 toast「已自动切换到 …」。
  // 2026-09-27 账号 17800000012 实测（测试反馈：以前提示余额不足，现在提示模型不可用）。
  // 复用 token proxy 收集欠费证据的同一个判定，不另立正则。
  if (isLobsterAIQuotaExhaustedError(lastError)) return false;
  // 文本判不出来的那一种：引擎已经把原文洗掉，面别只剩下 proxy 手里这一份。
  // 真欠费（余额为 0）在 proxy 那边不会被标成这一面，所以与上面那条不冲突。
  if (evidence?.preDeductionShortOfBalance) return true;
  // 上游把这个模型的 endpoint 关了（2026-11-05 诊断包 058d3126）：与「模型被拿走」
  // 完全等价 —— 重跑同一个模型必然同败。同样只有 proxy 手里有这份证据，见
  // ScheduledTaskQuotaEvidence.endpointClosed。
  if (evidence?.endpointClosed) return true;
  const errorKey = classifyErrorKey(lastError);
  // 预扣费「余额够别的、只是不够这一轮」要**放行换模型**，理由见该 key 的注释
  // （2026-10-12 客户机实证：g-5.5 报这条 403，切到消耗更低的模型当场跑通，全程
  // 一分钱没充）。它和上面那句「欠费优先」不冲突 —— 那道闸拦的是**真没钱**那族
  // 措辞（isLobsterAIQuotaExhaustedError 认「余额/额度不足」，读不出「预扣费额度
  // 失败, 用户剩余额度: ¥5.55」里的金额），本来就拦不住这条，所以必须在这里明确
  // 放行，否则它会掉进下面「既不是 ModelNotFound 也不是 ModelAccessDenied」的兜底
  // 里返回 false，自动换模型整条路失效（测试原话：「你第一次咋没切换呢」）。
  if (errorKey === CoworkErrorI18nKey.InsufficientBalanceForModelCost) return true;
  return (
    errorKey === 'coworkErrorModelNotFound'
    || errorKey === CoworkErrorI18nKey.ModelAccessDenied
  );
}

/**
 * 上游（推理网关）明确回答「没有这个模型」—— 请求**发出去了**，是对方回 404 /
 * model_not_found 打回来的。
 *
 * 与 isScheduledTaskModelUnavailableError 的分工：后者是「该不该提示用户重新选
 * 模型」的宽判据（allowlist 拒绝、访问被收回、上游 404 都算在内）；本条只挑出
 * **上游 404** 这一种，用途是给兜底决议提供「模型目录已经不可信」的证据 ——
 * 见 cronModelFallback 的 `currentModelRejectedUpstream`。
 *
 * 为什么必须和 allowlist 拒绝分开（2026-10-12 客户实测）：
 * 引擎 allowlist 拒绝时请求根本没出本机，刷新一次目录/配置再拿同一个模型重跑，
 * 完全可能就通了 —— 这正是兜底里 `retry-current` 存在的理由。而上游已经明说没有
 * 这个模型时，**服务端的模型列表接口却还列着它**（列表与推理网关两条链路不一致），
 * 于是「目录里有它 → 判重跑」会变成永久自旋：那一晚测试网关
 * model-api-test.maas.com.cn 对 glm-4.7 每轮回 `404 Model not exist`，任务连续
 * 失败 7 次，日志里只有一串 `auto-retried ... after model catalog refresh`，
 * 从来没有 `switched the job to`。判据要能把这两种失败分开，兜底才敢在目录说
 * 「它还在」的时候照样换掉它。
 */
export function isUpstreamModelMissingError(lastError: string | null | undefined): boolean {
  if (!lastError) return false;
  // allowlist 拒绝：请求没出本机，不属于「上游说没有」，保留重跑那条路。
  if (CRON_MODEL_OVERRIDE_REJECTION_RE.test(lastError)) return false;
  // 引擎的 failover 决策行（`reason=model_not_found`）与最终报错文案（404
  // Model not exist.）都可能落进 lastError，两种都认，不锚定单一措辞。
  if (/model_not_found|Model not exist/i.test(lastError)) return true;
  return classifyErrorKey(lastError) === 'coworkErrorModelNotFound';
}

/**
 * 给兜底决议的 `currentModelRejectedUpstream` 用：这一轮的失败是**上游**（推理
 * 网关）明确把「这个模型 + 这一轮」拒掉了 —— 刷新目录之后拿同一个模型重跑没有
 * 意义，`retry-current` 的前提（「目录就是真相，刷新完再跑一次就好」）不成立。
 *
 * 与 isUpstreamModelMissingError 的分工：后者只挑「上游说没有这个模型」，是
 * `404 Model not exist` 那一种；本条是它加上**预扣费拒绝**后的宽口径，因为两者
 * 对兜底决议的含义完全相同、判据却不同源。反过来，引擎 allowlist 拒绝的
 * （`CRON_MODEL_OVERRIDE_REJECTION_RE`，请求根本没出本机）**不算** —— 刷新配置
 * 后重跑同一模型确实有意义，那正是 retry-current 存在的理由。
 *
 * 为什么必须把预扣费也算进来（2026-10-12 客户机实证，测试原话「你第一次咋没
 * 切换呢」）：任务钉着 g-5.5，上游回
 * `HTTP 403: 预扣费额度失败, 用户剩余额度: ¥5.558049, 需要预扣费额度: ¥7.216267`。
 * 这个模型**还在服务端目录里**（被关的只是这一档的可用性，不是模型条目本身），
 * 于是 `catalog.has(currentId)` 为真、`currentModelRejectedUpstream` 为假 ⇒
 * 判成 retry-current ⇒ 拿同一个 g-5.5 再跑 ⇒ 余额一分没变、必然再回同一句 403，
 * 自动兜底整条自旋。余额是**账户状态**，刷新目录动不了它，重跑注定复现 ——
 * 与「上游 404」是同一种「目录说它还在，但重跑救不了」。给 true 才敢跳过
 * retry-current，换成候选链里跑得起的具体便宜模型。
 */
export function isUpstreamModelRejectionError(
  lastError: string | null | undefined,
  evidence?: ScheduledTaskQuotaEvidence,
): boolean {
  if (!lastError) return false;
  // allowlist 拒绝：请求没出本机，保留 retry-current（同 isUpstreamModelMissingError）。
  if (CRON_MODEL_OVERRIDE_REJECTION_RE.test(lastError)) return false;
  if (isUpstreamModelMissingError(lastError)) return true;
  // 真欠费不算「上游拒了这一档」：余额为 0 时换哪个模型都跑不动，拉进兜底只是把
  // 同一个账户状态再撞一遍（与上面那条判据同口径）。
  if (isLobsterAIQuotaExhaustedError(lastError)) return false;
  // 引擎把原文洗掉的那一轮（`LLM request failed.`）：文本里判不出面别，但 proxy
  // 见过上游原文 —— 不认这份证据，兜底就会判成 retry-current，拿同一个贵模型重跑，
  // 必然再回同一句 403。
  if (evidence?.preDeductionShortOfBalance) return true;
  // 上游把 endpoint 关了：同样「目录说它还在，但重跑救不了」—— 服务端的模型清单与
  // 推理网关是两条链路，模型条目照样列着，只是那一档的入口关掉了。判成 retry-current
  // 就会拿同一个模型再跑一轮，必然再撞同一个 400（2026-11-05 客户机三轮实证）。
  if (evidence?.endpointClosed) return true;
  return classifyErrorKey(lastError) === CoworkErrorI18nKey.InsufficientBalanceForModelCost;
}
