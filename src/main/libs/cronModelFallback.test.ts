import { expect,test } from 'vitest';

import { planCronModelFallback } from './cronModelFallback';

/** 只把用例关心的候选放进快照，挑选结果才可预期（链的顺序见
 * coworkAutoFailover 的 AUTO_FAILOVER_CANDIDATE_CHAINS）。 */
const catalog = (...ids: string[]) => new Set(ids);

const promptTier = (value: 'strong' | 'default' | null) => async () => value;

// ==================== 既有行为（回归） ====================

test('原模型还在目录里：照旧重跑，不换', async () => {
  const plan = await planCronModelFallback({
    currentModelRef: 'lobsterai-server/qwen3.6-flash',
    availableModelIds: catalog('qwen3.6-flash'),
    resolvePromptTier: promptTier('strong'),
  });
  expect(plan).toEqual({ action: 'retry-current' });
});

test('原模型还在目录里但已被能力证伪：照样换掉，不判重跑', async () => {
  // 「已下架」与「能力证伪」是两种失效形态：后者在目录里、也不报错，于是
  // `catalog.has(currentId)` 恒为真、上面那条 retry-current 会一直命中 —— 而它
  // 一次 tool_search 都不调，定时任务只会空转，引擎还按成功收尾（失败钩子永远
  // 等不到错误）。判据与实机证据见 coworkAutoFailover 的 isAutoFailoverUnfitModel
  // （2026-10-13：job 7a8de524「测试12334」与 d0eb3a45「成语」被兜底写成
  // MiniMax-M2.5 后，连续四轮只输出一句「…先进行搜索：」）。
  const plan = await planCronModelFallback({
    currentModelRef: 'lobsterai-server/MiniMax-M2.5',
    availableModelIds: catalog('MiniMax-M2.5', 'doubao-seed-2-0-lite-260215'),
    resolvePromptTier: promptTier('strong'),
  });
  // 仍然留在原档（MiniMax-M2.5 是 default 链成员），只是换掉它自己 ——
  // 候选过滤会跳过证伪模型，所以落到链上下一个。
  expect(plan).toEqual({
    action: 'switch',
    modelRef: 'lobsterai-server/doubao-seed-2-0-lite-260215',
    tier: 'default',
    decidedBy: 'same-tier',
  });
});

test('证伪判定对裸 id 与带前缀的 ref 同口径', async () => {
  const plan = await planCronModelFallback({
    currentModelRef: 'MiniMax-M2.5',
    availableModelIds: catalog('MiniMax-M2.5', 'doubao-seed-2-0-lite-260215'),
    resolvePromptTier: promptTier('strong'),
  });
  // 原 ref 没有 provider 前缀 → 新 ref 也不补（前缀由任务自己决定，不由这里造）。
  expect(plan).toEqual({
    action: 'switch',
    modelRef: 'doubao-seed-2-0-lite-260215',
    tier: 'default',
    decidedBy: 'same-tier',
  });
});

test('原模型没了但在 default 档：同档换，保留原 provider 前缀', async () => {
  const plan = await planCronModelFallback({
    currentModelRef: 'lobsterai-server/qwen3.6-flash',
    availableModelIds: catalog('doubao-seed-2-0-lite-260215'),
    resolvePromptTier: promptTier('strong'),
  });
  // qwen3.6-flash 自己也死了（不在快照里），链往下走到 doubao-seed-2-0-lite。
  // （default 链头虽是 MiniMax-M2.5，但它在 AUTO_FAILOVER_UNFIT_MODELS 里，
  // 不当候选 —— 所以代表模型取链上下一个真正会被选中的。）
  expect(plan).toEqual({
    action: 'switch',
    modelRef: 'lobsterai-server/doubao-seed-2-0-lite-260215',
    tier: 'default',
    decidedBy: 'same-tier',
  });
});

test('原模型不在任何链里：按任务内容判档', async () => {
  const plan = await planCronModelFallback({
    currentModelRef: 'lobsterai-server/some-custom-model',
    availableModelIds: catalog('glm-5.3'),
    resolvePromptTier: promptTier('strong'),
  });
  expect(plan).toEqual({
    action: 'switch',
    modelRef: 'lobsterai-server/glm-5.3',
    tier: 'strong',
    decidedBy: 'prompt-tier',
  });
});

test('同档没有活着的候选：跨到另一档', async () => {
  const plan = await planCronModelFallback({
    currentModelRef: 'lobsterai-server/qwen3.6-flash',
    // default 档一个都没有，只有 strong 的 glm-5.3。
    availableModelIds: catalog('glm-5.3'),
    resolvePromptTier: promptTier('default'),
  });
  expect(plan).toEqual({
    action: 'switch',
    modelRef: 'lobsterai-server/glm-5.3',
    tier: 'strong',
    decidedBy: 'other-tier',
  });
});

