// ClawHub-backed discovery for installable plugin package families.
import { searchClawHubPackages, } from "../infra/clawhub-packages.js";
const INSTALLABLE_PLUGIN_FAMILIES = [
    "code-plugin",
    "bundle-plugin",
];
const DEFAULT_PLUGIN_SEARCH_LIMIT = 20;
const MAX_PLUGIN_SEARCH_LIMIT = 100;
function resolveSearchLimit(limit) {
    if (!Number.isFinite(limit) || !limit || limit <= 0) {
        return DEFAULT_PLUGIN_SEARCH_LIMIT;
    }
    return Math.min(Math.max(Math.trunc(limit), 1), MAX_PLUGIN_SEARCH_LIMIT);
}
function mergePackageSearchResults(groups, limit) {
    const byName = new Map();
    for (const entry of groups.flat()) {
        const existing = byName.get(entry.package.name);
        if (!existing || entry.score > existing.score) {
            byName.set(entry.package.name, entry);
        }
    }
    // Stable sorting preserves family query order when ClawHub scores tie.
    return [...byName.values()].toSorted((left, right) => right.score - left.score).slice(0, limit);
}
/** Searches installable ClawHub plugin families and merges duplicate packages by best score. */
export async function searchInstallablePluginPackages(params) {
    const limit = resolveSearchLimit(params.limit);
    const groups = await Promise.all(INSTALLABLE_PLUGIN_FAMILIES.map((family) => searchClawHubPackages({
        query: params.query,
        family,
        limit,
    })));
    return mergePackageSearchResults(groups, limit);
}
