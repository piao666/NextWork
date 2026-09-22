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
const PROVIDER_LOBSTERAI_SERVER = 'lobsterai-server';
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
