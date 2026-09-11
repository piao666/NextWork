// Workshop config helpers resolve skill workshop settings from OpenClaw config.
import { asNullableRecord } from "@openclaw/normalization-core/record-coerce";
const DEFAULT_CONFIG = {
    autonomous: {
        mode: "auto",
    },
    allowSymlinkTargetWrites: false,
    approvalPolicy: "auto",
    maxPending: 50,
    maxSkillBytes: 40000,
};
function readBooleanOr(value, fallback) {
    return typeof value === "boolean" ? value : fallback;
}
function readInteger(value, fallback, min, max) {
    return typeof value === "number" && Number.isFinite(value)
        ? Math.min(Math.max(Math.trunc(value), min), max)
        : fallback;
}
function readAutonomousMode(value, fallback) {
    return value === "off" || value === "propose" || value === "auto" ? value : fallback;
}
function readApprovalPolicy(value, fallback) {
    return value === "pending" || value === "auto" ? value : fallback;
}
export function resolveSkillWorkshopConfig(config) {
    const raw = asNullableRecord(config?.skills?.workshop) ?? {};
    const autonomous = asNullableRecord(raw.autonomous) ?? {};
    return {
        autonomous: {
            mode: readAutonomousMode(autonomous.mode, DEFAULT_CONFIG.autonomous.mode),
        },
        allowSymlinkTargetWrites: readBooleanOr(raw.allowSymlinkTargetWrites, DEFAULT_CONFIG.allowSymlinkTargetWrites),
        approvalPolicy: readApprovalPolicy(raw.approvalPolicy, DEFAULT_CONFIG.approvalPolicy),
        maxPending: readInteger(raw.maxPending, DEFAULT_CONFIG.maxPending, 1, 200),
        maxSkillBytes: readInteger(raw.maxSkillBytes, DEFAULT_CONFIG.maxSkillBytes, 1024, 200000),
    };
}
