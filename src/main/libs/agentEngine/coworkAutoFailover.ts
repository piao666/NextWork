/**
 * Auto-mode model failover (2026-09-17 leader decision ①: "auto 模式不能
 * 写死，需要有保底" — a model the backend disabled, an overloaded model or
 * a rate-limited model must switch to the next candidate and retry the turn
 * instead of surfacing the raw error to the user).
 *
 * Scope (mirrors the 0914 review #10 plan plus the 2026-09-17 addition):
 * - Switchable failures: rate_limit / overloaded / server_error (failover
 *   reason or provider failure kind) and the LobsterAI HTTP 403 shape
 *   (model disabled/removed server-side — the "后端把模型关了" case).
 * - NOT switchable: auth / billing (account problems follow the account,
 *   not the model), 400-class parameter errors (a different model mostly
 *   fails the same way), and timeouts (the engine watchdog already owns
 *   timeout recovery; most timeouts are network, not model, and switching
 *   would just thrash candidates).
 * - Candidates are DOMESTIC ONLY (0914 review #1 red line: auto mode never
 *   routes to overseas models). Ordered chains measured from the 0911/0914
 *   probes (docs/复杂度路由/问题统计与处置台账.md §三) plus the 2026-09-17
 *   leader-named picks glm-5.3 / glm-5.2. When a live model-catalog snapshot
 *   is available, candidates missing from the catalog are skipped so a
 *   retired model is never re-selected; without a snapshot the chain runs
 *   as-is (the tried-list still prevents loops).
 *
 * Pure module: no fs, no electron imports; the adapter injects the catalog
 * snapshot, so this stays unit-testable.
 */

/**
 * ══ 改这条链路之前必读（产品纪律，2026-09-22 用户点名要求写进代码）══
 *
 * 模型自动切换**只属于 auto 模式**。判据是渲染层按**会话**判出的模式
 * （renderer services/modelModePreference.ts，2026-09-24 起按会话归属，不再是
 * 一枚 app 级 localStorage 键），经 preload → main 各 handler → adapter 的
 * startSession/continueSession → runTurn 的 `manualModelSelection` 一路透传
 * （这条链任何一段漏传都会退化成"恒为 false"，等于把用户的手选当 auto，
 * 改动时务必逐段确认）。**不是**"会话里有没有 override" —— override 可能是
 * 系统自己写进去的脏数据，也可能是用户真的选了它，光看数据层分不出来。
 *
 * 1) auto 态：引擎报错就自己换模型重试，用户不该看到引擎报错（"只要报错就
 *    自己换模型"）。候选**只**从下面的 AUTO_FAILOVER_CANDIDATE_CHAINS 里取：
 *    按 tier 顺序走、跳过已试过的、再按实时清单过滤掉已下架的；链走完还失败
 *    才把原始错误交出去，绝不循环、绝不自造候选。
 * 2) 手选态：用户选了啥就是啥。模型下架 / 被禁用 / 报 403 / "model not
 *    allowed" —— 一律**不动**这个选择，也不换模型重试，把引擎的原始报错如实
 *    展示，由用户自己改（2026-09-22 用户原话："非 auto 模式下用户选择了啥
 *    模型就展示啥模型，报错也展示"、"不要改，auto 模式才改"）。看着像脏数据的
 *    陈旧引用同理：手选态下宁可让它报错，也不能替用户清掉或换掉。
 * 3) 换模型时**只走路由链**，绝不能把用户手选的模型、或非 auto 路径上的模型
 *    当成候选 —— 那等于把用户的选择偷偷搬进 auto 的路由里。
 *
 * 落点清单（动其中任何一处，都回到这份纪律复核一遍）：
 *   - main.ts   resolveCoworkRunModelRef —— auto 态的陈旧引用清理
 *   - main.ts   ensureServerModelReadyForRunWithAutoFailover —— 候选重试
 *   - adapter   runTurn 的陈旧引用清理、resolveStartupModelRejectionFailover
 *   - adapter   引擎档位路由升级、vision 路由
 * 所有落点都必须带 `options.manualModelSelection !== true` 这一刀。
 */

/** Structural subset of OpenClawSafeRuntimeErrorMetadata — kept local so
 * this module does not import the 12k-line adapter. */
export type AutoFailoverErrorMetadata = {
  failoverReason?: string;
  providerRuntimeFailureKind?: string;
  provider?: string;
  httpCode?: string;
};

