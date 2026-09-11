import { listAgentIds, tryResolveLegacyCompatibilityAgentId } from "../agents/agent-scope.js";
import { getRuntimeConfig } from "../config/io.js";
import { sendInvalidRequest, sendJson, sendMethodNotAllowed, sendMissingScopeForbidden, } from "./http-common.js";
import { OPENCLAW_DEFAULT_MODEL_ID, OPENCLAW_MODEL_ID, authorizeGatewayHttpRequestOrReply, isOpenClawAgentModelId, resolveAgentIdFromModel, resolveOpenAiCompatibleHttpOperatorScopes, } from "./http-utils.js";
import { authorizeOperatorScopesForMethod } from "./method-scopes.js";
function toOpenAiModel(id) {
    return {
        id,
        object: "model",
        created: 0,
        owned_by: "openclaw",
        permission: [],
    };
}
async function authorizeRequest(req, res, opts) {
    return await authorizeGatewayHttpRequestOrReply({
        req,
        res,
        auth: opts.auth,
        trustedProxies: opts.trustedProxies,
        allowRealIpFallback: opts.allowRealIpFallback,
        rateLimiter: opts.rateLimiter,
    });
}
function loadAgentModelIds() {
    const cfg = getRuntimeConfig();
    const ids = new Set([OPENCLAW_MODEL_ID, OPENCLAW_DEFAULT_MODEL_ID]);
    const compatibilityAgentId = tryResolveLegacyCompatibilityAgentId(cfg);
    if (compatibilityAgentId) {
        ids.add(`openclaw/${compatibilityAgentId}`);
    }
    for (const agentId of listAgentIds(cfg)) {
        ids.add(`openclaw/${agentId}`);
    }
    return Array.from(ids);
}
function resolveRequestPath(req) {
    return new URL(req.url ?? "/", "http://localhost").pathname;
}
/** Handle OpenAI-compatible model list/detail requests, returning false for unrelated paths. */
export async function handleOpenAiModelsHttpRequest(req, res, opts) {
    const requestPath = resolveRequestPath(req);
    if (requestPath !== "/v1/models" && !requestPath.startsWith("/v1/models/")) {
        return false;
    }
    if (req.method !== "GET") {
        sendMethodNotAllowed(res, "GET");
        return true;
    }
    const requestAuth = await authorizeRequest(req, res, opts);
    if (!requestAuth) {
        return true;
    }
    const requestedScopes = resolveOpenAiCompatibleHttpOperatorScopes(req, requestAuth);
    const scopeAuth = authorizeOperatorScopesForMethod("models.list", requestedScopes);
    if (!scopeAuth.allowed) {
        sendMissingScopeForbidden(res, scopeAuth.missingScope);
        return true;
    }
    const ids = loadAgentModelIds();
    if (requestPath === "/v1/models") {
        sendJson(res, 200, {
            object: "list",
            data: ids.map(toOpenAiModel),
        });
        return true;
    }
    const encodedId = requestPath.slice("/v1/models/".length);
    if (!encodedId) {
        sendInvalidRequest(res, "Missing model id.");
        return true;
    }
    let decodedId;
    try {
        decodedId = decodeURIComponent(encodedId);
    }
    catch {
        sendInvalidRequest(res, "Invalid model id encoding.");
        return true;
    }
    if (!isOpenClawAgentModelId(decodedId)) {
        sendInvalidRequest(res, "Invalid model id.");
        return true;
    }
    const normalizedModelId = decodedId.trim().toLowerCase();
    if (normalizedModelId !== OPENCLAW_MODEL_ID && normalizedModelId !== OPENCLAW_DEFAULT_MODEL_ID) {
        const cfg = getRuntimeConfig();
        const agentId = resolveAgentIdFromModel(decodedId, cfg);
        if (!agentId || !listAgentIds(cfg).includes(agentId)) {
            sendJson(res, 404, {
                error: {
                    message: `Model '${decodedId}' not found.`,
                    type: "invalid_request_error",
                },
            });
            return true;
        }
    }
    if (!ids.includes(decodedId)) {
        sendJson(res, 404, {
            error: {
                message: `Model '${decodedId}' not found.`,
                type: "invalid_request_error",
            },
        });
        return true;
    }
    sendJson(res, 200, toOpenAiModel(decodedId));
    return true;
}
