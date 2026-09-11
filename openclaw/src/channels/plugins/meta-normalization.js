/**
 * Channel metadata normalizer.
 *
 * Recomputes required metadata fields while preserving optional manifest/registry fields.
 */
import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
function stripRequiredChannelMeta(meta) {
    const { id: _ignoredId, label: _ignoredLabel, selectionLabel: _ignoredSelectionLabel, docsPath: _ignoredDocsPath, blurb: _ignoredBlurb, ...rest } = meta ?? {};
    return rest;
}
export function normalizeChannelMeta(params) {
    const next = params.meta ?? undefined;
    const existing = params.existing ?? undefined;
    const label = normalizeOptionalString(next?.label) ??
        normalizeOptionalString(existing?.label) ??
        normalizeOptionalString(next?.selectionLabel) ??
        normalizeOptionalString(existing?.selectionLabel) ??
        params.id;
    const selectionLabel = normalizeOptionalString(next?.selectionLabel) ??
        normalizeOptionalString(existing?.selectionLabel) ??
        label;
    const docsPath = normalizeOptionalString(next?.docsPath) ??
        normalizeOptionalString(existing?.docsPath) ??
        `/channels/${params.id}`;
    const blurb = normalizeOptionalString(next?.blurb) ?? normalizeOptionalString(existing?.blurb) ?? "";
    // Required fields are recomputed from normalized precedence above. Spreading
    // only optional leftovers prevents stale ids or labels from winning later.
    return {
        ...stripRequiredChannelMeta(existing),
        ...stripRequiredChannelMeta(next),
        id: params.id,
        label,
        selectionLabel,
        docsPath,
        blurb,
    };
}
