// Leaf contract for the parsed OpenClaw operation shape. Kept import-free so
// gateway server types can reference it without pulling the system-agent
// runtime graph (operations-parse -> overview -> config -> gateway) into a
// type-only import cycle.
export function isSystemAgentNavigationOperation(operation) {
    switch (operation.kind) {
        case "channel-setup":
        case "skills-setup":
        case "search-setup":
        case "gateway-config-setup":
        case "memory-import":
        case "model-setup":
        case "open-setup":
        case "open-tui":
            return true;
        default:
            return false;
    }
}
