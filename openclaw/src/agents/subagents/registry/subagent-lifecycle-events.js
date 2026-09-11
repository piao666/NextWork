/**
 * Shared subagent lifecycle event literals.
 *
 * Event writers and readers use these constants to keep subagent target,
 * end-reason, and outcome values stable across registry/runtime boundaries.
 */
/** Target kind used for subagent lifecycle events. */
export const SUBAGENT_TARGET_KIND_SUBAGENT = "subagent";
/** End reason for a completed subagent run. */
export const SUBAGENT_ENDED_REASON_COMPLETE = "subagent-complete";
/** End reason for a failed subagent run. */
export const SUBAGENT_ENDED_REASON_ERROR = "subagent-error";
/** End reason for an explicitly killed subagent run. */
export const SUBAGENT_ENDED_REASON_KILLED = "subagent-killed";
/** Successful subagent lifecycle outcome. */
export const SUBAGENT_ENDED_OUTCOME_OK = "ok";
/** Error subagent lifecycle outcome. */
export const SUBAGENT_ENDED_OUTCOME_ERROR = "error";
/** Timeout subagent lifecycle outcome. */
export const SUBAGENT_ENDED_OUTCOME_TIMEOUT = "timeout";
/** Killed subagent lifecycle outcome. */
export const SUBAGENT_ENDED_OUTCOME_KILLED = "killed";
