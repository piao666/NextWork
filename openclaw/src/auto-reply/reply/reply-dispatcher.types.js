export function mapReplyDispatchCounts(counts, select) {
    return { tool: select(counts.tool), block: select(counts.block), final: select(counts.final) };
}
