import fs from 'node:fs';
import path from 'node:path';

import { describe, expect, test } from 'vitest';

import { classifyErrorKey, COWORK_ERROR_UI_LABEL_KEYS, CoworkErrorI18nKey, isDeterministicLinkFailureCode, isLobsterAIQuotaExhaustedError, isProviderRateLimitText, isUpstreamEndpointClosedError } from './coworkErrorClassify';

const classifyError = (error: string) => classifyErrorKey(error) ?? error;

// ==================== Auth errors ====================

test('auth: Anthropic authentication_error', () => {
  expect(classifyError('authentication_error')).toBe('coworkErrorAuthInvalid');
});

test('auth: DeepSeek authentication_fails', () => {
  expect(classifyError('authentication_fails')).toBe('coworkErrorAuthInvalid');
});

test('auth: OpenAI api key not valid', () => {
  expect(classifyError('Incorrect API key provided: sk-xxx. You can find your API key at https://platform.openai.com/account/api-keys.')).toBe('coworkErrorAuthInvalid');
});

test('auth: OpenAI api_key invalid', () => {
  expect(classifyError('api_key is invalid')).toBe('coworkErrorAuthInvalid');
});

test('auth: Gemini PERMISSION_DENIED', () => {
  expect(classifyError('PERMISSION_DENIED: API key not valid')).toBe('coworkErrorAuthInvalid');
});

test('auth: HTTP 401', () => {
  expect(classifyError('Request failed with status 401')).toBe('coworkErrorAuthInvalid');
});

test('auth: remote MCP ApiKey expired or inactive', () => {
  expect(classifyError('ApiKey is expired, deleted, or user is inactive')).toBe('coworkErrorAuthInvalid');
});

test('auth: unauthorized', () => {
  expect(classifyError('Unauthorized access')).toBe('coworkErrorAuthInvalid');
});

test('auth: OAuth token expired', () => {
  expect(classifyError('token has expired')).toBe('coworkErrorOAuthInvalid');
});

test('auth: invalid authorization method', () => {
  expect(classifyError('invalid authorization method')).toBe('coworkErrorOAuthInvalid');
});

test('auth: provider names containing oauth are not enough to classify auth failure', () => {
  expect(classifyError('Unknown model: qwen-oauth/qwen3.6-plus')).toBe('coworkErrorModelNotFound');
});

test('auth: invalid parameter mentioning max_completion_tokens is not OAuth', () => {
  expect(classifyError('HTTP 400: InvalidParameter: max_completion_tokens [8192] must be greater than thinking_budget [8192]')).toBe('HTTP 400: InvalidParameter: max_completion_tokens [8192] must be greater than thinking_budget [8192]');
});

test('auth: engine reports provider key missing (not invalid)', () => {
  const rawError = 'FailoverError: No API key found for provider "企业AI工作台". Auth store: C:\\Users\\cy599\\AppData\\Roaming\\NextWorkDev\\openclaw\\state\\agents\\main\\agent\\auth-profiles.json (agentDir: C:\\Users\\cy599\\AppData\\Roaming\\NextWorkDev\\openclaw\\state\\agents\\main\\agent). Configure auth for this agent (openclaw agents add <id>) or copy only portable static auth profiles from the main agentDir.';
  expect(classifyError(rawError)).toBe('coworkErrorAuthMissing');
});

test('auth: provider model access denied', () => {
  expect(classifyError('403 您无权访问glm-x-preview。')).toBe('coworkErrorModelAccessDenied');
});

test('auth: auth scope maps to model access denied', () => {
  expect(classifyError('providerRuntimeFailureKind=auth_scope')).toBe('coworkErrorModelAccessDenied');
});

// The engine's "model not allowed: <provider>/<model>" verdict carries a Chinese
// provider name, so before this rule existed looksLikeLocalizedErrorCopy treated
// the whole line as already-localized copy and the raw English template reached
// the user (2026-09-21 report: "model not allowed: 企业AI工作台/qwen3.6-flash").
// It maps to ModelUnavailable (same copy as the model selector's inline hint),
// not to the permission-denied copy — the user asked for one wording, 09-22.
test('auth: engine model-not-allowed verdict maps to the unavailable-model copy', () => {
  expect(classifyError('model not allowed: 企业AI工作台/qwen3.6-flash')).toBe('coworkErrorModelUnavailable');
  expect(classifyError('Model not allowed: lobsterai-server/deepseek-v4-pro')).toBe('coworkErrorModelUnavailable');
});

// 引擎在准备模型期间发现插件世代（plugin generation）已被换掉，就拒掉这一轮
// （PreparedModelRuntimeOwnerNotPublishedError）。规则表原本不认识这句话，于是落进
// formatScheduledTaskLastError 的兜底「任务执行出错，请重试。如果问题持续出现，请检查
// 模型配置。」—— 用户被支去查模型配置，实际只需要重试。
// 2026-09-27 实机：定时任务「成语」21:04 中招（当时正在同步配置/重载引擎），任务详情页
// 只剩那句废话，用户连问三次「报错呢」「到底哪里干没了」。
test('lifecycle: superseded model runtime generation maps to the runtime-reload copy', () => {
  expect(
    classifyError(
      'prepared model runtime plugin generation was superseded for C:\\Users\\u\\openclaw-8.1\\state\\agents\\main\\agent',
    ),
  ).toBe('coworkErrorRuntimeReloaded');
  expect(classifyError('PreparedModelRuntimeOwnerNotPublishedError')).toBe('coworkErrorRuntimeReloaded');
});

// 应用（gateway）重启会打断正在跑的 cron run，引擎给的终态原文是
// `cron: job interrupted by gateway restart`。规则表原本不认识这句英文模板，
// 于是落进 resolveOpenClawRuntimeError 最后那道兜底，写成
// 「模型请求失败，请重试。如果问题持续出现，请查看技术详情或检查模型配置。」
// —— 重启和模型毫无关系，用户被支去查模型配置。
// 2026-09-27 23:25 实机：用户重启 app 装新包，正好打断一次手动触发的「科技早报」，
// 会话里出现「任务执行失败」+ 这条风马牛不相及的模型报错。
test('lifecycle: a run cut off by an app restart maps to the restart-interrupted copy', () => {
  expect(classifyError('cron: job interrupted by gateway restart')).toBe(
    'coworkErrorCronRunInterruptedByRestart',
  );
  // 引擎在不同出口会带/不带 `cron: ` 前缀，两种都要命中。
  expect(classifyError('job interrupted by gateway restart')).toBe(
    'coworkErrorCronRunInterruptedByRestart',
  );
  // 大小写与冠词不应改变结论。
  expect(classifyError('Job interrupted by a gateway restart')).toBe(
    'coworkErrorCronRunInterruptedByRestart',
  );
});

// 2026-12-01 测试反馈（诊断包 钉钉私聊 e9832650）：定时任务这一轮在 isolated agent
// 的**准备阶段**被引擎启动看门狗掐掉 —— 应用冷启动（网关 160 秒才 ready）后 2 分钟
// 手点「运行」，引擎正忙于启动尾段，60 秒没把 agent 建起来，**模型从未被调用**。
// 引擎原文是固定前缀（openclaw/src/cron/execution-error-constants.ts），这条此前
// 规则表一条都不认 → main 侧兜底分叉改写成 Unknown → 渲染侧 warning 不弹、turn
// 底部「任务执行失败」行与流内卡片并排两条。用户原话「为啥没有走 warning 报错，
// 一下冒出来两个报错」。
test('lifecycle: a run killed by the engine startup watchdog maps to the cron setup timeout copy', () => {
  // 两条引擎前缀（与引擎常量逐字对齐）。
  expect(classifyError('cron: isolated agent setup timed out before runner start')).toBe(
    'coworkErrorCronSetupTimeout',
  );
  expect(classifyError('cron: isolated agent run stalled before execution start')).toBe(
    'coworkErrorCronSetupTimeout',
  );
  // 引擎在 watchdog 路径上会追加阶段名（` (last phase: …)`），后缀不影响结论。
  expect(classifyError(
    'cron: isolated agent setup timed out before runner start (last phase: preparing)',
  )).toBe('coworkErrorCronSetupTimeout');
  expect(classifyError(
    'cron: isolated agent run stalled before execution start (last phase: context-engine)',
  )).toBe('coworkErrorCronSetupTimeout');
  // ⚠️ 刻意**不**认不带 `cron: ` 前缀的形态 —— 与上面 restart 那条「带/不带前缀都
  // 收」不同，别照抄过来。引擎常量本身含前缀，构造器（execution-errors.ts 的
  // setupTimeoutErrorMessage / preExecutionTimeoutErrorMessage）只会原样返回或在
  // 后面追加阶段名，不存在去前缀的出口；放宽只会在没有真实来源的情况下扩大抢答面。
  expect(classifyError('isolated agent setup timed out before runner start'))
    .toBe('isolated agent setup timed out before runner start');
});

