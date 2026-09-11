/** Formats a token count for compact human-facing status text. */
export function formatTokenCount(value) {
    if (value === undefined || !Number.isFinite(value)) {
        return "0";
    }
    const safe = Math.max(0, value);
    if (safe >= 1000000) {
        return `${(safe / 1000000).toFixed(1)}m`;
    }
    if (safe >= 1000) {
        const precision = safe >= 10000 ? 0 : 1;
        const formattedThousands = (safe / 1000).toFixed(precision);
        if (Number(formattedThousands) >= 1000) {
            return `${(safe / 1000000).toFixed(1)}m`;
        }
        return `${formattedThousands}k`;
    }
    return String(Math.round(safe));
}
