import { coerceSecretRef, DEFAULT_SECRET_PROVIDER_ALIAS } from "./types.secrets.js";
const configResolutionFacts = new WeakMap();
const authoredSecretRefsByFacts = new WeakMap();
export function createConfigResolutionFacts(warnings, pendingEnvSecretRefs = new Map(), envProvider = DEFAULT_SECRET_PROVIDER_ALIAS) {
    const facts = new Set(warnings.map(({ configPath }) => configPath));
    if (pendingEnvSecretRefs.size > 0) {
        const provider = envProvider?.trim() || DEFAULT_SECRET_PROVIDER_ALIAS;
        authoredSecretRefsByFacts.set(facts, new Map([...pendingEnvSecretRefs].map(([path, id]) => [
            path,
            { source: "env", provider, id },
        ])));
    }
    return facts;
}
export function setConfigResolutionFacts(target, facts) {
    if (!target || typeof target !== "object") {
        return;
    }
    if (facts === null) {
        configResolutionFacts.delete(target);
        return;
    }
    configResolutionFacts.set(target, facts);
}
export function getConfigResolutionFacts(target) {
    return target && typeof target === "object" ? (configResolutionFacts.get(target) ?? null) : null;
}
export function copyConfigResolutionFacts(source, target) {
    setConfigResolutionFacts(target, getConfigResolutionFacts(source));
}
export function cloneConfigWithResolutionFacts(value) {
    const cloned = structuredClone(value);
    copyConfigResolutionFacts(value, cloned);
    return cloned;
}
export function copyConfigResolutionFactsExcept(source, target, paths) {
    const facts = getConfigResolutionFacts(source);
    if (facts === null) {
        setConfigResolutionFacts(target, null);
        return;
    }
    const authoredSecretRefs = authoredSecretRefsByFacts.get(facts);
    if (paths.length === 0 ||
        !paths.some((path) => facts.has(path) || authoredSecretRefs?.has(path) === true)) {
        setConfigResolutionFacts(target, facts);
        return;
    }
    const remaining = new Set(facts);
    paths.forEach((path) => remaining.delete(path));
    if (authoredSecretRefs) {
        const remainingAuthoredSecretRefs = new Map(authoredSecretRefs);
        paths.forEach((path) => remainingAuthoredSecretRefs.delete(path));
        if (remainingAuthoredSecretRefs.size > 0) {
            authoredSecretRefsByFacts.set(remaining, remainingAuthoredSecretRefs);
        }
    }
    setConfigResolutionFacts(target, remaining);
}
/** Captures loader provenance as deterministic data for a prepared worker generation. */
export function serializeConfigResolutionFacts(target) {
    const facts = getConfigResolutionFacts(target);
    return facts === null
        ? null
        : {
            unresolvedPaths: [...facts].toSorted(),
            authoredSecretRefs: [...(authoredSecretRefsByFacts.get(facts) ?? [])].toSorted(([left], [right]) => left.localeCompare(right)),
        };
}
/** Restores known-empty facts too: absence would reparse decoded literals as references. */
export function restoreConfigResolutionFacts(target, data) {
    if (data === null) {
        setConfigResolutionFacts(target, null);
        return;
    }
    const facts = new Set(data.unresolvedPaths);
    if (data.authoredSecretRefs.length > 0) {
        authoredSecretRefsByFacts.set(facts, new Map(data.authoredSecretRefs));
    }
    setConfigResolutionFacts(target, facts);
}
export function hasUnresolvedConfigPath(target, path) {
    return getConfigResolutionFacts(target)?.has(path) === true;
}
/** Returns only a still-pending reference recorded from the authored config source. */
export function getAuthoredConfigSecretRef(target, path) {
    const facts = getConfigResolutionFacts(target);
    return facts ? (authoredSecretRefsByFacts.get(facts)?.get(path) ?? null) : null;
}
/** Reads inline references from authored facts and structured references from their values. */
export function resolveConfigSecretRef(params) {
    return typeof params.value === "string" && getConfigResolutionFacts(params.config) !== null
        ? getAuthoredConfigSecretRef(params.config, params.path)
        : coerceSecretRef(params.value, params.defaults);
}
export function hasUnresolvedConfigPathInSubtree(target, path) {
    const facts = getConfigResolutionFacts(target);
    if (facts === null) {
        return false;
    }
    for (const candidate of facts) {
        if (candidate === path ||
            candidate.startsWith(`${path}.`) ||
            candidate.startsWith(`${path}[`)) {
            return true;
        }
    }
    return false;
}
