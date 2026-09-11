// Normalizes command flag config records for CLI and channel commands.
import { isPlainObject } from "../infra/plain-object.js";
function getOwnCommandFlagValue(config, key) {
    const { commands } = config ?? {};
    if (!isPlainObject(commands) || !Object.hasOwn(commands, key)) {
        return undefined;
    }
    return commands[key];
}
/** Returns true only when a command flag is explicitly enabled. */
export function isCommandFlagEnabled(config, key) {
    return getOwnCommandFlagValue(config, key) === true;
}
/** Returns the public restart command state; restart defaults on and is disabled only by false. */
export function isRestartEnabled(config) {
    return getOwnCommandFlagValue(config, "restart") !== false;
}
