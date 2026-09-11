/** Default lane for nested agent work. */
const AGENT_LANE_NESTED = "nested" /* CommandLane.Nested */;
const AGENT_LANE_CRON_NESTED = "cron-nested" /* CommandLane.CronNested */;
export const AGENT_LANE_SUBAGENT = "subagent" /* CommandLane.Subagent */;
const AGENT_LANE_CRON = "cron" /* CommandLane.Cron */;
const NESTED_LANE = "nested";
const NESTED_LANE_PREFIX = `${NESTED_LANE}:`;
/** Resolves the lane for agent work started from cron. */
export function resolveCronAgentLane(lane) {
    const trimmed = lane?.trim();
    // Cron jobs already occupy the outer cron lane, so inner agent work needs
    // its own lane to avoid self-deadlock without widening shared nested flows.
    if (!trimmed || trimmed === AGENT_LANE_CRON) {
        return AGENT_LANE_CRON_NESTED;
    }
    return trimmed;
}
/** Resolves a per-session nested lane to serialize nested agent work. */
export function resolveNestedAgentLaneForSession(sessionKey) {
    const trimmed = sessionKey?.trim();
    if (!trimmed) {
        return AGENT_LANE_NESTED;
    }
    return `${NESTED_LANE_PREFIX}${trimmed}`;
}
/** Returns true when a lane belongs to nested agent work. */
export function isNestedAgentLane(lane) {
    if (!lane) {
        return false;
    }
    return lane === NESTED_LANE || lane.startsWith(NESTED_LANE_PREFIX);
}
