// OpenClaw assistant planning converts fuzzy user text into one safe command.
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { prepareSystemAgentRunAdmission } from "../agents/admitted-run-context.js";
import { extractAgentRunText } from "../agents/agent-run-result.js";
import { SessionManager } from "../agents/sessions/session-manager.js";
import { SYSTEM_AGENT_ASSISTANT_SYSTEM_PROMPT, SYSTEM_AGENT_GREETING_SYSTEM_PROMPT, buildSystemAgentAssistantUserPrompt, buildSystemAgentGreetingUserPrompt, parseSystemAgentAssistantPlanText, } from "./assistant-prompts.js";
import { resolveSystemAgentAssistantTimeoutMs } from "./assistant-timeout.js";
import { SystemAgentInferenceUnavailableError } from "./inference-error.js";
import { resolveSystemAgentExpectedAgentHarnessRuntimeArtifact, resolveSystemAgentVerifiedInferenceRoute, } from "./verified-inference.js";
export { buildSystemAgentAssistantUserPrompt, parseSystemAgentAssistantPlanText, } from "./assistant-prompts.js";
const SYSTEM_AGENT_PLANNER_RESPONSE_SCHEMA = {
    type: "object",
    properties: {
        reply: { type: "string" },
        command: { type: "string" },
    },
    required: ["reply"],
    additionalProperties: false,
};
export async function planSystemAgentCommand(params) {
    return await planSystemAgentCommandWithConfiguredModel(params);
}
/** Plan only through the configured default agent's verified route. */
export async function planSystemAgentCommandWithConfiguredModel(params) {
    const input = params.input.trim();
    if (!input) {
        return null;
    }
    const prompt = buildSystemAgentAssistantUserPrompt({
        input,
        overview: params.overview,
        ...(params.history ? { history: params.history } : {}),
        ...(params.pendingOperation ? { pendingOperation: params.pendingOperation } : {}),
    });
    const result = await runConfiguredSystemAgentText({
        prompt,
        systemPrompt: SYSTEM_AGENT_ASSISTANT_SYSTEM_PROMPT,
        runIdPrefix: "openclaw-planner",
        verifiedInference: params.verifiedInference,
        deps: params.deps,
        responseFormat: SYSTEM_AGENT_PLANNER_RESPONSE_SCHEMA,
    });
    const parsed = parseSystemAgentAssistantPlanText(result?.text);
    return parsed && result ? { ...parsed, modelLabel: result.modelLabel } : null;
}
/** One tool-free, verified inference turn for the cached caretaker greeting. */
export async function planSystemAgentGreetingWithConfiguredModel(params) {
    const result = await runConfiguredSystemAgentText({
        prompt: buildSystemAgentGreetingUserPrompt(params),
        systemPrompt: SYSTEM_AGENT_GREETING_SYSTEM_PROMPT,
        runIdPrefix: "openclaw-greeting",
        verifiedInference: params.verifiedInference,
        deps: params.deps,
        timeoutMs: params.timeoutMs,
    });
    return result ? { text: result.text, modelRef: result.modelLabel } : null;
}
async function runConfiguredSystemAgentText(params) {
    const route = await requireVerifiedPlannerRoute(params.verifiedInference, params.deps);
    let expectedAgentHarnessRuntimeArtifact;
    try {
        expectedAgentHarnessRuntimeArtifact = resolveSystemAgentExpectedAgentHarnessRuntimeArtifact(params.verifiedInference);
    }
    catch (error) {
        throw new SystemAgentInferenceUnavailableError("planner", [error]);
    }
    const tempDir = await (params.deps?.createTempDir ?? createTempPlannerDir)();
    let text;
    let preparedRunAdmission;
    try {
        const runId = `${params.runIdPrefix}-${randomUUID()}`;
        const timeoutMs = params.timeoutMs ??
            (params.deps?.resolveAssistantTimeoutMs ?? resolveSystemAgentAssistantTimeoutMs)(route);
        preparedRunAdmission = prepareSystemAgentRunAdmission(route.runConfig, runId, route.agentId, "system-agent.assistant");
        const shared = {
            sessionId: `${runId}-session`,
            // OpenClaw is the planner surface, but the configured roster owner supplies runtime policy.
            agentId: route.agentId,
            trigger: "manual",
            sessionFile: `in-memory:${runId}`,
            sessionManager: SessionManager.inMemory(tempDir),
            workspaceDir: tempDir,
            cwd: tempDir,
            agentDir: route.agentDir,
            config: route.runConfig,
            prompt: params.prompt,
            provider: route.provider,
            model: route.model,
            timeoutMs,
            thinkLevel: "off",
            runId,
            extraSystemPrompt: params.systemPrompt,
            extraSystemPromptStatic: params.systemPrompt,
            messageChannel: "openclaw",
            messageProvider: "openclaw",
            disableTools: true,
            disableTrajectory: true,
            ...(params.responseFormat ? { streamParams: { responseFormat: params.responseFormat } } : {}),
            ...(route.authProfileId ? { authProfileId: route.authProfileId } : {}),
        };
        const result = route.runner === "cli"
            ? await (params.deps?.runCliAgent ?? (await import("../agents/cli-runner.js")).runCliAgent)({
                ...shared,
                preparedRunAdmission,
                executionMode: "side-question",
                cleanupCliLiveSessionOnRunEnd: true,
            })
            : await (params.deps?.runEmbeddedAgent ??
                (await import("../agents/embedded-agent.js")).runEmbeddedAgent)({
                ...shared,
                preparedRunAdmission,
                toolsAllow: [],
                agentHarnessRuntimeOverride: route.agentHarnessRuntimeOverride,
                ...(expectedAgentHarnessRuntimeArtifact ? { expectedAgentHarnessRuntimeArtifact } : {}),
                cleanupBundleMcpOnRunEnd: true,
                ...(route.authProfileId ? { authProfileIdSource: "user" } : {}),
            });
        text = extractAgentRunText(result)?.trim();
    }
    catch (error) {
        if (error instanceof SystemAgentInferenceUnavailableError) {
            throw error;
        }
        text = undefined;
    }
    finally {
        preparedRunAdmission?.close();
        await (params.deps?.removeTempDir ?? removeTempPlannerDir)(tempDir);
    }
    if (!text) {
        return null;
    }
    // Cleanup is the final suspension before callers can display model text, so
    // authority must still match after cleanup completes.
    await requireVerifiedPlannerRoute(params.verifiedInference, params.deps);
    return { text, modelLabel: route.modelLabel };
}
async function requireVerifiedPlannerRoute(binding, deps) {
    if (!binding) {
        throw new SystemAgentInferenceUnavailableError("planner");
    }
    try {
        const route = await resolveSystemAgentVerifiedInferenceRoute(binding, deps);
        if (route) {
            return route;
        }
    }
    catch (error) {
        throw new SystemAgentInferenceUnavailableError("planner", [error]);
    }
    throw new SystemAgentInferenceUnavailableError("planner");
}
async function createTempPlannerDir() {
    return await fs.mkdtemp(path.join(os.tmpdir(), "openclaw-planner-"));
}
async function removeTempPlannerDir(dir) {
    await fs.rm(dir, { recursive: true, force: true });
}
