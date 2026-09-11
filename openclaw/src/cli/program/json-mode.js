import { hasFlag } from "../argv.js";
import { isMachineOutputStdoutTTY, } from "../machine-output-argv.js";
import { hasCommanderOptionToken } from "./commander-parse-facts.js";
const jsonModeSymbol = Symbol("openclaw.cli.jsonMode");
const JSON_FLAG = new Set(["--json"]);
function commandDefinesJsonOption(command) {
    return command.options.some((option) => option.long === "--json");
}
function getCommandJsonMode(command, argv = process.argv) {
    const rawJsonFlag = hasFlag(argv, "--json") && !hasCommanderOptionToken(command, argv, JSON_FLAG, "value");
    const literalJsonMode = command.optsWithGlobals().json === true || rawJsonFlag;
    for (let current = command; current; current = current.parent ?? null) {
        const metadata = current[jsonModeSymbol];
        if (metadata?.resolve?.({ command, argv, stdoutIsTTY: isMachineOutputStdoutTTY() })) {
            return metadata.mode;
        }
        if (metadata && !metadata.resolve && literalJsonMode) {
            return metadata.mode;
        }
        if (literalJsonMode && commandDefinesJsonOption(current)) {
            return "output";
        }
    }
    return null;
}
/** Mark a command as having a special JSON mode beyond ordinary `--json` output. */
export function setCommandJsonMode(command, mode, resolve) {
    command[jsonModeSymbol] = { mode, ...(resolve ? { resolve } : {}) };
    return command;
}
/** Return true when the command's active mode owns machine-readable JSON stdout. */
export function isCommandJsonOutputMode(command, argv = process.argv) {
    return getCommandJsonMode(command, argv) === "output";
}
