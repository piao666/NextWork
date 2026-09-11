import { normalizeLowercaseStringOrEmpty } from "@openclaw/normalization-core/string-coerce";
import { listChatCommands, listChatCommandsForConfig, resolveTextCommand, } from "../auto-reply/commands-registry.js";
import { listThinkingLevelLabels, } from "../auto-reply/thinking.js";
const VERBOSE_LEVELS = ["on", "off", "full"];
const TRACE_LEVELS = ["on", "off"];
const FAST_LEVELS = ["status", "auto", "on", "off", "default"];
const REASONING_LEVELS = ["on", "off", "stream"];
const ELEVATED_LEVELS = ["on", "off", "ask", "full"];
const ACTIVATION_LEVELS = ["mention", "always"];
const USAGE_COMMAND_VALUES = [
    "off",
    "tokens",
    "full",
    "cost",
    "reset",
    "inherit",
    "clear",
    "default",
];
function resolveThinkingLevelLabels(options) {
    return options.thinkingLevels?.length
        ? options.thinkingLevels.map((level) => level.label)
        : listThinkingLevelLabels(options.provider, options.model, undefined, options.agentRuntime);
}
function createLevelCompletion(levels) {
    return (prefix) => levels
        .filter((value) => value.startsWith(normalizeLowercaseStringOrEmpty(prefix)))
        .map((value) => ({
        value,
        label: value,
    }));
}
/** Keep TUI help and no-argument usage aligned with actual directive completions. */
export function formatTuiLevelCommandUsage(command) {
    const levels = command === "verbose" ? VERBOSE_LEVELS : REASONING_LEVELS;
    return `/${command} <${levels.join("|")}>`;
}
const TUI_COMMAND_ROWS = [
    ["help", "Show slash command help", "/help"],
    [
        "commands",
        undefined,
        "/commands",
        undefined,
        { scope: "remote", shared: true, handler: false },
    ],
    ["status", undefined, "/status", undefined, { scope: "remote", shared: true, handler: false }],
    [
        "gateway-status",
        "Show gateway status summary",
        ["/gateway-status", "/gwstatus"],
        undefined,
        { aliases: [{ name: "gwstatus", description: "Alias for /gateway-status" }] },
    ],
    ["auth", "Run provider auth/login flow", "/auth [provider]", undefined, { scope: "local" }],
    ["agent", "Switch agent (or open picker)", "/agent <id> (or /agents)"],
    ["agents", "Open agent picker"],
    [
        "openclaw",
        "Return to OpenClaw",
        "/openclaw [request]",
        undefined,
        { aliases: [{ name: "crestodian", hidden: true }] },
    ],
    ["session", "Switch session (or open picker)", "/session <key> (or /sessions)"],
    ["sessions", "Open session picker"],
    ["model", "Set model (or open picker)", "/model <provider/model|default> (or /models)"],
    ["models", "Open model picker"],
    ["think", "Set thinking level", "/think <{thinkingLevels}|default>", "thinking"],
    ["fast", "Set fast mode auto/on/off", "/fast <status|auto|on|off|default>", FAST_LEVELS],
    [
        "verbose",
        `Set verbose ${VERBOSE_LEVELS.join("/")}`,
        formatTuiLevelCommandUsage("verbose"),
        VERBOSE_LEVELS,
    ],
    ["trace", "Set trace on/off", "/trace <on|off>", TRACE_LEVELS],
    [
        "reasoning",
        `Set reasoning ${REASONING_LEVELS.join("/")}`,
        formatTuiLevelCommandUsage("reasoning"),
        REASONING_LEVELS,
    ],
    [
        "usage",
        "Toggle per-response usage line or show cost summary",
        "/usage <off|tokens|full|cost|reset|inherit|clear|default>",
        USAGE_COMMAND_VALUES,
    ],
    [
        "elevated",
        "Set elevated on/off/ask/full",
        ["/elevated <on|off|ask|full>", "/elev <on|off|ask|full>"],
        ELEVATED_LEVELS,
        { aliases: [{ name: "elev", description: "Alias for /elevated" }] },
    ],
    ["activation", "Set group activation", "/activation <mention|always>", ACTIVATION_LEVELS],
    ["context", undefined, undefined, undefined, { scope: "remote", shared: true }],
    [
        "goal",
        undefined,
        "/goal <objective> | /goal [status] | /goal start <objective> | /goal edit <objective> | /goal pause|resume|complete|block|clear",
        undefined,
        { shared: true },
    ],
    ["btw", undefined, "/btw <side question>", undefined, { shared: true }],
    ["queue", undefined, "/queue [mode]", undefined, { shared: true }],
    ["stop", undefined, "/stop", undefined, { shared: true }],
    ["new", "Spawn a new isolated session", "/new or /reset"],
    ["reset", "Reset the current session"],
    ["abort", "Abort active run", "/abort"],
    ["settings", "Open settings", "/settings"],
    [
        "exit",
        "Exit the TUI",
        "/exit",
        undefined,
        { aliases: [{ name: "quit", description: "Exit the TUI" }] },
    ],
];
const TUI_COMMAND_ROW_VALUES = TUI_COMMAND_ROWS;
const TUI_COMMAND_DESCRIPTORS = TUI_COMMAND_ROW_VALUES.map(([name, description, help, completions, options]) => {
    const descriptor = { name, description, help, completions };
    descriptor.aliases = options?.aliases;
    descriptor.scope = options?.scope;
    descriptor.shared = options?.shared;
    if (options?.handler !== false) {
        descriptor.handler = true;
    }
    return descriptor;
});
export function resolveTuiCommandDescriptor(name) {
    return TUI_COMMAND_DESCRIPTORS.find((command) => command.name === name || command.aliases?.some((alias) => alias.name === name));
}
function commandIsVisible(command, local) {
    return command.scope !== (local ? "remote" : "local");
}
function normalizeSlashCommandName(value) {
    return value.replace(/^\//, "").trim();
}
function appendSlashCommand(commands, seen, name, description, getArgumentCompletions) {
    const normalizedName = normalizeSlashCommandName(name);
    if (!normalizedName || seen.has(normalizedName)) {
        return;
    }
    seen.set(normalizedName, getArgumentCompletions);
    commands.push({ name: normalizedName, description, getArgumentCompletions });
}
export function parseCommand(input) {
    const sharedCommand = resolveTextCommand(input);
    if (sharedCommand) {
        return {
            name: sharedCommand.command.key,
            args: sharedCommand.args ?? "",
        };
    }
    const trimmed = input.replace(/^\//, "").trim();
    if (!trimmed) {
        return { name: "", args: "" };
    }
    const [name, ...rest] = trimmed.split(/\s+/);
    const normalized = normalizeLowercaseStringOrEmpty(name);
    const descriptor = resolveTuiCommandDescriptor(normalized);
    return {
        name: descriptor?.name ?? normalized,
        args: rest.join(" ").trim(),
    };
}
/** Whether a slash input belongs to the shared Gateway command registry. */
export function isSharedTextCommand(input) {
    return resolveTextCommand(input) !== null;
}
export function getSlashCommands(options = {}) {
    const thinkLevels = resolveThinkingLevelLabels(options);
    const commands = [];
    const seen = new Map();
    for (const command of TUI_COMMAND_DESCRIPTORS) {
        if (command.shared ||
            !command.description ||
            !commandIsVisible(command, options.local === true)) {
            continue;
        }
        const completions = command.completions === "thinking"
            ? createLevelCompletion([...thinkLevels, "default"])
            : command.completions
                ? createLevelCompletion([...command.completions])
                : undefined;
        appendSlashCommand(commands, seen, command.name, command.description, completions);
        for (const alias of command.aliases ?? []) {
            if (!alias.hidden) {
                appendSlashCommand(commands, seen, alias.name, alias.description ?? command.description, completions);
            }
        }
    }
    const gatewayCommands = options.cfg ? listChatCommandsForConfig(options.cfg) : listChatCommands();
    for (const command of gatewayCommands) {
        const descriptor = resolveTuiCommandDescriptor(command.key);
        if (options.local && !seen.has(command.key) && !descriptor?.shared) {
            continue;
        }
        if (options.local && descriptor && !commandIsVisible(descriptor, true)) {
            continue;
        }
        const aliases = command.textAliases.length > 0 ? command.textAliases : [`/${command.key}`];
        for (const alias of aliases) {
            appendSlashCommand(commands, seen, alias, command.description, seen.get(command.key));
        }
    }
    for (const command of options.dynamicCommands ?? []) {
        const aliases = command.textAliases?.length ? command.textAliases : [command.name];
        for (const alias of aliases) {
            appendSlashCommand(commands, seen, alias, command.description);
        }
    }
    return commands;
}
export function shouldSubmitExactArgumentCompletion(input, commands) {
    const match = /^\/([^\s]+)\s+(.+)$/u.exec(input);
    if (!match) {
        return false;
    }
    const [, commandName, argumentText] = match;
    if (argumentText === undefined) {
        return false;
    }
    const command = commands.find((candidate) => candidate.name === commandName);
    if (!command?.getArgumentCompletions) {
        return false;
    }
    const completions = command.getArgumentCompletions(argumentText);
    return (Array.isArray(completions) && completions.length === 1 && completions[0]?.value === argumentText);
}
export function helpText(options = {}) {
    const thinkLevels = resolveThinkingLevelLabels(options).join("|");
    const commandHelp = TUI_COMMAND_DESCRIPTORS.flatMap((command) => {
        if (!command.help || !commandIsVisible(command, options.local === true)) {
            return [];
        }
        const lines = typeof command.help === "string" ? [command.help] : command.help;
        return lines.map((line) => line.replace("{thinkingLevels}", thinkLevels));
    });
    return [
        "Slash commands:",
        ...commandHelp,
        "",
        "Keyboard shortcuts:",
        "Enter: send message",
        "Shift+Enter or Ctrl+J: insert a newline",
    ].join("\n");
}
