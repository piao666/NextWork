import { createHash } from "node:crypto";
import { sanitizeServerName } from "./agent-bundle-mcp-names.js";
export function operatorMcpOAuthIdentity(serverName, serverUrl) {
    const safeServerName = sanitizeServerName(serverName, new Set());
    const hash = createHash("sha256").update(serverName).update("\0").update(serverUrl).digest("hex");
    return {
        storeKey: `${safeServerName}-${hash.slice(0, 16)}`,
        principal: "operator",
        serverName,
        serverUrl,
    };
}
export function requesterMcpOAuthIdentity(serverName, serverUrl, scope) {
    const operator = operatorMcpOAuthIdentity(serverName, serverUrl);
    // The requester tuple intentionally excludes session identity. Changing this
    // grammar would either leak credentials across principals or strand stored rows.
    const requesterHash = createHash("sha256")
        .update(scope.messageChannel ?? "")
        .update("\0")
        .update(scope.agentAccountId ?? "")
        .update("\0")
        .update(scope.requesterSenderId)
        .digest("hex");
    return {
        ...operator,
        storeKey: `${operator.storeKey}-r-${requesterHash.slice(0, 16)}`,
        principal: "requester",
    };
}
export function requesterMcpOAuthStoreKeyPrefix(serverName, serverUrl) {
    return `${operatorMcpOAuthIdentity(serverName, serverUrl).storeKey}-r-`;
}
export function mcpOAuthStoreKeyFromLegacyFileName(fileName) {
    return /^[A-Za-z][A-Za-z0-9_-]{0,29}-[0-9a-f]{16}\.json$/u.test(fileName)
        ? fileName.slice(0, -".json".length)
        : null;
}
