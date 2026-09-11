import { resolveAgentEffectiveModelPrimary } from "../../agents/agent-scope.js";
import { createConfigIO, getRuntimeConfig } from "../../config/io.js";
import { STATE_DIR } from "../../config/paths.js";
import { getRuntimeConfigAppliedHash } from "../../config/runtime-snapshot.js";
import { resolveAgentMainSessionKey } from "../../config/sessions.js";
import { listSystemPresence } from "../../infra/system-presence.js";
import { getUpdateAvailable, getUpdateSchedule } from "../../infra/update-startup.js";
import { normalizeMainKey } from "../../routing/session-key.js";
import { resolveGatewayAgentSelectionState } from "../agent-list.js";
import { resolveGatewayAuth } from "../auth.js";
import { projectUpdateAvailable } from "../events.js";
import { collectGatewayHealthSnapshot } from "../health/collector.js";
import { createPresenceRecipientProjection } from "../presence-projection.js";
let presenceVersion = 1;
let healthVersion = 1;
let healthCache = null;
let broadcastHealthUpdate = null;
const healthRefreshStates = {
    public: {
        nextGeneration: 0,
        committedGeneration: 0,
        inFlight: { passive: null, probe: null },
    },
    admin: {
        nextGeneration: 0,
        committedGeneration: 0,
        inFlight: { passive: null, probe: null },
    },
};
export function buildGatewaySnapshot(opts) {
    const cfg = getRuntimeConfig();
    const selection = resolveGatewayAgentSelectionState(cfg);
    const defaultAgentId = selection.defaultId;
    const mainKey = normalizeMainKey(cfg.session?.mainKey);
    const scope = cfg.session?.scope ?? "per-sender";
    const mainSessionKey = scope === "global" ? "global" : resolveAgentMainSessionKey({ cfg, agentId: defaultAgentId });
    const presence = createPresenceRecipientProjection({ cfg, presence: listSystemPresence() })(opts.client);
    const uptimeMs = Math.round(process.uptime() * 1000);
    const includeUpdateDetails = opts?.includeUpdateDetails === true;
    const updateAvailable = projectUpdateAvailable(getUpdateAvailable(), includeUpdateDetails) ?? undefined;
    const updateSchedule = includeUpdateDetails ? (getUpdateSchedule() ?? undefined) : undefined;
    const appliedConfigHash = getRuntimeConfigAppliedHash();
    // Health is async; the caller replaces this with the collected snapshot.
    const emptyHealth = {};
    const snapshot = {
        presence,
        health: emptyHealth,
        stateVersion: { presence: presenceVersion, health: healthVersion },
        uptimeMs,
        appliedConfigHash: appliedConfigHash
            ? opts.revisionProjector.projectResolvedHash(appliedConfigHash)
            : null,
        sessionDefaults: {
            defaultAgentId,
            modelConfigured: Boolean(resolveAgentEffectiveModelPrimary(cfg, defaultAgentId)),
            ownership: selection.ownership,
            selectionRequired: selection.selectionRequired,
            mainKey,
            mainSessionKey,
            scope,
        },
        updateAvailable,
        updateSchedule,
    };
    if (opts?.includeSensitive === true) {
        const auth = resolveGatewayAuth({ authConfig: cfg.gateway?.auth, env: process.env });
        // Surface resolved paths only to admin callers that already have broader gateway access.
        snapshot.configPath = createConfigIO().configPath;
        snapshot.stateDir = STATE_DIR;
        snapshot.authMode = auth.mode;
    }
    return snapshot;
}
export function getHealthCache() {
    return healthCache;
}
export function getHealthVersion() {
    return healthVersion;
}
export function incrementPresenceVersion() {
    presenceVersion += 1;
    return presenceVersion;
}
export function getPresenceVersion() {
    return presenceVersion;
}
export function setBroadcastHealthUpdate(fn) {
    broadcastHealthUpdate = fn;
}
export async function refreshGatewayHealthSnapshot(opts) {
    const includeSensitive = opts?.includeSensitive === true;
    const audience = includeSensitive ? "admin" : "public";
    const state = healthRefreshStates[audience];
    const strength = opts?.probe === false ? "passive" : "probe";
    // Passive callers can reuse a stronger probe, but an explicit probe must not
    // inherit a passive refresh that deliberately skipped live channel checks.
    const existing = strength === "passive"
        ? (state.inFlight.probe ?? state.inFlight.passive)
        : state.inFlight.probe;
    if (existing) {
        return existing.promise;
    }
    const generation = state.nextGeneration + 1;
    state.nextGeneration = generation;
    const promise = (async () => {
        let runtimeSnapshot;
        try {
            runtimeSnapshot = opts?.getRuntimeSnapshot?.();
        }
        catch {
            runtimeSnapshot = undefined;
        }
        const eventLoop = opts?.getEventLoopHealth?.();
        const configReloadHotReloadStatus = opts?.getConfigReloaderHotReloadStatus?.();
        const snap = await collectGatewayHealthSnapshot({
            audience,
            probe: strength === "probe",
            runtimeSnapshot,
            ...(eventLoop ? { eventLoop } : {}),
            ...(configReloadHotReloadStatus ? { configReloadHotReloadStatus } : {}),
        });
        if (strength === "probe" &&
            state.inFlight.passive &&
            state.inFlight.passive.generation < generation) {
            // Existing passive waiters may finish, but new callers must not join
            // weaker work after this newer live probe has succeeded.
            state.inFlight.passive = null;
        }
        // Concurrent passive/probe refreshes can finish out of order. Only a
        // generation newer than the published cache may advance version/broadcast.
        if (!includeSensitive && generation > state.committedGeneration) {
            state.committedGeneration = generation;
            healthCache = snap;
            healthVersion += 1;
            if (broadcastHealthUpdate) {
                broadcastHealthUpdate(snap);
            }
        }
        return snap;
    })().finally(() => {
        if (state.inFlight[strength]?.generation === generation) {
            state.inFlight[strength] = null;
        }
    });
    state.inFlight[strength] = { generation, promise };
    return promise;
}
