import { resolveExecCommandHighlighting } from "../config/exec-command-highlighting.js";
import { applyExecPolicyLayer } from "../infra/exec-policy.js";
import { resolveMergedSafeBinProfileFixtures } from "../infra/exec-safe-bin-runtime-policy.js";
import { mergeGatewayAgentCliPath } from "../infra/openclaw-cli-shim.js";
import { createLazyImportLoader } from "../shared/lazy-promise.js";
import { resolveAgentConfig } from "./agent-scope.js";
import { describeExecTool } from "./bash-tools.descriptions.js";
import { execCompletionSchema, execSchema } from "./bash-tools.schemas.js";
import { EXEC_TOOL_DISPLAY_SUMMARY } from "./tool-description-presets.js";
const bashToolsModuleLoader = createLazyImportLoader(() => import("./bash-tools.js"));
/** Build the exec tool lazily so non-shell agent surfaces avoid loading bash runtime code. */
export function createLazyExecTool(defaults, presentation) {
    let loadedTool;
    let loadingTool;
    const loadTool = () => {
        if (loadedTool) {
            return Promise.resolve(loadedTool);
        }
        loadingTool ??= bashToolsModuleLoader.load().then(({ createExecTool }) => {
            loadedTool = createExecTool(defaults);
            return loadedTool;
        });
        return loadingTool;
    };
    return {
        name: "exec",
        label: "exec",
        displaySummary: presentation?.displaySummary ?? EXEC_TOOL_DISPLAY_SUMMARY,
        get description() {
            return (presentation?.description ??
                describeExecTool({
                    agentId: defaults?.agentId,
                    hasCronTool: defaults?.hasCronTool === true,
                    hasProcessTool: defaults?.processToolAvailabilityRef?.value,
                }));
        },
        get parameters() {
            return (presentation?.parameters ??
                (defaults?.processToolAvailabilityRef?.value === false ? execCompletionSchema : execSchema));
        },
        prepareBeforeToolCallParams: async (...args) => (await loadTool()).prepareBeforeToolCallParams?.(...args) ?? args[0],
        finalizeBeforeToolCallParams: (params, preparedParams) => loadedTool?.finalizeBeforeToolCallParams?.(params, preparedParams) ?? params,
        execute: async (toolCallId, params, signal, onUpdate) => (await loadTool()).execute(toolCallId, params, signal, onUpdate),
    };
}
/** Resolve global and per-agent exec defaults before runtime-only overrides. */
export function resolveExecToolConfig(params) {
    const cfg = params.cfg;
    const globalExec = cfg?.tools?.exec;
    const agentExec = cfg && params.agentId ? resolveAgentConfig(cfg, params.agentId)?.tools?.exec : undefined;
    const layeredPolicy = applyExecPolicyLayer(applyExecPolicyLayer({}, globalExec), agentExec);
    return {
        host: agentExec?.host ?? globalExec?.host,
        mode: layeredPolicy.mode,
        security: layeredPolicy.security,
        ask: layeredPolicy.ask,
        node: agentExec?.node ?? globalExec?.node,
        pathPrepend: mergeGatewayAgentCliPath(agentExec?.pathPrepend ?? globalExec?.pathPrepend),
        safeBins: agentExec?.safeBins ?? globalExec?.safeBins,
        strictInlineEval: agentExec?.strictInlineEval ?? globalExec?.strictInlineEval,
        commandHighlighting: resolveExecCommandHighlighting({
            config: cfg,
            agentId: params.agentId,
        }),
        safeBinTrustedDirs: agentExec?.safeBinTrustedDirs ?? globalExec?.safeBinTrustedDirs,
        safeBinProfiles: resolveMergedSafeBinProfileFixtures({
            global: globalExec,
            local: agentExec,
        }),
        reviewer: agentExec?.reviewer ?? globalExec?.reviewer,
        backgroundMs: agentExec?.backgroundMs ?? globalExec?.backgroundMs,
        timeoutSec: agentExec?.timeoutSeconds ?? globalExec?.timeoutSeconds,
        approvalRunningNoticeMs: agentExec?.approvalRunningNoticeMs ?? globalExec?.approvalRunningNoticeMs,
        cleanupMs: agentExec?.cleanupMs ?? globalExec?.cleanupMs,
        notifyOnExit: agentExec?.notifyOnExit ?? globalExec?.notifyOnExit,
        notifyOnExitEmptySuccess: agentExec?.notifyOnExitEmptySuccess ?? globalExec?.notifyOnExitEmptySuccess,
        applyPatch: agentExec?.applyPatch ?? globalExec?.applyPatch,
    };
}
