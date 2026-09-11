import { asProtocolRecord, normalizeOptionalProtocolString, } from "./protocol-value-normalization.js";
export const INSTALL_POLICY_WARNING_ACKNOWLEDGEMENT_REQUIRED = "install_policy_warning_acknowledgement_required";
function readFinding(value) {
    const record = asProtocolRecord(value);
    if (!record) {
        return undefined;
    }
    const ruleId = normalizeOptionalProtocolString(record.ruleId);
    const message = normalizeOptionalProtocolString(record.message);
    const severity = record.severity;
    if (!ruleId ||
        !message ||
        (severity !== "info" && severity !== "warn" && severity !== "critical")) {
        return undefined;
    }
    const file = normalizeOptionalProtocolString(record.file);
    const evidence = normalizeOptionalProtocolString(record.evidence);
    const line = record.line;
    if ((record.file !== undefined && !file) ||
        (record.evidence !== undefined && !evidence) ||
        (line !== undefined && (typeof line !== "number" || !Number.isSafeInteger(line) || line <= 0))) {
        return undefined;
    }
    return {
        ruleId,
        severity,
        message,
        ...(file ? { file } : {}),
        ...(line !== undefined ? { line } : {}),
        ...(evidence ? { evidence } : {}),
    };
}
export function readInstallPolicyWarningErrorDetails(value) {
    const record = asProtocolRecord(value);
    if (!record) {
        return undefined;
    }
    const targetName = normalizeOptionalProtocolString(record.targetName);
    const reason = normalizeOptionalProtocolString(record.reason);
    const targetType = record.targetType;
    const requestMode = record.requestMode;
    if (record.installPolicyCode !== INSTALL_POLICY_WARNING_ACKNOWLEDGEMENT_REQUIRED ||
        !targetName ||
        !reason ||
        (targetType !== "skill" && targetType !== "plugin") ||
        (requestMode !== "install" && requestMode !== "update")) {
        return undefined;
    }
    let findings;
    if (record.findings !== undefined) {
        if (!Array.isArray(record.findings)) {
            return undefined;
        }
        findings = [];
        for (const findingValue of record.findings) {
            const finding = readFinding(findingValue);
            if (!finding) {
                return undefined;
            }
            findings.push(finding);
        }
    }
    return {
        installPolicyCode: INSTALL_POLICY_WARNING_ACKNOWLEDGEMENT_REQUIRED,
        targetName,
        targetType,
        requestMode,
        reason,
        ...(findings ? { findings } : {}),
    };
}
