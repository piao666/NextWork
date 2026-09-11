import { CallToolRequestSchema, ListResourcesRequestSchema, ListResourceTemplatesRequestSchema, ListToolsRequestSchema, ReadResourceRequestSchema, } from "@modelcontextprotocol/sdk/types.js";
import { completeDeferredSessionMcpRuntimeRetirement, peekSessionMcpRuntime, } from "../agents/agent-bundle-mcp-manager-api.js";
import { getSessionMcpRequestSignal } from "../agents/agent-bundle-mcp-request-context.js";
import { acquireMcpAppViewRequest, getMcpAppViewLease, getMcpAppViewLeaseForSession, } from "../agents/mcp-ui-resource.js";
import { racePromiseWithAbortSignal } from "../infra/abort-signal.js";
import { formatErrorMessage } from "../infra/errors.js";
import { logWarn } from "../logger.js";
import { parseAgentSessionKey } from "../routing/session-key.js";
import { restoreMcpAppView } from "./mcp-app-reconstruction.js";
export class McpAppViewExpiredError extends Error {
    constructor() {
        super("MCP App view expired or is not authorized for this session");
        this.name = "McpAppViewExpiredError";
    }
}
function isAppCallableTool(tool) {
    return tool.uiVisibility === undefined || tool.uiVisibility.includes("app");
}
function isAppCallableListedTool(tool) {
    const { _meta: metadata } = tool;
    const ui = metadata?.ui && typeof metadata.ui === "object" && !Array.isArray(metadata.ui)
        ? metadata.ui
        : undefined;
    const visibility = Array.isArray(ui?.visibility)
        ? ui.visibility.filter((entry) => entry === "app" || entry === "model")
        : undefined;
    return visibility === undefined || visibility.includes("app");
}
function isAllowedByView(view, toolName) {
    return view.allowedAppToolNames === undefined || view.allowedAppToolNames.has(toolName);
}
export async function requireMcpAppInteraction(view) {
    if (view.readOnly === true || view.allowedAppToolNames === undefined) {
        throw new Error("MCP App view is read-only");
    }
    if (view.authorizeAppInteraction && !(await view.authorizeAppInteraction())) {
        throw new Error("MCP App widget grant is no longer active");
    }
}
export async function resolveMcpAppAllowedToolNames(active) {
    if (active.view.readOnly === true || active.view.allowedAppToolNames === undefined) {
        return [];
    }
    const catalog = await active.runtime.getCatalog();
    return catalog.tools
        .filter((tool) => tool.serverName === active.view.serverName &&
        isAppCallableTool(tool) &&
        isAllowedByView(active.view, tool.toolName))
        .map((tool) => tool.toolName)
        .filter((toolName, index, all) => all.indexOf(toolName) === index)
        .toSorted();
}
async function getRequestCatalog(runtime) {
    const signal = getSessionMcpRequestSignal();
    signal?.throwIfAborted();
    // A caller can leave the wait, but the session still owns its shared refresh.
    return racePromiseWithAbortSignal(runtime.getCatalog(), signal);
}
async function requireCallableTool(runtime, view, toolName) {
    await requireMcpAppInteraction(view);
    const catalog = await getRequestCatalog(runtime);
    const tool = catalog.tools.find((entry) => entry.serverName === view.serverName && entry.toolName === toolName);
    if (!tool || !isAppCallableTool(tool) || !isAllowedByView(view, toolName)) {
        throw new Error(`MCP tool "${toolName}" is not app-callable`);
    }
}
export async function resolveMcpAppActiveView(params) {
    if (params.cfg && params.cfg.mcp?.apps?.enabled !== true) {
        throw new Error("MCP App runtime is unavailable");
    }
    const liveView = params.agentId
        ? getMcpAppViewLeaseForSession(params.viewId, params.sessionKey, params.agentId)
        : undefined;
    if (liveView) {
        if (liveView.runtime.mcpAppsEnabled !== true) {
            throw new Error("MCP App runtime is unavailable");
        }
        return { runtime: liveView.runtime, view: liveView };
    }
    // An unscoped runtime key cannot prove its owning agent. Prefer transcript
    // restoration with the prepared owner instead of adopting a sibling runtime.
    const existingRuntime = params.agentId && !parseAgentSessionKey(params.sessionKey)
        ? undefined
        : peekSessionMcpRuntime({ sessionKey: params.sessionKey });
    if (existingRuntime && existingRuntime.mcpAppsEnabled !== true) {
        throw new Error("MCP App runtime is unavailable");
    }
    const existingView = existingRuntime
        ? getMcpAppViewLease(params.viewId, existingRuntime)
        : undefined;
    const restored = existingRuntime?.mcpAppsEnabled === true && existingView
        ? { runtime: existingRuntime, view: existingView }
        : params.cfg
            ? await restoreMcpAppView({
                cfg: params.cfg,
                agentId: params.agentId,
                sessionKey: params.sessionKey,
                viewId: params.viewId,
            })
            : undefined;
    if (!restored) {
        throw new McpAppViewExpiredError();
    }
    return restored;
}
export async function withMcpAppActiveView(active, kind, operation) {
    active.runtime.markUsed();
    const release = acquireMcpAppViewRequest(active.view, kind);
    const releaseRuntimeLease = active.runtime.acquireLease?.();
    try {
        return await operation();
    }
    finally {
        release();
        releaseRuntimeLease?.();
        await completeDeferredSessionMcpRuntimeRetirement(active.runtime).catch((error) => {
            // A completed app tool call may have side effects. Cleanup failure must
            // never turn its successful response into an apparent retryable failure.
            logWarn(`mcp-app: deferred runtime cleanup failed: ${formatErrorMessage(error)}`);
        });
    }
}
async function withMcpAppResourceAuthority(active, operation) {
    return await withMcpAppActiveView(active, "read", async () => {
        await requireMcpAppInteraction(active.view);
        const result = await operation();
        // Resource results may contain protected data. Recheck after upstream work
        // so a grant revoked in flight cannot disclose the completed response.
        await requireMcpAppInteraction(active.view);
        return result;
    });
}
export async function executeMcpAppOperation(active, operation) {
    const { runtime, view } = active;
    switch (operation.method) {
        case "tools/call":
            return await withMcpAppActiveView(active, "tool", async () => {
                await requireCallableTool(runtime, view, operation.params.name);
                await requireMcpAppInteraction(view);
                return await runtime.callTool(view.serverName, operation.params.name, operation.params.arguments ?? {});
            });
        case "tools/list":
            return await withMcpAppActiveView(active, "read", async () => {
                await requireMcpAppInteraction(view);
                if (!runtime.listTools) {
                    throw new Error("MCP tools/list is unavailable");
                }
                const [listed, catalog] = await Promise.all([
                    runtime.listTools(view.serverName, operation.params?.cursor ? { cursor: operation.params.cursor } : undefined),
                    getRequestCatalog(runtime),
                ]);
                const allowed = new Set(catalog.tools
                    .filter((tool) => tool.serverName === view.serverName &&
                    isAppCallableTool(tool) &&
                    isAllowedByView(view, tool.toolName))
                    .map((tool) => tool.toolName));
                const result = {
                    ...listed,
                    tools: listed.tools.filter((tool) => allowed.has(tool.name.trim()) && isAppCallableListedTool(tool)),
                };
                await requireMcpAppInteraction(view);
                return result;
            });
        case "resources/list":
            return await withMcpAppResourceAuthority(active, async () => {
                if (!runtime.listResources) {
                    throw new Error("MCP resources/list is unavailable");
                }
                // SessionMcpRuntime aggregates every upstream resources/list page, so
                // callers receive the complete list and no nextCursor is exposed.
                const resources = await runtime.listResources(view.serverName);
                return Array.isArray(resources) ? { resources } : resources;
            });
        case "resources/templates/list":
            return await withMcpAppResourceAuthority(active, async () => {
                if (!runtime.listResourceTemplates) {
                    throw new Error("MCP resources/templates/list is unavailable");
                }
                return await runtime.listResourceTemplates(view.serverName, operation.params?.cursor ? { cursor: operation.params.cursor } : undefined);
            });
        case "resources/read":
            return await withMcpAppResourceAuthority(active, async () => {
                if (!runtime.readResource) {
                    throw new Error("MCP resources/read is unavailable");
                }
                return await runtime.readResource(view.serverName, operation.params.uri);
            });
        default: {
            const unsupported = operation;
            throw new Error(`Unsupported MCP App operation: ${String(unsupported)}`);
        }
    }
}
export function parseMcpAppOperation(value) {
    const method = value && typeof value === "object" && !Array.isArray(value)
        ? value.method
        : undefined;
    const schema = method === "tools/call"
        ? CallToolRequestSchema
        : method === "tools/list"
            ? ListToolsRequestSchema
            : method === "resources/list"
                ? ListResourcesRequestSchema
                : method === "resources/templates/list"
                    ? ListResourceTemplatesRequestSchema
                    : method === "resources/read"
                        ? ReadResourceRequestSchema
                        : undefined;
    if (!schema) {
        return undefined;
    }
    const parsed = schema.safeParse(value);
    return parsed.success ? parsed.data : undefined;
}
