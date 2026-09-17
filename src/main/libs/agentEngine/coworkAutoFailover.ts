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
 */
export const AUTO_FAILOVER_CANDIDATE_CHAINS: Record<AutoFailoverTier, readonly string[]> = {
  strong: [
    'deepseek-v4-pro-0813',
    'glm-5.3',
    'glm-5.2',
    'kimi-k2.6',
    'qwen3.6-plus',
  ],
  default: [
    'deepseek-v4-flash-0731',
    'qwen3.6-flash',
    'doubao-seed-2-0-lite',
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
 * Auto failover is on by default in production (leader decision 2026-09-17).
 * Opt out for an incident with COWORK_AUTO_FAILOVER=0.
 */
export function isAutoFailoverEnabled(): boolean {
  return process.env.COWORK_AUTO_FAILOVER !== '0';
}