test('没有目录快照：放弃，不拿旧知识猜', async () => {
  const plan = await planCronModelFallback({
    currentModelRef: 'lobsterai-server/qwen3.6-flash',
    availableModelIds: null,
    resolvePromptTier: promptTier('strong'),
  });
  expect(plan).toEqual({ action: 'give-up', reason: 'no-catalog' });
});

test('候选链全耗尽：放弃', async () => {
  const plan = await planCronModelFallback({
    currentModelRef: 'lobsterai-server/qwen3.6-flash',
    availableModelIds: catalog('glm-5.3'),
    // 两档唯一活着的候选都试过了。
    triedModelIds: ['glm-5.3', 'qwen3.6-flash'],
    resolvePromptTier: promptTier('default'),
  });
  expect(plan).toEqual({ action: 'give-up', reason: 'chain-exhausted' });
});

// ==================== 原 ref 已丢失（2026-09-28 补的缺口） ====================

// 背景：2026-09-27 及以前的兜底把任务 payload.model 清空成 Auto（挑出来的
// 候选 MiniMax-M2.5 被当场丢弃），清完上游两道闸又都以 `if (!modelRef) return`
// 早退 —— 任务从此永久停在 Auto。任务表单里模型是必填的，用户造不出这种状态，
// 所以它是损坏态，必须能被捞回来。

test('原 ref 已丢失：按任务内容判档换一个，并补回服务端前缀', async () => {
  const plan = await planCronModelFallback({
    currentModelRef: '',
    availableModelIds: catalog('MiniMax-M2.5', 'glm-5.3'),
    resolvePromptTier: promptTier('strong'),
  });
  // 没有原 ref 就没有档位信息，只能按任务内容判 —— 正是用户要的
  // 「根据任务的复杂程度自己切换模型」。
  expect(plan).toEqual({
    action: 'switch',
    modelRef: 'lobsterai-server/glm-5.3',
    tier: 'strong',
    decidedBy: 'prompt-tier',
  });
});

test('原 ref 已丢失且判不出档：按 default 档处理', async () => {
  const plan = await planCronModelFallback({
    currentModelRef: '   ',
    availableModelIds: catalog('qwen3.6-flash'),
    resolvePromptTier: promptTier(null),
  });
  expect(plan).toEqual({
    action: 'switch',
    modelRef: 'lobsterai-server/qwen3.6-flash',
    tier: 'default',
    decidedBy: 'prompt-tier',
  });
});

test('原 ref 已丢失：显式退回旧语义（放弃）', async () => {
  const plan = await planCronModelFallback({
    currentModelRef: '',
    availableModelIds: catalog('MiniMax-M2.5'),
    resolvePromptTier: promptTier('strong'),
    switchWhenCurrentRefMissing: false,
  });
  expect(plan).toEqual({ action: 'give-up', reason: 'empty-model-ref' });
});

test('原 ref 已丢失：前缀可由调用方覆盖', async () => {
  const plan = await planCronModelFallback({
    currentModelRef: '',
    availableModelIds: catalog('qwen3.6-flash'),
    resolvePromptTier: promptTier('default'),
    providerPrefixWhenCurrentRefMissing: 'custom-provider/',
  });
  expect(plan).toMatchObject({ action: 'switch', modelRef: 'custom-provider/qwen3.6-flash' });
});

test('原 ref 已丢失：没有目录照样放弃', async () => {
  const plan = await planCronModelFallback({
    currentModelRef: '',
    availableModelIds: catalog(),
    resolvePromptTier: promptTier('strong'),
  });
  expect(plan).toEqual({ action: 'give-up', reason: 'no-catalog' });
});

test('原 ref 已丢失：候选链耗尽照样放弃，绝不空转', async () => {
  const plan = await planCronModelFallback({
    currentModelRef: '',
    availableModelIds: catalog('MiniMax-M2.5'),
    triedModelIds: ['MiniMax-M2.5'],
    resolvePromptTier: promptTier('default'),
  });
  expect(plan).toEqual({ action: 'give-up', reason: 'chain-exhausted' });
});

test('原 ref 已丢失：tried 里的空串不干扰挑选', async () => {
  const plan = await planCronModelFallback({
    currentModelRef: '',
    availableModelIds: catalog('MiniMax-M2.5', 'qwen3.6-flash'),
    // 调用方跨轮记忆里攒下的空串（旧版每轮都往里塞一个）不该匹配掉任何候选。
    triedModelIds: ['', '   '],
    resolvePromptTier: promptTier('default'),
  });
  // 快照里的 MiniMax-M2.5 是链头但已在 AUTO_FAILOVER_UNFIT_MODELS 里 —— 就算
  // 没试过也不补位，于是选中链上下一个 qwen3.6-flash。空串不会误伤它。
  expect(plan).toEqual({
    action: 'switch',
    modelRef: 'lobsterai-server/qwen3.6-flash',
    tier: 'default',
    decidedBy: 'prompt-tier',
  });
});

