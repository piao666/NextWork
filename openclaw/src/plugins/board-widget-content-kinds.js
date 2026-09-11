import { PluginDashboardDeclarationError } from "./dashboard-capabilities.js";
const CONTENT_KIND_PATTERN = /^[a-z][a-z0-9-]{0,31}$/u;
const SURFACE_PATTERN = /^[a-z][a-z0-9._-]{0,63}$/u;
const RESERVED_CONTENT_KINDS = new Set(["html", "mcp-app", "plugin"]);
function fail(pluginId, message) {
    throw new PluginDashboardDeclarationError(`invalid board widget content kind for plugin ${JSON.stringify(pluginId)}: ${message}`);
}
function isGatewayLocalPath(value) {
    return value.startsWith("/") && !value.startsWith("//") && !value.startsWith("/\\");
}
/** Validates and publishes one runtime board-widget content kind. */
function registerPluginBoardWidgetContentKind(params) {
    const { definition, record, registry } = params;
    const kind = typeof definition.kind === "string" ? definition.kind.trim() : "";
    const label = typeof definition.label === "string" ? definition.label.trim() : "";
    const surface = typeof definition.resources?.surface === "string" ? definition.resources.surface.trim() : "";
    const paths = definition.resources?.paths;
    if (!CONTENT_KIND_PATTERN.test(kind) || RESERVED_CONTENT_KINDS.has(kind)) {
        fail(record.id, `kind ${JSON.stringify(kind)} is invalid or reserved`);
    }
    if (!label || label.length > 80) {
        fail(record.id, "label must contain 1-80 characters");
    }
    if (!SURFACE_PATTERN.test(surface)) {
        fail(record.id, `resource surface ${JSON.stringify(surface)} is invalid`);
    }
    if (!Array.isArray(paths) ||
        paths.length === 0 ||
        paths.length > 8 ||
        paths.some((resourcePath) => typeof resourcePath !== "string" ||
            resourcePath.length > 256 ||
            !isGatewayLocalPath(resourcePath)) ||
        new Set(paths).size !== paths.length) {
        fail(record.id, "resource paths must be 1-8 unique gateway-local absolute paths");
    }
    if (typeof definition.validateSource !== "function" ||
        typeof definition.composeDocument !== "function") {
        fail(record.id, "validateSource and composeDocument callbacks are required");
    }
    if (registry.boardWidgetContentKinds.has(kind)) {
        fail(record.id, `duplicate kind ${JSON.stringify(kind)}`);
    }
    const pluginKind = `${record.id}:${kind}`;
    if (!/^[a-z0-9][a-z0-9-]{0,63}:[a-z0-9][a-z0-9._-]{0,63}$/u.test(pluginKind)) {
        fail(record.id, `persisted kind ${JSON.stringify(pluginKind)} is invalid`);
    }
    registry.boardWidgetContentKinds.set(kind, {
        pluginId: record.id,
        pluginKind,
        definition: {
            ...definition,
            kind,
            label,
            resources: { surface, paths: [...paths] },
        },
    });
}
export function createPluginBoardWidgetContentKindRegistrar(registry) {
    return (record, definition) => registerPluginBoardWidgetContentKind({ record, registry, definition });
}
export function resolveBoardWidgetContentKind(registry, kind) {
    return registry?.boardWidgetContentKinds.get(kind);
}
export function resolveBoardWidgetContentKindByPluginKind(registry, pluginKind) {
    if (!registry) {
        return undefined;
    }
    for (const registration of registry.boardWidgetContentKinds.values()) {
        if (registration.pluginKind === pluginKind) {
            return registration;
        }
    }
    return undefined;
}
export function listBoardWidgetContentKinds(registry) {
    return [...(registry?.boardWidgetContentKinds.keys() ?? [])].toSorted();
}
/** Resolves registration resource paths below one connection-scoped plugin capability URL. */
export function resolveBoardWidgetContentKindResourceUrls(registration, scopedHostUrl) {
    try {
        const scoped = new URL(scopedHostUrl);
        const prefix = scoped.pathname.replace(/\/+$/u, "");
        if (!/^\/__openclaw__\/cap\/[^/]+$/u.test(prefix)) {
            return undefined;
        }
        return Object.fromEntries(registration.definition.resources.paths.map((resourcePath) => {
            const url = new URL(scoped.toString());
            url.pathname = `${prefix}${resourcePath}`;
            url.search = "";
            url.hash = "";
            return [resourcePath, url.toString()];
        }));
    }
    catch {
        return undefined;
    }
}
