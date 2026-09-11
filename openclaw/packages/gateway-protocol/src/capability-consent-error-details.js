import { asProtocolRecord, isNonEmptyProtocolString } from "./protocol-value-normalization.js";
import { PLUGIN_DECLARED_SURFACE_GROUPS } from "./schema/plugin-declared-surface-groups.js";
export const PLUGIN_CAPABILITY_CONSENT_REQUIRED = "PLUGIN_CAPABILITY_CONSENT_REQUIRED";
function hasOnlyKeys(record, allowed) {
    return Object.keys(record).every((key) => allowed.includes(key));
}
function readDeclaredSurfaceWidening(value) {
    const record = asProtocolRecord(value);
    if (!record || !hasOnlyKeys(record, PLUGIN_DECLARED_SURFACE_GROUPS)) {
        return undefined;
    }
    const widened = {};
    for (const group of PLUGIN_DECLARED_SURFACE_GROUPS) {
        const items = record[group];
        if (items === undefined) {
            continue;
        }
        if (!Array.isArray(items) || !items.every(isNonEmptyProtocolString)) {
            return undefined;
        }
        widened[group] = items;
    }
    return widened;
}
export function buildCapabilityConsentErrorDetails(details) {
    return { capabilityConsentCode: PLUGIN_CAPABILITY_CONSENT_REQUIRED, ...details };
}
/** Keep the startup-path reader registry-free and preserve wire-significant whitespace. */
export function readCapabilityConsentErrorDetails(value) {
    const record = asProtocolRecord(value);
    if (!record ||
        record.capabilityConsentCode !== PLUGIN_CAPABILITY_CONSENT_REQUIRED ||
        !hasOnlyKeys(record, [
            "capabilityConsentCode",
            "pluginId",
            "reviewToken",
            "widened",
            "acceptedAt",
        ]) ||
        !isNonEmptyProtocolString(record.pluginId) ||
        !isNonEmptyProtocolString(record.reviewToken) ||
        (record.acceptedAt !== undefined && !isNonEmptyProtocolString(record.acceptedAt))) {
        return undefined;
    }
    const widened = record.widened === undefined ? undefined : readDeclaredSurfaceWidening(record.widened);
    if (record.widened !== undefined && !widened) {
        return undefined;
    }
    return {
        capabilityConsentCode: PLUGIN_CAPABILITY_CONSENT_REQUIRED,
        pluginId: record.pluginId,
        reviewToken: record.reviewToken,
        ...(widened ? { widened } : {}),
        ...(record.acceptedAt !== undefined ? { acceptedAt: record.acceptedAt } : {}),
    };
}
