const DEFAULT_CITATIONS = "auto";
export function resolveMemoryBackendConfig(params) {
    return {
        backend: "builtin",
        citations: params.cfg.memory?.citations ?? DEFAULT_CITATIONS,
    };
}