// 2026-12-03 测试反馈（诊断包 钉钉私聊 e9832650 10:48）：定时任务归属的数字员工在前
// 一天被删除，到点连败 4 次后触发「自动更换模型重试」，第 5 次仍以同一句话失败 ——
// 引擎在调用模型之前就拒绝了这一轮，换模型救不了。这句此前规则表一条都不认，
// 落进兜底被改写成 Unknown，技术详情直透一串 agentId。
test('lifecycle: a run rejected because its owning agent was deleted maps to the agent-deleted copy', () => {
  // 引擎准入检查的固定措辞（run-receipt-store 的 assertCronRunReceiptCurrent）。
  expect(classifyError('cron job agent is unavailable: dc864719-943b-4aa4-8a84-78cb988ef9c8'))
    .toBe('coworkErrorCronAgentDeleted');
  // 大小写不应改变结论。
  expect(classifyError('Cron job agent is unavailable: main')).toBe('coworkErrorCronAgentDeleted');
  // ⚠️ 只认完整词组：单独的 `unavailable` 属于别的判据（模型/渠道不可用那几条），
  // 不能被这里抢走。
  expect(classifyError('This automation uses x/y but the local provider preflight failed at http://127.0.0.1:1/v1. The candidate is unavailable for this run'))
    .not.toBe('coworkErrorCronAgentDeleted');
});

// 上条的边界：这条规则只认「isolated agent + 准备阶段」的完整词组，不能把相邻的
// 超时 / 运行时判据抢过来 —— 那些各有各的 key 与处置（换模型 / 自动重跑 / 立刻报错）。
test('lifecycle: the cron setup timeout rule does not steal neighbouring timeout or runtime verdicts', () => {
  // 模型响应超时（BUG-004：同模型自动重跑靠它）。
  expect(classifyError('LLM request timed out')).toBe('coworkErrorModelResponseTimeout');
  expect(classifyError('LLM request failed.')).toBe('coworkErrorModelRequestFailed');
  // 插件世代被取代 —— 归 RuntimeReloaded（2026-12-02 起不再被 cron 出口挂起，
  // 立刻落报错条走 warning，见 isSelfHealingCronRunError）。
  expect(classifyError('prepared model runtime plugin generation was superseded'))
    .toBe('coworkErrorRuntimeReloaded');
  // 真正跑到墙钟上限的那条（引擎另一条常量）不归这条规则 —— 它靠「时长贴上限」
  // 判定（isScheduledTaskTimeoutFailure），classify 仍为 null（本文件的 classifyError
  // 包装对未命中返回原文，所以这里断言的是原文本身）。
  expect(classifyError('cron: job execution timed out')).toBe('cron: job execution timed out');
  expect(classifyError('cron: job execution timed out (last phase: main)'))
    .toBe('cron: job execution timed out (last phase: main)');
  // 重启打断仍是它自己的 key。
  expect(classifyError('cron: job interrupted by gateway restart'))
    .toBe('coworkErrorCronRunInterruptedByRestart');
  // 只是带 `timed out` / `stalled` 字样、不是引擎那两句固定措辞的，不被抢答。
  expect(classifyError('tool timed out after 30000ms')).toBe('tool timed out after 30000ms');
  expect(classifyError('The request stalled.')).toBe('The request stalled.');
});

// 操作者在界面上把定时任务停用了，引擎会中止在跑的那一轮，cron 终态原文是
// `Cron job disabled by operator.`。规则表原本不认识这句话（`disabled` / `operator`
// 两个词全表都不存在），于是落进 resolveOpenClawRuntimeError 最后那道兜底，写成
// 「模型请求失败。可以点『重试』把这条消息再发一次」—— 可用户刚**亲手**点了停用
// 开关，模型和网络都没事，「重试」更是没有对象（任务已经停了）。
// 2026-10-10 客户诊断包 b5cf3031 实机：15:45:42.472 界面埋点
// `lobsterai_scheduled_task_action` → 15:45:42.531 `cron.update`(enabled:false) →
// 15:45:42.566 会话里落的却是「模型请求失败」（messages.jsonl seq=442）。
//
// 归类到这里为的是拿到一个准确判据与一句对的文案 —— 2026-10-12 起 cron 路径上
// **照常渲染**它（此前当天短暂地静默结算过，被用户收回；见
// CoworkErrorI18nKey.CronRunDisabledByOperator 的注释）。
test('lifecycle: a run stopped by the operator disabling the job maps to its own key', () => {
  expect(classifyError('Cron job disabled by operator.')).toBe(
    'coworkErrorCronRunDisabledByOperator',
  );
  // 结尾句点与大小写不应改变结论。
  expect(classifyError('Cron job disabled by operator')).toBe(
    'coworkErrorCronRunDisabledByOperator',
  );
  expect(classifyError('disabled by operator')).toBe('coworkErrorCronRunDisabledByOperator');
});

// 定时任务「这一轮压根没跑」：引擎在发起模型调用之前先探活本地模型代理
// （`http://127.0.0.1:47880/v1/models`，2.5 秒超时），探不通就放弃这一轮，终态是
// `status:"skipped"` **外加**一段完整原因。规则表原本一个词都不认这段文本，它经
// resolveOpenClawRuntimeError 落到 ModelRequestFailed（「模型请求失败…检查模型配置」）
// —— 模型、账号、余额全都没问题（2026-10-13 客户机实证：同一份日志里 47880 的
// `POST /v1/chat/completions` 全程正常，失败的是引擎自己的计时器）。
test('cron: a run dropped by the local provider preflight maps to its own key', () => {
  // 客户机 2026-10-13 15:00:00.732 逐字。
  const raw =
    '[cron:69e0512b-373b-4698-9a3d-4542fce4a839] This automation uses '
    + 'lobsterai-server/kimi-k2.5 but the local provider preflight failed at '
    + 'http://127.0.0.1:47880/v1. The candidate is unavailable for this run; OpenClaw '
    + 'will retry its provider preflight on a later scheduled run. Last error: Local '
    + 'provider preflight exceeded its configured 2500ms deadline | request timed out';
  expect(classifyError(raw)).toBe('coworkErrorCronModelPreflightSkipped');
  // 引擎换过措辞（旧形的主语是 `Agent cron job uses ...`），特征词组那一头也要认。
  expect(
    classifyError(
      'Agent cron job uses ollama/qwen3:32b but the local provider preflight failed at http://127.0.0.1:11434.',
    ),
  ).toBe('coworkErrorCronModelPreflightSkipped');
});

// 反证：这条规则靠 `preflight` 这个固定主语立足，不能靠 `unavailable` / `timed out`
// 这类宽词 —— 否则会把「模型下架」和「限流」两族抢过来，用户被指去等下一次调度，
// 而这两件事该做的动作完全不同（重新选模型 / 稍后重发）。
test('cron: the preflight rule only claims text that names a provider preflight', () => {
  expect(classifyError('model not allowed: lobsterai-server/qwen3.6-flash')).toBe(
    'coworkErrorModelUnavailable',
  );
  expect(classifyError('HTTP 429 too many requests')).not.toBe('coworkErrorCronModelPreflightSkipped');
});

// 反证：这条新规则不能把「重启打断」抢走。两者是两回事 —— 前者是用户亲手暂停
// 任务（引擎中止在跑的那一轮），后者是应用重启打断了任务（没有任何东西会替用户
// 补跑）。
// 抢错了，用户重启 app 打断的任务会既没结果也不报错。
test('lifecycle: the operator-disabled rule does not swallow the restart-interrupted copy', () => {
  expect(classifyError('cron: job interrupted by gateway restart')).toBe(
    'coworkErrorCronRunInterruptedByRestart',
  );
  expect(classifyError('job interrupted by gateway restart')).toBe(
    'coworkErrorCronRunInterruptedByRestart',
  );
});

// 反证：新规则只吃「restart 打断任务」这一句，不能把已有的 restart 家族抢走。
// `service restart` 与 `draining restart` 各有自己的文案，且出现得更频繁。
test('lifecycle: the restart-interrupted rule does not swallow the other restart copy', () => {
  expect(classifyError('OpenClaw service restart detected')).toBe('coworkErrorServiceRestart');
  expect(classifyError('gateway is draining before restart')).toBe('coworkErrorGatewayDraining');
});

