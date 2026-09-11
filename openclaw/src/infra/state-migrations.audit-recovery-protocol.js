import { createHash } from "node:crypto";
const AUDIT_RECOVERY_SCRUB_PATTERN_BYTES = 32;
export function serializeAuditRecoveryRestoreJournal(params) {
    const journal = {
        schemaVersion: 6,
        rawBase64: params.rawBytes.toString("base64"),
        scrubPatternBase64: params.scrubPattern.toString("base64"),
        target: params.target,
    };
    return `${JSON.stringify(journal)}\n`;
}
export function parseAuditRecoveryRestoreJournal(raw) {
    const parsed = JSON.parse(raw);
    if (parsed.schemaVersion !== 6 ||
        typeof parsed.rawBase64 !== "string" ||
        typeof parsed.scrubPatternBase64 !== "string" ||
        !parsed.target ||
        typeof parsed.target.dev !== "number" ||
        typeof parsed.target.ino !== "number" ||
        typeof parsed.target.size !== "number") {
        throw new Error("invalid legacy audit recovery restore journal");
    }
    const scrubPattern = Buffer.from(parsed.scrubPatternBase64, "base64");
    if (scrubPattern.length !== AUDIT_RECOVERY_SCRUB_PATTERN_BYTES ||
        scrubPattern.some((byte) => byte !== 0x09 && byte !== 0x20)) {
        throw new Error("invalid legacy audit recovery scrub pattern");
    }
    const sourceRaw = Buffer.from(parsed.rawBase64, "base64");
    if (sourceRaw.length !== parsed.target.size) {
        throw new Error("invalid legacy audit recovery source size");
    }
    return {
        sourceRaw,
        scrubPattern,
        target: parsed.target,
        journalHash: createHash("sha256").update(raw).digest("hex"),
    };
}
export function serializeAuditRecoveryProgress(progress) {
    return `${JSON.stringify(progress)}\n`;
}
export function parseAuditRecoveryProgress(raw, journal) {
    const parsed = JSON.parse(raw);
    if (parsed.schemaVersion !== 1 ||
        parsed.journalHash !== journal.journalHash ||
        (parsed.direction !== "restoring" && parsed.direction !== "scrubbing") ||
        !Number.isSafeInteger(parsed.committedBytes) ||
        !Number.isSafeInteger(parsed.pendingEnd) ||
        !Number.isSafeInteger(parsed.extentBytes) ||
        parsed.committedBytes < 0 ||
        parsed.pendingEnd < parsed.committedBytes ||
        parsed.extentBytes < parsed.pendingEnd ||
        parsed.extentBytes > journal.target.size ||
        (parsed.direction === "scrubbing" && parsed.extentBytes !== journal.target.size)) {
        throw new Error("invalid legacy audit recovery progress");
    }
    return parsed;
}
function auditRecoveryTransitionMatches(current, previous, desired, start, end) {
    let boundary = start;
    while (boundary < end && current[boundary] === desired[boundary]) {
        boundary += 1;
    }
    return current.subarray(boundary, end).equals(previous.subarray(boundary, end));
}
export function auditRecoveryStateMatchesJournal(params) {
    const { current, original, scrubbed, progress } = params;
    if (current.length < original.length) {
        return false;
    }
    if (progress.direction === "scrubbing") {
        return (current
            .subarray(0, progress.committedBytes)
            .equals(scrubbed.subarray(0, progress.committedBytes)) &&
            auditRecoveryTransitionMatches(current, original, scrubbed, progress.committedBytes, progress.pendingEnd) &&
            current
                .subarray(progress.pendingEnd, original.length)
                .equals(original.subarray(progress.pendingEnd)));
    }
    return (current
        .subarray(0, progress.committedBytes)
        .equals(original.subarray(0, progress.committedBytes)) &&
        auditRecoveryTransitionMatches(current, scrubbed, original, progress.committedBytes, progress.pendingEnd) &&
        current
            .subarray(progress.pendingEnd, progress.extentBytes)
            .equals(scrubbed.subarray(progress.pendingEnd, progress.extentBytes)) &&
        current
            .subarray(progress.extentBytes, original.length)
            .equals(original.subarray(progress.extentBytes)));
}
