import { createHash } from "node:crypto";
import { normalizeBoardWidgetDeclared } from "./board-capabilities.js";
import { BoardValidationError } from "./board-layout.js";
import { createBoardDeclaredSummary, resolveBoardWidgetPutParams, } from "./board-store.js";
export const BOARD_WIDGET_SNAPSHOT_COLUMNS = [
    "session_key",
    "name",
    "tab_id",
    "title",
    "content_kind",
    "descriptor_json",
    "sha256",
    "view_generation",
    "revision",
    "size_w",
    "size_h",
    "position",
    "manifest",
    "grant_state",
    "granted_sha",
    "created_by",
    "created_at",
    "updated_at",
];
const BOARD_GRANT_SEMANTICS_VERSION = 2;
export function parseManifest(value) {
    const parsed = JSON.parse(value);
    const contentOwnerPresent = Object.hasOwn(parsed, "contentOwner");
    const contentOwner = parsed.contentOwner === "html" ||
        parsed.contentOwner === "mcp-app" ||
        parsed.contentOwner === "plugin" ||
        parsed.contentOwner === "registered"
        ? parsed.contentOwner
        : undefined;
    const registeredContentKind = typeof parsed.registeredContentKind === "string" &&
        /^[a-z][a-z0-9-]{0,31}$/u.test(parsed.registeredContentKind)
        ? parsed.registeredContentKind
        : undefined;
    if ((contentOwnerPresent && contentOwner === undefined) ||
        (contentOwner === "registered" && registeredContentKind === undefined) ||
        (contentOwner !== "registered" && Object.hasOwn(parsed, "registeredContentKind"))) {
        throw new BoardValidationError("invalid_operation", "board widget content ownership is invalid");
    }
    const ownership = {
        ...(contentOwner ? { contentOwner } : {}),
        ...(registeredContentKind ? { registeredContentKind } : {}),
    };
    const netOrigins = Array.isArray(parsed.netOrigins)
        ? parsed.netOrigins.filter((entry) => typeof entry === "string")
        : undefined;
    const tools = Array.isArray(parsed.tools)
        ? parsed.tools.filter((entry) => typeof entry === "string")
        : undefined;
    const mcpAppInteractive = typeof parsed.mcpAppInteractive === "boolean" ? parsed.mcpAppInteractive : undefined;
    const mcpAppInstanceId = typeof parsed.mcpAppInstanceId === "string" && /^[a-f0-9]{32}$/u.test(parsed.mcpAppInstanceId)
        ? parsed.mcpAppInstanceId
        : undefined;
    const registeredInstanceId = typeof parsed.registeredInstanceId === "string" &&
        /^[a-f0-9]{32}$/u.test(parsed.registeredInstanceId)
        ? parsed.registeredInstanceId
        : undefined;
    const presentation = parsed.presentation === "card" ||
        parsed.presentation === "full-bleed" ||
        parsed.presentation === "frameless"
        ? parsed.presentation
        : undefined;
    const heightMode = parsed.heightMode === "auto" || parsed.heightMode === "fixed" ? parsed.heightMode : undefined;
    const nameIdentityPresent = Object.hasOwn(parsed, "nameIdentity");
    const nameIdentity = (() => {
        if (!parsed.nameIdentity ||
            typeof parsed.nameIdentity !== "object" ||
            Array.isArray(parsed.nameIdentity)) {
            return undefined;
        }
        const identity = parsed.nameIdentity;
        if (identity.kind === "explicit") {
            return { kind: "explicit" };
        }
        if (identity.kind === "generated" &&
            identity.source === "show_widget" &&
            typeof identity.key === "string" &&
            /^[a-f0-9]{64}$/u.test(identity.key)) {
            return { kind: "generated", source: "show_widget", key: identity.key };
        }
        return undefined;
    })();
    try {
        const declared = normalizeBoardWidgetDeclared({
            ...(netOrigins?.length ? { netOrigins } : {}),
            ...(tools?.length ? { tools } : {}),
        });
        return {
            ...ownership,
            ...(declared ? { declared } : {}),
            ...(parsed.grantSemanticsVersion === BOARD_GRANT_SEMANTICS_VERSION
                ? { grantSemanticsVersion: BOARD_GRANT_SEMANTICS_VERSION }
                : {}),
            ...(presentation ? { presentation } : {}),
            ...(heightMode ? { heightMode } : {}),
            ...(nameIdentity ? { nameIdentity } : {}),
            ...(!nameIdentity && nameIdentityPresent ? { nameIdentityInvalid: true } : {}),
            ...(mcpAppInteractive !== undefined ? { mcpAppInteractive } : {}),
            ...(mcpAppInstanceId ? { mcpAppInstanceId } : {}),
            ...(registeredInstanceId ? { registeredInstanceId } : {}),
        };
    }
    catch (error) {
        if (error instanceof BoardValidationError) {
            // Unsafe manifests persisted before declaration validation lose their
            // entire authority; retaining a partial old grant would widen access.
            return { ...ownership, declarationInvalid: true };
        }
        throw error;
    }
}
export function serializeManifest(ownership, declared, grantState, frameAuthority, widgetOptions, nameIdentity) {
    return JSON.stringify({
        ...ownership,
        ...declared,
        ...(widgetOptions?.presentation ? { presentation: widgetOptions.presentation } : {}),
        ...(widgetOptions?.heightMode ? { heightMode: widgetOptions.heightMode } : {}),
        ...(nameIdentity ? { nameIdentity } : {}),
        ...(grantState === "granted" ? { grantSemanticsVersion: BOARD_GRANT_SEMANTICS_VERSION } : {}),
        ...(frameAuthority?.kind === "mcp-app"
            ? {
                mcpAppInteractive: frameAuthority.interactive,
                mcpAppInstanceId: frameAuthority.instanceId,
            }
            : {}),
        ...(frameAuthority?.kind === "registered"
            ? { registeredInstanceId: frameAuthority.instanceId }
            : {}),
    });
}
export function createBoardWidgetContentFields(params, 
// Effective frame options come from the materialized widget, not the raw put
// params: re-pins that omit them must keep the inherited persisted values.
frame, revision, grantState, viewGeneration, now) {
    const manifest = serializeManifest({
        contentOwner: params.content.kind,
        ...(params.content.kind === "registered"
            ? { registeredContentKind: params.content.contentKind }
            : {}),
    }, params.declared, grantState, params.content.kind === "mcp-app"
        ? { kind: "mcp-app", interactive: params.content.interactive, instanceId: viewGeneration }
        : params.content.kind === "registered"
            ? { kind: "registered", instanceId: viewGeneration }
            : undefined, frame, params.generatedIdentity
        ? {
            kind: "generated",
            source: params.generatedIdentity.source,
            key: params.generatedIdentity.key,
        }
        : { kind: "explicit" });
    if (params.content.kind === "html") {
        const sha256 = createHash("sha256").update(params.content.html).digest("hex");
        return {
            content_kind: "html",
            html: Buffer.from(params.content.html, "utf8"),
            descriptor_json: null,
            sha256,
            view_generation: viewGeneration,
            revision,
            manifest,
            grant_state: grantState,
            granted_sha: grantState === "granted" ? sha256 : null,
            updated_at: now,
        };
    }
    if (params.content.kind === "plugin") {
        const descriptorJson = JSON.stringify({
            pluginKind: params.content.pluginKind,
            ...(params.content.props !== undefined ? { props: params.content.props } : {}),
        });
        return {
            content_kind: "plugin",
            html: null,
            descriptor_json: descriptorJson,
            sha256: createHash("sha256").update(descriptorJson).digest("hex"),
            view_generation: null,
            revision,
            manifest,
            grant_state: "none",
            granted_sha: null,
            updated_at: now,
        };
    }
    if (params.content.kind === "registered") {
        const descriptorJson = JSON.stringify({
            pluginKind: params.content.pluginKind,
            source: params.content.source,
        });
        const sha256 = createHash("sha256").update(params.content.source).digest("hex");
        return {
            content_kind: "plugin",
            html: null,
            descriptor_json: descriptorJson,
            sha256,
            view_generation: null,
            revision,
            manifest,
            grant_state: grantState,
            granted_sha: grantState === "granted" ? sha256 : null,
            updated_at: now,
        };
    }
    const descriptorJson = JSON.stringify(params.content.descriptor);
    const sha256 = createHash("sha256").update(descriptorJson).digest("hex");
    return {
        content_kind: "mcp-app",
        html: null,
        descriptor_json: descriptorJson,
        sha256,
        view_generation: null,
        revision,
        manifest,
        grant_state: grantState,
        granted_sha: grantState === "granted" ? sha256 : null,
        updated_at: now,
    };
}
export function resolveSqliteBoardWidgetPutParams(snapshot, params, rows) {
    const identities = new Map();
    for (const row of rows) {
        const manifest = parseManifest(row.manifest);
        const nameIdentity = manifest.nameIdentity ??
            (manifest.nameIdentityInvalid ? { kind: "invalid" } : undefined);
        if (nameIdentity) {
            identities.set(row.name, nameIdentity);
        }
    }
    return resolveBoardWidgetPutParams(snapshot, params, identities);
}
export function updateManifestHeightMode(value, heightMode) {
    const parsed = JSON.parse(value);
    return JSON.stringify({ ...parsed, heightMode });
}
export function effectiveGrantState(storedGrantState, manifest) {
    const grantState = storedGrantState === "pending" ||
        storedGrantState === "granted" ||
        storedGrantState === "rejected"
        ? storedGrantState
        : "none";
    if (manifest.declarationInvalid || (!manifest.declared && manifest.mcpAppInteractive !== true)) {
        // Losing an invalid legacy declaration removes authority, never an
        // operator's explicit rejection of the widget document itself.
        return grantState === "rejected" ? "rejected" : "none";
    }
    if (grantState === "granted" &&
        manifest.grantSemanticsVersion !== BOARD_GRANT_SEMANTICS_VERSION) {
        // Older stores rebound granted_sha after byte changes. Their hashes cannot
        // prove operator approval under the byte-frozen capability contract.
        return "pending";
    }
    return grantState;
}
export function parseDescriptor(value) {
    return JSON.parse(value);
}
export function parsePluginContent(value) {
    const parsed = JSON.parse(value);
    if (typeof parsed.pluginKind !== "string") {
        throw new BoardValidationError("invalid_operation", "board plugin widget kind is invalid");
    }
    return typeof parsed.source === "string"
        ? { pluginKind: parsed.pluginKind, source: parsed.source }
        : {
            pluginKind: parsed.pluginKind,
            ...(parsed.props !== undefined ? { props: parsed.props } : {}),
        };
}
export function rowToRegisteredDocument(row) {
    if (row.content_kind !== "plugin" || row.descriptor_json === null) {
        return undefined;
    }
    const content = parsePluginContent(row.descriptor_json);
    const manifest = parseManifest(row.manifest);
    if (!("source" in content) || !manifest.registeredInstanceId) {
        return undefined;
    }
    return {
        pluginKind: content.pluginKind,
        source: content.source,
        ...(row.title !== null ? { title: row.title } : {}),
        revision: row.revision,
        sha256: row.sha256,
        viewGeneration: manifest.registeredInstanceId,
        grantState: effectiveGrantState(row.grant_state, manifest),
        ...(manifest.declared ? { declared: manifest.declared } : {}),
    };
}
export function rowToTab(row) {
    return {
        tabId: row.tab_id,
        title: row.title,
        position: row.position,
        chatDock: row.chat_dock,
    };
}
export function rowToWidget(row, manifest = parseManifest(row.manifest)) {
    const declared = manifest.declared;
    const declaredSummary = createBoardDeclaredSummary(declared);
    const pluginContent = row.content_kind === "plugin" && row.descriptor_json !== null
        ? parsePluginContent(row.descriptor_json)
        : undefined;
    // Pre-ownership rows encode registered source in their descriptor; its kind
    // is the exact pluginKind suffix guaranteed by the content-kind registrar.
    const persistedOwner = pluginContent && "source" in pluginContent
        ? "registered"
        : row.content_kind === "html" ||
            row.content_kind === "mcp-app" ||
            row.content_kind === "plugin"
            ? row.content_kind
            : undefined;
    if (persistedOwner === undefined) {
        throw new BoardValidationError("invalid_operation", "board widget content owner is invalid");
    }
    const persistedRegisteredContentKind = persistedOwner === "registered"
        ? pluginContent.pluginKind.match(/^[a-z0-9][a-z0-9-]{0,63}:([a-z][a-z0-9-]{0,31})$/u)?.[1]
        : undefined;
    if ((manifest.contentOwner !== undefined && manifest.contentOwner !== persistedOwner) ||
        (persistedOwner === "registered" &&
            (persistedRegisteredContentKind === undefined ||
                (manifest.registeredContentKind !== undefined &&
                    manifest.registeredContentKind !== persistedRegisteredContentKind)))) {
        throw new BoardValidationError("invalid_operation", "board widget content ownership does not match persisted content");
    }
    const contentOwner = manifest.contentOwner ?? persistedOwner;
    const registeredContentKind = manifest.registeredContentKind ?? persistedRegisteredContentKind;
    const instanceId = row.content_kind === "mcp-app"
        ? manifest.mcpAppInstanceId
        : pluginContent && "source" in pluginContent
            ? manifest.registeredInstanceId
            : row.view_generation;
    return {
        name: row.name,
        tabId: row.tab_id,
        ...(row.title !== null ? { title: row.title } : {}),
        contentKind: row.content_kind,
        contentOwner,
        ...(registeredContentKind ? { registeredContentKind } : {}),
        ...(manifest.presentation ? { presentation: manifest.presentation } : {}),
        ...(manifest.heightMode ? { heightMode: manifest.heightMode } : {}),
        ...(pluginContent
            ? {
                pluginKind: pluginContent.pluginKind,
                ...("props" in pluginContent && pluginContent.props !== undefined
                    ? { props: pluginContent.props }
                    : {}),
            }
            : {}),
        sizeW: row.size_w,
        sizeH: row.size_h,
        position: row.position,
        grantState: effectiveGrantState(row.grant_state, manifest),
        revision: row.revision,
        ...(instanceId ? { instanceId } : {}),
        ...(declaredSummary ? { declaredSummary } : {}),
        ...(declared ? { declared } : {}),
    };
}
export function rowToHtmlViewMetadata(row, manifest) {
    const viewGeneration = row.content_kind === "html" ? row.view_generation : manifest.registeredInstanceId;
    if (viewGeneration === null || viewGeneration === undefined) {
        return undefined;
    }
    const declared = manifest.declared;
    return {
        revision: row.revision,
        sha256: row.sha256,
        viewGeneration,
        grantState: effectiveGrantState(row.grant_state, manifest),
        ...(declared ? { declared } : {}),
    };
}
