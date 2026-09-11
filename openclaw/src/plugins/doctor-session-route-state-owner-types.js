// Defines and normalizes doctor session route state ownership for plugin repairs.
import { normalizeTrimmedStringList } from "@openclaw/normalization-core/string-normalization";
function isDoctorSessionRouteStateOwner(value) {
    if (!value || typeof value !== "object") {
        return false;
    }
    const candidate = value;
    return (typeof candidate.id === "string" &&
        typeof candidate.label === "string" &&
        candidate.id.trim().length > 0 &&
        candidate.label.trim().length > 0 &&
        (candidate.providerIds === undefined ||
            normalizeTrimmedStringList(candidate.providerIds).length > 0) &&
        (candidate.runtimeIds === undefined ||
            normalizeTrimmedStringList(candidate.runtimeIds).length > 0) &&
        (candidate.cliSessionKeys === undefined ||
            normalizeTrimmedStringList(candidate.cliSessionKeys).length > 0) &&
        (candidate.authProfilePrefixes === undefined ||
            normalizeTrimmedStringList(candidate.authProfilePrefixes).length > 0));
}
export function coerceDoctorSessionRouteStateOwners(value) {
    if (!Array.isArray(value)) {
        return [];
    }
    return value.filter(isDoctorSessionRouteStateOwner).map((owner) => ({
        id: owner.id.trim(),
        label: owner.label.trim(),
        providerIds: normalizeTrimmedStringList(owner.providerIds),
        runtimeIds: normalizeTrimmedStringList(owner.runtimeIds),
        cliSessionKeys: normalizeTrimmedStringList(owner.cliSessionKeys),
        authProfilePrefixes: normalizeTrimmedStringList(owner.authProfilePrefixes),
    }));
}
