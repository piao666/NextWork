// Implements standard set/unset command handling for persisted config values.
import { parseSlashCommandWithSetUnset } from "./commands-setunset.js";
export function parseStandardSetUnsetSlashCommand(params) {
    return parseSlashCommandWithSetUnset({
        ...params,
        onSet: params.onSet ?? ((path, value) => ({ action: "set", path, value })),
        onUnset: params.onUnset ?? ((path) => ({ action: "unset", path })),
        onError: params.onError ?? ((message) => ({ action: "error", message })),
    });
}
