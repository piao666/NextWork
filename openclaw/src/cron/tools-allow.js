/** Returns whether a cron job can construct or execute OpenClaw agent tools. */
export function cronJobUsesToolRuntime(job) {
    return (job.payload.kind === "agentTurn" ||
        job.payload.kind === "script" ||
        Boolean(job.trigger?.script.trim()));
}
/** Stamps an explicit unrestricted cap without changing jobs that already carry one. */
export function applyDefaultCronToolsAllow(job) {
    if (cronJobUsesToolRuntime(job) && job.payload.toolsAllow === undefined) {
        job.payload.toolsAllow = ["*"];
    }
}