const SWITCHABLE_FAILOVER_REASONS = new Set(['rate_limit', 'overloaded', 'server_error']);
const SWITCHABLE_FAILURE_KINDS = new Set(['rate_limit', 'overloaded', 'empty_response', 'upstream_html']);

/** Reason that marks the model as gone/forbidden server-side (the
 * "backend disabled the model" case, e.g. the 2026-09-16 pro-403). */
/**
 * The provider prefix every server-side model ref carries
 * (`lobsterai-server/qwen3.6-flash`). Exported so the cron fallback planner can
 * restore it when a job's model ref was cleared and the prefix is no longer
 * recoverable from the job itself — the candidate chains are all server-side
 * models, so this is the only prefix they can appear under.
 */
export const PROVIDER_LOBSTERAI_SERVER = 'lobsterai-server';
const HTTP_FORBIDDEN = '403';

/**
 * True when a failed turn with this metadata should try the next auto
 * candidate instead of failing the turn. Absent metadata (unclassifiable
 * engine failures) does NOT fail over — an unknown shape gets the honest
 * error, not a silent model swap.
 */
export function isAutoFailoverEligibleError(metadata: AutoFailoverErrorMetadata | undefined): boolean {
  if (!metadata) return false;

  const failoverReason = metadata.failoverReason?.trim();
  if (failoverReason && SWITCHABLE_FAILOVER_REASONS.has(failoverReason)) {
    return true;
  }

  const failureKind = metadata.providerRuntimeFailureKind?.trim();
  if (failureKind && SWITCHABLE_FAILURE_KINDS.has(failureKind)) {
    return true;
  }

  // Model disabled/removed server-side: the LobsterAI 403 access-denied
  // shape. A user-picked model still surfaces the error (picked sessions
  // never enter the failover path), an auto session switches candidates.
  if (
    metadata.provider?.trim() === PROVIDER_LOBSTERAI_SERVER
    && metadata.httpCode?.trim() === HTTP_FORBIDDEN
  ) {
    return true;
  }

  return false;
}

export type AutoFailoverTier = 'strong' | 'default';

/**
 * Domestic candidate chains, quality-ordered within each tier. The failing
 * model is skipped by the tried-list, not by chain position — a chain entry
 * that is the session's baseline simply never wins resolution.
 *
 * Ordering source (2026-09-21): the algorithm handbook's composite leaderboard
 * (docs/复杂度路由/复杂度路由技术开发手册.md §榜单) — sorted by 综合分
 * descending, tier boundary at 60 (≥60 strong, <60 fast), overseas models
 * excluded per the 0914 red line. The handbook's own tier pools are replaced
 * by this ranking; `glm-5.2` / `glm-5.3` / `kimi-k2.6` stay in the chain even
 * though the local test catalog lacks them (test and production catalogs
 * differ; the catalog filter below drops genuinely retired ids at runtime).
 *
 * `glm-5.3` leads the strong chain and `deepseek-v4-pro-0813` follows: an
 * explicit 2026-09-21 product call (Zhipu preferred in real use), overriding
 * the leaderboard's score order for these two slots only. `glm-5.3` carries
 * no leaderboard score; the rest of the chain keeps the descending-score
 * order. `qwen3.7-max` ranks 67.6 here but measured ttft 8.99s in the 0911
 * probe; it stays because the handbook ranks it, and the latency dimension
 * that would demote it is not implemented.
 */
export const AUTO_FAILOVER_CANDIDATE_CHAINS: Record<AutoFailoverTier, readonly string[]> = {
  strong: [
    'glm-5.3',                    // product pick — Zhipu first
    'deepseek-v4-pro-0813',       // 69.1
    'kimi-k2.6',                  // 70.9
    'glm-5.2',                    // 68.1
    'qwen3.7-max',                // 67.6 (ttft 8.99s measured)
    'kimi-k2.5',                  // 65.2
    'doubao-seed-2-0-pro-260215', // 63.5
    'glm-5.1',                    // 62.9
    'deepseek-v4-flash-0731',     // 61.6
    'qwen3.5-flash',              // 61.4
    'qwen3.6-plus',               // 60.9
  ],
  default: [
    'MiniMax-M2.5',                // 54.9
    'qwen3.6-flash',               // 54.3
    'doubao-seed-2-0-lite-260215', // 50.1
    'doubao-seed-2-0-mini-260215', // 44.6
    'qwen3.5-plus',                // 42.3
  ],
};

