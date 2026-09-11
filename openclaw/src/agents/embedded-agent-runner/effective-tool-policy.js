import { getPluginToolMeta } from "../../plugins/tool-metadata.js";
import { buildConversationToolPolicyPipelineSteps, resolveConversationToolPolicies, } from "../conversation-tool-policy-pipeline.js";
import { buildDeclaredToolAllowlistContext } from "../tool-policy-declared-context.js";
import { applyToolPolicyPipeline, } from "../tool-policy-pipeline.js";
import { collectExplicitDenylist } from "../tool-policy.js";
export function applyFinalEffectiveToolPolicy(params) {
    if (params.bundledTools.length === 0) {
        return params.bundledTools;
    }
    const capabilityProfile = params.conversationCapabilityProfile;
    const { trustedGroup } = capabilityProfile.policy;
    // Resolve here for warnings and to strip caller-only group metadata before
    // this pass; resolveGroupToolPolicy re-checks internally for all callers.
    if (trustedGroup.dropped) {
        params.warn("effective tool policy: dropping caller-provided groupId that does not match session-derived group context");
    }
    const policies = resolveConversationToolPolicies({ capabilityProfile });
    // Suppress unavailable-core-tool warnings on every step of this pass.
    // `applyToolPolicyPipeline` infers `coreToolNames` from the `tools` array
    // it's filtering, and this pass only sees the bundled MCP/LSP subset.
    // Normal core allowlist entries (e.g. `tools.allow: ["read", "exec"]`)
    // would look "unknown" relative to that reduced set even though they are
    // valid core names already resolved by `createOpenClawCodingTools()` in
    // the first pass — keeping those warnings on would pollute logs and evict
    // real diagnostics from the shared warning cache. Genuinely unknown
    // entries (typos) still surface through the `otherEntries` path in
    // `applyToolPolicyPipeline`.
    const pipelineSteps = buildConversationToolPolicyPipelineSteps({
        capabilityProfile,
        policies,
        includeRuntimeToolPolicy: false,
    }).map((step) => Object.assign({}, step, { suppressUnavailableCoreToolWarning: true }));
    return applyToolPolicyPipeline({
        tools: params.bundledTools,
        toolMeta: (tool) => getPluginToolMeta(tool),
        warn: params.warn,
        steps: pipelineSteps,
        onFilter: params.onFilter,
        declaredToolAllowlist: buildDeclaredToolAllowlistContext({
            config: params.config,
            workspaceDir: params.workspaceDir,
            metadataSnapshot: params.metadataSnapshot,
            toolDenylist: collectExplicitDenylist(pipelineSteps.map((step) => step.policy)),
        }),
    });
}