// 2026-10-12：操作者删除任务 / 直接取消某次运行时，正在跑的那一轮被引擎中止。引擎
// 有两条原文（`Cron job removed by operator.` 来自 active-jobs.ts 的删除路径，
// `Cancelled by operator.` 是 active-run-cancellation.ts 的默认兜底原因）。两者在表里
// 一个词都认不出来，整条落到「任务执行出错。可以点『重试』」—— 可这是用户自己的动作，
// 而那一轮已经不跑了，重试没有对象。与暂停那条（CronRunDisabledByOperator）一起，
// 让对话侧和定时任务详情页说同一句话。
test('lifecycle: a run cancelled by the operator maps to its own key', () => {
  expect(classifyError('Cron job removed by operator.')).toBe('coworkErrorCronRunCancelledByOperator');
  expect(classifyError('cron job removed by operator')).toBe('coworkErrorCronRunCancelledByOperator');
  expect(classifyError('Cancelled by operator.')).toBe('coworkErrorCronRunCancelledByOperator');
  expect(classifyError('agent run cancelled by operator')).toBe('coworkErrorCronRunCancelledByOperator');
});

// 反证：删任务那条不能把「暂停」抢走 —— 两者是两句话（「任务已暂停，正在执行的本次
// 运行已取消。」vs「本次运行已取消。」），合并了定时任务详情页与对话侧就又对不上。
test('lifecycle: the operator-cancelled rule does not swallow the operator-disabled copy', () => {
  expect(classifyError('Cron job disabled by operator.')).toBe('coworkErrorCronRunDisabledByOperator');
  // 反过来，「重启打断」也不该被这条吃掉。
  expect(classifyError('cron: job interrupted by gateway restart')).toBe(
    'coworkErrorCronRunInterruptedByRestart',
  );
});

// ==================== Billing errors ====================

test('billing: DeepSeek insufficient_balance', () => {
  expect(classifyError('insufficient_balance: Your account does not have enough balance')).toBe('coworkErrorInsufficientBalance');
});

// 2026-10-19 翻案：这两句原先登记成欠费，后端口径是「这块就是 429」。裸
// `insufficient_quota` 是 OpenAI 的 HTTP 429 错误类型，说的是上游渠道这一档的请求
// 额度超了，不是用户账户没钱 —— 现场账号余额 34,166.53，界面却说「请管理员充值」。
// 详见 coworkErrorClassify 里那条 OpenAI 429 规则的注释。
test('rate: OpenAI insufficient_quota is a 429, not a balance problem', () => {
  expect(classifyError(
    'You exceeded your current quota, please check your plan and billing details. insufficient_quota',
  )).toBe('coworkErrorRateLimit');
  expect(classifyError(
    '⚠ You exceeded your current quota, please check your plan and billing details. '
      + 'For details, see: https://example.com/docs/errors',
  )).toBe('coworkErrorRateLimit');
  expect(classifyError('insufficient_quota')).toBe('coworkErrorRateLimit');
  // 反证：真欠费的口径一个都不许被这条抢走。
  expect(classifyError('insufficient_user_quota')).toBe('coworkErrorInsufficientBalance');
  expect(classifyError('用户额度不足, 剩余额度: ¥0.000000')).toBe('coworkErrorInsufficientBalance');
  expect(classifyError('insufficient balance')).toBe('coworkErrorInsufficientBalance');
  // 定时任务侧同一条证据源：429 不再是欠费证据，才放得过「自动换模型」那道闸。
  expect(isLobsterAIQuotaExhaustedError('insufficient_quota')).toBe(false);
  expect(isLobsterAIQuotaExhaustedError('insufficient_user_quota')).toBe(true);
});

test('billing: LobsterAI free quota exhausted', () => {
  expect(classifyError('免费额度已用完，请升级套餐')).toBe('coworkErrorQuotaExhausted');
});

test('billing: LobsterAI daily free quota code exhausted', () => {
  expect(classifyError('{"error":{"message":"今日免费额度已用完","code":40200}}')).toBe('coworkErrorQuotaExhausted');
});

test('billing: LobsterAI free quota code exhausted', () => {
  expect(classifyError('{"error":{"message":"免费额度已用完，请升级套餐","code":40201}}')).toBe('coworkErrorQuotaExhausted');
});

test('billing: LobsterAI monthly credits exhausted', () => {
  expect(classifyError('本月积分已用完')).toBe('coworkErrorQuotaExhausted');
});

test('billing: LobsterAI monthly quota JSON payload', () => {
  expect(classifyError('{"type":"error","error":{"type":"proxy_error","message":"本月积分已用完","code":40202}}')).toBe('coworkErrorQuotaExhausted');
});

test('billing: detects LobsterAI quota exhausted for proxy helpers', () => {
  expect(isLobsterAIQuotaExhaustedError('monthly credits exhausted')).toBe(true);
  expect(isLobsterAIQuotaExhaustedError('Request failed with status 402')).toBe(false);
});

test('billing: OpenRouter insufficient credits', () => {
  expect(classifyError('insufficient credits')).toBe('coworkErrorInsufficientBalance');
});

test('billing: Qwen Arrearage', () => {
  expect(classifyError('Arrearage')).toBe('coworkErrorInsufficientBalance');
});

test('billing: StepFun 余额不足', () => {
  expect(classifyError('账户余额不足，请充值后重试')).toBe('coworkErrorInsufficientBalance');
});

test('billing: HTTP 402', () => {
  expect(classifyError('Request failed with status 402')).toBe('coworkErrorInsufficientBalance');
});

test('billing: 企业AI工作台 预扣费额度失败 (403 + Chinese balance text)', () => {
  expect(classifyError('403预扣费额度失败，用户剩余额度：￥0.117648，需要预扣费'))
    .toBe('coworkErrorInsufficientBalance');
});

test('billing: 额度失败 without HTTP code', () => {
  expect(classifyError('预扣费额度失败，用户剩余额度：￥0.000000')).toBe('coworkErrorInsufficientBalance');
});

// ⚠️ 回归闸（2026-10-12 客户机，测试提的「关掉模型后报余额不足」）：**余额够别的、
// 只是不够这一轮**的预扣费拒绝。上游对「真没钱」和「不够这轮」回同一段话术，给用户的
// 动作却完全相反（充值 vs 换模型），所以判据只能是两个金额的**数值比较**。三条真实
// 原文都出自同一次故障的三个任务（main-2026-10-12.log 的 job 5ae2d03a / e063ea24）。
test('billing: pre-deduction short of this run\'s budget is NOT "please top up"', () => {
  expect(classifyError('HTTP 403: 预扣费额度失败, 用户剩余额度: ¥5.558049, 需要预扣费额度: ¥7.216267'))
    .toBe('coworkErrorInsufficientBalanceForModelCost');
  expect(classifyError('HTTP 403: 预扣费额度失败, 用户剩余额度: ¥3.732524, 需要预扣费额度: ¥3.905735'))
    .toBe('coworkErrorInsufficientBalanceForModelCost');
  // 全角金额与冒号也要认（上游两种都发过）。
  expect(classifyError('预扣费额度失败，用户剩余额度：￥2.839348，需要预扣费额度：￥3.905735'))
    .toBe('coworkErrorInsufficientBalanceForModelCost');
});

// 反证：同一句话在「余额换哪个档都跑不动」时**不能**改判 —— 那正是把用户支去换模型、
// 而他换哪个都失败的误报形态。判据看金额比较结果，不看字样。
test('billing: pre-deduction stays "top up" when no cheaper model could run either', () => {
  // 余额 0：真的没钱。
  expect(classifyError('预扣费额度失败，用户剩余额度：￥0.000000'))
    .toBe('coworkErrorInsufficientBalance');
  // 余额非零但极小（￥0.117648）：便宜的档预扣也要 ¥3.9，照样跑不动，仍该指去充值。
  expect(classifyError('403预扣费额度失败，用户剩余额度：￥0.117648，需要预扣费'))
    .toBe('coworkErrorInsufficientBalance');
  // 等价边界：剩余 == 需要。上游不会拒这种，真收到也不该说成「换模型能解决」。
  expect(classifyError('预扣费额度失败, 剩余额度: ¥7.216267, 需要预扣费额度: ¥7.216267'))
    .toBe('coworkErrorInsufficientBalance');
});

// ⚠️ 回归闸（2026-10-10 诊断包 c4de398a）：**有余额却被报「余额不足」**的那次误报。
// 引擎原文里的 `auth/billing failure` 会被下面 billing 规则的裸词 `billing` 命中，
// 所以 ProviderCooldown 规则一旦被挪到 billing 规则后面，这条立刻复发。上游
// `ec08d9193`（PR #2688）同名 key + 同形规则，两种措辞都要认。原文里**没有**任何
// 余额/额度字样，因此不存在「把真欠费抢过来」的反向风险（同组反证见 billing 各条）。
test('billing: provider credential cooldown is NOT reported as insufficient balance', () => {
  const engineText =
    'Inline API key for provider "lobsterai-server" is temporarily disabled after a provider auth/billing failure. Retry after about 297 minutes, or switch to a different auth profile/API key.';
  expect(classifyError(engineText)).toBe('coworkErrorProviderCooldown');
  // 措辞变体：`billing/auth` 倒序、句首小写、provider 名不同，都不能改判。
  expect(
    classifyError(
      'inline api key for provider "some-other" is temporarily disabled after a provider billing/auth failure',
    ),
  ).toBe('coworkErrorProviderCooldown');
  // 固定尾句单独出现（引擎另有出口只带这一半）。
  expect(classifyError('Switch to a different auth profile/API key.')).toBe('coworkErrorProviderCooldown');
});