/** 'lobsterai-server/deepseek-v4-pro-0813' → 'deepseek-v4-pro-0813' (a bare
 * short id passes through) so chain ids and engine model refs compare on
 * the same axis. */
export function normalizeModelIdForFailover(modelRef: string): string {
  const trimmed = modelRef?.trim() ?? '';
  const slashIndex = trimmed.indexOf('/');
  return slashIndex >= 0 ? trimmed.slice(slashIndex + 1) : trimmed;
}

/**
 * 会话里攥着的、已被服务端下架的模型引用。
 *
 * 2026-09-22 用户实测（"当前模型已不可用，请重新选择"，auto 模式也报）：
 * 老会话把当时的模型写进了 `modelOverride`，服务端随后删掉该模型 —— 会话里
 * 的引用没人清，每轮 `sessions.patch` 都拿它下发，网关按新配置拒掉
 * （`model not allowed: lobsterai-server/qwen3.6-flash`，日志 14:03:19），
 * 整轮失败。更糟的是这个陈旧引用的短 id 与 agent 默认模型不相等，
 * `isSessionModelUserPicked` 会把它误判成"用户手选"，于是引擎路由、
 * vision 路由、auto failover 全部让路 —— 系统自己造成的脏数据被当成了用户决定。
 *
 * 判据只认 `lobsterai-server/<id>` 形式的显式 ref：裸 id 可能属于自定义
 * provider，清单里查不到不代表下架，不动它。没有清单快照时一律不判（宁可不清理，
 * 也不误清用户真正选中的模型）。
 */
export function isRetiredServerModelRef(
  modelRef: string | undefined | null,
  availableModelIds?: ReadonlySet<string> | null,
): boolean {
  const ref = modelRef?.trim() ?? '';
  if (!ref || !availableModelIds || availableModelIds.size === 0) {
    return false;
  }
  const slashIndex = ref.indexOf('/');
  if (slashIndex < 0 || ref.slice(0, slashIndex) !== PROVIDER_LOBSTERAI_SERVER) {
    return false;
  }
  return !availableModelIds.has(normalizeModelIdForFailover(ref));
}

/**
 * 网关以"这个模型不在我能用的清单里"拒绝了一次 patch。
 *
 * `model not allowed: <provider>/<model>` 是引擎对 session model 的校验回执
 * （sessions.patch → INVALID_REQUEST），2026-09-22 实测它出现在
 * "model sync before chat.send" 这一步：配置热载已经完成，会话里那份旧模型
 * 引用仍在往下发。对 auto 会话来说这是**换一个模型重试**的信号，不是要展示给
 * 用户的错误（用户 2026-09-22 要求："auto 模式只要报错就自己换模型"）。
 */
export function isModelNotAllowedError(message: string | undefined | null): boolean {
  return /model not allowed/i.test(message ?? '');
}

/**
 * Next candidate for a failed auto turn, or null when the chain is
 * exhausted (the turn then fails with the honest error — never loops).
 *
 * Resolution order: chain entries after dedup against the tried-list
 * (failed baseline included by the caller), filtered by the catalog when
 * one is provided (entries absent from the catalog are retired server-side
 * and must not be selected).
 */
export function resolveNextAutoFailoverModel(input: {
  tier: AutoFailoverTier;
  triedModels: string[];
  /** Live catalog model ids (short ids). Null/undefined = no snapshot. */
  availableModelIds?: ReadonlySet<string> | null;
}): string | null {
  const tried = new Set(
    (input.triedModels ?? [])
      .map(model => normalizeModelIdForFailover(model))
      .filter(Boolean),
  );
  const chain = AUTO_FAILOVER_CANDIDATE_CHAINS[input.tier] ?? [];
  for (const candidate of chain) {
    if (tried.has(candidate)) continue;
    if (input.availableModelIds && !input.availableModelIds.has(candidate)) continue;
    return candidate;
  }
  return null;
}

/**
 * Strong-tier model a routing upgrade switches to.
 *
 * 2026-09-21: the CHAIN HEAD drives upgrades — it replaces the hardcoded
 * `DIRECT_STRONG_TIER_MODEL = 'deepseek-v4-pro-0813'` (which lived in
 * directCoworkClassify.ts and made a product reorder of the strong chain
 * affect only failover order, never the model complex turns actually ran
 * on). The head is now glm-5.3 by product call. With a catalog snapshot the
 * first live candidate wins, so a chain head retired server-side upgrades
 * to the next live model instead of failing every complex turn; without a
 * snapshot the head is used as-is.
 *
 * Historical note on the chain's measured candidates (0911 probe via the
 * token proxy, max_tokens=256): deepseek-v4-pro-0813 ttft 2.71s / total
 * 3.05s (+1.1s first-token over the flash baseline); rejected picks
 * qwen3.7-max ttft 8.99s, glm-5 14.83s. Overseas models are excluded by the
 * 0914 red line, so the chain is domestic-only.
 */
