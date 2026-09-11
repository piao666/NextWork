/** True when a normalization entry contains any user-visible normalization metadata. */
export function hasMediaNormalizationEntry(entry) {
    return Boolean(entry &&
        (entry.requested !== undefined ||
            entry.applied !== undefined ||
            entry.derivedFrom !== undefined ||
            (entry.supportedValues?.length ?? 0) > 0));
}
