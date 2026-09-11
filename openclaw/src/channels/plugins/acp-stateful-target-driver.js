/**
 * ACP stateful target driver for configured bindings.
 *
 * Ensures ACP-backed bound sessions exist, are ready, and can be reset by Gateway.
 */
import { ensureConfiguredAcpBindingReadyCore, ensureConfiguredAcpBindingSession, } from "../../acp/persistent-bindings.lifecycle.js";
import { resolveConfiguredAcpBindingSpecBySessionKey } from "../../acp/persistent-bindings.resolve.js";
import { resolveConfiguredAcpBindingSpecFromRecord } from "../../acp/persistent-bindings.types.js";
import { readAcpSessionEntry } from "../../acp/runtime/session-meta.js";
import { resolveSessionEntryAccessTarget } from "../../config/sessions/session-accessor.js";
import { performGatewaySessionReset } from "../../gateway/session-reset-service.js";
import { isAcpSessionKey, resolveAgentIdFromSessionKey } from "../../routing/session-key.js";
function toAcpStatefulBindingTargetDescriptor(params) {
    const sessionKey = params.sessionKey.trim();
    if (!sessionKey) {
        return null;
    }
    const meta = readAcpSessionEntry({
        ...params,
        sessionKey,
    })?.acp;
    const metaAgentId = meta?.agent?.trim();
    if (metaAgentId) {
        return {
            kind: "stateful",
            driverId: "acp",
            sessionKey,
            agentId: metaAgentId,
        };
    }
    const spec = resolveConfiguredAcpBindingSpecBySessionKey({
        ...params,
        sessionKey,
    });
    if (!spec) {
        if (!isAcpSessionKey(sessionKey)) {
            return null;
        }
        // Bound ACP sessions can intentionally clear their ACP metadata after a
        // reset. The native /reset path still needs to recognize the ACP session
        // key as resettable while that metadata is absent.
        return {
            kind: "stateful",
            driverId: "acp",
            sessionKey,
            agentId: resolveAgentIdFromSessionKey(sessionKey),
        };
    }
    return {
        kind: "stateful",
        driverId: "acp",
        sessionKey,
        agentId: spec.agentId,
        ...(spec.label ? { label: spec.label } : {}),
    };
}
async function ensureAcpTargetReady(params) {
    const configuredBinding = resolveConfiguredAcpBindingSpecFromRecord(params.bindingResolution.record);
    if (!configuredBinding) {
        return {
            ok: false,
            error: "Configured ACP binding unavailable",
        };
    }
    return await ensureConfiguredAcpBindingReadyCore({
        cfg: params.cfg,
        configuredBinding: {
            spec: configuredBinding,
            record: params.bindingResolution.record,
        },
    });
}
async function ensureAcpTargetSession(params) {
    const spec = resolveConfiguredAcpBindingSpecFromRecord(params.bindingResolution.record);
    if (!spec) {
        return {
            ok: false,
            sessionKey: params.bindingResolution.statefulTarget.sessionKey,
            error: "Configured ACP binding unavailable",
        };
    }
    return await ensureConfiguredAcpBindingSession({
        cfg: params.cfg,
        spec,
    });
}
async function resetAcpTargetInPlace(params) {
    if (resolveSessionEntryAccessTarget({ cfg: params.cfg, sessionKey: params.sessionKey }).entry
        ?.incognito === true) {
        return { ok: false, error: "Incognito sessions cannot reset in place." };
    }
    const result = await performGatewaySessionReset({
        key: params.sessionKey,
        operatorRoleActor: { kind: "system" },
        reason: params.reason,
        commandSource: params.commandSource ?? "stateful-target:acp-reset-in-place",
        armSessionDiffBaselineCapture: true,
    });
    if (result.ok) {
        if ("incognitoDeleted" in result) {
            return { ok: true, sessionKey: result.key, storePath: result.storePath };
        }
        return {
            ok: true,
            sessionKey: result.key,
            sessionId: result.entry.sessionId,
            storePath: result.storePath,
        };
    }
    return {
        ok: false,
        error: result.error.message,
    };
}
export const acpStatefulBindingTargetDriver = {
    id: "acp",
    ensureReady: ensureAcpTargetReady,
    ensureSession: ensureAcpTargetSession,
    resolveTargetBySessionKey: toAcpStatefulBindingTargetDescriptor,
    resetInPlace: resetAcpTargetInPlace,
};