// ==================== Input too long ====================

test('input: context length exceeded', () => {
  expect(classifyError("This model's maximum context length is 8192 tokens. context length exceeded")).toBe('coworkErrorInputTooLong');
});

test('input: input too long', () => {
  expect(classifyError('input too long, please reduce your input')).toBe('coworkErrorInputTooLong');
});

test('input: Qwen Range of input length', () => {
  expect(classifyError('Range of input length should be [1, 6000]')).toBe('coworkErrorInputTooLong');
});

test('input: HTTP 413', () => {
  expect(classifyError('Request failed with status 413')).toBe('coworkErrorInputTooLong');
});

test('input: payload too large', () => {
  expect(classifyError('payload too large')).toBe('coworkErrorInputTooLong');
});

test('input: max_tokens', () => {
  expect(classifyError('max_tokens exceeded')).toBe('coworkErrorInputTooLong');
});

// ==================== Context overflow / auto-compaction ====================
//
// 现场是 2026-10-12 客户诊断包 698a3a45（会话「以我上传的素材为唯一数据来源…」）：
// 引擎 stderr 落 `Auto-compaction failed (Context overflow: prompt too large for the
// model (precheck).)`，chat.error 终态落下面第一句。本表原先一条规则都不认，
// 整组落到兜底 ModelRequestFailed —— 错误条因此**一次都不弹**
//（`[Renderer][CoworkError] 错误条未弹（引擎未给出可识别原因）`），
// 用户读到的是「模型请求失败，可以点重试」。见 CoworkErrorI18nKey.ContextOverflow。

test('context overflow: chat.error 终态原文（诊断包 698a3a45）', () => {
  expect(classifyError(
    '⚠️ Auto-compaction could not recover this turn. I kept this conversation mapped to the '
    + 'current session. Please try again, use /compact, or use /new to start a fresh session.'
    + '\n\nTry starting a fresh session or using a model with a larger context window.',
  )).toBe('coworkErrorContextOverflow');
});

test('context overflow: 引擎 stderr 形态', () => {
  expect(classifyError('Auto-compaction failed (Context overflow: prompt too large for the model (precheck).)'))
    .toBe('coworkErrorContextOverflow');
});

test('context overflow: 引擎 refusal 模板（原先落 InputTooLong）', () => {
  expect(classifyError('Context overflow: this conversation is too large for the model.'))
    .toBe('coworkErrorContextOverflow');
});

// 新规则**不能**吃掉 InputTooLong 那族的既有语义：那些说的是「这次发出去的东西太大」，
// 缩一缩再发就行，动作与上下文溢出相反（见 CoworkErrorI18nKey.ContextOverflow 注释）。
test('context overflow: 不抢 InputTooLong 的既有判据', () => {
  expect(classifyError("This model's maximum context length is 8192 tokens. context length exceeded"))
    .toBe('coworkErrorInputTooLong');
  expect(classifyError('payload too large')).toBe('coworkErrorInputTooLong');
  expect(classifyError('Request failed with status 413')).toBe('coworkErrorInputTooLong');
});

// ==================== PDF ====================

test('pdf: could not process pdf', () => {
  expect(classifyError('Could not process PDF file')).toBe('coworkErrorCouldNotProcessPdf');
});

// ==================== Model not found ====================

test('model: model not found', () => {
  expect(classifyError('model not found: gpt-5')).toBe('coworkErrorModelNotFound');
});

test('model: Qwen Model not exist', () => {
  expect(classifyError('Model not exist')).toBe('coworkErrorModelNotFound');
});

test('model: Ollama model xxx not found', () => {
  expect(classifyError("model 'llama3' not found")).toBe('coworkErrorModelNotFound');
});

// ==================== Gateway / connection ====================

test('gateway: chat send payload too large', () => {
  expect(classifyError('chat.send payload too large: estimated 38128542 bytes exceeds safe limit 30932992 bytes')).toBe('coworkErrorMessageTooLarge');
});

test('gateway: max payload exceeded', () => {
  expect(classifyError('[ws] error conn=abc remote=127.0.0.1: Max payload size exceeded')).toBe('coworkErrorMessageTooLarge');
});

test('gateway: websocket 1009 close', () => {
  expect(classifyError('gateway closed (1009):')).toBe('coworkErrorMessageTooLarge');
});

test('gateway: message too big', () => {
  expect(classifyError('WebSocket message too big')).toBe('coworkErrorMessageTooLarge');
});

test('gateway: disconnect', () => {
  expect(classifyError('gateway disconnected unexpectedly')).toBe('coworkErrorGatewayDisconnected');
});

test('gateway: client disconnected', () => {
  expect(classifyError('client disconnected')).toBe('coworkErrorGatewayDisconnected');
});

test('gateway: engine client rejects requests synchronously when the socket is not open', () => {
  // 引擎 `client-*.js` 在 `!socket?.isOpen()` 时同步返回的那一句原文。
  // 2026-10-31 诊断包 bcbe9a26：容忍式断连窗口内 sessions.patch 撞上它，
  // 旧规则（只认 "disconnect"/"disconnected"）匹配不上 "not connected"，
  // 一路漏到兜底 → 界面说「模型请求失败。可以点「重试」…」却没有错误条。
  expect(classifyError('gateway not connected')).toBe('coworkErrorGatewayDisconnected');
  expect(classifyError('OpenClaw gateway client is not connected'))
    .toBe('coworkErrorGatewayDisconnected');
});

test('gateway: WS client rejects in-flight requests when it is stopped mid-restart', () => {
  // 引擎 WS 客户端在 stop() 时对在飞 request 回的裸文案。2026-10-30 诊断包
  // 66cc660f（NextWorkTest 3.0.0）：deferred 硬重启的 SIGTERM 拆客户端时，用户
  // 那轮的 sessions.patch 撞上这句；旧规则（"not connected"/"disconnected"）
  // 都匹配不上 "stopped"，漏到兜底 ModelRequestFailed —— 错误条不弹
  // （renderer 日志 `错误条未弹（引擎未给出可识别原因） filtered=1`），用户只看到
  // 「任务执行失败」。适配器侧 settleTolerantReady/gatewayReadyReject 的长变体
  // （"OpenClaw gateway client stopped before handshake completed."）是同一出口
  // 的前后缀，一并覆盖。
  expect(classifyError('gateway client stopped')).toBe('coworkErrorGatewayDisconnected');
  expect(classifyError('OpenClaw gateway client stopped before handshake completed.'))
    .toBe('coworkErrorGatewayDisconnected');
  expect(classifyError('OpenClaw gateway client stopped before reconnecting.'))
    .toBe('coworkErrorGatewayDisconnected');
});

test('gateway: pre-engine connect timeout during slow gateway startup', () => {
  // 2026-11-17 报障定案（诊断包 870cb238，会话「生成一份关于保护环境的md」）：
  // turn 起跑段 ws 客户端 90s 握手超时 —— 网关慢启动窗口（该机实测 5.5 分钟才
  // ready），请求从未到达引擎。这句原文此前谁都不认（disconnect/stopped/
  // not connected 各差一两个词）→ 漏到兜底 ModelRequestFailed → UNNAMED_CAUSE
  // → 渲染侧错误条不弹，用户看到「发了消息、没有任何返回」的空跑。归到专属
  // key（GatewayConnectTimeout）后：主进程据此就地重试一轮，仍失败才落库带
  // errorKey 弹 warning。
  expect(classifyError('OpenClaw gateway client connect timeout after 90000ms.'))
    .toBe('coworkErrorGatewayConnectTimeout');
  expect(classifyError('OpenClaw gateway client connect timeout after 60000ms.'))
    .toBe('coworkErrorGatewayConnectTimeout');
  // 与 disconnect 族互不抢答：这句话里没有 disconnect/stopped/not connected。
  expect(classifyError('gateway client connect timeout'))
    .toBe('coworkErrorGatewayConnectTimeout');
});

test('gateway: oversized active transcript has a dedicated recovery message', () => {
  expect(classifyError(
    'OPENCLAW_ACTIVE_TRANSCRIPT_OVERSIZED: active OpenClaw transcript is 70000000 bytes',
  )).toBe('coworkErrorTranscriptOversized');
});

