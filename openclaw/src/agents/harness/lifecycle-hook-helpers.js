/**
 * Agent harness lifecycle hook helpers.
 *
 * This module dispatches LLM/agent lifecycle plugin hooks and normalizes
 * before-finalize retry/finalize decisions with bounded retry accounting.
 */
import { createHash } from "node:crypto";
import { isRecord } from "@openclaw/normalization-core/record-coerce";
import { normalizeOptionalString as normalizeTrimmedString } from "@openclaw/normalization-core/string-coerce";
import { createSubsystemLogger } from "../../logging/subsystem.js";
import { getGlobalHookRunner } from "../../plugins/hook-runner-global.js";
import { resolveGlobalSingleton } from "../../shared/global-singleton.js";
import { buildAgentHookContext } from "./hook-context.js";
const log = createSubsystemLogger("agents/harness");
const FINALIZE_RETRY_BUDGET_KEY = Symbol.for("openclaw.pluginFinalizeRetryBudget");
const FINALIZE_RETRY_BUDGET_MAX_ENTRIES = 2048;
/** Returns the current global hook runner for harness lifecycle hooks. */
export function getAgentHarnessHookRunner() {
    return getGlobalHookRunner();
}
function getFinalizeRetryBudget() {
    return resolveGlobalSingleton(FINALIZE_RETRY_BUDGET_KEY, () => new Map());
}
function countFinalizeRetryBudgetEntries(budget) {
    let count = 0;
    for (const runBudget of budget.values()) {
        count += runBudget.size;
    }
    return count;
}
function pruneFinalizeRetryBudget(budget) {
    while (countFinalizeRetryBudgetEntries(budget) > FINALIZE_RETRY_BUDGET_MAX_ENTRIES) {
        const oldestRunId = budget.keys().next().value;
        if (oldestRunId === undefined) {
            return;
        }
        const oldestRunBudget = budget.get(oldestRunId);
        const oldestRetryKey = oldestRunBudget?.keys().next().value;
        if (oldestRunBudget && oldestRetryKey !== undefined) {
            oldestRunBudget.delete(oldestRetryKey);
        }
        if (!oldestRunBudget || oldestRunBudget.size === 0) {
            budget.delete(oldestRunId);
        }
    }
}
function buildFinalizeRetryInstructionKey(instruction) {
    return `instruction:${createHash("sha256").update(instruction).digest("hex")}`;
}
/** Dispatches best-effort LLM input hooks for a harness attempt. */
export function runAgentHarnessLlmInputHook(params) {
    const hookRunner = params.hookRunner ?? getGlobalHookRunner();
    if (!hookRunner?.hasHooks("llm_input") || typeof hookRunner.runLlmInput !== "function") {
        return;
    }
    void hookRunner
        .runLlmInput(params.event, buildAgentHookContext(params.ctx))
        .catch((error) => {
        log.warn(`llm_input hook failed: ${String(error)}`);
    });
}
/** Dispatches best-effort LLM output hooks for a harness attempt. */
export function runAgentHarnessLlmOutputHook(params) {
    const hookRunner = params.hookRunner ?? getGlobalHookRunner();
    if (!hookRunner?.hasHooks("llm_output") || typeof hookRunner.runLlmOutput !== "function") {
        return;
    }
    void hookRunner
        .runLlmOutput(params.event, buildAgentHookContext(params.ctx))
        .catch((error) => {
        log.warn(`llm_output hook failed: ${String(error)}`);
    });
}
async function executeAgentHarnessAgentEndHook(params) {
    const hookRunner = params.hookRunner ?? getGlobalHookRunner();
    if (!hookRunner?.hasHooks("agent_end") || typeof hookRunner.runAgentEnd !== "function") {
        return;
    }
    try {
        const options = { unrefTimeout: params.unrefTimeout ?? false };
        await hookRunner.runAgentEnd(params.event, buildAgentHookContext(params.ctx), options);
    }
    catch (error) {
        log.warn(`agent_end hook failed: ${String(error)}`);
    }
}
/** Starts agent_end hooks with unref timeout behavior. */
export function runAgentHarnessAgentEndHook(params) {
    void executeAgentHarnessAgentEndHook({ ...params, unrefTimeout: true });
}
/** Runs agent_end hooks and waits for completion. */
export async function awaitAgentHarnessAgentEndHook(params) {
    await executeAgentHarnessAgentEndHook({ ...params, unrefTimeout: false });
}
/** Runs before-finalize hooks and normalizes finalize/revise/continue decisions. */
export async function runAgentHarnessBeforeAgentFinalizeHook(params) {
    const hookRunner = params.hookRunner ?? getGlobalHookRunner();
    if (!hookRunner?.hasHooks("before_agent_finalize") ||
        typeof hookRunner.runBeforeAgentFinalize !== "function") {
        return { action: "continue" };
    }
    try {
        const eventForNormalization = {
            ...params.event,
            runId: params.event.runId ?? params.ctx.runId,
        };
        return normalizeBeforeAgentFinalizeResult(await hookRunner.runBeforeAgentFinalize(eventForNormalization, buildAgentHookContext(params.ctx)), eventForNormalization);
    }
    catch (error) {
        log.warn(`before_agent_finalize hook failed: ${String(error)}`);
        return { action: "continue" };
    }
}
function normalizeBeforeAgentFinalizeResult(result, event) {
    if (result?.action === "finalize") {
        const reason = normalizeTrimmedString(result.reason);
        return reason ? { action: "finalize", reason } : { action: "finalize" };
    }
    if (result?.action === "revise") {
        const retryCandidates = readBeforeAgentFinalizeRetryCandidates(result);
        if (retryCandidates.length > 0) {
            const reason = normalizeTrimmedString(result.reason);
            for (const retry of retryCandidates) {
                const retryInstruction = normalizeTrimmedString(retry.instruction);
                if (!retryInstruction) {
                    continue;
                }
                const maxAttempts = typeof retry.maxAttempts === "number" && Number.isFinite(retry.maxAttempts)
                    ? Math.max(1, Math.floor(retry.maxAttempts))
                    : 1;
                const retryRunId = event?.runId ?? event?.sessionId ?? "unknown-run";
                const retryKey = normalizeTrimmedString(retry.idempotencyKey) ||
                    buildFinalizeRetryInstructionKey(retryInstruction);
                // Track retry attempts per run+instruction to prevent finalize hooks
                // from creating an unbounded revise loop.
                const budget = getFinalizeRetryBudget();
                const runBudget = budget.get(retryRunId) ?? new Map();
                const nextCount = (runBudget.get(retryKey) ?? 0) + 1;
                runBudget.delete(retryKey);
                runBudget.set(retryKey, nextCount);
                budget.delete(retryRunId);
                budget.set(retryRunId, runBudget);
                pruneFinalizeRetryBudget(budget);
                if (nextCount > maxAttempts) {
                    continue;
                }
                const revisedReason = reason && reason.includes(retryInstruction)
                    ? reason
                    : [reason, retryInstruction].filter(Boolean).join("\n\n");
                return { action: "revise", reason: revisedReason };
            }
            return { action: "continue" };
        }
        const reason = normalizeTrimmedString(result.reason);
        return reason ? { action: "revise", reason } : { action: "continue" };
    }
    return { action: "continue" };
}
function readBeforeAgentFinalizeRetryCandidates(result) {
    const candidateList = result.retryCandidates;
    if (Array.isArray(candidateList) && candidateList.length > 0) {
        return candidateList.filter(isBeforeAgentFinalizeRetry);
    }
    return isBeforeAgentFinalizeRetry(result.retry) ? [result.retry] : [];
}
function isBeforeAgentFinalizeRetry(value) {
    return isRecord(value);
}
