export function parseOpenClawSchemaVersions(value) {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
        return undefined;
    }
    const record = value;
    if (!Number.isInteger(record.state) ||
        record.state < 0 ||
        !Number.isInteger(record.agent) ||
        record.agent < 0) {
        return undefined;
    }
    return { state: record.state, agent: record.agent };
}
export function parsePackageOpenClawSchemaVersions(packageJson) {
    if (!packageJson || typeof packageJson !== "object" || Array.isArray(packageJson)) {
        return undefined;
    }
    const openclaw = packageJson.openclaw;
    if (!openclaw || typeof openclaw !== "object" || Array.isArray(openclaw)) {
        return undefined;
    }
    return parseOpenClawSchemaVersions(openclaw.schemaVersions);
}
