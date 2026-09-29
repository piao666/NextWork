export const CoworkSystemMessageKind = {
  ContextCompaction: 'context_compaction',
  ForkCompactionSummary: 'fork_compaction_summary',
  // Left behind by resetRunningSessions() when the app died mid-turn. Distinct
  // from an engine-side error: nothing failed, the process was restarted under
  // the running turn and its tool result never came back (2026-09-21).
  InterruptedTurn: 'interrupted_turn',
} as const;
export type CoworkSystemMessageKind =
  typeof CoworkSystemMessageKind[keyof typeof CoworkSystemMessageKind];

export const ContextCompactionMode = {
  Auto: 'auto',
  Manual: 'manual',
} as const;
export type ContextCompactionMode =
  typeof ContextCompactionMode[keyof typeof ContextCompactionMode];

export const ContextCompactionStatus = {
  Running: 'running',
  Completed: 'completed',
  Retrying: 'retrying',
  Failed: 'failed',
} as const;
export type ContextCompactionStatus =
  typeof ContextCompactionStatus[keyof typeof ContextCompactionStatus];

const INTERNAL_SESSION_BOUNDARY_SYSTEM_TEXT_RE = /^[\s`*_~"'()[\]{}<>.,!?;:=+\-]*(?:compaction|reset)[\s`*_~"'()[\]{}<>.,!?;:=+\-]*$/i;

/** Returns true for engine bookkeeping labels projected as system text. */
export const isInternalSessionBoundarySystemText = (text: string): boolean => {
  return INTERNAL_SESSION_BOUNDARY_SYSTEM_TEXT_RE.test(text.trim());
};

/** @deprecated Use isInternalSessionBoundarySystemText instead. */
export const isInternalCompactionSystemText = isInternalSessionBoundarySystemText;

/**
 * Canonical prefix the engine puts on model-facing internal system turns
 * (restart recovery, stranded-reply retry, subagent resume — see
 * openclaw/src/sessions/system-turn-prompt.ts). The engine hands these to the
 * client as role `user`, not `system`, so INTERNAL_SESSION_BOUNDARY_SYSTEM_TEXT_RE
 * above never sees them. Left unfiltered they surface as user messages in the
 * transcript and make `chat.history` look non-empty, which is what made the app
 * mint a fresh "[OpenClaw]" session on every launch (2026-09-29).
 */
const ENGINE_SYSTEM_TURN_PREFIX_RE = /^\[System\](?:\s|$)/;

/** True for engine-internal system turns projected as user-role text. */
export const isEngineSystemTurnText = (text: string): boolean =>
  ENGINE_SYSTEM_TURN_PREFIX_RE.test(text.trim());