export function resolveStrongTierModel(
  availableModelIds?: ReadonlySet<string> | null,
): string {
  const chain = AUTO_FAILOVER_CANDIDATE_CHAINS.strong;
  if (availableModelIds) {
    const live = chain.find(candidate => availableModelIds.has(candidate));
    if (live) return live;
  }
  return chain[0] ?? '';
}

/**
 * Tier a model belongs to, decided by chain membership.
 *
 * 2026-09-21: replaces the `=== DIRECT_STRONG_TIER_MODEL` equality checks
 * (openclawRuntimeAdapter, main.ts). Once the upgrade target is resolved
 * from the chain head, "is this the strong model" can no longer be a
 * single-id comparison — a failed glm-5.3 would have been classed 'default'
 * and demoted into the fast chain, the exact opposite of intended. Ids
 * absent from both chains keep the previous default-tier behaviour.
 */
export function resolveTierForModel(model: string): AutoFailoverTier {
  const id = normalizeModelIdForFailover(model);
  return AUTO_FAILOVER_CANDIDATE_CHAINS.strong.includes(id) ? 'strong' : 'default';
}

/**
 * Auto failover is on by default in production (leader decision 2026-09-17).
 * Opt out for an incident with COWORK_AUTO_FAILOVER=0.
 */
export function isAutoFailoverEnabled(): boolean {
  return process.env.COWORK_AUTO_FAILOVER !== '0';
}

/**
 * Model an auto turn carrying image attachments runs on (2026-09-22 user
 * request: "auto 模式贴图要自动切到能读图的模型，不该提示模型看不懂图").
 *
 * Why this exists: the tier chains above are ranked on TEXT capability only —
 * both the fast baselines (deepseek-v4-flash-0731, glm-5.1) and the strong
 * heads (glm-5.3, deepseek-v4-pro-0813) are text-only. An image turn left on
 * them either renders nothing (the renderer degrades the attachment to a file
 * path when it believes the model is blind) or dies upstream with
 * `400 ... [Unexpected item type in content.]` (the 2026-09-20 qwen3.7-max
 * shape). Neither is acceptable: an image IS the task, so the turn must move
 * to a model that can see it.
 *
 * Resolution order mirrors `resolveStrongTierModel`: walk the SAME strong then
 * default chain and take the first candidate present in the live
 * image-capable catalog, which inherits the 0914 red line (auto never routes
 * overseas — the chains are domestic-only) and the handbook's quality order
 * for free. A catalog whose image-capable members are all off-chain falls back
 * to its own first entry, so a re-ranked or newly-added vision model still
 * works without touching this file. Null means "no vision-capable model
 * resolvable" — the caller then leaves the turn's model alone rather than
 * inventing one.
 *
 * The caller owns capability detection (supportsImage + modelType !== 2, see
 * resolveServerModelSupportsImage in shared/providers/constants.ts); this
 * function only orders ids it is given, keeping it a pure chain resolver.
 *
 * 2026-09-22 user decision on the two directions (do not conflate them):
 * - READING an image/video goes to the TOP model that can read it — this
 *   resolver. The turn switches even when its current model happens to read
 *   images (the measured case: qwen3.6-flash on a qwen3.6-flash baseline
 *   classified the turn `qa:knowledge/simple` and never upgraded).
 * - GENERATING an image/video keeps its own setting (the catalog's default
 *   image model, `isDefaultImage`), untouched by this route.
 */
export function resolveVisionCapableModel(
  visionCapableModelIds?: ReadonlyArray<string> | null,
): string | null {
  const ids = (visionCapableModelIds ?? [])
    .map(model => normalizeModelIdForFailover(model))
    .filter(Boolean);
  if (ids.length === 0) {
    return null;
  }

  const available = new Set(ids);
  const chain = [
    ...AUTO_FAILOVER_CANDIDATE_CHAINS.strong,
    ...AUTO_FAILOVER_CANDIDATE_CHAINS.default,
  ];
  return chain.find(candidate => available.has(candidate)) ?? ids[0] ?? null;
}
