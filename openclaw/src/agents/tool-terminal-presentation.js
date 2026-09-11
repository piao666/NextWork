const terminalPresentationByTool = new WeakMap();
export function setToolTerminalPresentation(tool, formatter) {
    terminalPresentationByTool.set(tool, formatter);
    return tool;
}
export function getToolTerminalPresentation(tool) {
    return terminalPresentationByTool.get(tool);
}
export function copyToolTerminalPresentation(source, target) {
    const formatter = terminalPresentationByTool.get(source);
    if (formatter) {
        terminalPresentationByTool.set(target, formatter);
    }
}
