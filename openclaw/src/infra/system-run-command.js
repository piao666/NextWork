// Normalizes and validates system-run commands before approval binding.
import { extractShellWrapperCommand, hasEnvManipulationBeforeShellWrapper, normalizeExecutableToken, unwrapDispatchWrappersForResolution, unwrapKnownShellMultiplexerInvocation, } from "./exec-wrapper-resolution.js";
import { NUSHELL_INLINE_COMMAND_FLAGS, POSIX_INLINE_COMMAND_FLAGS, isPowerShellInlineRestCommandFlag, resolveInlineCommandMatch, resolvePowerShellInlineCommandMatch, } from "./shell-inline-command.js";
import { POSIX_SHELL_WRAPPERS } from "./shell-wrapper-resolution.js";
/** Format argv with minimal shell-style quoting for display and consistency checks. */
export function formatExecCommand(argv) {
    return argv
        .map((arg) => {
        if (arg.length === 0) {
            return '""';
        }
        const needsQuotes = /\s|"/.test(arg);
        if (!needsQuotes) {
            return arg;
        }
        return `"${arg.replace(/"/g, '\\"')}"`;
    })
        .join(" ");
}
/** Extract the inline shell payload carried by a shell wrapper argv. */
export function extractShellCommandFromArgv(argv) {
    return extractShellWrapperCommand(argv).command;
}
const POSIX_OR_POWERSHELL_INLINE_WRAPPER_NAMES = new Set([
    ...POSIX_SHELL_WRAPPERS,
    "powershell",
    "pwsh",
]);
function unwrapShellWrapperArgv(argv) {
    const dispatchUnwrapped = unwrapDispatchWrappersForResolution(argv);
    const shellMultiplexer = unwrapKnownShellMultiplexerInvocation(dispatchUnwrapped);
    return shellMultiplexer.kind === "unwrapped" ? shellMultiplexer.argv : dispatchUnwrapped;
}
function hasTrailingPositionalArgvAfterInlineCommand(argv) {
    const wrapperArgv = unwrapShellWrapperArgv(argv);
    const token0 = wrapperArgv[0]?.trim();
    if (!token0) {
        return false;
    }
    const wrapper = normalizeExecutableToken(token0);
    if (!POSIX_OR_POWERSHELL_INLINE_WRAPPER_NAMES.has(wrapper)) {
        return false;
    }
    const inlineCommandIndex = wrapper === "powershell" || wrapper === "pwsh"
        ? resolvePowerShellInlineCommandMatch(wrapperArgv).valueTokenIndex
        : wrapper === "nu"
            ? resolveNushellInlineCommandValueTokenIndex(wrapperArgv)
            : resolveInlineCommandMatch(wrapperArgv, POSIX_INLINE_COMMAND_FLAGS, {
                allowCombinedC: true,
            }).valueTokenIndex;
    if (inlineCommandIndex === null) {
        return false;
    }
    if ((wrapper === "powershell" || wrapper === "pwsh") &&
        isPowerShellInlineRestCommandFlag(wrapperArgv[inlineCommandIndex - 1] ?? "")) {
        return false;
    }
    return wrapperArgv.slice(inlineCommandIndex + 1).some((entry) => entry.trim().length > 0);
}
function resolveNushellInlineCommandValueTokenIndex(argv) {
    for (let i = 1; i < argv.length; i += 1) {
        const arg = argv[i]?.trim() ?? "";
        if (!arg || arg === "--") {
            return null;
        }
        const equalsIndex = arg.indexOf("=");
        if (equalsIndex === -1) {
            continue;
        }
        const flag = arg.slice(0, equalsIndex).toLowerCase();
        if (flag.startsWith("--") && NUSHELL_INLINE_COMMAND_FLAGS.has(flag)) {
            return i;
        }
    }
    return resolveInlineCommandMatch(argv, NUSHELL_INLINE_COMMAND_FLAGS, {
        allowCombinedC: true,
    }).valueTokenIndex;
}
function buildSystemRunCommandDisplay(argv, rawCommand) {
    const rawlessShellWrapperResolution = extractShellWrapperCommand(argv);
    const shellWrapperResolution = rawlessShellWrapperResolution.command === null && rawCommand !== null
        ? extractShellWrapperCommand(argv, rawCommand)
        : rawlessShellWrapperResolution;
    const shellPayload = shellWrapperResolution.command;
    const shellWrapperPositionalArgv = hasTrailingPositionalArgvAfterInlineCommand(argv);
    const envManipulationBeforeShellWrapper = shellWrapperResolution.isWrapper && hasEnvManipulationBeforeShellWrapper(argv);
    const formattedArgv = formatExecCommand(argv);
    const previewText = shellPayload !== null && !envManipulationBeforeShellWrapper && !shellWrapperPositionalArgv
        ? shellPayload.trim()
        : null;
    return {
        shellPayload,
        commandText: formattedArgv,
        previewText,
    };
}
function normalizeRawCommandText(rawCommand) {
    return typeof rawCommand === "string" && rawCommand.trim().length > 0 ? rawCommand.trim() : null;
}
function validateSystemRunCommandConsistency(params) {
    const raw = normalizeRawCommandText(params.rawCommand);
    const display = buildSystemRunCommandDisplay(params.argv, raw);
    if (raw) {
        // rawCommand is display-only metadata. Reject mismatches so approvals cannot
        // show one command while executing a different argv.
        const matchesCanonicalArgv = raw === display.commandText;
        const matchesLegacyShellText = params.allowLegacyShellText === true &&
            display.previewText !== null &&
            raw === display.previewText;
        if (!matchesCanonicalArgv && !matchesLegacyShellText) {
            return {
                ok: false,
                message: "INVALID_REQUEST: rawCommand does not match command",
                details: {
                    code: "RAW_COMMAND_MISMATCH",
                    rawCommand: raw,
                    inferred: display.commandText,
                    formattedArgv: display.commandText,
                },
            };
        }
    }
    return {
        ok: true,
        shellPayload: display.shellPayload,
        commandText: display.commandText,
        previewText: display.previewText,
    };
}
/** Resolve request command fields while accepting the legacy shell-preview text. */
export function resolveSystemRunCommandRequest(params) {
    return resolveSystemRunCommandWithMode(params, true);
}
function resolveSystemRunCommandWithMode(params, allowLegacyShellText) {
    const raw = normalizeRawCommandText(params.rawCommand);
    const command = Array.isArray(params.command) ? params.command : [];
    if (command.length === 0) {
        if (raw) {
            return {
                ok: false,
                message: "rawCommand requires params.command",
                details: { code: "MISSING_COMMAND" },
            };
        }
        return {
            ok: true,
            argv: [],
            commandText: "",
            shellPayload: null,
            previewText: null,
        };
    }
    const argv = command.map((v) => String(v));
    const validation = validateSystemRunCommandConsistency({
        argv,
        rawCommand: raw,
        allowLegacyShellText,
    });
    if (!validation.ok) {
        return {
            ok: false,
            message: validation.message,
            details: validation.details ?? { code: "RAW_COMMAND_MISMATCH" },
        };
    }
    return {
        ok: true,
        argv,
        commandText: validation.commandText,
        shellPayload: validation.shellPayload,
        previewText: validation.previewText,
    };
}
