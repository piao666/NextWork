import { resolveAgentEntry } from "../agents/agent-scope-config.js";
import { resolveExecModePolicy } from "../infra/exec-approvals.js";
function resolveScopedExecConfig(cfg, agentId) {
    return agentId ? resolveAgentEntry(cfg, agentId)?.tools?.exec : undefined;
}
function resolveScopedSandboxMode(cfg, agentId) {
    return ((agentId ? resolveAgentEntry(cfg, agentId)?.sandbox?.mode : undefined) ??
        cfg.agents?.defaults?.sandbox?.mode ??
        "off");
}
function isYoloHostPosture(cfg, agentId) {
    const scopedExec = resolveScopedExecConfig(cfg, agentId);
    const globalExec = cfg.tools?.exec;
    const inherited = resolveExecModePolicy({
        mode: globalExec?.mode,
        security: globalExec?.security ?? "full",
        ask: globalExec?.ask ?? "off",
    });
    return (resolveExecModePolicy({
        mode: scopedExec?.mode,
        security: scopedExec?.security ?? inherited.security,
        ask: scopedExec?.ask ?? inherited.ask,
    }).mode === "full");
}
/** Decide whether a message-channel rescue command is allowed for this sender/context. */
export function resolveSystemAgentRescuePolicy(input) {
    const ownerDmOnly = true;
    const pendingTtlMinutes = 15;
    const sandboxActive = resolveScopedSandboxMode(input.cfg, input.agentId) !== "off";
    const yolo = !sandboxActive && isYoloHostPosture(input.cfg, input.agentId);
    const enabled = yolo;
    if (sandboxActive) {
        return {
            allowed: false,
            enabled,
            ownerDmOnly,
            pendingTtlMinutes,
            yolo,
            sandboxActive,
            reason: "sandbox-active",
            message: "OpenClaw rescue is blocked because OpenClaw sandboxing is active. Fix the install locally or disable sandboxing before using remote rescue.",
        };
    }
    if (!enabled) {
        return {
            allowed: false,
            enabled,
            ownerDmOnly,
            pendingTtlMinutes,
            yolo,
            sandboxActive,
            reason: "disabled",
            message: "OpenClaw rescue requires YOLO host posture with sandboxing off.",
        };
    }
    if (!input.senderIsOwner) {
        return {
            allowed: false,
            enabled,
            ownerDmOnly,
            pendingTtlMinutes,
            yolo,
            sandboxActive,
            reason: "not-owner",
            message: "OpenClaw rescue only accepts commands from an OpenClaw owner.",
        };
    }
    if (ownerDmOnly && !input.isDirectMessage) {
        return {
            allowed: false,
            enabled,
            ownerDmOnly,
            pendingTtlMinutes,
            yolo,
            sandboxActive,
            reason: "not-direct-message",
            message: "OpenClaw rescue is restricted to owner DMs by default.",
        };
    }
    return {
        allowed: true,
        enabled: true,
        ownerDmOnly,
        pendingTtlMinutes,
        yolo: true,
        sandboxActive: false,
    };
}
