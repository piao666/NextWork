/**
 * Workload evidence vocabulary for automatic OpenClaw config restarts.
 *
 * Ported from upstream `netease/main` commit b9f03477a
 * (`src/main/libs/openclawConfigObservation.ts`). Upstream's module is mostly
 * diagnostics plumbing — `writeConfigDiagnostic`, `observeConfigRecovery`, the
 * HMAC digest helper and the recovery enums — which this fork deliberately does
 * not carry: it has no consumer here and the digest helper would even add a
 * module-load side effect (a random key) for a log path we do not have. Only
 * the shared workload-state vocabulary is ported, because both the IM workload
 * tracker (`openclawImWorkloadTracker.ts`) and the restart gate in `main.ts`
 * need it.
 */

/** How much positively observed work is in flight on the gateway. */
export const ConfigWorkloadState = {
  Busy: 'busy',
  Idle: 'idle',
  Unknown: 'unknown',
} as const;
export type ConfigWorkloadState = typeof ConfigWorkloadState[keyof typeof ConfigWorkloadState];