export function isSystemOwnedCronPayloadKind(kind) {
    return typeof kind === "string" && (kind === "heartbeat" || kind === "skillCollectionReview");
}
