import { collectChannelConfigAssignments } from "./runtime-config-collectors-channels.js";
import { collectCoreConfigAssignments } from "./runtime-config-collectors-core.js";
import { collectPluginConfigAssignments } from "./runtime-config-collectors-plugins.js";
/** Collects every config-backed SecretRef assignment before runtime values are materialized. */
/** Collects concrete config path assignments that may need SecretRef conversion. */
export function collectConfigAssignments(params) {
    const defaults = params.context.sourceConfig.secrets?.defaults;
    collectCoreConfigAssignments({
        config: params.config,
        defaults,
        context: params.context,
        agentId: params.agentId,
    });
    collectChannelConfigAssignments({
        config: params.config,
        defaults,
        context: params.context,
        loadablePluginOrigins: params.loadablePluginOrigins,
    });
    collectPluginConfigAssignments({
        config: params.config,
        defaults,
        context: params.context,
        loadablePluginOrigins: params.loadablePluginOrigins,
    });
}
