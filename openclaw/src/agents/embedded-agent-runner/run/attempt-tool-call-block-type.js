export function isRunnerToolCallBlockType(type) {
    return type === "toolCall" || type === "toolUse" || type === "functionCall";
}