// ==================== 上游说「没有这个模型」（2026-10-12 自旋事故） ====================

// 背景：服务端的**模型列表**接口下发了 glm-4.7（于是引擎 allowlist 有它、任务表单
// 选得到），推理网关那边却不认（`404 Model not exist`）。兜底原本只看列表判死活，
// 于是「它还在目录里 → 拿同一个模型重跑一次」变成永久自旋：客户机上连续失败 7 轮，
// 每轮日志都只有 `auto-retried ... after model catalog refresh`，模型名从头到尾
// 没变过。上游已经明说没有它时，目录不再可信。

test('上游说没有这个模型：即使目录里还列着它，也换掉', async () => {
  const plan = await planCronModelFallback({
    currentModelRef: 'lobsterai-server/glm-4.7',
    // 列表接口仍在列着它 —— 正是这处不一致造成了自旋。
    availableModelIds: catalog('glm-4.7', 'qwen3.6-plus'),
    currentModelRejectedUpstream: true,
    resolvePromptTier: promptTier('strong'),
  });
  // glm-4.7 不在任何候选链里 → 按任务内容判档（strong），取链上第一个活着的。
  expect(plan).toEqual({
    action: 'switch',
    modelRef: 'lobsterai-server/qwen3.6-plus',
    tier: 'strong',
    decidedBy: 'prompt-tier',
  });
});

test('上游说没有这个模型：没别人可换时照样放弃，不空转', async () => {
  const plan = await planCronModelFallback({
    currentModelRef: 'lobsterai-server/glm-4.7',
    availableModelIds: catalog('glm-4.7'),
    currentModelRejectedUpstream: true,
    resolvePromptTier: promptTier('default'),
  });
  expect(plan).toEqual({ action: 'give-up', reason: 'chain-exhausted' });
});

test('没有上游信号（默认）：目录里还在就照旧重跑，不换', async () => {
  // 与上面两条同一份输入，只差这个信号 —— 确认新分支只在「上游明说没有」时生效，
  // allowlist 拒绝那种请求没出本机的失败照旧走「刷新目录后重跑一次」。
  const plan = await planCronModelFallback({
    currentModelRef: 'lobsterai-server/glm-4.7',
    availableModelIds: catalog('glm-4.7', 'qwen3.6-plus'),
    resolvePromptTier: promptTier('strong'),
  });
  expect(plan).toEqual({ action: 'retry-current' });
});

test('上下文撑爆：即使目录里还列着它，也换掉（同模型重跑必然撞回同一堵墙）', async () => {
  // 2026-10-15 现场（会话 97eccf36 / 任务 7a8de524 手动运行那一轮）：撑爆窗口的是
  // **会话自己的历史**（同一个定时任务会话每轮只增不减），刷新目录再拿同一个模型
  // 重跑，prompt 一个 token 都不会少；引擎那侧自己三次 auto-compaction 之后的结论
  // 也是 `suggestedAction=reset_or_new`。所以这一形态必须跳过 retry-current，直接
  // 在同档链上换一个窗口更大的（qwen3.6-flash 属 default 档，链首 MiniMax-M2.5
  // 不在目录里，顺位到 doubao-seed-2-0-lite-260215）。
  const plan = await planCronModelFallback({
    currentModelRef: 'lobsterai-server/qwen3.6-flash',
    availableModelIds: catalog('qwen3.6-flash', 'doubao-seed-2-0-lite-260215'),
    resolvePromptTier: promptTier('default'),
    currentModelFailedByContextOverflow: true,
  });
  expect(plan).toEqual({
    action: 'switch',
    modelRef: 'lobsterai-server/doubao-seed-2-0-lite-260215',
    tier: 'default',
    decidedBy: 'same-tier',
  });
});

test('上下文撑爆但没别人可换时照样放弃，不空转', async () => {
  // 同一条分支的另一头：候选链走完也没活着的模型，就老老实实 give-up 交回 UI，
  // 而不是把同一个装不下的模型再喂一次。
  const plan = await planCronModelFallback({
    currentModelRef: 'lobsterai-server/qwen3.6-flash',
    availableModelIds: catalog('qwen3.6-flash'),
    resolvePromptTier: promptTier('default'),
    currentModelFailedByContextOverflow: true,
  });
  expect(plan).toEqual({ action: 'give-up', reason: 'chain-exhausted' });
});
