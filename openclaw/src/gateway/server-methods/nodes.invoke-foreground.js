import { normalizeLowercaseStringOrEmpty, normalizeOptionalString, } from "@openclaw/normalization-core/string-coerce";
import { isForegroundRestrictedPluginNodeCommand } from "../node-command-policy.js";
/** Queues only commands that iOS explicitly rejected as requiring the foreground. */
export function shouldQueueAsPendingForegroundAction(params) {
    const platform = normalizeLowercaseStringOrEmpty(params.platform);
    if (!platform.startsWith("ios") && !platform.startsWith("ipados")) {
        return false;
    }
    if (!isForegroundRestrictedPluginNodeCommand(params.command) &&
        !params.command.startsWith("camera.") &&
        !params.command.startsWith("screen.") &&
        !params.command.startsWith("talk.")) {
        return false;
    }
    const error = params.error && typeof params.error === "object"
        ? params.error
        : null;
    const code = normalizeOptionalString(error?.code)?.toUpperCase() ?? "";
    const message = normalizeOptionalString(error?.message)?.toUpperCase() ?? "";
    return code === "NODE_BACKGROUND_UNAVAILABLE" || message.includes("BACKGROUND_UNAVAILABLE");
}
