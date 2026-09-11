export function worktreeOwnerMatches(record, params) {
    return (record.ownerKind === (params.ownerKind ?? "manual") &&
        (record.ownerId ?? undefined) === (params.ownerId ?? undefined));
}
