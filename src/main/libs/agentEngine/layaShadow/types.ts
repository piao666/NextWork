/**
 * Shadow module type definitions. These describe the read-only snapshot of
 * a Native routing decision — never the mutable routing state itself.
 */
export interface ShadowPluginCandidate {
  id: string;
  description?: string;
}

export interface ShadowSkillCandidate {
  id: string;
  description: string;
}

export interface ShadowRoutingSnapshot {
  runId: string;
  sessionKey: string;
  agentId: string;
  /** User's task text (effectivePrompt) — never system context or history. */
  taskText: string;
  /** Native's plugin picks (frozen). undefined = index not sent; [] = none picked. */
  classifyPluginIds: string[] | undefined;
  /** All plugin candidates given to the classifier this turn (readonly OK). */
  pluginCandidatePool: readonly ShadowPluginCandidate[];
  /** Native's two-stage skill final. */
  turnSkillIds: string[] | undefined;
  /** Native's skill shortlist (≤3, carry-out from skillRouteOutcome). */
  skillRouteShortlistIds: string[] | undefined;
  /** Full skill index given to the router this turn (readonly OK). */
  skillIndex: readonly ShadowSkillCandidate[];
  /** Skip/sampling tags for multi-leg runs and non-standard turns. */
  tags: {
    isPrewarmTurn: boolean;
    sessionIsScheduledTask: boolean;
    failoverLeg: string | null;
    promptOrigin: string;
  };
}

export type ShadowCallStatus = 'ok' | 'timeout' | 'http_error' | 'invalid_response' | 'skipped';

export interface ShadowM1Answer {
  type: 'noul' | 'choice' | 'score' | string;
  score?: number;
  choice?: string | null;
  probabilities?: Record<string, number>;
  [key: string]: unknown;
}

export interface ShadowM1CallResult {
  status: ShadowCallStatus;
  errorClass: string | null;
  httpStatus: number | null;
  latencyMs: number;
  answers: Record<string, ShadowM1Answer> | null;
  model: string | null;
}

export interface ShadowLedgerRecord {
  at: string;
  run_id: string;
  session_key: string;
  agent_id: string;
  snapshot_digest: string;
  native: {
    classify_plugin_ids: string[];
    turn_skill_ids: string[];
    skill_shortlist_ids: string[];
  };
  m1: {
    status: ShadowCallStatus;
    plugin_answers: Record<string, number> | null;
    recommended_set: string[] | null;
    skill_choice: string | null;
    skill_valid: boolean | null;
    latency_ms: number;
    model: string | null;
  };
  tags: ShadowRoutingSnapshot['tags'];
}
