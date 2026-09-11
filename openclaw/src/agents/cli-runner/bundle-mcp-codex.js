/**
 * Codex CLI and app-server bundle MCP projection helpers.
 */
import { normalizeConfiguredMcpServers } from "../../config/mcp-config-normalize.js";
import { isValidAgentId, normalizeAgentId } from "../../routing/session-key.js";
import { getOrCreateSessionMcpRuntime } from "../agent-bundle-mcp-manager-api.js";
import { isRecord } from "../bundle-mcp-adapter.js";
import { applyCodexSessionMcpToolDenials, buildCodexMcpServersConfig, normalizeCodexMcpServerConfig, } from "../codex-mcp-config.js";
import { resolveConversationCapabilityProfile } from "../conversation-capability-profile.js";
import { requiresMcpBearerProjection, resolveMcpBearerBundleConfig } from "../mcp-auth-profile.js";
import { partitionMcpServersByConnectionScope } from "../mcp-connection-resolver.js";
import { applyPreparedNativeMcpPolicy, prepareNativeMcpPolicy } from "../native-mcp-policy.js";
import { resolveSandboxRuntimeStatus } from "../sandbox/runtime-status.js";
import { serializeTomlInlineValue } from "./toml-inline.js";
function normalizeAgentIds(value) {
    if (!Array.isArray(value)) {
        return [];
    }
    return value
        .filter((entry) => typeof entry === "string")
        .map((entry) => entry.trim())
        .filter((entry) => isValidAgentId(entry))
        .map((entry) => normalizeAgentId(entry));
}
function readCodexProjectionConfig(server) {
    return isRecord(server.codex) ? server.codex : {};
}
function isCodexMcpServerAllowedForAgent(server, options) {
    const codex = readCodexProjectionConfig(server);
    if (!Object.hasOwn(codex, "agents")) {
        return true;
    }
    const agentIds = normalizeAgentIds(codex.agents);
    if (agentIds.length === 0 || !options?.agentId) {
        return false;
    }
    return agentIds.includes(normalizeAgentId(options.agentId));
}
/**
 * Applies Codex-only agent scoping before OpenClaw resolves credentials or opens transports.
 * Session overrides may narrow this result, but cannot widen `codex.agents`.
 */
export function resolveCodexMcpToolOverridesForAgent(cfg, options) {
    const deniedServerNames = Object.entries(normalizeConfiguredMcpServers(cfg?.mcp?.servers))
        .filter(([, server]) => !isCodexMcpServerAllowedForAgent(server, options))
        .map(([name]) => name);
    if (deniedServerNames.length === 0) {
        return options.toolOverrides;
    }
    const mcpServers = { ...options.toolOverrides?.mcpServers };
    for (const serverName of deniedServerNames) {
        mcpServers[serverName] = false;
    }
    return { ...options.toolOverrides, mcpServers };
}
function readSessionMcpServerOverride(options, name) {
    const overrides = options?.toolOverrides?.mcpServers;
    return overrides && Object.hasOwn(overrides, name) ? overrides[name] : undefined;
}
function selectCodexProjectableMcpServers(cfg, options) {
    const userServers = normalizeConfiguredMcpServers(cfg?.mcp?.servers);
    // Fail-closed: requester-scoped servers never enter harness-native MCP config.
    const { staticServers } = partitionMcpServersByConnectionScope(userServers);
    return Object.fromEntries(Object.entries(staticServers).filter(([serverName, server]) => {
        const serverOverride = readSessionMcpServerOverride(options, serverName);
        const allowed = serverOverride !== false &&
            (serverOverride === true || server.enabled !== false) &&
            isCodexMcpServerAllowedForAgent(server, options);
        if (!allowed) {
            return false;
        }
        // Remote app servers cannot receive OpenClaw-managed bearer credentials.
        // Omit these servers before catalog discovery can use that credential.
        if (options?.allowLiteralOAuthProjection === false && requiresMcpBearerProjection(server)) {
            options.onServerUnavailable?.(serverName, new Error(`MCP OAuth bearer projection is only supported for local app-server connections.`));
            return false;
        }
        return true;
    }));
}
/** Returns Codex CLI args with TOML MCP server overrides injected. */
export function injectCodexMcpConfigArgs(args, config) {
    const overrides = serializeTomlInlineValue(buildCodexMcpServersConfig(config));
    return [...(args ?? []), "-c", `mcp_servers=${overrides}`];
}
/**
 * Codex app-server runtime (extensions/codex) receives its thread config as a
 * JSON object through JSON-RPC `thread/start`/`thread/resume`, not as `-c` CLI
 * args. This returns a thread-config patch projecting user-configured
 * `cfg.mcp.servers` entries into Codex's `mcp_servers` table using the same
 * per-server normalization the CLI path uses, so app-server agents see the
 * same user MCP servers the CLI runtime exposes via `injectCodexMcpConfigArgs`.
 *
 * Only user-configured servers (`cfg.mcp.servers`) are projected. Plugin-
 * curated app-server apps are already attached separately through the codex
 * plugin thread-config `apps` patch, so they must not be re-projected here.
 */
