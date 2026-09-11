/** Normalizes legacy prompt surface names to current OpenClaw surface names. */
export function normalizeAgentPromptSurfaceKind(surface) {
    return surface === "pi_main" ? "openclaw_main" : surface;
}
/** True when a prompt surface targets the main OpenClaw prompt. */
export function isOpenClawMainPromptSurface(surface) {
    return normalizeAgentPromptSurfaceKind(surface) === "openclaw_main";
}