/**
 * 2026-10-29 线上现场（诊断包 c61c1563）：13 页 PPT 逐页 2K 出图把上下文顶到
 * 110 万 token，mid-turn 预检判溢出 → `truncate_tool_results_only` 在持久化侧
 * 无事可做（truncatedCount=0）→ early recovery 仍重试 → 引擎没打 owned 标记
 * ⇒ dispatch 不等投影 ⇒ 抛 `Session transcript projection is rebuilding: <id>`
 * ⇒ 客户端落兜底「模型请求失败…」，用户被支去查模型配置。
 */
test('gateway: transcript projection rebuild is retryable, not a model failure', () => {
  expect(classifyError(
    'Session transcript projection is rebuilding: f10bc7fa-8271-4c72-9792-edfea15246b9',
  )).toBe('coworkErrorTranscriptProjectionRebuilding');
  // 引擎的另两种措辞也要认得出，别只认死一种。
  expect(classifyError('transcript projection rebuild in progress'))
    .toBe('coworkErrorTranscriptProjectionRebuilding');
  // 不许抢答「历史记录过大」那一类：两者动作相反（等几秒重试 vs 新建任务）。
  expect(classifyError(
    'OPENCLAW_ACTIVE_TRANSCRIPT_OVERSIZED: active OpenClaw transcript is 70000000 bytes',
  )).toBe('coworkErrorTranscriptOversized');
});

test('gateway: heap OOM is not classified as a generic disconnect', () => {
  expect(classifyError(
    'OpenClaw gateway failed: gatewayFailureKind=heap_out_of_memory; code=134',
  )).toBe('coworkErrorGatewayHeapOutOfMemory');
});

test('gateway: session patch timeout before send', () => {
  expect(classifyError('gateway request timeout for sessions.patch')).toBe('coworkGatewaySessionSyncTimeout');
});

test('gateway: service restart', () => {
  expect(classifyError('service restart in progress')).toBe('coworkErrorServiceRestart');
});

test('gateway: planned hard-restart turn settlement copy classifies as service restart', () => {
  // 2026-11-19 修复（诊断包 8b2fcae9）：config-sync 硬重启杀轮的落卡文案
  // 必须归 ServiceRestart（「AI 引擎正在重启，请稍后重试。」），不再谎报连接中断。
  expect(classifyError('OpenClaw gateway service restart (config update)'))
    .toBe('coworkErrorServiceRestart');
});

test('gateway: draining', () => {
  expect(classifyError('gateway draining for restart')).toBe('coworkErrorGatewayDraining');
});

test('tool: write validation missing path', () => {
  expect(classifyError('Validation failed for tool "write": - path: must have required properties path')).toBe('coworkErrorFileWriteFailed');
});

test('tool: write target directory missing', () => {
  expect(classifyError('Write failed: ENOENT: no such file or directory, open C:\\Users\\25512\\NextWork\\project\\index.html')).toBe('coworkErrorFileWriteFailed');
});

test('gateway: engine session transcript lock maps to the in-progress copy', () => {
  expect(classifyError('⚠️ Agent failed before reply: session file locked (timeout 60000ms): pid=47378 alive=true')).toBe('coworkErrorSessionFileLocked');
});

// ==================== Content moderation ====================

test('content: Qwen DataInspectionFailed', () => {
  expect(classifyError('DataInspectionFailed')).toBe('coworkErrorContentFiltered');
});

test('content: provider refusal template', () => {
  expect(classifyError('status_code=400, 很抱歉，关于这个问题我无法提供相应的信息。如果您有其他问题，我将很愿意为您回答。')).toBe('coworkErrorContentFiltered');
});

test('content: content filter', () => {
  expect(classifyError('content filter triggered')).toBe('coworkErrorContentFiltered');
});

test('content: 审核未通过', () => {
  expect(classifyError('审核未通过')).toBe('coworkErrorContentFiltered');
});

test('content: StepFun HTTP 451', () => {
  expect(classifyError('Request failed with status 451')).toBe('coworkErrorContentFiltered');
});

test('content: inappropriate content', () => {
  expect(classifyError('inappropriate content detected')).toBe('coworkErrorContentFiltered');
});

test('content: sensitive topic and blocked output', () => {
  expect(classifyError('内容包含敏感词，安全审核拦截')).toBe('coworkErrorContentFiltered');
  expect(classifyError('provider rejected output: content blocked by safety policy')).toBe('coworkErrorContentFiltered');
});

test('content: schema errors are not treated as moderation failures', () => {
  expect(classifyError('LLM request failed: provider rejected the request schema or tool payload.')).toBe(
    'coworkErrorRequestParameterInvalid',
  );
});

// ==================== Provider request compatibility ====================

test('provider request: multimodal attachment download failed', () => {
  expect(classifyError('status_code=400, InvalidParameter: Failed to download multimodal content')).toBe('coworkErrorMultimodalContentUnavailable');
});

test('provider request: resource not found', () => {
  expect(classifyError('status_code=404, the requested resource could not be found')).toBe('coworkErrorResourceUnavailable');
});

test('provider request: invalid null content parameter', () => {
  expect(classifyError("status_code=400, Invalid value for 'content': expected a string, got null.")).toBe('coworkErrorRequestParameterInvalid');
});

test('provider request: unsupported image parameter', () => {
  expect(classifyError("status_code=400, Unknown parameter: 'image'.")).toBe('coworkErrorImageInputNotSupported');
});

test('provider request: unsupported or deprecated model parameters', () => {
  expect(classifyError("Unsupported value: 'temperature' does not support 0.1 with this model.")).toBe('coworkErrorModelParameterUnsupported');
  expect(classifyError('`top_p` is deprecated for this model.')).toBe('coworkErrorModelParameterUnsupported');
  expect(classifyError('`temperature` is deprecated for this model.')).toBe('coworkErrorModelParameterUnsupported');
});

test('provider request: incompatible tool calling', () => {
  expect(classifyError("'name' is a required property - 'tools.demo.function'")).toBe('coworkErrorToolCallingUnsupported');
  expect(classifyError('The parameter tools.type specified in the request are not valid: invalid value: web_search, value must be function.')).toBe('coworkErrorToolCallingUnsupported');
});

test('provider request: incompatible API mode', () => {
  expect(classifyError('Function tools with reasoning_effort are not supported for gpt-5.6-sol in /v1/chat/completions. Please use /v1/responses instead.')).toBe('coworkErrorApiModeUnsupported');
});

test('provider request: invalid encrypted conversation content', () => {
  expect(classifyError('The encrypted content for item rs_x could not be verified. Reason: Encrypted content could not be decrypted or parsed.')).toBe('coworkErrorConversationContentInvalid');
});

// ==================== Rate limit ====================

test('rate: HTTP 429', () => {
  expect(classifyError('Request failed with status 429')).toBe('coworkErrorRateLimit');
});

test('rate: rate_limit', () => {
  expect(classifyError('rate_limit exceeded')).toBe('coworkErrorRateLimit');
});

test('rate: too many requests', () => {
  expect(classifyError('Too many requests, please slow down')).toBe('coworkErrorRateLimit');
});

test('capacity: Anthropic overloaded', () => {
  expect(classifyError('overloaded_error: Overloaded')).toBe('coworkErrorModelOverloaded');
});

test('capacity: Qwen inner 503 system-capacity throttle wins over too-many-requests wording', () => {
  expect(classifyError(
    '<503> InternalError.Algo: An error occurred in model serving, error message is: '
      + '[Too many requests. Your requests are being throttled due to system capacity limits. Please try again later.]',
  )).toBe('coworkErrorModelOverloaded');
});

test('rate: Gemini RESOURCE_EXHAUSTED', () => {
  expect(classifyError('RESOURCE_EXHAUSTED: quota exceeded')).toBe('coworkErrorRateLimit');
});

test('rate: upstream TPM throttle keeps its rate-limit classification', () => {
  // 2026-10-09 反馈包「更新下数据看板sheet数据」会话 0c866609 实证。引擎那边的
  // message-patterns 表认 `\btpm\b`，判成限流后又把上游原文（NewAPI 自带 `⚠️ ⚠️ `
  // 前缀）拼上自己的 `⚠️ ` 透出来，本表原先四种措辞一个都不认，于是把一条限流
  // 降级成「模型请求失败。可以点「重试」…」—— 而 TPM 超限时立刻重试必然再撞。
  expect(classifyError(
    '⚠️ ⚠️ ⚠️ TPM (Tokens Per Minute) limit is exceeded for model: deepseek-v4-pro-0813',
  )).toBe('coworkErrorRateLimit');
  expect(classifyError('tokens per minute limit exceeded')).toBe('coworkErrorRateLimit');
  expect(classifyError('tokens per day limit exceeded')).toBe('coworkErrorRateLimit');
});

// ==================== Model response timeouts ====================

test('model response timeout: OpenClaw idle timeout', () => {
  expect(classifyError('LLM idle timeout (330s): no response from model'))
    .toBe('coworkErrorModelResponseTimeout');
});

