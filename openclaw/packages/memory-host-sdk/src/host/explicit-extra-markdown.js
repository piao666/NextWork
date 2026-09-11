export function isExplicitExtraMarkdownFilePath(filePath, platform = process.platform) {
    return (filePath.endsWith(".md") || (platform === "win32" && filePath.toLowerCase().endsWith(".md")));
}
