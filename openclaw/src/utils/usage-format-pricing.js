function normalizeTieredPricing(raw) {
    if (!raw || raw.length === 0) {
        return undefined;
    }
    const result = [];
    for (const tier of raw) {
        const range = tier.range;
        const start = Array.isArray(range) && typeof range[0] === "number" ? range[0] : Number.NaN;
        if (!Number.isFinite(start)) {
            continue;
        }
        const rawEnd = range.length >= 2 ? range[1] : null;
        const end = typeof rawEnd === "number" && Number.isFinite(rawEnd) && rawEnd > start ? rawEnd : Infinity;
        if (!Number.isFinite(tier.input) ||
            !Number.isFinite(tier.output) ||
            !Number.isFinite(tier.cacheRead) ||
            !Number.isFinite(tier.cacheWrite)) {
            continue;
        }
        result.push({
            input: tier.input,
            output: tier.output,
            cacheRead: tier.cacheRead,
            cacheWrite: tier.cacheWrite,
            range: [start, end],
        });
    }
    return result.length > 0 ? result.toSorted((a, b) => a.range[0] - b.range[0]) : undefined;
}
export function normalizeModelCostConfig(cost) {
    const normalizedTiers = normalizeTieredPricing(cost.tieredPricing);
    return {
        input: cost.input,
        output: cost.output,
        cacheRead: cost.cacheRead,
        cacheWrite: cost.cacheWrite,
        ...(normalizedTiers ? { tieredPricing: normalizedTiers } : {}),
    };
}
export function normalizeResolvedPricing(cost) {
    const finiteOrZero = (value) => typeof value === "number" && Number.isFinite(value) ? value : 0;
    return normalizeModelCostConfig({
        input: finiteOrZero(cost.input),
        output: finiteOrZero(cost.output),
        cacheRead: finiteOrZero(cost.cacheRead),
        cacheWrite: finiteOrZero(cost.cacheWrite),
        ...(cost.tieredPricing ? { tieredPricing: cost.tieredPricing } : {}),
    });
}
