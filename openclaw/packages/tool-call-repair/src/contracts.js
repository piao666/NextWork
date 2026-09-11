export function isOffsetInProtectedRanges(offset, ranges) {
    return ranges.some((range) => offset >= range.start && offset < range.end);
}
