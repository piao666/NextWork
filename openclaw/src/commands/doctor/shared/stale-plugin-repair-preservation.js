import { normalizePluginId } from "../../../plugins/config-state.js";
function normalizeIds(ids) {
    return new Set([...(ids ?? [])].map((id) => normalizePluginId(id)).filter((id) => Boolean(id)));
}
export function filterRepairableStalePluginHits(params) {
    const preserveIds = normalizeIds(params.preservePluginIds);
    const surfacePreserveIds = Object.fromEntries(Object.entries(params.surfacePreservePluginIds ?? {}).map(([surface, ids]) => [
        surface,
        normalizeIds(ids),
    ]));
    return params.hits.filter((hit) => {
        const id = normalizePluginId(hit.pluginId);
        return !preserveIds.has(id) && !surfacePreserveIds[hit.surface]?.has(id);
    });
}
