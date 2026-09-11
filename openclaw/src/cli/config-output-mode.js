import { consumeRootOptionToken } from "../infra/cli-root-options.js";
import { findMachineOutputRootCommandIndex } from "./machine-output-argv.js";
function hasFlag(argv, flag) {
    for (const arg of argv.slice(2)) {
        if (arg === "--") {
            return false;
        }
        if (arg === flag) {
            return true;
        }
    }
    return false;
}
function resolveConfigSubcommand(argv) {
    const rootIndex = findMachineOutputRootCommandIndex(argv);
    if (rootIndex === null) {
        return null;
    }
    const args = argv.slice(2);
    for (let index = rootIndex - 1; index < args.length; index += 1) {
        const arg = args[index];
        if (!arg || arg === "--") {
            return null;
        }
        const rootConsumed = consumeRootOptionToken(args, index);
        if (rootConsumed > 0) {
            index += rootConsumed - 1;
            continue;
        }
        if (arg === "--section") {
            index += 1;
            continue;
        }
        if (arg.startsWith("--section=")) {
            continue;
        }
        if (!arg.startsWith("-")) {
            return arg;
        }
    }
    return null;
}
/** Config values, paths, and schemas reserve stdout for machine-consumed output. */
export function isConfigMachineOutput(argv) {
    const subcommand = resolveConfigSubcommand(argv);
    return subcommand === "get" || subcommand === "file" || subcommand === "schema";
}
/** Config set uses --json as a parser alias except when dry-run emits a JSON report. */
export function isConfigSetJsonParseOnly(argv) {
    return hasFlag(argv, "--json") && !hasFlag(argv, "--dry-run");
}