test('model response timeout: OpenClaw request timeout', () => {
  expect(classifyError('LLM request timed out.')).toBe('coworkErrorModelResponseTimeout');
});

// ==================== Network errors ====================

test('network: ECONNREFUSED', () => {
  expect(classifyError('connect ECONNREFUSED 127.0.0.1:443')).toBe('coworkErrorNetworkError');
});

test('network: ENOTFOUND', () => {
  expect(classifyError('getaddrinfo ENOTFOUND api.example.com')).toBe('coworkErrorNetworkError');
});

test('network: ETIMEDOUT', () => {
  expect(classifyError('connect ETIMEDOUT 1.2.3.4:443')).toBe('coworkErrorNetworkError');
});

test('network: could not connect', () => {
  expect(classifyError('could not connect to server')).toBe('coworkErrorNetworkError');
});

test('network: MiniMax undici fetch connect timeout', () => {
  expect(classifyError(
    '[provider-transport-fetch] [model-fetch] error provider=minimax api=openai-completions '
    + 'model=MiniMax-M2.7 elapsedMs=10552 name=TypeError code=undefined '
    + 'causeName=ConnectTimeoutError causeCode=UND_ERR_CONNECT_TIMEOUT message=fetch failed',
  )).toBe('coworkErrorNetworkError');
});

test('network: provider network request failed', () => {
  expect(classifyError('Network request failed while calling provider')).toBe('coworkErrorNetworkError');
});

test('network: socket hang up', () => {
  expect(classifyError('request failed: socket hang up')).toBe('coworkErrorNetworkError');
});

test('network: 本机断网经 proxy 出口带上了原始码', () => {
  // 引擎把 proxy 的 message 抄成 `HTTP 502: <message>`，而 proxy 现在会把 Chromium
  // 的原始码缀在 message 尾巴上（原先只放进结构化 code 字段，引擎不透传）。
  // 少了这段后缀，这条就只剩裸 `502`，会被下面 ServerError 的 \b50[023]\b 抢走
  // —— 说成「服务端出现错误，请稍后重试。」，把用户送去怀疑后端。
  // 现场：2026-10-19 客户诊断包 992153c9，机器睡眠 39 分钟唤醒后网卡未恢复。
  expect(classifyError('HTTP 502: Token proxy upstream error: ERR_INTERNET_DISCONNECTED'))
    .toBe('coworkErrorNetworkError');
  expect(classifyError('HTTP 502: Token proxy upstream error: ERR_NETWORK_CHANGED'))
    .toBe('coworkErrorNetworkError');
});

test('network: 整机断网时 Chromium 先报的是 DNS 解析失败', () => {
  // 断网测试现场（2026-10-23 诊断包 b2b0956d）：网卡还在、只是解析不出去，Chromium
  // 在 TCP/TLS 之前就吐 `ERR_NAME_NOT_RESOLVED`，比 ERR_INTERNET_DISCONNECTED 更常见。
  // 上面那条 2026-10-19 的用例补了两个码却漏了这一个，同一类失败换个码就重新被
  // 下面 ServerError 的 \b50[023]\b 抢走 —— 断网被说成「服务端出现错误」，用户和
  // 对接方一起跑去查后端。这里锁住「带 HTTP 5xx 前缀也照样认成网络」这一形态。
  expect(classifyError('HTTP 503: Token proxy upstream error: ERR_NAME_NOT_RESOLVED'))
    .toBe('coworkErrorNetworkError');
  // 裸码与 Chromium 的 `net::` 前缀形态同样要认（客户端侧其它链路会直接透传）。
  expect(classifyError('net::ERR_NAME_NOT_RESOLVED')).toBe('coworkErrorNetworkError');
});

/**
 * 确定性链路码（2026-10-28 加，供断网闸门与错误文案优先级使用）。
 *
 * 与上面那张 `UNAVAILABLE_NETWORK_CODE_PATTERN` 是**两个集合、用途不同**：那张宽表
 * 决定「这条失败该说成什么」，本函数决定「这条路是不是确定不通」（据此不再重试 /
 * 不再换模型）。所以 `ECONNREFUSED` 这类「可能是上游自己挂了」的码必须留在外面。
 */
test('isDeterministicLinkFailureCode: 只认 DNS / 无链路 / 路由不可达这一小撮', () => {
  for (const text of [
    'HTTP 503: Token proxy upstream error: ERR_NAME_NOT_RESOLVED',
    'net::ERR_NAME_NOT_RESOLVED',
    'getaddrinfo ENOTFOUND model-api-test.maas.com.cn',
    'EAI_AGAIN',
    'net::ERR_INTERNET_DISCONNECTED',
    'net::ERR_NETWORK_CHANGED',
    'connect ENETUNREACH 1.2.3.4:443',
    'connect EHOSTUNREACH 1.2.3.4:443',
    'net::ERR_ADDRESS_UNREACHABLE',
  ]) {
    expect(isDeterministicLinkFailureCode(text)).toBe(true);
  }
  // 「连上了、然后出问题」—— 上游那台机器自己挂了 / 正在重启也会是这个形态，
  // 重试有效（1009 那次 `503 无可用渠道` 就是这么自愈的），不能拿来判死。
  for (const text of [
    'connect ECONNREFUSED 127.0.0.1:443',
    'ECONNRESET',
    'request timed out (ETIMEDOUT)',
    'undici UND_ERR_CONNECT_TIMEOUT',
    'HTTP 502 Bad Gateway',
    '',
  ]) {
    expect(isDeterministicLinkFailureCode(text)).toBe(false);
  }
  expect(isDeterministicLinkFailureCode(null)).toBe(false);
  expect(isDeterministicLinkFailureCode(undefined)).toBe(false);
});

// ==================== Server errors ====================
test('server: internal server error', () => {
  expect(classifyError('Internal Server Error')).toBe('coworkErrorServerError');
});

test('server: bad gateway', () => {
  expect(classifyError('Bad Gateway')).toBe('coworkErrorServerError');
});

test('server: HTTP 500', () => {
  expect(classifyError('Request failed with status 500')).toBe('coworkErrorServerError');
});

test('server: HTTP 502', () => {
  expect(classifyError('Request failed with status 502')).toBe('coworkErrorServerError');
});

test('server: HTTP 503', () => {
  expect(classifyError('Request failed with status 503')).toBe('coworkErrorServerError');
});

// ==================== OpenClaw "LLM request failed" family ====================

test('llm request failed: transport causes map to network copy', () => {
  for (const message of [
    'LLM request failed: connection refused by the provider endpoint.',
    'LLM request failed: network connection was interrupted.',
    'LLM request failed: network connection error.',
    'LLM request failed: provider reported a network error.',
    'LLM request failed: DNS lookup for the provider endpoint failed.',
    'LLM request failed: the provider endpoint is unreachable from this host.',
    'LLM request failed: proxy or tunnel configuration blocked the provider request.',
    'LLM request failed: TLS certificate validation rejected the provider endpoint.',
  ]) {
    expect(classifyError(message)).toBe('coworkErrorNetworkError');
  }
});

test('llm request failed: provider-side failures map to server copy', () => {
  expect(classifyError('LLM request failed: provider returned an internal error.')).toBe('coworkErrorServerError');
  expect(classifyError('LLM request failed: provider returned an invalid streaming response. Please try again.')).toBe('coworkErrorServerError');
});

test('llm request failed: bare generic templates are localized, never passed through', () => {
  expect(classifyError('LLM request failed.')).toBe('coworkErrorModelRequestFailed');
  expect(classifyError('LLM request failed with an unknown error.')).toBe('coworkErrorModelRequestFailed');
});

test('llm request failed: a named timeout still wins over the generic family', () => {
  expect(classifyError('LLM request timed out.')).toBe('coworkErrorModelResponseTimeout');
});

// 2026-10-19 现场（job 8ad028c5「每日发送英语口语对话」）：任务已跑完、正文 2791 字符
// 完整落库，只有「投递到钉钉」失败 —— 引擎 cron 终态带的是
// `Unsupported channel: dingtalk-connector`。这句原文在表里一个词都认不出，原先落到
// 兜底 ModelRequestFailed，错误条于是对用户说「模型请求失败」。判据取特征串
// `unsupported channel:` + 渠道名，别放宽成裸 `unsupported channel`。
test('cron delivery: an unregistered target channel is not a model request failure', () => {
  expect(classifyError('Unsupported channel: dingtalk-connector')).toBe(
    'coworkErrorCronDeliveryTargetUnavailable',
  );
  expect(classifyError('Unsupported channel: openclaw-weixin')).toBe(
    'coworkErrorCronDeliveryTargetUnavailable',
  );
  // 不带渠道名的残缺串不该被这条吃掉（留给兜底）。
  expect(classifyError('Unsupported channel')).not.toBe('coworkErrorCronDeliveryTargetUnavailable');
});

