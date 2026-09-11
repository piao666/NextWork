// Command config resolver that combines secret materialization with optional plugin auto-enable.
import { applyPluginAutoEnable } from "../config/plugin-auto-enable.js";
import { resolveCommandSecretRefsViaGateway, } from "./command-secret-gateway.js";
/** Resolve command-scoped secrets and return both raw resolved and effective config views. */
export async function resolveCommandConfigWithSecrets(params) {
    const { resolvedConfig, diagnostics } = await resolveCommandSecretRefsViaGateway({
        config: params.config,
        commandName: params.commandName,
        targetIds: params.targetIds,
        ...(params.agentId !== undefined ? { agentId: params.agentId } : {}),
        ...(params.mode ? { mode: params.mode } : {}),
        ...(params.allowedPaths ? { allowedPaths: params.allowedPaths } : {}),
        ...(params.forcedActivePaths ? { forcedActivePaths: params.forcedActivePaths } : {}),
        ...(params.optionalActivePaths ? { optionalActivePaths: params.optionalActivePaths } : {}),
        ...(params.allowLocalExecSecretRefs !== undefined
            ? { allowLocalExecSecretRefs: params.allowLocalExecSecretRefs }
            : {}),
        ...(params.scrubUnresolvedSecretRefs !== undefined
            ? { scrubUnresolvedSecretRefs: params.scrubUnresolvedSecretRefs }
            : {}),
    });
    if (params.runtime) {
        for (const entry of diagnostics) {
            params.runtime.error(`[secrets] ${entry}`);
        }
    }
    const effectiveConfig = params.autoEnable
        ? applyPluginAutoEnable({
            config: resolvedConfig,
            env: params.env ?? process.env,
        }).config
        : resolvedConfig;
    return {
        resolvedConfig: resolvedConfig,
        effectiveConfig: effectiveConfig,
        diagnostics,
    };
}
