/** Detects whether a daemon was launched by OpenClaw's container-aware service wrapper. */
import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
/** Resolves the daemon container hint exposed by managed service environments. */
export function resolveDaemonContainerContext(env = process.env) {
    return (normalizeOptionalString(env.OPENCLAW_CONTAINER_HINT) ||
        normalizeOptionalString(env.OPENCLAW_CONTAINER) ||
        null);
}
