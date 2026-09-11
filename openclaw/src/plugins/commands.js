import { clearPluginCommands, registerPluginCommand } from "./command-registration.js";
import { listRegisteredPluginAgentPromptGuidance, pluginCommands, resolveCompatibilityPluginCommandRegistry, } from "./command-registry-state.js";
import { executeRegisteredPluginCommand, } from "./plugin-command-execution.js";
import { matchRegisteredPluginCommand } from "./plugin-command-matcher.js";
import { listRegisteredPluginCommands } from "./plugin-command-registry.js";
export { clearPluginCommands, listRegisteredPluginAgentPromptGuidance, registerPluginCommand };
/** Match one compatibility command invocation against the current command registry. */
export function matchPluginCommand(commandBody, options = {}) {
    const registry = resolveCompatibilityPluginCommandRegistry();
    return matchRegisteredPluginCommand({
        commands: listRegisteredPluginCommands(registry),
        commandBody,
        channel: options.channel,
        aliasScope: { kind: "all" },
    });
}
export async function executePluginCommand(params) {
    return await executeRegisteredPluginCommand(resolveCompatibilityPluginCommandRegistry(), params);
}
/** List registered plugin commands for help and command discovery. */
export function listPluginCommands() {
    return Array.from(pluginCommands.values()).map((command) => ({
        name: command.name,
        description: command.description,
        pluginId: command.pluginId,
        acceptsArgs: command.acceptsArgs ?? false,
    }));
}
