/**
 * Converts user-facing sandbox tool policy config into the normalized runtime
 * allow/deny policy object used by tool filtering.
 */
import { uniqueStrings } from "@openclaw/normalization-core/string-normalization";
/** Provenance marker for wildcard allowlists created from `alsoAllow`. */
export const IMPLICIT_ALLOW_ALL_FROM_ALSO_ALLOW = Symbol.for("openclaw.toolPolicy.implicitAllowAllFromAlsoAllow");
function unionAllow(base, extra) {
    // `alsoAllow` extends an existing allow list. Without an explicit allow list it
    // means "allow defaults plus these extras", represented by implicit "*".
    if (!Array.isArray(extra) || extra.length === 0) {
        return base;
    }
    if (!Array.isArray(base)) {
        return uniqueStrings(["*", ...extra]);
    }
    if (base.length === 0) {
        return uniqueStrings(["*", ...extra]);
    }
    return uniqueStrings([...base, ...extra]);
}
function hasExplicitAllowAll(list) {
    return Array.isArray(list) && list.some((entry) => entry.trim() === "*");
}
/** Picks the effective sandbox tool policy from allow/alsoAllow/deny config. */
export function pickSandboxToolPolicy(config) {
    if (!config) {
        return undefined;
    }
    const allowFromAlsoAllowOnly = !Array.isArray(config.allow) &&
        Array.isArray(config.alsoAllow) &&
        config.alsoAllow.length > 0 &&
        !hasExplicitAllowAll(config.alsoAllow);
    const allow = Array.isArray(config.allow)
        ? unionAllow(config.allow, config.alsoAllow)
        : Array.isArray(config.alsoAllow) && config.alsoAllow.length > 0
            ? unionAllow(undefined, config.alsoAllow)
            : undefined;
    const deny = Array.isArray(config.deny) ? config.deny : undefined;
    if (!allow && !deny) {
        return undefined;
    }
    const policy = { allow, deny };
    if (allowFromAlsoAllowOnly) {
        // Preserve provenance for downstream diagnostics: this allow-all came from
        // `alsoAllow`, not from an operator-authored explicit wildcard.
        Object.defineProperty(policy, IMPLICIT_ALLOW_ALL_FROM_ALSO_ALLOW, {
            value: true,
        });
    }
    return policy;
}
