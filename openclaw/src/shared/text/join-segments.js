/** Concatenates two optional text blocks, preserving the right block's explicit empty string. */
export function concatOptionalTextSegments(params) {
    const separator = params.separator ?? "\n\n";
    if (params.left && params.right) {
        return `${params.left}${separator}${params.right}`;
    }
    return params.right ?? params.left;
}
/** Joins non-empty string segments, optionally trimming each segment before presence checks. */
export function joinPresentTextSegments(segments, options) {
    const separator = options?.separator ?? "\n\n";
    const trim = options?.trim ?? false;
    const values = [];
    for (const segment of segments) {
        if (typeof segment !== "string") {
            continue;
        }
        const normalized = trim ? segment.trim() : segment;
        if (!normalized) {
            continue;
        }
        values.push(normalized);
    }
    return values.length > 0 ? values.join(separator) : undefined;
}
