import {
  AUTO_FAILOVER_CANDIDATE_CHAINS,
  normalizeModelIdForFailover,
  resolveNextAutoFailoverModel,
  type AutoFailoverTier,
} from './agentEngine/coworkAutoFailover';

/**
 * 定时任务「模型不可用」时的兜底决议。
 *
 * 背景（2026-09-24 用户要求）："如果定时任务报错，就调用 auto 模式走定时任务" ——
 * 任务里钉死的模型被停用/下架后，任务不该一直躺着失败，要像对话 auto 模式那样
 * 按任务内容换个能用的模型继续跑。
 *
 * 为什么只能由 app 侧做：引擎在 cron 轮次的 model selection 阶段就把名单外的
 * payload.model 判成整轮 error（openclaw/src/cron/isolated-agent/run-prepare.ts
 * 的 resolvedModelSelection.ok === false 分支），连 payload.fallbacks 都没机会用
 * —— fallback 只在 selection 通过之后的 preflight 阶段才生效。所以引擎侧没有
 * "自动换模型"的口子，兜底必须落在 app 侧（由 CronJobService 的失败钩子驱动）。
 *
 * 选模型的规矩（与对话 auto 同源，复用同一条候选链与同一份目录快照）：
 * - 原模型属于某一档的候选链 → 在**同档**里换（用户选的就是那档，不擅自降档/升档）；
 * - 原模型不在任何链里（用户在模型选择器里挑的链外模型）→ 按任务内容判档
 *   （注入的 resolvePromptTier 复用对话那套分类器）；
 * - 同档耗尽 → 另一档接着找（用户诉求是"哪怕报错也要跑起来"，跨档好过不跑）；
 * - 链全耗尽 → 放弃，交回 UI 的"请重新选择模型"提示，绝不空转。
 *
 * 目录快照是唯一判据：没有快照（服务端模型列表没同步到）时一律放弃 ——
 * 宁可不换，也不拿旧知识猜一个可能同样已死的模型。
 */
export type CronModelFallbackPlan =
  | { action: 'retry-current' }
  | {
      action: 'switch';
      /** 新的任务模型 ref（沿用原 ref 的 provider 前缀）。 */
      modelRef: string;
      tier: AutoFailoverTier;
      decidedBy: CronModelFallbackDecision;
    }
  | { action: 'give-up'; reason: CronModelFallbackGiveUpReason };

export type CronModelFallbackDecision = 'same-tier' | 'prompt-tier' | 'other-tier';

export type CronModelFallbackGiveUpReason =
  /** 任务没有可用的模型 ref（纯投递类 payload 等）。 */
  | 'empty-model-ref'
  /** 没有目录快照 —— 判不了谁还活着。 */
  | 'no-catalog'
  /** 候选链走完也没找到活着的模型。 */
  | 'chain-exhausted';

/** 模型属于哪一档的候选链；不在任何链里返回 null（区别于 resolveTierForModel
 * 把链外 id 一律算 default）。 */
function tierOfChainMember(modelId: string): AutoFailoverTier | null {
  for (const tier of ['strong', 'default'] as const) {
    if (AUTO_FAILOVER_CANDIDATE_CHAINS[tier].includes(modelId)) return tier;
  }
  return null;
}

/**
 * 决议下一步：原模型还活着就照旧重跑；死了就按上面那套规矩换一个。
 *
 * `triedModelIds` 由调用方跨轮记忆（含任务原本的模型）：没有它，每一轮兜底都会
 * 从链头重新挑同一个候选，遇到"目录说有、引擎照样拒"的模型就会无限打转。
 */
export async function planCronModelFallback(params: {
  currentModelRef: string;
  availableModelIds?: ReadonlySet<string> | null;
  /** 模型不在任何档的候选链里时，按任务内容判档（注入，main 侧复用对话
   * auto 的分类器 + 长任务形态兜底）；判不出来返回 null，按 default 档处理。 */
  resolvePromptTier: () => Promise<AutoFailoverTier | null>;
  /** 已试过的模型（短 id，含任务原本的模型）。 */
  triedModelIds?: readonly string[];
}): Promise<CronModelFallbackPlan> {
  const rawRef = params.currentModelRef?.trim() ?? '';
  const currentId = normalizeModelIdForFailover(rawRef);
  if (!currentId) {
    return { action: 'give-up', reason: 'empty-model-ref' };
  }

  const catalog =
    params.availableModelIds && params.availableModelIds.size > 0
      ? params.availableModelIds
      : null;
  if (!catalog) {
    return { action: 'give-up', reason: 'no-catalog' };
  }

  // 刷新目录后模型还在 → 保持既有行为（拿同一个模型重跑一次）。
  if (catalog.has(currentId)) {
    return { action: 'retry-current' };
  }

  const triedModelIds = [...(params.triedModelIds ?? []), currentId];
  const chainTier = tierOfChainMember(currentId);
  let tier: AutoFailoverTier;
  let decidedBy: CronModelFallbackDecision;
  if (chainTier) {
    tier = chainTier;
    decidedBy = 'same-tier';
  } else {
    // 回调要显式标注返回类型：`.catch<TResult>` 的 TResult 只能从回调身上推断，
// 裸 `() => null` 会落进 TS7011「函数表达式隐式 any 返回类型」。
    tier = (await params.resolvePromptTier().catch((): AutoFailoverTier | null => null)) ?? 'default';
    decidedBy = 'prompt-tier';
  }

  const pick = (candidateTier: AutoFailoverTier): string | null =>
    resolveNextAutoFailoverModel({
      tier: candidateTier,
      triedModels: triedModelIds,
      availableModelIds: catalog,
    });

  let chosen = pick(tier);
  let chosenTier = tier;
  if (!chosen) {
    // 同档没有活的了 → 另一档接着找（能跑起来优先于"待在原档"）。
    chosenTier = tier === 'strong' ? 'default' : 'strong';
    chosen = pick(chosenTier);
    if (chosen) decidedBy = 'other-tier';
  }
  if (!chosen) {
    return { action: 'give-up', reason: 'chain-exhausted' };
  }

  // 沿用原 ref 的 provider 前缀（`lobsterai-server/x` → `lobsterai-server/y`）：
  // 裸 id 与带前缀的 ref 在引擎名单里都可能出现，前缀由任务自己决定，不由这里改。
  const slashIndex = rawRef.indexOf('/');
  const providerPrefix = slashIndex >= 0 ? rawRef.slice(0, slashIndex + 1) : '';
  return {
    action: 'switch',
    modelRef: `${providerPrefix}${chosen}`,
    tier: chosenTier,
    decidedBy,
  };
}