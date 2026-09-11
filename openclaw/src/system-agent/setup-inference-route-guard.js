import { isDeepStrictEqual } from "node:util";
import { isRecord } from "@openclaw/normalization-core/record-coerce";
import { sameDefaultInferenceRoute, } from "./inference-route.js";
function withoutAgentIdentity(projection) {
    const agent = isRecord(projection.agent)
        ? { ...projection.agent, id: "<agent>" }
        : projection.agent;
    return {
        ...projection,
        route: projection.route
            ? { ...projection.route, agentId: "<agent>", agentDir: "<agent-dir>" }
            : null,
        defaultSelection: { explicitIds: [] },
        ...(agent ? { agent } : {}),
    };
}
export function sameSetupInferenceRoute(left, right, ignoreAgentIdentity) {
    return ignoreAgentIdentity
        ? isDeepStrictEqual(withoutAgentIdentity(left), withoutAgentIdentity(right))
        : sameDefaultInferenceRoute(left, right);
}
export function sameSetupConfiguredRoute(left, right, ignoreAgentIdentity) {
    if (!ignoreAgentIdentity) {
        return isDeepStrictEqual(left, right);
    }
    const normalize = (route) => route ? { ...route, agentId: "<agent>", agentDir: "<agent-dir>" } : null;
    return isDeepStrictEqual(normalize(left), normalize(right));
}
export function assertSetupTarget(params) {
    const agentId = params.resolveDefaultAgentId(params.config);
    if (params.expectedAgentId && agentId !== params.expectedAgentId) {
        throw new Error("The default agent changed while AI access was being tested. Try setup again.");
    }
    if (params.expectedAgentDir &&
        params.resolveAgentDir(params.config, agentId) !== params.expectedAgentDir) {
        throw new Error("The agent credential location changed while AI access was being tested. Try setup again.");
    }
    if (params.expectedModelRef) {
        const current = params.resolveDefaultModelForAgent({ cfg: params.config, agentId });
        if (`${current.provider}/${current.model}` !== params.expectedModelRef) {
            throw new Error("The default model changed while AI access was being tested. Try setup again.");
        }
    }
}
