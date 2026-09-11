import crypto from "node:crypto";
import { getAdmittedRunDelegatedAuthority, } from "../agents/admitted-run-context.js";
import { resolveGlobalMap } from "../shared/global-singleton.js";
const clientGrantRevocationListeners = new Set();
function notifyMcpLoopbackClientGrantRevoked(event) {
    for (const listener of clientGrantRevocationListeners) {
        listener(event);
    }
}
const DEFAULT_TTL_MS = 60 * 60 * 1000; // 1h
const MAX_TTL_MS = 12 * 60 * 60 * 1000;
const grantsByToken = resolveGlobalMap(Symbol.for("openclaw.mcpAttachGrants"), "close-and-restart");
const clientGrantsByToken = resolveGlobalMap(Symbol.for("openclaw.mcpLoopbackClientGrants"), "close-and-restart");
function clampTtlMs(ttlMs) {
    if (!Number.isFinite(ttlMs) || ttlMs <= 0) {
        return DEFAULT_TTL_MS;
    }
    return Math.min(ttlMs, MAX_TTL_MS);
}
export function mintAttachGrant(params) {
    const sessionKey = params.sessionKey?.trim() ?? "";
    if (!sessionKey) {
        throw new Error("mintAttachGrant: sessionKey is required");
    }
    const agentId = sessionKey === "global" ? params.agentId?.trim() || undefined : undefined;
    const nowMs = params.nowMs ?? Date.now();
    // Mint sweeps stale entries so abandoned grants do not accumulate.
    sweepExpiredAttachGrants(nowMs);
    const grant = {
        token: crypto.randomBytes(32).toString("hex"),
        sessionKey,
        ...(agentId ? { agentId } : {}),
        issuedAtMs: nowMs,
        expiresAtMs: nowMs + clampTtlMs(params.ttlMs),
    };
    grantsByToken.set(grant.token, grant);
    return grant;
}
export function resolveAttachGrant(token, nowMs = Date.now()) {
    const grant = grantsByToken.get(token);
    if (!grant) {
        return undefined;
    }
    if (nowMs >= grant.expiresAtMs) {
        grantsByToken.delete(token);
        return undefined;
    }
    return grant;
}
export function revokeAttachGrant(token) {
    return grantsByToken.delete(token);
}
/** Revokes every attach grant minted for one session. Returns the count removed. */
export function revokeAttachGrantsForSession(sessionKey) {
    const key = sessionKey.trim();
    let removed = 0;
    for (const [token, grant] of grantsByToken) {
        if (grant.sessionKey === key) {
            grantsByToken.delete(token);
            removed += 1;
        }
    }
    return removed;
}
function sweepExpiredAttachGrants(nowMs = Date.now()) {
    let removed = 0;
    for (const [token, grant] of grantsByToken) {
        if (nowMs >= grant.expiresAtMs) {
            grantsByToken.delete(token);
            removed += 1;
        }
    }
    return removed;
}
export function mintMcpLoopbackClientGrant(params) {
    const sessionKey = params.context.sessionKey.trim();
    if (!sessionKey) {
        throw new Error("mintMcpLoopbackClientGrant: context.sessionKey is required");
    }
    const runtimeOwnerToken = params.runtimeOwnerToken.trim();
    if (!runtimeOwnerToken) {
        throw new Error("mintMcpLoopbackClientGrant: runtimeOwnerToken is required");
    }
    const grant = {
        token: crypto.randomBytes(32).toString("hex"),
        context: structuredClone({ ...params.context, sessionKey }),
        runtimeOwnerToken,
        ...(params.admittedRunContext ? { admittedRunContext: params.admittedRunContext } : {}),
        ...(params.toolAuth ? { toolAuth: structuredClone(params.toolAuth) } : {}),
    };
    clientGrantsByToken.set(grant.token, grant);
    return structuredClone({
        token: grant.token,
        context: grant.context,
    });
}
/** Attaches the exact late CLI admission before the grant can execute tools. */
export function bindMcpLoopbackClientGrantAdmission(params) {
    const grant = clientGrantsByToken.get(params.token);
    if (!grant ||
        grant.runtimeOwnerToken !== params.runtimeOwnerToken ||
        (grant.admittedRunContext && grant.admittedRunContext !== params.admittedRunContext)) {
        return false;
    }
    clientGrantsByToken.set(params.token, {
        ...grant,
        admittedRunContext: params.admittedRunContext,
    });
    return true;
}
/** Bind the active execution attempt's capture before its child process starts. */
export function activateMcpLoopbackClientGrantCapture(params) {
    const captureKey = params.captureKey.trim();
    if (!captureKey) {
        throw new Error("activateMcpLoopbackClientGrantCapture: captureKey is required");
    }
    const grant = clientGrantsByToken.get(params.token);
    if (!grant || grant.runtimeOwnerToken !== params.runtimeOwnerToken) {
        return false;
    }
    clientGrantsByToken.set(params.token, { ...grant, activeCaptureKey: captureKey });
    return true;
}
/** Release only the attempt that still owns this grant's active capture. */
export function deactivateMcpLoopbackClientGrantCapture(params) {
    const grant = clientGrantsByToken.get(params.token);
    if (!grant ||
        grant.runtimeOwnerToken !== params.runtimeOwnerToken ||
        grant.activeCaptureKey !== params.captureKey) {
        return false;
    }
    const { activeCaptureKey: _activeCaptureKey, ...inactiveGrant } = grant;
    clientGrantsByToken.set(params.token, inactiveGrant);
    return true;
}
/** Move one prepared turn onto the bearer already held by a warm CLI child. */
export function transferMcpLoopbackClientGrant(params) {
    const source = clientGrantsByToken.get(params.sourceToken);
    const target = clientGrantsByToken.get(params.targetToken);
    if (!source ||
        source.runtimeOwnerToken !== params.runtimeOwnerToken ||
        (target && target.runtimeOwnerToken !== params.runtimeOwnerToken)) {
        return false;
    }
    if (params.sourceToken === params.targetToken) {
        return true;
    }
    // The child cannot replace its bearer after launch. Turn cleanup may already
    // have revoked that bearer, so recreate it only from this fresh admitted grant.
    // An existing bearer owned by another runtime is never replaceable.
    const { activeCaptureKey: _activeCaptureKey, ...inactiveSource } = source;
    clientGrantsByToken.set(params.targetToken, {
        ...inactiveSource,
        token: params.targetToken,
    });
    clientGrantsByToken.delete(params.sourceToken);
    // Both tokens may own cached server projections. Evict them only after the
    // map swap so a request can observe either the old grant or the new grant,
    // never a partially updated authority.
    notifyMcpLoopbackClientGrantRevoked({
        token: params.targetToken,
        runtimeOwnerToken: params.runtimeOwnerToken,
    });
    notifyMcpLoopbackClientGrantRevoked({
        token: params.sourceToken,
        runtimeOwnerToken: params.runtimeOwnerToken,
    });
    return true;
}
export function resolveMcpLoopbackClientGrant(params) {
    const grant = clientGrantsByToken.get(params.token);
    if (!grant ||
        grant.runtimeOwnerToken !== params.runtimeOwnerToken ||
        !grant.admittedRunContext ||
        !getAdmittedRunDelegatedAuthority(grant.admittedRunContext) ||
        !grant.activeCaptureKey ||
        grant.activeCaptureKey !== params.captureKey) {
        return undefined;
    }
    // Cached tools and OAuth refreshes must share the prepared store for this
    // grant; cloning on each request would discard refreshed credentials.
    return {
        context: structuredClone(grant.context),
        captureKey: grant.activeCaptureKey,
        ...(grant.admittedRunContext ? { admittedRunContext: grant.admittedRunContext } : {}),
        ...(grant.toolAuth ? { toolAuth: grant.toolAuth } : {}),
    };
}
/** Registers cleanup tied to the exact lifetime of loopback client grants. */
export function registerMcpLoopbackClientGrantRevocationListener(listener) {
    clientGrantRevocationListeners.add(listener);
    return () => clientGrantRevocationListeners.delete(listener);
}
export function revokeMcpLoopbackClientGrant(token) {
    const grant = clientGrantsByToken.get(token);
    if (!grant || !clientGrantsByToken.delete(token)) {
        return false;
    }
    // Revocation must also release server-owned projections whose closures retain
    // this grant's prepared credentials.
    notifyMcpLoopbackClientGrantRevoked({ token, runtimeOwnerToken: grant.runtimeOwnerToken });
    return true;
}
export function revokeMcpLoopbackClientGrantsForRuntime(runtimeOwnerToken) {
    let removed = 0;
    for (const [token, grant] of clientGrantsByToken) {
        if (grant.runtimeOwnerToken === runtimeOwnerToken) {
            removed += revokeMcpLoopbackClientGrant(token) ? 1 : 0;
        }
    }
    return removed;
}
