const DEFAULT_RELOAD_SETTINGS = {
    mode: "hybrid",
    debounceMs: 300,
};
/** Resolves gateway reload mode/debounce from config with bounded defaults. */
export function resolveGatewayReloadSettings(cfg) {
    const rawMode = cfg.gateway?.reload?.mode;
    const mode = rawMode === "off" || rawMode === "hybrid" ? rawMode : DEFAULT_RELOAD_SETTINGS.mode;
    return { mode, debounceMs: DEFAULT_RELOAD_SETTINGS.debounceMs };
}
