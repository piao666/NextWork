import { isRecord } from "@openclaw/normalization-core/record-coerce";
/** Doctor and versioned upgrades alone may qualify historical creation seams. */
export function migrateLegacySessionCreator(entry) {
    // SAFETY: Doctor owns retired input; createdBy is checked as a record before it is used.
    const legacy = entry;
    const actor = entry.createdActor ??
        (isRecord(legacy.createdBy)
            ? { ...legacy.createdBy, type: "human", source: "unknown" }
            : undefined);
    if (actor?.type !== "human") {
        return entry;
    }
    const source = actor.source === "profile" || actor.source === "channel" || actor.source === "unknown"
        ? actor.source
        : entry.createdVia === "operator" || entry.createdVia === "run"
            ? "profile"
            : entry.createdVia === "channel"
                ? "channel"
                : "unknown";
    if (actor === entry.createdActor && source === actor.source && !legacy.createdBy) {
        return entry;
    }
    const migrated = { ...legacy, createdActor: { ...actor, source } };
    delete migrated.createdBy;
    return migrated;
}
