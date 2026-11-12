import type { SessionTranscriptInstance } from "../../config/sessions/session-accessor.js";
import {
  isAcpSessionKey,
  isCronSessionKey,
  isSubagentSessionKey,
} from "../../routing/session-key.js";

const HISTORY_SCAN_BLOCKED_SEGMENTS = new Set([
  "active-memory",
  "commitments",
  "heartbeat",
  "hook",
  "memory",
  "skill-workshop-history-scan",
  "skill-workshop-review",
]);

/**
 * Depth-1 admission (2026-11-03 decision, per the 2026-11-09 algorithm plan §2):
 * first-level subagent sessions are real skill-usage evidence and enter the scan
 * pool; deeper (depth ≥ 2), ACP, cron, and hook sessions stay excluded.
 *
 * Fail-closed on lineage: a subagent-keyed session only passes with an explicit
 * `spawnedBy` + `spawnDepth === 1`. Missing depth, deeper lineage, or a
 * subagent key with no lineage at all (old data / foreign keys) stays excluded —
 * `spawnDepth ?? 0` would silently pass such rows as main sessions.
 */
function isAdmittedSubagentSession(
  entry: Pick<SessionTranscriptInstance["entry"], "spawnDepth" | "spawnedBy">,
): boolean {
  return Boolean(entry.spawnedBy) && entry.spawnDepth === 1;
}

export function isSkillHistoryScanSessionEligible(
  summary: Pick<SessionTranscriptInstance, "acpOwned" | "entry" | "provenanceKnown" | "sessionKey">,
): boolean {
  const { acpOwned, entry, provenanceKnown, sessionKey } = summary;
  const subagentSession = isSubagentSessionKey(sessionKey);
  // Subagent sessions branch on lineage; everything else keeps the main-session path.
  const excludedAsSubagent = subagentSession
    ? !isAdmittedSubagentSession(entry)
    : Boolean(entry.spawnedBy) || (entry.spawnDepth ?? 0) > 0;
  if (
    !provenanceKnown ||
    acpOwned ||
    !sessionKey.trim() ||
    !entry.sessionId?.trim() ||
    excludedAsSubagent ||
    entry.pluginOwnerId ||
    entry.hookExternalContentSource ||
    isCronSessionKey(sessionKey) ||
    isAcpSessionKey(sessionKey)
  ) {
    return false;
  }
  const segments = sessionKey.toLowerCase().split(":");
  return !segments.some((segment) => HISTORY_SCAN_BLOCKED_SEGMENTS.has(segment));
}

export function compareSkillHistoryScanCandidates(
  left: { instanceId: string; updatedAtMs: number },
  right: { instanceId: string; updatedAtMs: number },
): number {
  const timestampOrder = right.updatedAtMs - left.updatedAtMs;
  if (timestampOrder !== 0) {
    return timestampOrder;
  }
  return left.instanceId < right.instanceId ? -1 : left.instanceId > right.instanceId ? 1 : 0;
}
