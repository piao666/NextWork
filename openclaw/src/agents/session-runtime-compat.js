import { getCliSessionBinding } from "../config/sessions/cli-session-binding.js";
import { isDefaultAgentRuntimeId, normalizeOptionalAgentRuntimeId } from "./agent-runtime-id.js";
import { isCliRuntimeAliasForProvider } from "./model-runtime-aliases.js";
/** Resolves the persisted runtime id, preserving locked transcript ownership. */
export function resolvePersistedSessionRuntimeId(entry) {
    const harnessRuntime = normalizeOptionalAgentRuntimeId(entry?.agentHarnessId);
    if (entry?.modelSelectionLocked === true &&
        harnessRuntime &&
        !isDefaultAgentRuntimeId(harnessRuntime)) {
        return harnessRuntime;
    }
    const runtimeOverride = normalizeOptionalAgentRuntimeId(entry?.agentRuntimeOverride);
    if (runtimeOverride && !isDefaultAgentRuntimeId(runtimeOverride)) {
        return runtimeOverride;
    }
    return harnessRuntime;
}
/** Resolves a runtime id only when it can serve the selected provider. */
export function resolveCompatibleAgentRuntimeForProvider(params) {
    const runtime = normalizeOptionalAgentRuntimeId(params.runtime);
    if (!runtime || isDefaultAgentRuntimeId(runtime)) {
        return undefined;
    }
    if (runtime === "openclaw") {
        return runtime;
    }
    const provider = params.provider?.trim().toLowerCase() ?? "";
    // The Codex harness owns both OpenClaw's virtual Codex namespace and canonical OpenAI routes.
    if (runtime === "codex" && (provider === "codex" || provider === "openai")) {
        return runtime;
    }
    return isCliRuntimeAliasForProvider({ provider, runtime, cfg: params.cfg }) ? runtime : undefined;
}
/** Resolves a persisted runtime override only when it can serve the selected provider. */
export function resolveSessionRuntimeOverrideForProvider(params) {
    const lockedHarness = normalizeOptionalAgentRuntimeId(params.entry?.agentHarnessId);
    if (params.entry?.modelSelectionLocked === true &&
        lockedHarness &&
        !isDefaultAgentRuntimeId(lockedHarness)) {
        // A locked transcript stays with its creating harness; provider metadata on
        // internal turns must not reinterpret that runtime as a CLI backend.
        return lockedHarness;
    }
    // agentHarnessId records the runtime that produced the existing transcript;
    // it must not override the runtime selected for the next turn.
    return resolveCompatibleAgentRuntimeForProvider({
        provider: params.provider,
        runtime: params.entry?.agentRuntimeOverride,
        cfg: params.cfg,
    });
}
/** Resolves the native CLI transcript that owns manual compaction for a session. */
export function resolveManualCompactionCliTarget(params) {
    const runtimeOverride = normalizeOptionalAgentRuntimeId(params.entry?.agentRuntimeOverride);
    const runtimeConfig = runtimeOverride && getCliSessionBinding(params.entry, runtimeOverride) ? params.cfg : undefined;
    const historicalRuntime = normalizeOptionalAgentRuntimeId(params.entry?.agentHarnessId);
    const historicalRuntimeConfig = historicalRuntime && getCliSessionBinding(params.entry, historicalRuntime)
        ? params.cfg
        : undefined;
    const selectedRuntime = resolveSessionRuntimeOverrideForProvider({
        provider: params.provider,
        entry: params.entry,
        // Setup discovery is only relevant when this runtime owns a native transcript.
        // Model-picker overrides without a binding must stay on the generic compaction path.
        cfg: runtimeConfig,
    });
    const persistedRuntime = params.entry?.modelSelectionLocked === true
        ? resolvePersistedSessionRuntimeId(params.entry)
        : (selectedRuntime ??
            (params.entry?.agentRuntimeOverride
                ? undefined
                : resolveCompatibleAgentRuntimeForProvider({
                    provider: params.provider,
                    runtime: historicalRuntime,
                    cfg: historicalRuntimeConfig,
                })));
    if (persistedRuntime) {
        const cliSessionBinding = getCliSessionBinding(params.entry, persistedRuntime);
        return {
            agentHarnessId: persistedRuntime,
            cliSessionBinding,
            cliSessionId: cliSessionBinding?.sessionId,
        };
    }
    // Implicit CLI selections have no runtime override. Recover ownership from
    // the native bindings themselves, but only when exactly one runtime can
    // serve the selected provider; ambiguity must not compact the wrong history.
    const boundRuntimeIds = new Set([
        ...Object.keys(params.entry?.cliSessionBindings ?? {}),
        ...Object.keys(params.entry?.cliSessionIds ?? {}),
        ...(params.entry?.claudeCliSessionId ? ["claude-cli"] : []),
    ]);
    const compatibleBindings = [...boundRuntimeIds].flatMap((runtime) => {
        const compatibleRuntime = resolveCompatibleAgentRuntimeForProvider({
            provider: params.provider,
            runtime,
            cfg: params.cfg,
        });
        const binding = compatibleRuntime
            ? getCliSessionBinding(params.entry, compatibleRuntime)
            : undefined;
        return compatibleRuntime && binding ? [{ runtime: compatibleRuntime, binding }] : [];
    });
    const compatibleBinding = compatibleBindings.length === 1 ? compatibleBindings[0] : undefined;
    if (!compatibleBinding) {
        return {};
    }
    return {
        agentHarnessId: compatibleBinding.runtime,
        cliSessionBinding: compatibleBinding.binding,
        cliSessionId: compatibleBinding.binding.sessionId,
    };
}
