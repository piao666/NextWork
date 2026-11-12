import {
  type AutoFailoverTier,
  getAutoFailoverCandidateChains,
  isAutoFailoverUnfitModel,
  normalizeModelIdForFailover,
  PROVIDER_LOBSTERAI_SERVER,
  resolveNextAutoFailoverModel,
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
 *
 * ══ 原 ref 已经丢了怎么办（2026-09-28）══
 *
 * 2026-09-27 及以前的兜底是**把 payload.model 清空**（写 `{ model: null }`，
 * 引擎按 mergeCronPayload 删掉该字段）—— 造型号时挑出的候选被当场丢弃，只留
 * 一个 "Auto"。2026-09-27 20:13 实机日志：
 *
 *   job d0eb3a45 model "lobsterai-server/qwen3.6-flash" unavailable →
 *   switched the job to Auto (catalog suggested "lobsterai-server/MiniMax-M2.5",
 *   tier=default, by=same-tier)
 *
 * 挑出来了、判过档了，结果写进任务的是 Auto —— 之后这个任务每轮走引擎的 auto
 * 路由（于是消息标签显示引擎当轮挑的模型），输入框却恒显示 "Auto"，两者对不上，
 * 用户 2026-09-28 报障："这俩任务一开始是不同的模型，结果另外一个展示 qwen
 * 结果都是 auto 了，是不是这块没做升档？"。
 *
 * 清空成 Auto 还断了自己的后路：`payload.model` 空了以后，
 * 上游两道闸（CronJobService 的 maybeCheckModelBeforeRun /
 * maybeAutoRetryModelUnavailable）都以 `if (!modelRef) return` 早退，理由是
 * "No pinned model means the job is already on Auto — nothing to switch" ——
 * 而**任务表单里模型是必填的**（TaskForm 的 scheduledTasksFormValidationModelRequired，
 * 且它的 ModelSelector 连 auto 项都没有），用户根本造不出"故意不钉模型"的任务。
 * 所以"空 model"只可能来自上面那次清空，是**损坏态**，不是用户意图；按"用户选择
 * Auto"对待等于把它永久钉死（实机：成语任务 20:13 被清空后到 09-28 一直 Auto）。
 *
 * 因此这里把空 ref 也接进来：判不出原档位（`tierOfChainMember` 无从下手），
 * 直接按任务内容判档 —— 正是用户要的"根据任务的复杂程度自己切换模型"。
 * 前缀也剥不出来了，由调用方用 providerPrefixWhenCurrentRefMissing 补上
 * （候选链全是那一个 provider 下的服务端模型，见 coworkAutoFailover 的
 * DOMESTIC ONLY 纪律）；不补就把裸 id 写进任务，引擎按 `<provider>/<id>`
 * 匹配时会拒掉，等于换个姿势继续失败。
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
 * 把链外 id 一律算 default）。
 * 2026-11-09 起读动态链（目录在场按服务端 group/score 构链，缺场回退静态链），
 * 与对话 auto 的档位判定同源 —— 两侧判档口径必须一致，否则同一模型在对话里判
 * strong、到定时任务里判 default，跨档切换会凭空出现。 */
function tierOfChainMember(modelId: string): AutoFailoverTier | null {
  const chains = getAutoFailoverCandidateChains();
  for (const tier of ['strong', 'default'] as const) {
    if (chains[tier].includes(modelId)) return tier;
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
  /**
   * `currentModelRef` 已经丢了（任务被旧版兜底清空成 Auto）时，是否仍然按任务
   * 内容判档挑一个模型写回。默认 **true**：那种空 ref 是损坏态、不是用户意图
   * （判据见文件头的 2026-09-28 段），放弃就等于把任务永久钉死在 Auto 上。
   *
   * 显式传 false 可拿回旧语义（把空 ref 当"纯投递类 payload"放弃）。
   */
  switchWhenCurrentRefMissing?: boolean;
  /**
   * 上一种情况下补的 provider 前缀 —— 原 ref 没了，剥不出前缀来。
   * 缺省是候选链所属的那个服务端 provider（链全是它下面的模型，所以写着
   * `lobsterai-server/x` 的 ref 是引擎一定认的形式）；不补的话写进任务的是裸
   * id，引擎按 `<provider>/<id>` 匹配时会拒掉，等于换个姿势继续失败。
   */
  providerPrefixWhenCurrentRefMissing?: string;
  /**
   * 任务这一轮是被**上游**（推理网关）拒的：对方回 404 / model_not_found，
   * 明说没有这个模型。判据见 `isUpstreamModelMissingError`。
   *
   * 为 true 时**跳过 `retry-current`**：那条分支的前提是「目录就是真相，刷新完
   * 拿同一个模型再跑一次就好」，而上游 404 正好证伪了这个前提 —— 目录（服务端
   * 模型**列表**接口）与推理网关是两条链路，列表里列着一个推理侧根本不认的模型
   * 时，「它还在目录里」恰恰就是那次失败的原因。2026-10-12 客户实测：测试网关
   * 对 glm-4.7 每轮回 `404 Model not exist`，而列表里有它，于是任务连续失败
   * 7 次、每轮都只有 `auto-retried ... after model catalog refresh`，模型名
   * 从头到尾没变过。给 true 才能把这种「列表与上游不一致」从自旋里捞出来。
   *
   * keep 的默认（不传 = false）仍然是既有语义：allowlist 拒绝那种请求没出本机
   * 的失败，刷新目录/配置后重跑同一模型是有意义的。
   */
  currentModelRejectedUpstream?: boolean;
  /**
   * 这一轮失败是**上下文撑爆**（`Context overflow: prompt too large for the
   * model.`，2026-10-15 加）。
   *
   * 与 `currentModelRejectedUpstream` 同一种「目录说它还在，但重跑救不了」，
   * 所以走同一支：**跳过 `retry-current`**。区别只在为什么救不了 ——
   * 上游那条是「网关不认这个模型」，本条是「这个模型的窗口装不下这一轮的 prompt」。
   * 撑爆窗口的是**会话自己的历史**（同一个定时任务会话每轮只增不减），刷新目录、
   * 换个姿势重跑同一模型，prompt 一个 token 都不会少，必然撞回同一堵墙。引擎那侧
   * 自己的结论也一样：三次 auto-compaction 之后仍是
   * `context-overflow-recovery ... livenessState=blocked suggestedAction=reset_or_new`。
   *
   * 现场（会话 97eccf36 / 任务 7a8de524，2026-10-15 手动运行那一轮）：33 秒整轮
   * 落 error，任务钉的 qwen3.6-flash（contextWindow=45000）装不下 26250 tokens 的
   * prompt，而任务侧的两条钩子谁都不认这条失败 —— 自动重试整个没发生。给 true 才
   * 能让兜底挑一个窗口更大的候选把它跑起来（用户口径：「对定时任务都有自动重试3次
   * 不行，自动切换其他模型的啊」）。
   */
  currentModelFailedByContextOverflow?: boolean;
  /**
   * **任何报错兜底**（2026-11-11 用户拍板，原话「只要任何报错就给我切换模型，重试」，
   * nextclaw-electron 76e8fdcb 同源移植）：走「其它钩子都不认领的失败」通道
   * （cronJobService 的 any-error 分支）时传 true —— 直接跳过 `retry-current`
   * 换模型，不再先拿同一个模型空转一轮。
   *
   * 与上面两条「跳过 retry-current」的区别：那两条各有**证实过的**理由（网关明说
   * 没有这个模型 / 窗口装不下）；本条是用户明确要的行为 —— 失败原因判不出来
   * （引擎洗过的模板、未知形态），宁可换一个模型马上再跑，也不要躺在原模型上等
   * 下一轮。代价由 `triedModelIds` 账本兜住：链走完就 give-up，不会无限换。
   */
  forceSwitch?: boolean;
}): Promise<CronModelFallbackPlan> {
  const rawRef = params.currentModelRef?.trim() ?? '';
  const currentId = normalizeModelIdForFailover(rawRef);
  // 空 ref = 任务被旧版兜底清空过（表单必填，用户造不出来）。默认照样往下走去
  // 换一个模型 —— 见文件头 2026-09-28 段。
  const currentRefMissing = !currentId;
  if (currentRefMissing && params.switchWhenCurrentRefMissing === false) {
    return { action: 'give-up', reason: 'empty-model-ref' };
  }

  const catalog =
    params.availableModelIds && params.availableModelIds.size > 0
      ? params.availableModelIds
      : null;
  if (!catalog) {
    return { action: 'give-up', reason: 'no-catalog' };
  }

  // （`currentId &&` 那一半照旧：空 ref 没有"还在不在"可言，跳过这一判。）
  // 刷新目录后模型还在 → 保持既有行为（拿同一个模型重跑一次）。但**上游已经
  // 明说没有这个模型**时这个前提不成立：目录是列表接口给的，上游是推理网关，
  // 两者不一致时「目录里有它」正是失败的原因，再重跑只是把同一个死模型再喂一次
  // （判据与实测见 `currentModelRejectedUpstream`）。
  //
  // 「在目录里」还有第二种失效形态：模型**能力证伪**（不会用引擎的 tool-search
  // 目录，见 coworkAutoFailover 的 AUTO_FAILOVER_UNFIT_MODELS）。它在目录里、
  // 也不报错，所以这一判会恒成立 —— 但它一次工具都不会调，定时任务钉在它身上
  // 只会空转，而引擎把空转按成功收尾，失败钩子永远等不到错误。2026-10-13 客户机
  // 实证：job 7a8de524「测试12334」与 d0eb3a45「成语」在 09:48 被兜底写成
  // `lobsterai-server/MiniMax-M2.5` 后，09:48 → 11:07 → 11:40 → 14:01 每轮都只
  // 输出一句「…先进行搜索：」就 run_completed，任务里显示的却一直是"已完成"。
  // 候选过滤（resolveNextAutoFailoverModel 里那道 UNFIT 检查）只管**别挑它**，
  // 管不住**已经写进任务**的这一种，所以这一判必须自己再看一眼。
  const currentModelUnfit = isAutoFailoverUnfitModel(rawRef);
  if (
    !params.currentModelRejectedUpstream
    && !params.currentModelFailedByContextOverflow
    && !params.forceSwitch
    && !currentModelUnfit
    && currentId
    && catalog.has(currentId)
  ) {
    return { action: 'retry-current' };
  }

  // 空串不能留在 tried 里：它不匹配任何候选，留着只是噪音（下游按 id 相等过滤）。
  const triedModelIds = [...(params.triedModelIds ?? []), currentId].filter(Boolean);
  const chainTier = currentId ? tierOfChainMember(currentId) : null;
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
  // 原 ref 丢了（清空过）时剥不出来，用调用方给的缺省前缀补上。
  const slashIndex = rawRef.indexOf('/');
  const providerPrefix = slashIndex >= 0
    ? rawRef.slice(0, slashIndex + 1)
    : (currentRefMissing
      ? params.providerPrefixWhenCurrentRefMissing ?? `${PROVIDER_LOBSTERAI_SERVER}/`
      : '');
  return {
    action: 'switch',
    modelRef: `${providerPrefix}${chosen}`,
    tier: chosenTier,
    decidedBy,
  };
}