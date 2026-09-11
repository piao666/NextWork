import { normalizeLowercaseStringOrEmpty, normalizeOptionalLowercaseString, } from "@openclaw/normalization-core/string-coerce";
import { pluginCommandSupportsChannel } from "./plugin-command-metadata.js";
function listInvocationKeys(command, aliasScope) {
    const keys = new Set();
    const add = (value) => {
        const normalized = normalizeOptionalLowercaseString(value);
        if (normalized) {
            keys.add(`/${normalized}`);
        }
    };
    add(command.name);
    if (aliasScope.kind === "all") {
        for (const alias of Object.values(command.nativeNames ?? {})) {
            if (typeof alias === "string") {
                add(alias);
            }
        }
        return [...keys];
    }
    const provider = normalizeOptionalLowercaseString(aliasScope.provider);
    const providerAlias = provider ? command.nativeNames?.[provider] : undefined;
    add(typeof providerAlias === "string" ? providerAlias : command.nativeNames?.default);
    return [...keys];
}
export function parsePluginInvocation(commandBody) {
    const commandMatch = commandBody.trim().match(/^\/\s*([^\s]+)(?:\s+([\s\S]*))?$/);
    if (!commandMatch) {
        return null;
    }
    const key = normalizeLowercaseStringOrEmpty(`/${commandMatch[1]}`);
    return {
        keys: [...new Set([key, key.replace(/_/g, "-"), key.replace(/-/g, "_")])],
        args: commandMatch[2]?.trim() || undefined,
    };
}
export function matchRegisteredPluginCommand(params) {
    const invocation = parsePluginInvocation(params.commandBody);
    if (!invocation) {
        return null;
    }
    const { keys, args } = invocation;
    const command = keys
        .map((candidateKey) => params.commands.find((candidate) => pluginCommandSupportsChannel(candidate, params.channel) &&
        listInvocationKeys(candidate, params.aliasScope).includes(candidateKey)))
        .find((candidate) => candidate !== undefined);
    if (!command || (args && !command.acceptsArgs)) {
        return null;
    }
    return { command, args };
}