// ==================== Unrecognized errors (passthrough) ====================

test('unknown: returns original error string', () => {
  const msg = 'Something completely unexpected happened';
  expect(classifyError(msg)).toBe(msg);
});

test('unknown: empty string', () => {
  expect(classifyError('')).toBe('');
});

// ============ isProviderRateLimitText（判定层的限流文本兜底）============
//
// 2026-10-09 反馈包 01a9b4bb：引擎把限流以 user-copy 文本透传、结构化字段全空，
// 判定层需要一个「这句是限流吗」的单一真源（coworkAutoFailover / coworkTurnRecovery 共用）。

test('isProviderRateLimitText: 现场那句 TPM 原文 → true', () => {
  expect(isProviderRateLimitText(
    '⚠️ ⚠️ ⚠️ TPM (Tokens Per Minute) limit is exceeded for model: deepseek-v4.1-flash',
  )).toBe(true);
  expect(isProviderRateLimitText('429 Too Many Requests')).toBe(true);
  expect(isProviderRateLimitText('rate limit exceeded, retry later')).toBe(true);
});

test('isProviderRateLimitText: 欠费 / 鉴权 / 通用失败 → false（规则表顺序没被破坏）', () => {
  // 欠费证据的窄判定在 rate-limit 规则之前，这三句必须先落自己的族。
  expect(isProviderRateLimitText('用户额度不足, 剩余额度: ¥0.000000')).toBe(false);
  expect(isProviderRateLimitText('insufficient balance')).toBe(false);
  expect(isProviderRateLimitText('Incorrect API key provided: sk-xxx')).toBe(false);
  expect(isProviderRateLimitText('LLM request failed.')).toBe(false);
});

test('isProviderRateLimitText: 空值 → false', () => {
  expect(isProviderRateLimitText('')).toBe(false);
  expect(isProviderRateLimitText('   ')).toBe(false);
  expect(isProviderRateLimitText(null)).toBe(false);
  expect(isProviderRateLimitText(undefined)).toBe(false);
});

// ==================== 枚举与两份 i18n 表的一致性 ====================

/**
 * 2026-10-12 客户机会话 e3f78708（17:01 那轮定时任务）「引擎报了错、界面一个字都不弹」的
 * 根因：CoworkErrorI18nKey 长期**漏收** —— 只有 34 个成员，而两份 i18n 表里各有
 * 56（renderer）/ 57（main）个 coworkError* 条目。
 *
 * 麻烦在于两处判定都是**遍历这个枚举**干的活：
 *   - renderer 侧 isNamedCauseCopy：回答「这条错误说没说清原因」→ 不在枚举里就判成
 *     「引擎说不出原因」，错误条整条不弹；
 *   - main 侧 resolveCoworkErrorKeyFromCopy：回答「这句落库文案对应哪个 key」→ 不在
 *     枚举里就写不进 metadata.errorKey，渲染侧又退回靠不住的文案整句比对。
 * 于是漏在枚举外的 key（ModelNotFound、CouldNotProcessPdf、GatewayDisconnected、
 * InputTooLong 全在其中）静默失效，给 isNamedCauseCopy 补「前缀匹配」也救不回来：
 * 循环根本轮不到它们。
 *
 * 这条测试把「枚举 ⊇ 表」钉死：新增文案却忘了登记枚举，这里立刻红。
 * 例外只有 UI 标签与附带建议（「模型」「技术详情」…），见 COWORK_ERROR_UI_LABEL_KEYS ——
 * 它们是**刻意**不收的，因为渲染侧对枚举成员做前缀比对，两字标签会把兜底文案前缀命中。
 */
test('一致性：两份 i18n 表里每个 coworkError* key 都在枚举或 UI 标签白名单里', () => {
  const keyPattern = /(coworkError\w+):\s*'((?:[^'\\]|\\.)*)'/g;
  const keysIn = (relative: string): string[] => {
    const text = fs.readFileSync(path.resolve(process.cwd(), relative), 'utf8');
    const found = new Set<string>();
    let match: RegExpExecArray | null;
    keyPattern.lastIndex = 0;
    while ((match = keyPattern.exec(text)) !== null) found.add(match[1]);
    return [...found];
  };

  const allowed = new Set<string>([
    ...Object.values(CoworkErrorI18nKey),
    ...COWORK_ERROR_UI_LABEL_KEYS,
  ]);

  for (const relative of ['src/renderer/services/i18n.ts', 'src/main/i18n.ts']) {
    const unregistered = keysIn(relative).filter(key => !allowed.has(key)).sort();
    expect(unregistered, `${relative} 里这些 coworkError* key 既不在枚举、也不在 UI 标签白名单里`).toEqual([]);
  }
});

// ==================== 引擎拒收「无 agent 归属的会话 key」 ====================

/**
 * 2026-10-19 客户报障（会话「销售实战讲堂 双周分享会预告」，16:22:59 网关逐字）。
 *
 * 老会话的 `claude_session_id` 里是裸 uuid（无 `agent:` 命名空间），多 agent 机器上
 * 引擎一律拒收。这句话原先 ERROR_RULES 里一条规则都认不出 → 落进兜底档 → 渲染侧判
 * 「引擎说不出原因」→ 错误条整条不弹，用户看到「可以点「重试」」却找不到那个按钮。
 */
const AGENT_SELECTION_ENGINE_COPY =
  'Multiple agents are configured, but session key "5e7e7ccc-e7d9-4b43-a607-8a87aed271ef" '
  + 'has no explicit owner. Use an agent-prefixed session key or select an agent explicitly.';

test('会话 key：引擎原句 → AgentSelectionRequired', () => {
  expect(classifyErrorKey(AGENT_SELECTION_ENGINE_COPY)).toBe(CoworkErrorI18nKey.AgentSelectionRequired);
});

test('会话 key：引擎改措辞也认得出（两个特征词组各认一头）', () => {
  expect(classifyErrorKey('Session key "abc" has no explicit owner.'))
    .toBe(CoworkErrorI18nKey.AgentSelectionRequired);
  expect(classifyErrorKey('Use an agent-prefixed session key, or select an agent explicitly.'))
    .toBe(CoworkErrorI18nKey.AgentSelectionRequired);
});

test('会话 key：不误伤带 key 字样的其它错误，也不抢答模型族', () => {
  // `session key` 不能被 API_KEY_PATTERN 吃掉（它只认 api key / apikey）。
  expect(classifyErrorKey('Incorrect API key provided: sk-xxx')).toBe(CoworkErrorI18nKey.AuthInvalid);
  // 规则只认「没有明确归属」这件事，别把普通的 session key 字样也收进来。
  expect(classifyErrorKey('Session key rotation is required for this agent')).toBeNull();
  expect(classifyErrorKey('model not allowed: lobsterai-server/deepseek-v4-pro'))
    .toBe(CoworkErrorI18nKey.ModelUnavailable);
});

/**
 * 2026-11-09 doc / 2026-11-10 csv 两诊断包定案（引擎 ws 日志逐字）。
 *
 * 数字分身蒸馏完成后配置「盘上有、内存无」，引擎对每次 chat.send 都回这句。此前
 * ERROR_RULES 里没有任何规则认得 `no longer exists in configuration`，整条落到兜底
 * ModelRequestFailed —— 界面说「模型请求失败。可以点『重试』」，用户连发三次全同错。
 * 它跟模型、网络都无关，必须单独归类，文案才给得出「稍候重试/重启应用 或 新建分身」。
 */
const AGENT_CONFIG_MISSING_ENGINE_COPY =
  'Agent "twin-70f40262-f0db-4e00-83a3-ea06dd2f955d" no longer exists in configuration';

test('agent 配置缺失：引擎原句 → AgentConfigMissing（不再冒充模型请求失败）', () => {
  expect(classifyErrorKey(AGENT_CONFIG_MISSING_ENGINE_COPY))
    .toBe(CoworkErrorI18nKey.AgentConfigMissing);
  // 兜底 key 决定错误条弹不弹（UNNAMED_CAUSE_ERROR_KEYS），这条必须不是兜底。
  expect(CoworkErrorI18nKey.AgentConfigMissing).not.toBe(CoworkErrorI18nKey.ModelRequestFailed);
});

test('agent 配置缺失：大小写/空白变体也认得出', () => {
  expect(classifyErrorKey('agent "twin-x" No Longer Exists In Configuration'))
    .toBe(CoworkErrorI18nKey.AgentConfigMissing);
  expect(classifyErrorKey('Agent "twin-x"  no  longer  exists  in   configuration'))
    .toBe(CoworkErrorI18nKey.AgentConfigMissing);
});

