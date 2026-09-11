import { createRequesterMcpConnect } from "./agent-bundle-mcp-requester-connect.js";
import { loadSessionMcpConfig } from "./agent-bundle-mcp-runtime-config.js";
import { allowMcpAppModelContext, revokeMcpAppModelContext } from "./mcp-app-model-context.js";
import { hashMcpResolvedConnections, resolveMcpConnectionRevalidateMs, resolveRequesterScopedMcpConnections, } from "./mcp-connection-resolver.js";
const matchesStaticReuse = (params) => params.candidate.workspaceDir === params.workspaceDir &&
    params.candidate.agentDir === params.agentDir &&
    params.candidate.configFingerprint === params.configFingerprint;
function requesterRuntimeFingerprint(configFingerprint, requesterConnect) {
    return requesterConnect
        ? `${configFingerprint}:${requesterConnect.configFingerprint}`
        : configFingerprint;
}
export function createSessionMcpRuntimeManagerInstall(lifecycle) {
    const { store } = lifecycle;
    const reconcileReusableRetirement = (sessionId, runtime) => {
        if (store.requiredRetirementSessionIds.has(sessionId)) {
            // Reset/delete retirement deliberately survives late creation and reuse;
            // otherwise a racing run could escape the required session teardown.
            store.deferredRetirementSessionIds.add(sessionId);
            revokeMcpAppModelContext(runtime);
            return;
        }
        store.deferredRetirementSessionIds.delete(sessionId);
        allowMcpAppModelContext(runtime);
    };
    /** Static/session runtime get-or-create (createInFlight dedup for bare keys only). */
    const getOrCreateRuntimeEntry = async (params) => {
        const nextFingerprint = params.configFingerprint ??
            loadSessionMcpConfig({
                workspaceDir: params.workspaceDir,
                cfg: params.cfg,
                logDiagnostics: false,
                manifestRegistry: params.manifestRegistry,
                includeServerNames: params.includeServerNames,
                excludeServerNames: params.excludeServerNames,
                redactConnectionServerNames: params.redactConnectionServerNames,
                safeServerNamesByServer: params.safeServerNamesByServer,
                toolOverrides: params.toolOverrides,
            }).fingerprint;
        const { runtimeKey, ...runtimeParams } = params;
        const identity = {
            workspaceDir: params.workspaceDir,
            agentDir: params.agentDir,
            configFingerprint: nextFingerprint,
        };
        const inFlight = store.createInFlight.get(runtimeKey);
        if (inFlight && matchesStaticReuse({ ...identity, candidate: inFlight })) {
            return inFlight.promise;
        }
        const existing = store.runtimesBySessionId.get(runtimeKey);
        if (!inFlight && existing && matchesStaticReuse({ ...identity, candidate: existing })) {
            reconcileReusableRetirement(params.sessionId, existing);
            existing.markUsed();
            return existing;
        }
        store.runtimesBySessionId.delete(runtimeKey);
        store.connectionMetaByRuntimeKey.delete(runtimeKey);
        const isCurrent = () => store.createInFlight.get(runtimeKey)?.promise === created;
        const superseded = () => new Error(`MCP runtime creation superseded for session ${params.sessionId}`);
        // Claim replacement before awaiting cleanup or imports. Its producer owns late
        // disposal; an obsolete producer must never publish or clear its successor.
        const created = Promise.resolve().then(async () => {
            await existing?.dispose();
            await inFlight?.promise.catch(() => undefined);
            if (!isCurrent()) {
                throw superseded();
            }
            const runtime = await store.createRuntime({
                ...runtimeParams,
                configFingerprint: nextFingerprint,
            });
            if (!isCurrent()) {
                await runtime.dispose();
                throw superseded();
            }
            reconcileReusableRetirement(params.sessionId, runtime);
            runtime.markUsed();
            store.runtimesBySessionId.set(runtimeKey, runtime);
            return runtime;
        });
        store.createInFlight.set(runtimeKey, { ...identity, promise: created });
        try {
            return await created;
        }
        finally {
            if (isCurrent()) {
                store.createInFlight.delete(runtimeKey);
            }
        }
    };
    /** Install or reuse one requester runtime. Must run under its runtime-key lock. */
    const installRequesterRuntime = async (params) => {
        const { fingerprint: resolvedFingerprint } = loadSessionMcpConfig({
            workspaceDir: params.workspaceDir,
            cfg: params.cfg,
            logDiagnostics: false,
            manifestRegistry: params.manifestRegistry,
            includeServerNames: params.includeServerNames,
            redactConnectionServerNames: params.redactConnectionServerNames,
            safeServerNamesByServer: params.safeServerNamesByServer,
            toolOverrides: params.toolOverrides,
        });
        const runtimeFingerprint = requesterRuntimeFingerprint(resolvedFingerprint, params.requesterConnect);
        const connectionHash = hashMcpResolvedConnections(params.connectionOverrides);
        const existing = store.runtimesBySessionId.get(params.runtimeKey);
        const meta = store.connectionMetaByRuntimeKey.get(params.runtimeKey);
        if (existing &&
            meta?.connectionHash === connectionHash &&
            matchesStaticReuse({
                workspaceDir: params.workspaceDir,
                agentDir: params.agentDir,
                configFingerprint: runtimeFingerprint,
                candidate: existing,
            })) {
            reconcileReusableRetirement(params.sessionId, existing);
            existing.markUsed();
            store.connectionMetaByRuntimeKey.set(params.runtimeKey, {
                connectionHash,
                resolvedAt: store.now(),
            });
            return existing;
        }
        if (existing) {
            store.runtimesBySessionId.delete(params.runtimeKey);
            store.connectionMetaByRuntimeKey.delete(params.runtimeKey);
            await existing.dispose();
        }
        const runtime = await getOrCreateRuntimeEntry({
            runtimeKey: params.runtimeKey,
            sessionId: params.sessionId,
            sessionKey: params.sessionKey,
            workspaceDir: params.workspaceDir,
            agentDir: params.agentDir,
            cfg: params.cfg,
            manifestRegistry: params.manifestRegistry,
            includeServerNames: params.includeServerNames,
            safeServerNamesByServer: params.safeServerNamesByServer,
            connectionOverrides: params.connectionOverrides,
            redactConnectionServerNames: params.redactConnectionServerNames,
            requesterScope: params.requesterScope,
            requesterConnect: params.requesterConnect,
            configFingerprint: runtimeFingerprint,
            toolOverrides: params.toolOverrides,
        });
        store.connectionMetaByRuntimeKey.set(params.runtimeKey, {
            connectionHash,
            resolvedAt: store.now(),
        });
        return runtime;
    };
    /** Revoke cached scoped runtime (empty re-resolution). Auth boundary: leases do not block. */
    const revokeRequesterRuntime = async (runtimeKey) => {
        await lifecycle.disposeRuntimeKeyNow(runtimeKey);
    };
    /**
     * Full requester section for one runtimeKey: reuse / resolve / install / revoke.
     * Always invoked under runExclusiveOnRuntimeKey.
     */
    const resolveAndInstallRequesterRuntime = async (params) => {
        const requesterConnect = await createRequesterMcpConnect({
            serverNames: params.oauthRequesterNameSet,
            mcpServers: params.mcpServers,
            safeServerNamesByServer: params.safeServerNamesByServer,
            requesterScope: params.requesterScope,
            cfg: params.cfg,
            configFingerprint: params.fullScopedFingerprint,
        });
        const expectedLiveNameSet = new Set([
            ...(requesterConnect?.authorizedServerNames ?? []),
            ...params.resolverRequesterServerNames,
        ]);
        const { fingerprint: expectedLiveFingerprint } = loadSessionMcpConfig({
            workspaceDir: params.workspaceDir,
            cfg: params.cfg,
            logDiagnostics: false,
            manifestRegistry: params.manifestRegistry,
            includeServerNames: expectedLiveNameSet,
            redactConnectionServerNames: new Set(params.resolverRequesterServerNames),
            safeServerNamesByServer: params.safeServerNamesByServer,
            toolOverrides: params.toolOverrides,
        });
        const scopedFingerprint = requesterRuntimeFingerprint(expectedLiveFingerprint, requesterConnect);
        const existing = store.runtimesBySessionId.get(params.runtimeKey);
        const meta = store.connectionMetaByRuntimeKey.get(params.runtimeKey);
        const revalidateMs = resolveMcpConnectionRevalidateMs();
        // Full-set + within revalidation window: skip resolver I/O.
        // Revocation/rotation takes effect within MCP_CONNECTION_REVALIDATE_MS even for
        // continuously active requesters (markUsed does not extend this clock alone).
        const withinRevalidateWindow = meta !== undefined && store.now() - meta.resolvedAt < revalidateMs;
        if (withinRevalidateWindow &&
            existing &&
            matchesStaticReuse({
                workspaceDir: params.workspaceDir,
                agentDir: params.agentDir,
                configFingerprint: scopedFingerprint,
                candidate: existing,
            })) {
            reconcileReusableRetirement(params.sessionId, existing);
            existing.markUsed();
            return existing;
        }
        const connectionOverrides = await resolveRequesterScopedMcpConnections({
            serverNames: params.resolverRequesterServerNames,
            requesterSenderId: params.requesterSenderId,
            agentAccountId: params.agentAccountId,
            messageChannel: params.messageChannel,
        });
        const activeNameSet = new Set([
            ...(requesterConnect?.authorizedServerNames ?? []),
            ...connectionOverrides.keys(),
        ]);
        if (activeNameSet.size === 0 && !requesterConnect) {
            // Empty re-resolution revokes cached scoped credentials.
            // Leases do not block: this is an authorization boundary.
            if (store.runtimesBySessionId.has(params.runtimeKey) ||
                store.createInFlight.has(params.runtimeKey)) {
                await revokeRequesterRuntime(params.runtimeKey);
            }
            return undefined;
        }
        return await installRequesterRuntime({
            runtimeKey: params.runtimeKey,
            sessionId: params.sessionId,
            sessionKey: params.sessionKey,
            workspaceDir: params.workspaceDir,
            agentDir: params.agentDir,
            cfg: params.cfg,
            manifestRegistry: params.manifestRegistry,
            safeServerNamesByServer: params.safeServerNamesByServer,
            includeServerNames: activeNameSet,
            requesterConnect,
            connectionOverrides,
            redactConnectionServerNames: new Set(params.resolverRequesterServerNames),
            requesterScope: params.requesterScope,
            toolOverrides: params.toolOverrides,
        });
    };
    return {
        getOrCreateRuntimeEntry,
        resolveAndInstallRequesterRuntime,
    };
}