export function buildCodexUserMcpServersThreadConfigPatch(cfg, options) {
    const entries = Object.entries(selectCodexProjectableMcpServers(cfg, options));
    if (entries.length === 0) {
        return undefined;
    }
    // Collected as entries: a server literally named `__proto__` would hit the
    // prototype setter under plain assignment and vanish from the patch.
    const projected = [];
    for (const [name, server] of entries) {
        projected.push([
            name,
            normalizeCodexMcpServerConfig(name, applyCodexSessionMcpToolDenials(name, server, options?.toolOverrides)),
        ]);
    }
    const mcp_servers = Object.fromEntries(projected);
    if (Object.keys(mcp_servers).length === 0) {
        return undefined;
    }
    return { mcp_servers };
}
/** Async runtime projection that resolves OpenClaw-managed MCP bearer tokens. */
export async function buildCodexUserMcpServersThreadConfigPatchForRuntime(cfg, options) {
    let allowedServers = selectCodexProjectableMcpServers(cfg, options);
    if (options?.preparedNativeMcpPolicy) {
        allowedServers = applyPreparedNativeMcpPolicy({ mcpServers: allowedServers }, options.preparedNativeMcpPolicy).mcpServers;
    }
    if (Object.keys(allowedServers).length === 0) {
        return undefined;
    }
    const resolvedConfig = await resolveMcpBearerBundleConfig({
        config: { mcpServers: allowedServers },
        cfg,
        agentDir: options?.agentDir,
        tokenProjection: "literal",
        omitUnavailableOAuthServers: true,
        onServerUnavailable: options?.onServerUnavailable,
    });
    const mcp_servers = Object.fromEntries(Object.entries(resolvedConfig.config.mcpServers).map(([name, server]) => [
        name,
        normalizeCodexMcpServerConfig(name, applyCodexSessionMcpToolDenials(name, server, options?.toolOverrides)),
    ]));
    return Object.keys(mcp_servers).length === 0 ? undefined : { mcp_servers };
}
/** Prepares canonical native MCP policy and projects it into Codex before thread creation. */
export async function buildCodexUserMcpServersThreadConfigPatchForRun(params) {
    const run = params.run;
    const agentId = params.agentId ?? run.agentId;
    const scopedToolOverrides = resolveCodexMcpToolOverridesForAgent(run.config, {
        agentId,
        toolOverrides: run.toolOverrides,
    });
    const policySessionKey = run.sandboxSessionKey ?? run.sessionKey;
    const sandboxStatus = resolveSandboxRuntimeStatus({
        cfg: run.config,
        sessionKey: policySessionKey,
        agentId,
    });
    const capabilityProfile = resolveConversationCapabilityProfile({
        config: run.config,
        sessionKey: policySessionKey,
        runSessionKey: run.sessionKey && run.sessionKey !== policySessionKey ? run.sessionKey : undefined,
        sessionId: run.sessionId,
        runId: run.runId,
        agentId,
        agentDir: run.agentDir,
        agentAccountId: run.agentAccountId,
        messageProvider: run.messageProvider ?? run.messageChannel,
        messageChannel: run.messageChannel,
        chatType: run.chatType,
        messageTo: run.messageTo,
        messageThreadId: run.messageThreadId,
        currentChannelId: run.currentChannelId,
        currentMessagingTarget: run.currentMessagingTarget,
        currentThreadTs: run.currentThreadTs,
        currentMessageId: run.currentMessageId,
        groupId: run.groupId,
        groupChannel: run.groupChannel,
        groupSpace: run.groupSpace,
        memberRoleIds: run.memberRoleIds,
        spawnedBy: run.spawnedBy,
        senderId: run.senderId,
        senderName: run.senderName,
        senderUsername: run.senderUsername,
        senderE164: run.senderE164,
        senderIsOwner: run.senderIsOwner,
        modelProvider: run.provider,
        modelId: run.modelId,
        modelApi: run.model?.api,
        modelContextWindowTokens: run.model?.contextWindow,
        modelHasVision: run.model?.input?.includes("image") ?? false,
        workspaceDir: run.workspaceDir,
        cwd: params.cwd,
        skillsSnapshot: run.skillsSnapshot,
        sandboxToolPolicy: sandboxStatus.sandboxed ? sandboxStatus.toolPolicy : undefined,
        runtimeToolAllowlist: run.toolsAllow,
        inheritRuntimeToolAllowlist: true,
        runtimePluginToolGrant: run.runtimePluginToolGrant,
        inputProvenance: run.inputProvenance,
        trustedInternalHandoff: run.trustedInternalHandoff,
        scheduledToolPolicy: run.scheduledToolPolicy,
    });
    const configuredMcpServers = selectCodexProjectableMcpServers(run.config, {
        agentId,
        allowLiteralOAuthProjection: params.allowLiteralOAuthProjection,
        onServerUnavailable: params.onServerUnavailable,
        toolOverrides: scopedToolOverrides,
    });
    if (Object.keys(configuredMcpServers).length === 0) {
        return undefined;
    }
    const projectionConfig = {
        ...run.config,
        mcp: { ...run.config?.mcp, servers: configuredMcpServers },
    };
    const runtime = await getOrCreateSessionMcpRuntime({
        sessionId: run.sessionId,
        sessionKey: run.sessionKey,
        workspaceDir: run.workspaceDir,
        agentDir: run.agentDir,
        cfg: projectionConfig,
        requesterSenderId: run.senderId,
        agentAccountId: run.agentAccountId,
        messageChannel: run.messageChannel,
        toolOverrides: scopedToolOverrides,
    });
    const preparedNativeMcpPolicy = await prepareNativeMcpPolicy({
        runtime,
        config: run.config,
        workspaceDir: run.workspaceDir,
        capabilityProfile,
        runtimeToolsAllow: run.toolsAllow,
        warn: params.warn ?? (() => { }),
    });
    return await buildCodexUserMcpServersThreadConfigPatchForRuntime(projectionConfig, {
        agentId,
        agentDir: run.agentDir,
        allowLiteralOAuthProjection: params.allowLiteralOAuthProjection,
        onServerUnavailable: params.onServerUnavailable,
        toolOverrides: scopedToolOverrides,
        preparedNativeMcpPolicy,
    });
}
