import crypto from "node:crypto";
export function canonicalizeSetupMigrationValue(value) {
    if (Array.isArray(value)) {
        return value.map(canonicalizeSetupMigrationValue);
    }
    if (!value || typeof value !== "object") {
        return value;
    }
    const record = value;
    return Object.fromEntries(Object.keys(record)
        .toSorted()
        .filter((key) => record[key] !== undefined)
        .map((key) => [key, canonicalizeSetupMigrationValue(record[key])]));
}
export function hashSetupMigrationConfig(config) {
    return crypto
        .createHash("sha256")
        .update(JSON.stringify(canonicalizeSetupMigrationValue(config)))
        .digest("hex");
}
