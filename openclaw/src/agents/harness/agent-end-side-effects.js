/**
 * Agent-end side effect runner.
 *
 * Harnesses use this to trigger skill experience review and plugin agent_end hooks
 * either fire-and-forget or awaited during tests/shutdown.
 */
import { createSubsystemLogger } from "../../logging/subsystem.js";
import { consumeRunSkillUsage } from "../../skills/runtime/run-usage.js";
import { awaitAgentHarnessAgentEndHook, runAgentHarnessAgentEndHook, } from "./lifecycle-hook-helpers.js";
const log = createSubsystemLogger("agents/harness");
async function runCoreAgentEndSideEffects(params) {
    const usedSkills = consumeRunSkillUsage(params.ctx.runId);
    // CLI hook contexts omit skillWorkshopAvailable, so isEligibleContext rejects them.
    if (!params.ctx.foregroundPromptContext) {
        return;
    }
    const ctx = { ...params.ctx, foregroundPromptContext: params.ctx.foregroundPromptContext };
    try {
        const { scheduleSkillExperienceReview } = await import("../../skills/workshop/experience-review-default.js");
        scheduleSkillExperienceReview({
            event: params.event,
            ctx,
            usedSkills,
            ...(params.ctx.config ? { config: params.ctx.config } : {}),
        });
    }
    catch (error) {
        // Side effects are observational; failures must not change the completed run result.
        log.warn(`skill experience review scheduling failed: ${String(error)}`);
    }
}
/** Starts agent-end side effects without waiting for completion. */
export function runAgentEndSideEffects(params) {
    void runCoreAgentEndSideEffects(params);
    runAgentHarnessAgentEndHook(params);
}
/** Runs agent-end side effects and waits for plugin/core completion. */
export async function awaitAgentEndSideEffects(params) {
    await runCoreAgentEndSideEffects(params);
    await awaitAgentHarnessAgentEndHook(params);
}
