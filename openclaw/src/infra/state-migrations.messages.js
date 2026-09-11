export function mergeNotices(sources) {
    return [...new Set(sources.flatMap((source) => (source?.notices ? [...source.notices] : [])))];
}
