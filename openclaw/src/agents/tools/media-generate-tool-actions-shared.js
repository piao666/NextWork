/**
 * Shared media generation list/status actions.
 *
 * Builds provider list output, active-task status, and duplicate-guard responses for image/video/music tools.
 */
import { listMediaGenerationProviderModels, synthesizeMediaGenerationCatalogEntries, } from "../../../packages/media-generation-core/src/catalog.js";
import { getProviderEnvVars } from "../../secrets/provider-env-vars.js";
import { isCapabilityProviderConfigured } from "./media-tool-shared.js";
/** Builds a provider list result with config/auth status and synthetic catalog entries. */
export function createMediaGenerateProviderListActionResult(params) {
    if (params.providers.length === 0) {
        return {
            content: [{ type: "text", text: params.emptyText }],
            details: { providers: [] },
        };
    }
    const providerDetails = params.providers.map((provider) => {
        const modes = params.listModes(provider);
        const models = listMediaGenerationProviderModels(provider);
        return {
            id: provider.id,
            ...(provider.label ? { label: provider.label } : {}),
            ...(provider.defaultModel ? { defaultModel: provider.defaultModel } : {}),
            models,
            modes,
            configured: isCapabilityProviderConfigured({
                providers: params.providers,
                provider,
                cfg: params.cfg,
                workspaceDir: params.workspaceDir,
                agentDir: params.agentDir,
                authStore: params.authStore,
            }),
            authEnvVars: getProviderEnvVars(provider.id),
            capabilities: provider.capabilities,
            // Catalog entries are generated for model browser/search without invoking provider code.
            catalog: synthesizeMediaGenerationCatalogEntries({
                kind: params.kind,
                provider,
                modes,
            }),
        };
    });
    const lines = providerDetails.flatMap((details, index) => {
        const provider = params.providers.at(index);
        if (!provider) {
            return [];
        }
        const authHints = getProviderEnvVars(provider.id);
        const capabilities = params.summarizeCapabilities(provider);
        const modelLine = details.models.length > 0 ? details.models.join(", ") : "unknown";
        const authHint = params.formatAuthHint?.({ id: details.id, authEnvVars: authHints }) ??
            (authHints.length > 0 ? `set ${authHints.join(" / ")} to use ${details.id}/*` : undefined);
        const modelCapabilityLines = details.catalog.flatMap((entry) => {
            if (!provider.catalogByModel?.[entry.model]) {
                return [];
            }
            const modelProvider = {
                ...provider,
                capabilities: entry.capabilities ?? provider.capabilities,
            };
            const modelCapabilities = params.summarizeCapabilities(modelProvider, {
                modes: entry.modes,
                includeModes: false,
            });
            const modelModes = entry.modes?.length ? `modes=${entry.modes.join("/")}` : undefined;
            const modelSummary = [modelModes, modelCapabilities || undefined].filter(Boolean).join(", ");
            return [`  model ${entry.model}: ${modelSummary || "no capabilities declared"}`];
        });
        return [
            `${details.id}${details.defaultModel ? ` (default ${details.defaultModel})` : ""}`,
            `  models: ${modelLine}`,
            `  configured: ${details.configured ? "yes" : "no"}`,
            ...(authHint ? [`  auth: ${authHint}`] : []),
            "  source: static",
            ...(capabilities ? [`  capabilities: ${capabilities}`] : []),
            ...modelCapabilityLines,
        ];
    });
    return {
        content: [{ type: "text", text: lines.join("\n") }],
        details: {
            kind: params.kind,
            providers: providerDetails,
        },
    };
}
/** Creates status action helpers for a media generation task type. */
export function createMediaGenerateTaskStatusActions(params) {
    return {
        createStatusActionResult(sessionKey, agentId) {
            const activeTask = params.findActiveTask(sessionKey, agentId);
            return activeTask
                ? {
                    content: [{ type: "text", text: params.buildStatusText(activeTask) }],
                    details: { action: "status", ...params.buildStatusDetails(activeTask) },
                }
                : {
                    content: [{ type: "text", text: params.inactiveText }],
                    details: { action: "status", active: false },
                };
        },
    };
}
/** Creates status and duplicate-guard actions from one media-task owner. */
export function createMediaGenerateTaskActions(params) {
    return {
        ...createMediaGenerateTaskStatusActions(params),
        createDuplicateGuardResult(sessionKey, request) {
            return createMediaGenerateDuplicateGuardResult({ sessionKey, ...request, ...params });
        },
    };
}
/** Builds duplicate-guard status output for a media generation task type. */
export function createMediaGenerateDuplicateGuardResult(params) {
    const blockingTask = params.findDuplicateTask(params.sessionKey, {
        prompt: params.prompt,
        requestKey: params.requestKey,
        agentId: params.agentId,
    });
    if (!blockingTask) {
        return undefined;
    }
    return {
        content: [
            {
                type: "text",
                text: params.buildStatusText(blockingTask, { duplicateGuard: true }),
            },
        ],
        details: {
            action: "status",
            duplicateGuard: true,
            ...params.buildStatusDetails(blockingTask),
        },
    };
}
