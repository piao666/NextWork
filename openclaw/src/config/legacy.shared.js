// Defines shared legacy config rule contracts for detection and migration.
import { isSafeExecutableValue } from "../infra/exec-safety.js";
import { isBlockedObjectKey } from "../infra/prototype-keys.js";
import { isRecord } from "../utils.js";
export const getRecord = (value) => isRecord(value) ? value : null;
export const ensureRecord = (root, key) => {
    const existing = root[key];
    if (isRecord(existing)) {
        return existing;
    }
    const next = {};
    root[key] = next;
    return next;
};
export const mergeMissing = (target, source) => {
    for (const [key, value] of Object.entries(source)) {
        if (value === undefined || isBlockedObjectKey(key)) {
            continue;
        }
        const existing = target[key];
        if (existing === undefined) {
            target[key] = value;
            continue;
        }
        if (isRecord(existing) && isRecord(value)) {
            mergeMissing(existing, value);
        }
    }
};
export const mapLegacyAudioTranscription = (value) => {
    const transcriber = getRecord(value);
    const command = Array.isArray(transcriber?.command) ? transcriber?.command : null;
    if (!command || command.length === 0) {
        return null;
    }
    if (typeof command[0] !== "string") {
        return null;
    }
    if (!command.every((part) => typeof part === "string")) {
        return null;
    }
    const rawExecutable = command[0].trim();
    if (!rawExecutable) {
        return null;
    }
    if (!isSafeExecutableValue(rawExecutable)) {
        return null;
    }
    const args = command.slice(1).map((part) => part.replace(/\{input\}/g, "{{AttachmentPath}}"));
    const timeoutSeconds = typeof transcriber?.timeoutSeconds === "number" ? transcriber?.timeoutSeconds : undefined;
    const result = { command: rawExecutable, type: "cli" };
    if (args.length > 0) {
        result.args = args;
    }
    if (timeoutSeconds !== undefined) {
        result.timeoutSeconds = timeoutSeconds;
    }
    return result;
};
export const defineLegacyConfigMigration = (migration) => migration;
