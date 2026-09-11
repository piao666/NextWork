/** Drops profile ids, modes, readiness, and cooldown state from a selected source. */
export function classifyProviderModelAuthSource(source) {
    return source.kind === "profile"
        ? { kind: "profile" }
        : {
            kind: "direct",
            evidence: source.evidence,
            authorization: source.authorization,
        };
}
export function toProviderModelAuthReadiness(availability) {
    return availability === true ? "ready" : availability === false ? "unavailable" : "unknown";
}
export function fromProviderModelAuthReadiness(readiness) {
    return readiness === "ready" ? true : readiness === "unavailable" ? false : undefined;
}
/** Creates a source fact without retaining credential material. */
export function buildProviderModelAuthDirectSource(params) {
    return {
        kind: "direct",
        mode: params.mode,
        readiness: toProviderModelAuthReadiness(params.availability),
        evidence: params.evidence,
        authorization: params.authorization,
    };
}
function reorderPreferredProfile(profiles, preferredProfileId) {
    if (!preferredProfileId) {
        return [...profiles];
    }
    const preferred = profiles.find((profile) => profile.profileId === preferredProfileId);
    return preferred
        ? [preferred, ...profiles.filter((profile) => profile.profileId !== preferredProfileId)]
        : [...profiles];
}
/** Applies source precedence and automatic-tier readiness/cooldown policy once. */
export function buildProviderModelAuthSourcePlan(params) {
    if (params.ownership) {
        return { kind: "required", ...params.ownership };
    }
    const explicitOrder = params.explicitOrder === true;
    const ordered = reorderPreferredProfile(params.profiles, params.preferredProfileId);
    let profiles;
    if (ordered.length === 0) {
        profiles = { kind: "empty", explicitOrder };
    }
    else {
        const available = ordered.filter((profile) => profile.readiness !== "unavailable");
        if (available.length === 0) {
            const [firstOrdered] = ordered;
            profiles = firstOrdered
                ? { kind: "all-unavailable", explicitOrder, first: firstOrdered }
                : { kind: "empty", explicitOrder };
        }
        else {
            const outsideCooldown = available.filter((profile) => profile.cooldown === "clear");
            if (outsideCooldown.length > 0) {
                profiles = { kind: "usable", explicitOrder, profiles: outsideCooldown };
            }
            else if (params.allowCooldown) {
                profiles = { kind: "usable", explicitOrder, profiles: available.slice(0, 1) };
            }
            else {
                const [firstAvailable] = available;
                profiles = firstAvailable
                    ? { kind: "all-cooldown", explicitOrder, first: firstAvailable }
                    : { kind: "empty", explicitOrder };
            }
        }
    }
    return {
        kind: "automatic",
        profiles,
        orderedProfiles: ordered,
        allowCooldown: params.allowCooldown === true,
        declaredProfileCount: params.declaredProfileCount ?? ordered.length,
        ...(params.fallback ? { fallback: params.fallback } : {}),
    };
}
