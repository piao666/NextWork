const MAX_BTW_SNAPSHOT_MESSAGES = 100;
function summarizeMessagePayload(msg) {
    const content = msg.content;
    if (typeof content === "string") {
        return { textChars: content.length, imageBlocks: 0 };
    }
    if (!Array.isArray(content)) {
        return { textChars: 0, imageBlocks: 0 };
    }
    let textChars = 0;
    let imageBlocks = 0;
    for (const block of content) {
        if (!block || typeof block !== "object") {
            continue;
        }
        const typedBlock = block;
        if (typedBlock.type === "image") {
            imageBlocks++;
            continue;
        }
        if (typeof typedBlock.text === "string") {
            textChars += typedBlock.text.length;
        }
    }
    return { textChars, imageBlocks };
}
export function summarizeSessionContext(messages) {
    const roleCounts = new Map();
    let totalTextChars = 0;
    let totalImageBlocks = 0;
    let maxMessageTextChars = 0;
    for (const msg of messages) {
        const role = typeof msg.role === "string" ? msg.role : "unknown";
        roleCounts.set(role, (roleCounts.get(role) ?? 0) + 1);
        const payload = summarizeMessagePayload(msg);
        totalTextChars += payload.textChars;
        totalImageBlocks += payload.imageBlocks;
        if (payload.textChars > maxMessageTextChars) {
            maxMessageTextChars = payload.textChars;
        }
    }
    return {
        roleCounts: [...roleCounts.entries()]
            .toSorted((a, b) => a[0].localeCompare(b[0]))
            .map(([role, count]) => `${role}:${count}`)
            .join(",") || "none",
        totalTextChars,
        totalImageBlocks,
        maxMessageTextChars,
    };
}
export function snapshotRecentMessages(messages) {
    return messages.slice(-MAX_BTW_SNAPSHOT_MESSAGES);
}
