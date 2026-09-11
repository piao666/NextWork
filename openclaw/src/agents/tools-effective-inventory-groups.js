function groupLabel(source) {
    switch (source) {
        case "plugin":
            return "Connected tools";
        case "channel":
            return "Channel tools";
        case "mcp":
            return "MCP server tools";
        default:
            return "Built-in tools";
    }
}
/** Groups effective tool inventory entries by source in UI/report order. */
export function buildEffectiveToolInventoryGroups(entries) {
    const groupsBySource = new Map();
    for (const entry of entries) {
        const tools = groupsBySource.get(entry.source) ?? [];
        tools.push(entry);
        groupsBySource.set(entry.source, tools);
    }
    return ["core", "plugin", "channel", "mcp"]
        .map((source) => {
        const tools = groupsBySource.get(source);
        if (!tools || tools.length === 0) {
            return null;
        }
        return {
            id: source,
            label: groupLabel(source),
            source,
            tools,
        };
    })
        .filter((group) => group !== null);
}