test('agent 配置缺失：不抢答其它 agent 族错误', () => {
  // 真被删除 / 会话 key 无归属 / 普通模型错误都各有自己的 key，别被这条吞掉。
  expect(classifyErrorKey('Multiple agents are configured, but session key "abc" has no explicit owner.'))
    .toBe(CoworkErrorI18nKey.AgentSelectionRequired);
  expect(classifyErrorKey('model not allowed: lobsterai-server/deepseek-v4-pro'))
    .toBe(CoworkErrorI18nKey.ModelUnavailable);
  expect(classifyErrorKey('Agent configuration is invalid')).toBeNull();
});


// [附录C#58 回归锁] 2026-10-20 ST-T015：#58（+#12 同款缺口）——引擎兜底模板
// "Agent couldn't generate a response." 的归类此前无直接断言（只测了带具体原因的
// 变体）。删掉/改坏 ModelNoVisibleReply 那条规则 → 英文原文直出三出口。
describe('engine fallback templates (bug #58 regression lock)', () => {
  test('classifies "Agent could not generate a response" as ModelNoVisibleReply', () => {
    expect(classifyErrorKey("Agent couldn't generate a response.")).toBe(
      CoworkErrorI18nKey.ModelNoVisibleReply,
    );
  });

  test('classifies "The agent run failed before producing a reply" as ModelNoVisibleReply', () => {
    expect(classifyErrorKey('The agent run failed before producing a reply')).toBe(
      CoworkErrorI18nKey.ModelNoVisibleReply,
    );
  });

  test('agent failed before reply with specific reason still hits specific rules first', () => {
    // "Agent failed before reply: session file locked" 应命中更靠前的具体规则，
    // 不是兜底模板。表序即判据——这条锁住模板规则「刻意留在表尾」的设计。
    expect(classifyErrorKey('Agent failed before reply: session file locked (timeout 60000ms)')).not.toBe(
      CoworkErrorI18nKey.ModelNoVisibleReply,
    );
  });
});


// [附录C#53 现状锁] 2026-10-20 ST-T015：NO_REPLY 静默完成的当前行为是裸
// 「已完成」（无错误条、无 unknown 标记）——C2 引擎补丁（completionStatus 标
// unknown）落地时本用例同步更新。
describe('NO_REPLY silent completion current behavior (bug #53 status lock)', () => {
  test('status ok with no error does not classify as any error key', () => {
    // 现状：run 行 status=ok、error 为空 → 不产生任何错误分类 → 显示裸「已完成」。
    // C2 改造后：应归类为 unknown/no_output 类 key → 本断言同步改。
    expect(classifyErrorKey('')).toBeNull();
  });
});

// [端点关闭取证判据] 2026-11-05 客户机诊断包 058d3126，定时任务「菜品学习」。
// 上游直回 400 InvalidEndpoint.ClosedEndpoint，引擎把 400 一律洗成 schema 模板，
// 于是「这个模型这条路关了」与「请求体写错了」在 lastError 里完全同形 —— 唯一
// 见过上游原文的是 token proxy，这条判据只喂 proxy 收集到的那段 body。
describe('isUpstreamEndpointClosedError（proxy 取证用的窄判据）', () => {
  const LIVE_BODY = '{"error":{"message":"The request targeted an endpoint that is currently '
    + 'closed or temporarily unavailable. Request id: 0217938620…","type":"Bad Request",'
    + '"param":"","code":"InvalidEndpoint.ClosedEndpoint"}}';

  test('认现场那两段（错误码 / 上游原话），任一段单独出现都成立', () => {
    expect(isUpstreamEndpointClosedError(LIVE_BODY)).toBe(true);
    expect(isUpstreamEndpointClosedError('InvalidEndpoint.ClosedEndpoint')).toBe(true);
    expect(
      isUpstreamEndpointClosedError(
        'The request targeted an endpoint that is currently closed or temporarily unavailable.',
      ),
    ).toBe(true);
  });

  // [2026-11-11] 诊断包 8d471d3d，定时任务「今日娱乐热搜」19:00 轮：上游对
  // glm-5.1 直回 `400 The model glm-5.1 has been offline`（16:23 前同模型还正常，
  // 19:00 起被下线）—— 第三种判词，旧 pattern 不认，整条翻案链哑火。
  test('认「模型已下线」判词（The model X has been offline，2026-11-11 现场）', () => {
    expect(isUpstreamEndpointClosedError('400 The model glm-5.1 has been offline')).toBe(true);
    expect(
      isUpstreamEndpointClosedError(
        '{"error":{"message":"The model glm-5.1 has been offline","type":"Bad Request"}}',
      ),
    ).toBe(true);
    // 判词被引擎塞进 rawError 尾部的形态（gateway 日志实测：`error=LLM request
    // failed: provider rejected the request schema or tool payload. rawError=400
    // The model glm-5.1 has been offline`）。
    expect(
      isUpstreamEndpointClosedError(
        'LLM request failed: provider rejected the request schema or tool payload. '
        + 'rawError=400 The model glm-5.1 has been offline',
      ),
    ).toBe(true);
  });

  test('不认无关的 400 —— 判宽了会把真正的请求体错误翻成「换模型」', () => {
    expect(
      isUpstreamEndpointClosedError(
        'The request targeted an endpoint that is currently busy, please retry.',
      ),
    ).toBe(false);
    expect(isUpstreamEndpointClosedError('InvalidParameter')).toBe(false);
    // 引擎自己合成的 schema 模板在 proxy 侧不该出现（proxy 看的是上游原文），
    // 这里锁住「别把它当证据」。
    expect(
      isUpstreamEndpointClosedError(
        'LLM request failed: provider rejected the request schema or tool payload.',
      ),
    ).toBe(false);
    // 「模型已下线」判词的近邻形态：offline 出现但没有「The model X」主语的不认
    //（上游各种容量/维护提示里都有 offline 字样，宽判会误伤）。
    expect(isUpstreamEndpointClosedError('The channel is offline')).toBe(false);
    expect(isUpstreamEndpointClosedError('model offline temporarily')).toBe(false);
    expect(isUpstreamEndpointClosedError('')).toBe(false);
  });

  test('大小写不敏感', () => {
    expect(isUpstreamEndpointClosedError('invalidendpoint.closedendpoint')).toBe(true);
  });
});

// [2026-11-09 文案统一] 诊断包 058d3126 第二版：同一轮 endpoint-closed 失败，
// 详情弹窗（读翻案后的会话消息）说「当前模型已不可用」，运行历史列表 / 任务
// banner（读 annotateRunsWithEndpointClosed 追加了 proxy 判词的 run.error /
// state.lastError）却说「请求内容异常」—— 判词在 ERROR_RULES 里没人认，主体
// 又是那句 schema 模板。补 ENDPOINT_CLOSED_PATTERN → ModelUnavailable 后，
// 带判词的文本必须翻案；纯 schema 模板（证据过期、没来得及 annotate 的）保持
// 原判定，不得误伤真·请求体错误。
describe('classifyErrorKey（endpoint closed 判词追加后的文本）', () => {
  const ANNOTATED = 'LLM request failed: provider rejected the request schema or tool payload. '
    + '({"error":{"message":"The request targeted an endpoint that is currently closed or '
    + 'temporarily unavailable. Request id: 0217942049013153f3d3e58bfdffea9769710a7767b276c3db0389",'
    + '"type":"Bad Request","param":"","code":"InvalidEndpoint.ClosedEndpoint"}})';

  test('带判词 → ModelUnavailable（与详情弹窗同一句「当前模型已不可用」）', () => {
    expect(classifyErrorKey(ANNOTATED)).toBe(CoworkErrorI18nKey.ModelUnavailable);
  });

  test('判词 JSON 被截断到 message 一半（2000 字符上限前的常见形态）也认', () => {
    expect(classifyErrorKey(
      'LLM request failed: provider rejected the request schema or tool payload. '
      + '({"error":{"message":"The request targeted an endpoint that is currently closed or ',
    )).toBe(CoworkErrorI18nKey.ModelUnavailable);
  });

  test('纯 schema 模板（无判词）保持 RequestParameterInvalid，不误伤', () => {
    expect(classifyErrorKey(
      'LLM request failed: provider rejected the request schema or tool payload.',
    )).toBe(CoworkErrorI18nKey.RequestParameterInvalid);
  });

  // [2026-11-11] The model X has been offline 判词（8d471d3d 现场）与另两种
  // 同族：带判词 → ModelUnavailable；不带 → 维持原判。
  test('带「模型已下线」判词 → ModelUnavailable（2026-11-11 形态）', () => {
    expect(classifyErrorKey(
      'LLM request failed: provider rejected the request schema or tool payload. '
      + '(400 The model glm-5.1 has been offline)',
    )).toBe(CoworkErrorI18nKey.ModelUnavailable);
    expect(classifyErrorKey('400 The model glm-5.1 has been offline'))
      .toBe(CoworkErrorI18nKey.ModelUnavailable);
  });
});
