/** Convert Node's optional env values into the concrete string map spawn adapters expect. */
export function toStringEnv(env) {
    if (!env) {
        return {};
    }
    const out = {};
    for (const [key, value] of Object.entries(env)) {
        if (value === undefined) {
            continue;
        }
        out[key] = value;
    }
    return out;
}
