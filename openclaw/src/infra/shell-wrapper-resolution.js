// Unwraps shell wrappers so approval policy can inspect inline commands.
import { normalizeLowercaseStringOrEmpty } from "@openclaw/normalization-core/string-coerce";
import { MAX_DISPATCH_WRAPPER_DEPTH, hasDispatchEnvManipulation, unwrapKnownDispatchWrapperInvocation, } from "./dispatch-wrapper-resolution.js";
import { normalizeExecutableToken } from "./exec-wrapper-tokens.js";
import { hasFishAttachedCommandOption, hasFishInitCommandOption, hasPowerShellProfileStartupBeforeInlineCommand, hasPosixInteractiveStartupBeforeInlineCommand, hasPosixLoginStartupBeforeInlineCommand, isPowerShellInlineEncodedCommandFlag, isPowerShellInlineFileCommandFlag, NUSHELL_INLINE_COMMAND_FLAGS, POSIX_INLINE_COMMAND_FLAGS, resolveInlineCommandMatch, resolvePowerShellInlineCommandMatch, } from "./shell-inline-command.js";
// Shell wrapper resolution unwraps dispatch wrappers and shell multiplexers so
// approval policy can reason about the actual inline command being run.
const POSIX_SHELL_WRAPPER_NAMES = [
    "ash",
    "bash",
    "csh",
    "dash",
    "elvish",
    "fish",
    "ksh",
    "mksh",
    "nu",
    "osh",
    "sh",
    "tcsh",
    "xonsh",
    "yash",
    "zsh",
];
// Some shells only share the inline-command flag shape. Keep them wrapper-gated
// without sending non-POSIX grammar through reusable Bash-parser paths.
const POSIX_PARSEABLE_SHELL_WRAPPER_NAMES = [
    "ash",
    "bash",
    "dash",
    "fish",
    "ksh",
    "mksh",
    "sh",
    "yash",
    "zsh",
];
const WINDOWS_CMD_WRAPPER_NAMES = ["cmd"];
const POWERSHELL_WRAPPER_NAMES = ["powershell", "pwsh"];
const SHELL_MULTIPLEXER_WRAPPER_NAMES = ["busybox", "toybox"];
const NUSHELL_STARTUP_OPTIONS_WITH_VALUE = new Set([
    "--config",
    "--env-config",
    "--plugin-config",
    "--plugins",
]);
const OPAQUE_STARTUP_FILE_SHELL_WRAPPERS = new Set(["csh", "osh", "tcsh"]);
function withWindowsExeAliases(names) {
    const expanded = new Set();
    for (const name of names) {
        expanded.add(name);
        expanded.add(`${name}.exe`);
    }
    return Array.from(expanded);
}
export const POSIX_SHELL_WRAPPERS = new Set(withWindowsExeAliases(POSIX_SHELL_WRAPPER_NAMES));
export const POSIX_PARSEABLE_SHELL_WRAPPERS = new Set(withWindowsExeAliases(POSIX_PARSEABLE_SHELL_WRAPPER_NAMES));
export const POWERSHELL_WRAPPERS = new Set(withWindowsExeAliases(POWERSHELL_WRAPPER_NAMES));
const POSIX_SHELL_WRAPPER_CANONICAL = new Set(POSIX_SHELL_WRAPPER_NAMES);
const WINDOWS_CMD_WRAPPER_CANONICAL = new Set(WINDOWS_CMD_WRAPPER_NAMES);
const POWERSHELL_WRAPPER_CANONICAL = new Set(POWERSHELL_WRAPPER_NAMES);
const SHELL_MULTIPLEXER_WRAPPER_CANONICAL = new Set(SHELL_MULTIPLEXER_WRAPPER_NAMES);
const SHELL_WRAPPER_CANONICAL = new Set([
    ...POSIX_SHELL_WRAPPER_NAMES,
    ...WINDOWS_CMD_WRAPPER_NAMES,
    ...POWERSHELL_WRAPPER_NAMES,
]);
const LOGIN_STARTUP_SHELL_WRAPPER_CANONICAL = new Set(POSIX_SHELL_WRAPPER_NAMES);
const SHELL_WRAPPER_SPECS = [
    { kind: "posix", names: POSIX_SHELL_WRAPPER_CANONICAL },
    { kind: "cmd", names: WINDOWS_CMD_WRAPPER_CANONICAL },
    { kind: "powershell", names: POWERSHELL_WRAPPER_CANONICAL },
];
function resolveShellWrapperCandidate(params) {
    if (!isWithinDispatchClassificationDepth(params.depth)) {
        return null;
    }
    const token0 = params.argv[0]?.trim();
    if (!token0) {
        return null;
    }
    const dispatchUnwrap = unwrapKnownDispatchWrapperInvocation(params.argv);
    if (dispatchUnwrap.kind === "blocked") {
        return null;
    }
    if (dispatchUnwrap.kind === "unwrapped") {
        return resolveShellWrapperCandidate({
            ...params,
            argv: dispatchUnwrap.argv,
            depth: params.depth + 1,
            state: params.onDispatchUnwrap?.(params.state, params.argv) ?? params.state,
        });
    }
    const shellMultiplexerUnwrap = unwrapKnownShellMultiplexerInvocation(params.argv);
    if (shellMultiplexerUnwrap.kind === "blocked") {
        return null;
    }
    if (shellMultiplexerUnwrap.kind === "unwrapped") {
        return resolveShellWrapperCandidate({
            ...params,
            argv: shellMultiplexerUnwrap.argv,
            depth: params.depth + 1,
        });
    }
    return { argv: params.argv, token0, state: params.state };
}
function resolveShellWrapperSpecAndArgvInternal(argv, depth) {
    const candidate = resolveShellWrapperCandidate({ argv, depth, state: null });
    if (!candidate) {
        return null;
    }
    const baseExecutable = normalizeExecutableToken(candidate.token0);
    const wrapper = findShellWrapperSpec(baseExecutable);
    if (!wrapper) {
        return null;
    }
    const payload = extractShellWrapperPayload(candidate.argv, wrapper, baseExecutable);
    if (!payload) {
        return null;
    }
    return { argv: candidate.argv, wrapper, payload };
}
function isWithinDispatchClassificationDepth(depth) {
    return depth <= MAX_DISPATCH_WRAPPER_DEPTH;
}
/** Return true when an executable token names a supported shell wrapper. */
export function isShellWrapperExecutable(token) {
    return SHELL_WRAPPER_CANONICAL.has(normalizeExecutableToken(token));
}
function isShellWrapperInvocationInternal(argv, depth) {
    const candidate = resolveShellWrapperCandidate({ argv, depth, state: null });
    return candidate ? isShellWrapperExecutable(candidate.token0) : false;
}
/** Return true when argv resolves to a shell wrapper invocation. */
export function isShellWrapperInvocation(argv) {
    return isShellWrapperInvocationInternal(argv, 0);
}
function normalizeRawCommand(rawCommand) {
    const trimmed = rawCommand?.trim() ?? "";
    return trimmed.length > 0 ? trimmed : null;
}
function findShellWrapperSpec(baseExecutable) {
    for (const spec of SHELL_WRAPPER_SPECS) {
        if (spec.names.has(baseExecutable)) {
            return spec;
        }
    }
    return null;
}
/** Unwrap busybox/toybox shell applets or fail closed for ambiguous applets. */
export function unwrapKnownShellMultiplexerInvocation(argv) {
    const token0 = argv[0]?.trim();
    if (!token0) {
        return { kind: "not-wrapper" };
    }
    const wrapper = normalizeExecutableToken(token0);
    if (!SHELL_MULTIPLEXER_WRAPPER_CANONICAL.has(wrapper)) {
        return { kind: "not-wrapper" };
    }
    let appletIndex = 1;
    if (argv[appletIndex]?.trim() === "--") {
        appletIndex += 1;
    }
    const applet = argv[appletIndex]?.trim();
    if (!applet || !isShellWrapperExecutable(applet)) {
        return { kind: "blocked", wrapper };
    }
    const unwrapped = argv.slice(appletIndex);
    if (unwrapped.length === 0) {
        return { kind: "blocked", wrapper };
    }
    return { kind: "unwrapped", wrapper, argv: unwrapped };
}
function extractPosixShellInlineCommand(argv, baseExecutable) {
    if (OPAQUE_STARTUP_FILE_SHELL_WRAPPERS.has(baseExecutable)) {
        return null;
    }
    if (baseExecutable === "nu") {
        if (hasNushellStartupOptionBeforeInlineCommand(argv)) {
            return null;
        }
        const attached = extractNushellAttachedInlineCommand(argv);
        if (attached !== null) {
            return attached.trim() || null;
        }
        return extractInlineCommandByFlags(argv, NUSHELL_INLINE_COMMAND_FLAGS, {
            allowCombinedC: true,
        });
    }
    return extractInlineCommandByFlags(argv, POSIX_INLINE_COMMAND_FLAGS, { allowCombinedC: true });
}
function hasNushellStartupOptionBeforeInlineCommand(argv) {
    for (let i = 1; i < argv.length; i += 1) {
        const token = normalizeLowercaseStringOrEmpty(argv[i]);
        if (!token || token === "--") {
            return false;
        }
        if (isNushellInlineCommandBoundary(token)) {
            return false;
        }
        for (const option of NUSHELL_STARTUP_OPTIONS_WITH_VALUE) {
            if (token === option || token.startsWith(`${option}=`)) {
                return true;
            }
        }
    }
    return false;
}
function extractNushellAttachedInlineCommand(argv) {
    for (let i = 1; i < argv.length; i += 1) {
        const arg = argv[i]?.trim() ?? "";
        if (!arg || arg === "--") {
            return null;
        }
        const equalsIndex = arg.indexOf("=");
        if (equalsIndex === -1) {
            continue;
        }
        const flag = normalizeLowercaseStringOrEmpty(arg.slice(0, equalsIndex));
        if (flag.startsWith("--") && NUSHELL_INLINE_COMMAND_FLAGS.has(flag)) {
            return arg.slice(equalsIndex + 1);
        }
    }
    return null;
}
function isNushellInlineCommandBoundary(arg) {
    const normalized = normalizeLowercaseStringOrEmpty(arg);
    if (NUSHELL_INLINE_COMMAND_FLAGS.has(normalized)) {
        return true;
    }
    const equalsIndex = normalized.indexOf("=");
    if (equalsIndex === -1) {
        return false;
    }
    const flag = normalized.slice(0, equalsIndex);
    return flag.startsWith("--") && NUSHELL_INLINE_COMMAND_FLAGS.has(flag);
}
function extractCmdInlineCommand(argv) {
    const idx = argv.findIndex((item) => {
        const token = normalizeLowercaseStringOrEmpty(item);
        return token === "/c" || token === "/k" || token === "-c" || token === "-k";
    });
    if (idx === -1) {
        return null;
    }
    const tail = argv.slice(idx + 1);
    if (tail.length === 0) {
        return null;
    }
    const cmd = tail.join(" ").trim();
    return cmd.length > 0 ? cmd : null;
}
function hasCmdUnreviewedStartupBeforeInlineCommand(argv) {
    let autoRunDisabled = false;
    for (let index = 1; index < argv.length; index += 1) {
        const token = normalizeLowercaseStringOrEmpty(argv[index]);
        if (!token) {
            continue;
        }
        if (token === "/d") {
            autoRunDisabled = true;
            continue;
        }
        if (token === "/k") {
            return true;
        }
        if (token === "/c") {
            return !autoRunDisabled || !argv.slice(index + 1).some((value) => value.trim().length > 0);
        }
        if (token === "/s" ||
            token === "/q" ||
            token === "/a" ||
            token === "/u" ||
            /^\/t:[\da-f]{1,2}$/u.test(token) ||
            token === "/e:on" ||
            token === "/e:off" ||
            token === "/f:on" ||
            token === "/f:off" ||
            token === "/v:on" ||
            token === "/v:off") {
            continue;
        }
        return true;
    }
    return true;
}
function extractPowerShellInlineCommand(argv) {
    return resolvePowerShellInlineCommandMatch(argv).command;
}
function extractInlineCommandByFlags(argv, flags, options = {}) {
    return resolveInlineCommandMatch(argv, flags, options).command;
}
function extractShellWrapperPayload(argv, spec, baseExecutable) {
    switch (spec.kind) {
        case "posix":
            return extractPosixShellInlineCommand(argv, baseExecutable);
        case "cmd":
            return extractCmdInlineCommand(argv);
        case "powershell":
            return extractPowerShellInlineCommand(argv);
    }
    throw new Error("Unsupported shell wrapper kind");
}
function isLegacyLoginInlineForm(argv) {
    return argv[1]?.trim() === "-lc";
}
function isLegacyShLoginInlineForm(argv, baseExecutable) {
    return baseExecutable === "sh" && isLegacyLoginInlineForm(argv);
}
function formatShellWrapperArgv(argv) {
    return argv
        .map((arg) => {
        if (arg.length === 0) {
            return '""';
        }
        return /\s|"/.test(arg) ? `"${arg.replace(/"/g, '\\"')}"` : arg;
    })
        .join(" ");
}
function startupWrapperRequiresFullArgv(params) {
    if (params.spec.kind !== "posix") {
        return false;
    }
    if (params.baseExecutable === "fish" && hasFishInitCommandOption(params.argv)) {
        return true;
    }
    if (params.baseExecutable === "nu") {
        if (hasNushellLoginStartupBeforeInlineCommand(params.argv)) {
            return true;
        }
        return hasNushellInteractiveStartupBeforeInlineCommand(params.argv);
    }
    const inlineCommandFlags = params.baseExecutable === "nu" ? NUSHELL_INLINE_COMMAND_FLAGS : POSIX_INLINE_COMMAND_FLAGS;
    if (LOGIN_STARTUP_SHELL_WRAPPER_CANONICAL.has(params.baseExecutable) &&
        hasPosixLoginStartupBeforeInlineCommand(params.argv, inlineCommandFlags)) {
        return (params.includeLegacyLoginInlineForm ||
            !isLegacyShLoginInlineForm(params.argv, params.baseExecutable));
    }
    return hasPosixInteractiveStartupBeforeInlineCommand(params.argv, inlineCommandFlags);
}
function hasNushellLoginStartupBeforeInlineCommand(argv) {
    return hasNushellStartupModeBeforeInlineCommand(argv, (arg) => {
        const normalized = normalizeLowercaseStringOrEmpty(arg);
        return normalized === "--login" || isNushellShortOption(normalized, "l");
    });
}
function hasNushellInteractiveStartupBeforeInlineCommand(argv) {
    return hasNushellStartupModeBeforeInlineCommand(argv, (arg) => {
        const normalized = normalizeLowercaseStringOrEmpty(arg);
        return normalized === "--interactive" || isNushellShortOption(normalized, "i");
    });
}
function hasNushellStartupModeBeforeInlineCommand(argv, isStartupMode) {
    let sawStartupMode = false;
    for (let i = 1; i < argv.length; i += 1) {
        const arg = argv[i]?.trim() ?? "";
        if (!arg || arg === "--") {
            return false;
        }
        if (isStartupMode(arg)) {
            sawStartupMode = true;
        }
        if (isNushellInlineCommandBoundary(arg)) {
            return sawStartupMode;
        }
        if (!arg.startsWith("-") && !arg.startsWith("+")) {
            return false;
        }
    }
    return false;
}
function isNushellShortOption(arg, option) {
    if (arg.length < 2 || arg[0] !== "-" || arg[1] === "-") {
        return false;
    }
    return arg.slice(1).includes(option);
}
function hasEnvManipulationBeforeShellWrapperInternal(argv, depth, envManipulationSeen) {
    const candidate = resolveShellWrapperCandidate({
        argv,
        depth,
        state: envManipulationSeen,
        onDispatchUnwrap: (state, wrappedArgv) => state || hasDispatchEnvManipulation(wrappedArgv),
    });
    if (!candidate) {
        return false;
    }
    const wrapper = findShellWrapperSpec(normalizeExecutableToken(candidate.token0));
    if (!wrapper) {
        return false;
    }
    const payload = extractShellWrapperPayload(candidate.argv, wrapper, normalizeExecutableToken(candidate.token0));
    if (!payload) {
        return false;
    }
    return candidate.state;
}
/** Return true when dispatch wrappers set env before the shell wrapper. */
export function hasEnvManipulationBeforeShellWrapper(argv) {
    return hasEnvManipulationBeforeShellWrapperInternal(argv, 0, false);
}
function extractShellWrapperCommandInternal(argv, rawCommand, depth) {
    const candidate = resolveShellWrapperCandidate({ argv, depth, state: null });
    if (!candidate) {
        return { isWrapper: false, command: null };
    }
    const baseExecutable = normalizeExecutableToken(candidate.token0);
    const wrapper = findShellWrapperSpec(baseExecutable);
    if (!wrapper) {
        return { isWrapper: false, command: null };
    }
    const payload = extractShellWrapperPayload(candidate.argv, wrapper, baseExecutable);
    if (!payload) {
        return { isWrapper: false, command: null };
    }
    if (wrapper.kind === "posix" &&
        baseExecutable === "fish" &&
        hasFishAttachedCommandOption(candidate.argv)) {
        return { isWrapper: true, command: null };
    }
    const rawMatchesPayload = rawCommand === payload;
    const rawMatchesCanonicalArgv = rawCommand === formatShellWrapperArgv(candidate.argv);
    const allowLegacyShLoginPayloadBinding = isLegacyShLoginInlineForm(candidate.argv, baseExecutable) &&
        (rawMatchesPayload || rawMatchesCanonicalArgv);
    if (startupWrapperRequiresFullArgv({
        argv: candidate.argv,
        spec: wrapper,
        baseExecutable,
        includeLegacyLoginInlineForm: !allowLegacyShLoginPayloadBinding,
    })) {
        return { isWrapper: true, command: null };
    }
    const resolved = resolveShellWrapperSpecAndArgvInternal(candidate.argv, depth);
    if (!resolved) {
        return { isWrapper: false, command: null };
    }
    return {
        isWrapper: true,
        command: rawMatchesCanonicalArgv ? resolved.payload : (rawCommand ?? resolved.payload),
    };
}
/** Resolve the argv segment that should be transported for shell execution. */
export function resolveShellWrapperTransportArgv(argv) {
    return resolveShellWrapperSpecAndArgvInternal(argv, 0)?.argv ?? null;
}
/** Extract the raw inline command payload from a shell wrapper argv. */
export function extractShellWrapperInlineCommand(argv) {
    return resolveShellWrapperSpecAndArgvInternal(argv, 0)?.payload ?? null;
}
/** Extract a command payload only when it is safe to bind to raw command text. */
export function extractBindableShellWrapperInlineCommand(argv, rawCommand) {
    return extractShellWrapperCommandInternal(argv, normalizeRawCommand(rawCommand), 0).command;
}
/** Classify shell wrapper argv and return the approval-display command when safe. */
export function extractShellWrapperCommand(argv, rawCommand) {
    return extractShellWrapperCommandInternal(argv, normalizeRawCommand(rawCommand), 0);
}
/** Return true when shell wrapper startup behavior blocks command rebinding. */
export function isBlockedShellWrapperCommand(argv, rawCommand) {
    const candidate = resolveShellWrapperCandidate({ argv, depth: 0, state: null });
    if (!candidate) {
        return false;
    }
    const baseExecutable = normalizeExecutableToken(candidate.token0);
    const wrapper = findShellWrapperSpec(baseExecutable);
    if (!wrapper) {
        return false;
    }
    // cmd.exe runs registry AutoRun before /c; /k and bare invocations keep
    // consuming unreviewed stdin. Only an explicit /d /c payload is bindable.
    if (wrapper.kind === "cmd" && hasCmdUnreviewedStartupBeforeInlineCommand(candidate.argv)) {
        return true;
    }
    if (wrapper.kind === "powershell") {
        const { command, valueTokenIndex } = resolvePowerShellInlineCommandMatch(candidate.argv);
        // Profiles run before the payload; encoded commands and mutable script
        // files have no content bound to the approval. Escalate each to a human.
        if (hasPowerShellProfileStartupBeforeInlineCommand(candidate.argv, valueTokenIndex) ||
            (valueTokenIndex !== null &&
                (command === "-" ||
                    isPowerShellInlineEncodedCommandFlag(candidate.argv[valueTokenIndex - 1] ?? "") ||
                    isPowerShellInlineFileCommandFlag(candidate.argv[valueTokenIndex - 1] ?? "")))) {
            return true;
        }
    }
    if (wrapper.kind === "posix") {
        // Startup options can consume their own payload before -c is reachable.
        // Classify them first so profile/init execution never disappears as an
        // unrecognized shell invocation.
        if ((baseExecutable === "fish" && hasFishInitCommandOption(candidate.argv)) ||
            (baseExecutable === "nu" && hasNushellStartupOptionBeforeInlineCommand(candidate.argv))) {
            return true;
        }
    }
    if (wrapper.kind === "posix" && OPAQUE_STARTUP_FILE_SHELL_WRAPPERS.has(baseExecutable)) {
        return true;
    }
    const extracted = extractShellWrapperCommandInternal(argv, normalizeRawCommand(rawCommand), 0);
    return extracted.isWrapper && extracted.command === null;
}
