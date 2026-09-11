import { pruneMapToMaxSize } from "../../infra/map-size.js";
const MAX_TRACKED_SKILL_USAGE_RUNS = 1024;
const skillUsageByRun = new Map();
/** Records the skills the foreground run demonstrably invoked or read. */
export function recordRunSkillUsage(params) {
    const runId = params.runId;
    if (!runId) {
        return;
    }
    const usage = skillUsageByRun.get(runId) ?? new Map();
    const record = {
        name: params.name,
        source: params.source,
        activation: params.activation,
        ...(params.skillFile ? { skillFile: params.skillFile } : {}),
    };
    usage.set(`${record.source}\u0000${record.name}\u0000${record.activation}`, record);
    skillUsageByRun.set(runId, usage);
    pruneMapToMaxSize(skillUsageByRun, MAX_TRACKED_SKILL_USAGE_RUNS);
}
/** Checks whether this run demonstrably used one writable workspace skill. */
export function hasRunWorkspaceSkillUsage(params) {
    if (!params.runId) {
        return false;
    }
    for (const usage of skillUsageByRun.get(params.runId)?.values() ?? []) {
        if (usage.source === "workspace" &&
            (usage.skillFile === params.skillFile || (!usage.skillFile && usage.name === params.name))) {
            return true;
        }
    }
    return false;
}
/** Transfers one completed run's usage receipt to its terminal side effects. */
export function consumeRunSkillUsage(runId) {
    if (!runId) {
        return [];
    }
    const usage = skillUsageByRun.get(runId);
    skillUsageByRun.delete(runId);
    return usage ? [...usage.values()] : [];
}
