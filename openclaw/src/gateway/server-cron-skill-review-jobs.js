import { resolveSkillCollectionReviewMonitorSpecs, skillCollectionReviewMonitorAgentId, } from "../cron/skill-collection-review-monitor.js";
export async function reconcileSkillCollectionReviewJobs(params) {
    let ok = true;
    let jobs;
    try {
        jobs = await params.cron.list({ includeDisabled: true });
    }
    catch (error) {
        params.logger.warn({ err: String(error) }, "cron-skill-review: monitor inventory failed");
        return { ok: false };
    }
    params.commitGuard?.();
    const specs = resolveSkillCollectionReviewMonitorSpecs(params.cfg);
    const desired = new Set(specs.map((spec) => spec.agentId));
    for (const spec of specs) {
        try {
            await params.cron.add(spec.input, {
                enabledExplicit: true,
                systemOwned: true,
                matchesExisting: (job) => skillCollectionReviewMonitorAgentId(job) !== undefined,
                ...(params.commitGuard ? { commitGuard: params.commitGuard } : {}),
            });
        }
        catch (error) {
            params.commitGuard?.();
            ok = false;
            params.logger.warn({ agentId: spec.agentId, err: String(error) }, "cron-skill-review: monitor convergence failed");
        }
    }
    for (const job of jobs) {
        const agentId = skillCollectionReviewMonitorAgentId(job);
        if (!agentId || desired.has(agentId)) {
            continue;
        }
        try {
            await params.cron.remove(job.id, {
                systemOwned: true,
                ...(params.commitGuard ? { commitGuard: params.commitGuard } : {}),
            });
        }
        catch (error) {
            params.commitGuard?.();
            ok = false;
            params.logger.warn({ agentId, err: String(error) }, "cron-skill-review: stale monitor cleanup failed");
        }
    }
    return { ok };
}
